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
  async function waitFor(test) {
    for (let i = 0; i < 600; i++) {
      service.tick(settings, radio);
      const state = service.status();
      assert.equal(state.available, true);
      assert.equal(state.failed, false);
      if (test(state)) {
        console.log("Matter state verified at", Math.round(process.uptime()), "s");
        return state;
      }
      await delay(250);
    }
    throw Error("Timed out waiting for the packaged Matter worker");
  }
  try {
    const {options} = await waitFor(s => s.mqtt && s.options.length);
    const sensor = options[0].id;
    zigbee = await mqtt.connectAsync("mqtt://127.0.0.1:1883");
    const publish = (name, data, retain = false) =>
      zigbee.publishAsync("zigbee2mqtt/" + name, JSON.stringify(data), {retain});
    await publish("bridge/state", {state:"online"}, true);
    await publish("bridge/devices", [{supported:true, type:"EndDevice", friendly_name:"Hall",
      ieee_address:"0x0000000000000001", definition:{exposes:[
        {type:"enum", property:"action", access:1, values:["single", "double", "hold"]},
      ]}}], true);
    const button = "z-0000000000000001-button";
    await waitFor(s => s.options.some(d => d.id === button));
    await publish("Hall", {action:"single"}, true);
    const action = async (name, id) => assert.equal((await service.action({action:name, id}))[0], 200);
    await action("matter-add", button);
    await action("matter-add", sensor);
    radio.lan = true;
    assert.equal((await waitFor(s => s.ready)).code, "");
    assert.equal(service.status().selected[0].count, undefined);
    for (const press of ["single", "single", "double", "hold"]) await publish("Hall", {action:press});
    await waitFor(s => s.selected[0].count === 4 && s.selected[0].press === "hold");
    await action("matter-pair");
    await waitFor(s => s.ready && /^\d{11}$/.test(s.code));
    await action("matter-cancel");
    assert.equal((await waitFor(s => s.ready)).remaining, 0);
    await action("matter-remove", button);
    await action("matter-remove", sensor);
    assert.equal(service.status().selected.length, 0);
    assert.ok(fs.statSync(dir + "/matter").isDirectory());
  } finally {
    zigbee?.end(true);
    await service.stop();
    await terminate(broker);
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
