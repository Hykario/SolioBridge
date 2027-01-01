// Localhost-only smoke test of the actual ARM64 gateway packages.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const mqtt = require("mqtt");
const children = [];
function launch(exe, args) {
  const p = spawn(exe, args, { stdio: "inherit" });
  children.push(p);
  return p;
}
async function check() {
  assert.equal(process.arch, "arm64");
  assert.notEqual(process.getuid(), 0);
  require("@serialport/bindings-cpp").autoDetect();
  console.log("Node", process.version, "native binding loaded");
  fs.writeFileSync(
    "/tmp/mqtt.conf",
    "listener 1883 127.0.0.1\nallow_anonymous true\n",
  );
  launch("/usr/sbin/mosquitto", ["-c", "/tmp/mqtt.conf"]);
  await delay(800);
  const c = await mqtt.connectAsync("mqtt://127.0.0.1:1883", {
    reconnectPeriod: 0,
    connectTimeout: 5000,
  });
  await c.subscribeAsync("bridge/check");
  const reply = new Promise(resolve => {
    c.once("message", (_, buf) => resolve(buf.toString()));
  });
  await c.publishAsync("bridge/check", "ram-ok", { qos: 1 });
  assert.equal(await reply, "ram-ok");
  await c.endAsync();
  console.log("Local MQTT round trip passed");
  const app = launch(process.execPath, ["node_modules/zigbee2mqtt/index.js"]);
  for (let i = 0; i < 120 && app.exitCode === null; i++) {
    await delay(1000);
    try {
      const r = await fetch("http://127.0.0.1:8080/data");
      if (r.ok && (await r.json()).page === "form") {
        console.log("Zigbee2MQTT onboarding passed");
        return;
      }
    } catch {}
  }
  throw Error("Zigbee2MQTT did not reach onboarding");
}
const watchdog = setTimeout(() => {
  console.error("RAM test timed out");
  finish(1);
}, 150000);
function finish(code) {
  clearTimeout(watchdog);
  for (const p of children) if (p.exitCode === null) p.kill();
  process.exit(code);
}
check().then(
  () => finish(0),
  (e) => {
    console.error(e.message);
    finish(1);
  },
);
