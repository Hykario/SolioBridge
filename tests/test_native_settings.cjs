// Native Zigbee2MQTT setup and dashboard edits. No broker or radio required.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { editSetup } = require("../linux/bridge-zigbee.cjs");

const previous = {
  mode: "setup", port: "/dev/ttyS8", ha: true, topic: "zigbee2mqtt",
  local: false, server: "mqtt://example.test", user: "", password: "",
};
const native = {
  version: 5, serial: { port: "/dev/ttyUSB0", adapter: "ember", baudrate: 115200 },
  mqtt: { server: previous.server, user: "native", password: "!secret.yaml mqtt",
    base_topic: "custom", keepalive: 45 },
  homeassistant: { enabled: false, discovery_topic: "ha" },
  frontend: { auth_token: "fixture" }, advanced: { network_key: Array(16).fill(3), channel: 20 },
};
const edit = { previous, next: { ...previous }, broker: { server: previous.server } };

test("A completed native setup stays closed on an unchanged dashboard save", () => {
  assert.equal(editSetup(native, edit), undefined, "no YAML rewrite");
  assert.equal(editSetup({ ...native, onboarding: false }, edit), undefined);
  assert.equal(editSetup({ ...native, onboarding: true }, edit), undefined);
});

test("An MQTT-only change preserves the native adapter, credentials, network and unrelated fields", () => {
  const updated = editSetup(native, { ...edit, next: { ...previous, user: "operator" },
    broker: { ...edit.broker, user: "operator" } });
  assert.deepEqual(updated, { ...native, mqtt: { ...native.mqtt, user: "operator" } });
  assert.equal(updated.onboarding, undefined);
  const topic = editSetup(native, { ...edit, next: { ...previous, topic: "kitchen" } });
  assert.deepEqual(topic, { ...native, mqtt: { ...native.mqtt, base_topic: "kitchen" } });
});

test("Switching to local MQTT drops unrelated private remote credentials", () => {
  const server = "mqtt://127.0.0.1:1883";
  const updated = editSetup(native, { ...edit, next: { ...previous, local: true }, broker: { server } });
  assert.equal(updated.mqtt.server, server);
  assert.equal(updated.mqtt.password, undefined);
  assert.equal(updated.mqtt.user, undefined);
  assert.equal(updated.mqtt.keepalive, 45);
  assert.equal(updated.onboarding, undefined);
});

test("Explicit reopening and a transition to setup still open the native form", () => {
  const expected = { ...native, onboarding: true };
  assert.deepEqual(editSetup(native, { ...edit, reopenSetup: true }), expected);
  assert.deepEqual(editSetup(native, { ...edit, previous: { ...previous, mode: "standalone" } }), expected);
  assert.deepEqual(editSetup(native), expected, "non-persistent setup");
});
