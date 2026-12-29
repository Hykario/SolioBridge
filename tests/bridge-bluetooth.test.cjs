// Offline BlueZ 5.85 management responses. No radio, daemon or privileges.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { controller } = require("../linux/bridge-bluetooth.cjs");

function fixture(initial = "br/edr cis-central cis-peripheral") {
  const flags = new Set(initial.split(" "));
  const calls = [];
  const output = {};
  const run = async (command, value) => {
    calls.push([command, value].filter(Boolean).join(" "));
    if (command in output) return output[command]();
    if (command === "info") return [
      "hci0:\tPrimary controller",
      "\tsupported settings: powered connectable discoverable bondable br/edr le advertising",
      "\tcurrent settings: " + [...flags].join(" ") + " ",
      "\tname Fake adapter",
    ].join("\n");
    if (command === "find") return "Discovery started\n";
    if (command === "stop-find") return "Discovery stopped\n";
    const flag = { discov: "discoverable", power: "powered" }[command] || command;
    if (value === "on") flags.add(flag);
    if (value === "off") flags.delete(flag);
    return "";
  };
  return { calls, flags, output, bt: controller(run, () => true) };
}

test("Power on enables LE without advertising or pairing and off is idempotent", async () => {
  const { bt, calls } = fixture();
  assert.equal(await bt.isEnabled(), false);
  assert.equal(await bt.enable(), true);
  assert.equal(await bt.enable(), true);
  assert.equal(await bt.isEnabled(), true);
  assert.equal(await bt.disable(), false);
  assert.equal(await bt.disable(), false);
  assert.deepEqual(calls.filter((s) => s !== "info"), ["le on", "power on", "power off"]);
});

test("Unexpected pre-existing modes are cleared before enabling", async () => {
  const { bt, calls, flags } = fixture("powered le bondable discoverable connectable advertising");
  await assert.rejects(bt.scan(), /Enable Bluetooth/);
  assert.equal(await bt.enable(), true);
  assert.deepEqual([...flags], ["le", "powered"]);
  const changes = calls.filter((s) => s !== "info");
  assert.equal(changes[0], "power off");
  assert.equal(changes.at(-1), "power on");
});

test("An unsuccessful management operation cannot silently pass", async () => {
  const { bt, output, flags } = fixture();
  output.le = () => "Set Low Energy for hci0 failed with status 0x0b (Rejected)";
  await assert.rejects(bt.enable(), /scanning only/);
  assert.equal(flags.has("powered"), false);
  delete output.le;
  output.power = () => "Set powered failed";
  await assert.rejects(bt.enable(), /activation failed/);
  output.info = () => "Reading hci0 info failed";
  await assert.rejects(bt.isEnabled(), /controller unavailable/);
});

function event(address, rssi, name, type = "LE Random") {
  return [
    "hci0 dev_found: " + address + " type " + type + " rssi " + rssi + " flags 0x0000 ",
    "AD flags 0x04 ",
    name ? "name " + name : "eir_len 3",
  ].join("\n") + "\n";
}

test("BLE results keep the strongest signal and advertised name without control codes", async () => {
  const { bt, output, calls } = fixture("powered le");
  const a = "AA:01:02:03:04:05", b = "BB:01:02:03:04:05";
  output.find = () => "Discovery started\n" +
    event(a, -72, "Thermo\u202e\u0007meter") + event(b, -45, "", "LE Public") +
    event(a.toLowerCase(), -32) + event(b, -12, "Other", "BR/EDR") +
    event(a, 127, "Invalid RSSI") + event("invalid", -15);
  assert.deepEqual(await bt.scan(), [
    { address: a, name: "Thermometer", rssi: -32 },
    { address: b, name: "", rssi: -45 },
  ]);
  assert.deepEqual(calls.slice(-2), ["find -l", "stop-find -l"]);
});

test("Scans have a bounded result set, report start failures and attempt cleanup on timeout", async () => {
  const { bt, output, calls } = fixture("powered le");
  assert.deepEqual(await bt.scan(), []);
  output.find = () => "Discovery started\n" + Array.from({ length: 72 }, (_, i) =>
    event("AA:01:02:03:04:" + i.toString(16).padStart(2, "0"), -80 + i, "z".repeat(150))).join("");
  const result = await bt.scan();
  assert.equal(result.length, 64);
  assert.equal(result[0].name.length, 80);
  assert.equal(result[0].rssi, -9);
  output.find = () => "Unable to start discovery. status 0x0a (Busy)";
  await assert.rejects(bt.scan(), /did not start/);
  assert.equal(calls.at(-1), "find -l");
  output.find = () => { throw Error("command timeout"); };
  await assert.rejects(bt.scan(), /timeout/);
  assert.equal(calls.at(-1), "stop-find -l");
});

test("Overlapping scan or power requests cannot interfere with discovery", async () => {
  const { bt } = fixture("powered le");
  const scan = bt.scan();
  const concurrent = bt.disable();
  await assert.rejects(concurrent, /busy/);
  assert.deepEqual(await scan, []);
  assert.equal(await bt.disable(), false);
});

test("Only started discovery releases HCI reports and every completed reader is stopped", async () => {
  const calls = [];
  let success = true;
  const run = async command => {
    calls.push(command);
    if (command === "info") return "hci0: Primary controller\ncurrent settings: powered le";
    if (command === "find") return success ? "Discovery started\n" : "Unavailable";
  };
  const reader = () => {
    calls.push("open");
    return async () => { calls.push("close"); return ["packet"]; };
  };
  const bt = controller(run, () => true, reader);
  const packets = [];
  await bt.scan(data => packets.push(...data));
  assert.deepEqual(calls, ["info", "open", "find", "stop-find", "close"]);
  success = false;
  await assert.rejects(bt.scan(data => packets.push(...data)), /did not start/);
  assert.deepEqual(calls.slice(-4), ["info", "open", "find", "close"]);
  assert.deepEqual(packets, ["packet"]);
});
