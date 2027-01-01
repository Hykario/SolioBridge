// Native Zigbee2MQTT settings and dashboard edits. No broker or radio required.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { editSettings } = require("../linux/bridge-zigbee.cjs");
const gatewaySettings = require("../linux/gateway-settings.cjs");

const previous = {
  mode: "standalone", port: "/dev/ttyS8", ha: true, topic: "zigbee2mqtt",
  local: false, server: "mqtt://example.test", user: "", password: "",
};
const native = {
  version: 5, serial: { port: "/dev/ttyUSB0", adapter: "ember", baudrate: 115200 },
  mqtt: { server: previous.server, user: "native", password: "!secret.yaml mqtt",
    base_topic: "custom", keepalive: 45 },
  homeassistant: { enabled: false, discovery_topic: "ha" },
  frontend: { auth_token: "fixture" },
  advanced: { network_key: Array(16).fill(3), ext_pan_id: Array(8).fill(2), pan_id: 1234, channel: 20 },
};
const edit = { previous, next: { ...previous }, broker: { server: previous.server } };

test("Only persistent boards always launch standalone, including saved setup modes", () => {
  const installed = gatewaySettings({board:true, wired:true, persistent:true});
  const ram = gatewaySettings({board:true, wired:true, persistent:false});
  assert.equal(installed.defaults.mode, "standalone");
  assert.equal(installed.validate(ram.defaults).mode, "standalone");
  assert.equal(ram.validate(installed.defaults).mode, "setup");
  const lab = gatewaySettings({board:false, wired:false, persistent:true});
  for (const mode of ["setup", "standalone", "tcp"])
    assert.equal(lab.validate({...lab.defaults, mode}).mode, mode);
});

test("Launch and saves clear stale onboarding without rewriting unrelated settings", () => {
  assert.equal(editSettings(native, edit), undefined, "no YAML rewrite");
  assert.equal(editSettings({ ...native, onboarding: false }, edit), undefined);
  const pending = { ...native, onboarding: true };
  assert.deepEqual(editSettings(pending), native);
  assert.deepEqual(editSettings(pending, edit), native);
  assert.deepEqual(editSettings(pending, { ...edit, next: { ...previous, topic: "kitchen" } }),
    { ...native, mqtt: { ...native.mqtt, base_topic: "kitchen" } });
});

test("An MQTT-only change preserves the native adapter, credentials, network and unrelated fields", () => {
  const updated = editSettings(native, { ...edit, next: { ...previous, user: "operator" },
    broker: { ...edit.broker, user: "operator" } });
  assert.deepEqual(updated, { ...native, mqtt: { ...native.mqtt, user: "operator" } });
  assert.equal(updated.onboarding, undefined);
  const topic = editSettings(native, { ...edit, next: { ...previous, topic: "kitchen" } });
  assert.deepEqual(topic, { ...native, mqtt: { ...native.mqtt, base_topic: "kitchen" } });
});

test("Switching to local MQTT drops unrelated private remote credentials", () => {
  const server = "mqtt://127.0.0.1:1883";
  const updated = editSettings(native, { ...edit, next: { ...previous, local: true }, broker: { server } });
  assert.equal(updated.mqtt.server, server);
  assert.equal(updated.mqtt.password, undefined);
  assert.equal(updated.mqtt.user, undefined);
  assert.equal(updated.mqtt.keepalive, 45);
  assert.equal(updated.onboarding, undefined);
});

test("Missing settings and uninitialized templates cannot start a replacement network", () => {
  for (const value of [undefined, {}, { onboarding: true }, { ...native, advanced: {} }])
    assert.throws(() => editSettings(value), /Missing Zigbee/);
  for (const field of ["network_key", "pan_id", "ext_pan_id"])
    assert.throws(() => editSettings({ ...native, advanced: { ...native.advanced, [field]: "GENERATE" } }),
      /Missing Zigbee/);
  assert.equal(editSettings({ ...native, advanced: { ...native.advanced, network_key: "!secret.yaml network_key" } }),
    undefined);
});
