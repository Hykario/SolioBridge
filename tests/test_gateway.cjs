"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { Script } = require("node:vm");
const { broker, probe, createBroker } = require("../linux/gateway-broker.cjs");
const { createHandler } = require("../linux/gateway-http.cjs");
const assets = require("../linux/dashboard.json");
const firmware = require("../installer/firmware.json");
const { applicationFiles } = require("../ci/sign-update.cjs");

const host = "127.0.0.1:8081";
const read = name => fs.readFileSync(path.join(__dirname,
  name === "soliobridge.png" ? "../docs/assets/icon.png" : "../linux/" + name));

function gateway(options = {}) {
  const handler = createHandler({
    host, read, wired: true, limits: new Map(), blocked: () => false,
    handle: assert.fail, status: () => ({ phase: "Running" }), ...options,
  });
  return async (url, body, headers = {}) => {
    const response = {};
    await handler({
      url, method: body === undefined ? "GET" : "POST",
      headers: { host, origin: "http://" + host, "content-type": "application/json", ...headers },
      setEncoding(encoding) { assert.equal(encoding, "utf8"); },
      async *[Symbol.asyncIterator]() { yield* body; },
    }, {
      writeHead(code, headers) { Object.assign(response, { code, headers }); return this; },
      end(content) { response.content = content; },
    });
    return response;
  };
}

test("the dashboard, firmware manifest and signed application agree on scripts and styles", async () => {
  const html = read("index.html").toString();
  const resources = [...html.matchAll(/(?:src|href)="\/([^"]+\.(?:js|css))"/g)].map(match => match[1]);
  const listed = Object.values(assets).flat();
  assert.deepEqual(resources.toSorted(), listed.toSorted());
  assert.equal(new Set(listed).size, listed.length);
  for (const name of applicationFiles) assert.equal(firmware[name], "opt/" + name);
  const installed = gateway();
  const lab = gateway({ wired: false });
  for (const name of resources) {
    assert.ok(applicationFiles.includes(name), name);
    const response = await installed("/" + name);
    assert.equal(response.code, 200);
    assert.deepEqual(response.content, read(name));
    const script = name.endsWith(".js");
    const mime = script ? "text/javascript" : "text/css";
    assert.equal(response.headers["Content-Type"], mime + "; charset=utf-8");
    if (script) new Script(response.content.toString(), { filename: name });
    const simulated = await lab("/" + name);
    assert.deepEqual(simulated.content, assets.shared.includes(name) ? read(name) : "");
  }
});

test("slow password operations get extra time at 200 MHz without delaying session lookups", async t => {
  const { ownerRequest } = require("../linux/enrollment.cjs");
  const deadlines = [];
  t.mock.method(AbortSignal, "timeout", ms => { deadlines.push(ms); return new AbortController().signal; });
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => "ok" }));
  for (const action of ["state", "session", "login", "create", "change", "logout"])
    assert.equal(await ownerRequest({ action }), "ok");
  assert.deepEqual(deadlines, [2000, 2000, 45000, 45000, 90000, 12000]);
});

test("live CPU samples are uncached and available only with an installed sampler", async () => {
  const live = { current: 200, samples: [[0, 17.2, 224]] };
  const request = gateway({ cpuLive: () => live, status: assert.fail });
  const response = await request("/cpu-live");
  assert.equal(response.code, 200);
  assert.deepEqual(JSON.parse(response.content), live);
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.equal((await gateway()("/cpu-live")).code, 403);
  assert.equal((await request("/cpu-live?x=1")).code, 403);
});

test("only exact asset paths are served and missing assets do not crash the manager", async () => {
  const request = gateway({
    read(name) {
      if (name === "index.html") return read(name);
      throw Error("Private path " + name);
    },
  });
  for (const url of ["/dashboard.json", "/manager.cjs", "/../navigation.js", "/navigation.js?x=1"])
    assert.equal((await request(url)).code, 403);
  for (const url of ["/navigation.js", "/dashboard.css", "/inter.woff2"]) {
    const reply = await request(url);
    assert.equal(reply.code, 503);
    assert.equal(reply.headers["Cache-Control"], "no-store");
    assert.doesNotMatch(reply.content, /Private path/);
  }
  assert.equal((await request("/status")).code, 200);
});

test("loopback writes count UTF-8 bytes and recheck availability after reading the body", async () => {
  let busy = false;
  const request = gateway({
    blocked: auth => busy && !auth,
    owner: { handle: () => "ok" },
    limits: new Map([["/updates", 5]]),
    handle: (route, data, send) => send(200, data),
  });
  const payload = ['"', "ü", 'ü"'];
  assert.equal((await request("/updates", payload)).code, 413);
  assert.equal((await request("/updates", ['"ü"'])).code, 200);
  assert.equal((await request("/apply", payload, { origin: "http://example.invalid" })).code, 403);
  assert.equal((await request("/apply", ["{"])).code, 400);
  function* interrupted() {
    yield "{";
    busy = true;
    yield "}";
  }
  assert.equal((await request("/apply", interrupted())).code, 409);
  assert.equal((await request("/_owner", ["{}"])).code, 200);
});

test("local broker probes omit external credentials and end the client once", async () => {
  const config = { local: true, server: "mqtt://external", user: "fixture", password: "example" };
  assert.deepEqual(broker(config), { server: "mqtt://127.0.0.1:1883" });
  for (const success of [true, false]) {
    const client = new EventEmitter();
    let closed = 0;
    client.end = force => { assert.equal(force, true); closed++; };
    const result = probe({
      connect(server, options) {
        assert.equal(server, "mqtt://127.0.0.1:1883");
        assert.equal(options.username, undefined);
        assert.equal(options.password, undefined);
        return client;
      },
    }, config);
    client.emit(success ? "connect" : "error", Error("Connection failed"));
    client.emit("error", Error("Socket closed"));
    assert.equal(await result, success);
    assert.equal(closed, 1);
  }
});

test("a late probe cannot mark a replacement broker ready or schedule a restart after stop", async t => {
  const children = [], clients = [];
  t.mock.method(require("node:child_process"), "spawn", () => {
    const child = new EventEmitter();
    children.push(child);
    return child;
  });
  const service = createBroker({
    dir: "/fixture/", board: true, persistent: false, enabled: () => true,
    mqtt: {
      connect() {
        const client = Object.assign(new EventEmitter(), { end() {} });
        clients.push(client);
        return client;
      },
    },
    write(name, config) {
      assert.equal(name, "/fixture/mosquitto.conf");
      assert.match(config, /^listener 1883 127\.0\.0\.1\n/);
      assert.doesNotMatch(config, /persistence/);
    },
    terminate(child) { child.emit("close"); },
    monitor() {}, log: assert.fail,
  });
  service.start();
  service.start();
  assert.equal(children.length, 1);
  assert.equal(service.status, "Starting");
  await service.stop();
  assert.equal(service.status, "Off");
  service.start();
  clients[0].emit("connect");
  await Promise.resolve();
  assert.equal(service.status, "Starting");
  clients[1].emit("connect");
  await Promise.resolve();
  assert.equal(service.status, "Online");
  await service.stop();
  assert.equal(service.active, false);
  assert.equal(service.restarts, 0);
});

test("Zigbee2MQTT connection events ignore payloads and unrelated messages", () => {
  const { zigbeeConnection } = require("../linux/gateway-broker.cjs");
  const parse = text => zigbeeConnection("[2027-01-02 12:00:00] info: \tz2m: " + text, "Connected");
  assert.equal(parse("Connecting to MQTT server at mqtt://example"), "Connecting");
  assert.equal(parse("Disconnecting from MQTT server"), "Not connected");
  assert.equal(parse("MQTT disconnect: reason 142"), "Not connected");
  assert.equal(parse("MQTT failed to connect, exiting..."), "Not connected");
  assert.equal(parse("MQTT publish: topic 'mesh', payload 'Not connected to MQTT server!'"), "Connected");
  assert.equal(zigbeeConnection("z2m:mqtt: Connected to MQTT server", "Not connected"), "Not connected");
  assert.equal(zigbeeConnection("\x1b[32minfo\x1b[0m: z2m: Connected to MQTT server", "Connecting"), "Connected");
});
