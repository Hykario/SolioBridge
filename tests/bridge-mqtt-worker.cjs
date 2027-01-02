// Run against the packaged Mosquitto and MQTT.js inside the isolated ARM64 guest.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {setTimeout: delay} = require("node:timers/promises");

module.exports = async function check(mqtt, observer, dir) {
  const calls = [];
  const panel = {led:true, light:true, speaker:true, volume:35, key:true, voice:true, feedback:true};
  const status = () => ({panel, phase:"Running", release:"v1.2.2-beta.9", uptime:60});
  const cfg = {local:true, topic:"zigbee2mqtt"};
  const bridge = require("/opt/bridge-mqtt.cjs").create({
    mqtt, file:dir + "/mqtt-test.json", write:fs.writeFileSync, status, mac:"02:00:00:00:00:11",
    run(route, data, send) {
      if (route !== "/panel") {
        calls.push(route);
        return send(route === "/firmware/install" ? 202 : 200);
      }
      assert.equal(route, "/panel");
      assert.equal(data.action, "volume");
      panel.volume = data.volume;
      send(200);
    },
  });
  const retained = new Map(), id = bridge.view(cfg).topic;
  const config = "homeassistant/device/" + id + "/config";
  const receive = (topic, bytes) => retained.set(topic, bytes.toString());
  observer.on("message", receive);
  async function waitFor(test) {
    for (let n = 0; n < 100; n++) {
      if (test()) return;
      await delay(150);
    }
    throw Error("Bridge MQTT message timeout");
  }
  async function configure(enabled) {
    await bridge.configure(cfg, {enabled, control:enabled, discovery:enabled, maintenance:enabled}, code => assert.equal(code, 200));
  }
  try {
    await observer.subscribeAsync([config, id + "/#", "Hallway/#", "Front hall/#"]);
    await observer.publishAsync(id + "/set/volume", "99", {retain:true});
    await observer.publishAsync(id + "/set/restart", "PRESS", {retain:true});
    await configure(true);
    bridge.tick(cfg, status());
    await waitFor(() => retained.get(id + "/availability") === "online" && retained.get(config));
    assert.equal(JSON.parse(retained.get(config)).components.volume.command_topic, id + "/set/volume");
    retained.delete(config);
    await observer.publishAsync("homeassistant/status", "online");
    await waitFor(() => retained.has(config));
    assert.equal(panel.volume, 35);
    assert.deepEqual(calls, []);
    const buttons = JSON.parse(retained.get(config)).components;
    assert.equal(buttons.install_firmware.device_class, "firmware");
    assert.equal(buttons.install_firmware.state_topic, id + "/state");
    assert.equal(JSON.parse(retained.get(id + "/state")).firmware.installed_version, status().release);
    for (const key of ["restart", "restart_z2m", "install_firmware"]) {
      const button = buttons[key];
      assert.equal(button.platform, key === "install_firmware" ? "update" : "button");
      await observer.publishAsync(button.command_topic, button.payload_install || button.payload_press);
      await waitFor(() => JSON.parse(retained.get(id + "/result") || "{}").command === key);
    }
    assert.deepEqual(calls, ["/reboot", "/restart", "/firmware/install"]);
    await observer.publishAsync(id + "/set/restart", "", {retain:true});
    await observer.publishAsync(id + "/set/volume", "42");
    await waitFor(() => JSON.parse(retained.get(id + "/state")).panel.volume === 42);
    await bridge.configure(cfg, {friendlyName:"Hallway", updateEntityIds:false}, code => assert.equal(code, 200));
    bridge.tick(cfg, status());
    await waitFor(() => retained.get("Hallway/availability") === "online" &&
      retained.get(id + "/state") === "" && retained.get(id + "/availability") === "");
    const moved = JSON.parse(retained.get(config));
    assert.deepEqual(moved.device.identifiers, [id]);
    assert.equal(moved.components.volume.state_topic, "Hallway/state");
    assert.equal(JSON.parse(retained.get("Hallway/state")).name, "Hallway");
    await observer.publishAsync("Hallway/set/volume", "50");
    await waitFor(() => JSON.parse(retained.get("Hallway/state")).panel.volume === 50);
    await bridge.configure(cfg, {friendlyName:"Front hall", updateEntityIds:true}, code => assert.equal(code, 200));
    await waitFor(() => retained.get(config) === "");
    bridge.tick(cfg, status());
    await waitFor(() => retained.get("Front hall/availability") === "online" && retained.get(config));
    const renamed = JSON.parse(retained.get(config));
    assert.deepEqual(renamed.device.identifiers, [id]);
    assert.equal(renamed.device.name, "Front hall");
    assert.equal(renamed.components.volume.default_entity_id, "number.front_hall_volume");
    assert.equal(renamed.components.volume.unique_id, moved.components.volume.unique_id);
    await configure(false);
    await waitFor(() => [config, "Front hall/state", "Front hall/availability"].every(key => retained.get(key) === ""));
    await observer.publishAsync(id + "/set/volume", "", {retain:true});
    console.log("Verified bridge MQTT discovery, restart and firmware commands, rename, state, volume and cleanup");
  } finally {
    observer.off("message", receive);
    await bridge.stop();
  }
};
