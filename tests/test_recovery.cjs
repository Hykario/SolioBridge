// Use only the QEMU fixture. Never open the physical UART.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const app = createRequire(resolve(__dirname, "../dev/work/linux/app/package.json"));
const mqtt = app("mqtt");
const { setTimeout: sleep } = require("node:timers/promises");
const base = "http://127.0.0.1:28081";

async function serial() {
  const { AdapterTransport } = app("./node_modules/zigbee-herdsman/dist/adapter/transport.js");
  const t = new AdapterTransport({ path: "/dev/ttyS8", baudRate: 115200, rtscts: false });
  let actual;
  t.serialPortBinding = {
    open: async (options) => {
      actual = options;
      throw Error("test binding");
    },
  };
  await assert.rejects(t.open(), /test binding/);
  const expected = {
    baudRate: 115200,
    path: "/dev/ttyS8",
    dataBits: 8,
    stopBits: 1,
    parity: "none",
    rtscts: false,
    xon: true,
    xoff: true,
  };
  for (const [key, value] of Object.entries(expected)) assert.equal(actual[key], value, key);
  console.log("Ember transport: 115200 8N1 with software flow control");
}
async function request(path, body) {
  const r = await fetch(base + path, {
    signal: AbortSignal.timeout(15000),
    ...(body
      ? {
          method: "POST",
          headers: { Origin: base, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  assert.ok(r.ok, path + " returned " + r.status);
  return r.json();
}
async function exercise() {
  const state = await request("/status");
  assert.equal(state.fixture, true);
  assert.equal(state.broker, "Online");
  assert.equal(state.phase, "Listening");
  const client = mqtt.connect("mqtt://127.0.0.1:28083", {
    reconnectPeriod: 500,
    connectTimeout: 3000,
    resubscribe: true,
  });
  client.on("error", () => {});
  let connections = 0,
    offline = 0;
  client.on("connect", () => connections++);
  client.on("offline", () => offline++);
  const topic = "test/recovery/" + Date.now();
  let last;
  client.on("message", (name, value) => {
    if (name === topic) last = value.toString();
  });
  async function until(fn, seconds = 15) {
    const end = Date.now() + seconds * 1000;
    while (!(await fn())) {
      if (Date.now() > end) throw Error("Timeout waiting for " + fn.toString());
      await sleep(150);
    }
  }
  async function publish(value) {
    await client.publishAsync(topic, value, { qos: 1 });
    await until(() => last === value);
  }
  try {
    await until(() => client.connected);
    await client.subscribeAsync(topic, { qos: 1 });
    await publish("before");
    await request("/broker-crash", {});
    await until(() => offline > 0);
    await until(() => connections >= 2 && client.connected);
    await until(async () => {
      const s = await request("/status");
      return s.broker === "Online" && s.brokerRestarts === state.brokerRestarts + 1;
    });
    await publish("after");
    console.log(
      "PASS: outage observed, broker restarted, same client reconnected and resubscribed, QoS 1 delivered",
    );
  } finally {
    client.end(true);
  }
}
(async () => {
  await serial();
  if (!process.argv.includes("--serial-only")) await exercise();
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
