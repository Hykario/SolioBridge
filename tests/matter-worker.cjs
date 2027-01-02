// Run as nobody inside test_update_boot.py's isolated ARM64 guest.
"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const { create } = require("/opt/sensors.cjs");
const mqtt = require("/opt/node_modules/mqtt");

async function terminate(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const closed = once(child, "close");
  child.kill("SIGTERM");
  const [code] = await closed;
  assert.equal(code, 0);
}

async function run() {
  const dir = "/tmp/fixture/bridgemax/app";
  const broker = spawn("/usr/sbin/mosquitto", ["-p", "1883"], {stdio:"ignore"});
  const service = create({dir, persistent:true, write:fs.writeFileSync, terminate, mqtt,
    broker:() => ({server:"mqtt://127.0.0.1:1883"})});
  const settings = {local:true, topic:"zigbee2mqtt"};
  const sample = {address:"00:00:5E:00:53:55", at:1, readings:{temperature:{value:22}}};
  const radio = {lan:false, bluetooth:{enabled:true, bthome:{saved:[sample]}}};
  let zigbee;
  async function waitFor(stage, test, timeoutSeconds = 150) {
    const deadline = process.uptime() + timeoutSeconds;
    while (process.uptime() < deadline) {
      service.tick(settings, radio);
      const state = service.status();
      assert.equal(state.available, true);
      assert.equal(state.failed, false);
      if (test(state)) {
        console.log("Verified", stage, "at", Math.round(process.uptime()), "s");
        return state;
      }
      await delay(250);
    }
    throw Error("Timed out waiting for " + stage);
  }
  // Each restart loads the full SDK and reconstructs 32 endpoints under ARM emulation.
  const waitForWorker = (stage, test) => waitFor(stage, test, 270);
  try {
    const {options} = await waitFor("MQTT and BTHome", s => s.mqtt && s.options.length);
    const sensor = options[0].id;
    zigbee = await mqtt.connectAsync("mqtt://127.0.0.1:1883");
    await require("./bridge-mqtt-worker.cjs")(mqtt, zigbee, dir);
    const publish = (name, data, retain = false) =>
      zigbee.publishAsync("zigbee2mqtt/" + name, JSON.stringify(data), {retain});
    await publish("bridge/state", {state:"online"}, true);
    const state = {type:"binary", property:"state", access:3, value_on:"ON", value_off:"OFF"};
    const level = {type:"numeric", property:"brightness", access:3};
    const color = {type:"composite", name:"color_xy", property:"color", access:3};
    const features = [
      {type:"light", features:[state]},
      {type:"light", features:[state, level]},
      {type:"light", features:[state, level, color]},
      {type:"binary", property:"contact", access:1, value_on:false, value_off:true},
      {type:"binary", property:"occupancy", access:1, value_on:true, value_off:false},
      {type:"numeric", property:"illuminance", unit:"lx", access:1},
    ];
    const probes = Array.from({length:30}, (_, i) => ({
      supported:true, type:"EndDevice", friendly_name:"Probe " + i,
      ieee_address:"0x" + (i + 2).toString(16).padStart(16, "0"),
      definition:{exposes:[features[i % features.length]]},
    }));
    await publish("bridge/devices", [{supported:true, type:"EndDevice", friendly_name:"Hall",
      ieee_address:"0x0000000000000001", definition:{exposes:[
        {type:"enum", property:"action", access:1, values:["single", "double", "hold"]},
      ]}}, ...probes], true);
    const button = "z-0000000000000001-button";
    await waitFor("Zigbee discovery", s => s.options.some(d => d.id === button));
    await publish("Hall", {action:"single"}, true);
    const action = async (name, id) => assert.equal((await service.action({action:name, id}))[0], 200);
    await action("matter-add", button);
    await action("matter-add", sensor);
    for (const {id} of service.status().options) await action("matter-add", id);
    radio.lan = true;
    const started = await waitForWorker("worker startup", s => s.ready);
    assert.equal(started.selected.length, 32);
    assert.deepEqual(started.selected[0], {id:button, name:"Hall", type:"button", source:"Zigbee2MQTT"});
    assert.equal(started.selected[1].source, "BTHome");
    assert.equal(started.selected.filter(d => d.name.startsWith("Probe ")).length, 30);
    assert.equal(started.code, "");
    assert.equal(started.qr, "");
    assert.equal(service.status().selected[0].count, undefined);
    for (const {friendly_name} of probes) {
      await publish(friendly_name, {state:"ON", brightness:120, color:{x:0.31, y:0.35},
        contact:false, occupancy:true, illuminance:180});
    }
    for (const press of ["single", "single", "double", "hold"]) await publish("Hall", {action:press});
    await waitFor("button events", s => s.selected[0].count === 4 && s.selected[0].press === "hold");
    await action("matter-pair");
    await waitForWorker("pairing codes", s => s.ready && /^\d{11}$/.test(s.code) && /^[01]{441}$/.test(s.qr));
    await action("matter-cancel");
    const closed = await waitForWorker("restart after cancellation", s => s.ready);
    assert.equal(closed.remaining, 0);
    assert.equal(closed.code, "");
    assert.equal(closed.qr, "");
    for (const {id} of started.selected) await action("matter-remove", id);
    assert.equal(service.status().selected.length, 0);
    assert.ok(fs.statSync(dir + "/matter").isDirectory());
  } finally {
    zigbee?.end(true);
    await service.stop();
    await terminate(broker);
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
