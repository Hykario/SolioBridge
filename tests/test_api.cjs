"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { once } = require("node:events");
const WS = require("../dev/work/linux/app/node_modules/ws");
const { create } = require("../linux/bridge-api.cjs");
const { snapshot } = require("../linux/api-zigbee.cjs");
const { createHandler } = require("../linux/gateway-http.cjs");

const id = "0x0000000000000001", url = "/devices/" + id;
const light = {
  ieee_address: id, friendly_name: "Bedroom", type: "Router", supported: true,
  definition: { model: "test", vendor: "Lamp", exposes: [
    { type: "light", features: [{property:"state", access:3, value_on:"ON", value_off:"OFF"},
      {property:"brightness", type:"numeric", access:3}] },
  ] },
};
const sensor = { ieee_address: "0x0000000000000002", friendly_name: "Hall", type: "EndDevice" };
const fixture = { phase: "Running", uptime: 123, release: "v1.2.2-beta.4", version: "2.15.0", herdsman: "11.4.3",
  logs: ["private"], sensors: {code:"private"}, config: {server:"private"}, radio: {
    wifi:{ connected:true, ssid:"private" }, network:{ zone:"Europe/Berlin", synced:true } },
  updateSchedule: {system:{enabled:true, time:"03:00", extra:"private"}} };

function setup(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-api-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, "tokens.json");
  const opts = {file, write:fs.writeFileSync, status:() => fixture, ready:() => true, ...overrides};
  let api = create(opts);
  const host = "127.0.0.1:8081";
  const handler = () => createHandler({ host, wired:true, read:() => "", api });
  let handle = handler();
  function restart() {
    api = create(opts);
    handle = handler();
    return api;
  }
  const manage = data => api.manage(data, (code, result) => ({code, result}));
  function issue(control = false) {
    const {result} = manage({action:"create", name:control ? "Lights" : "Monitor", control});
    return "Bearer " + result.token;
  }
  async function call(path, authorization, fields, method = fields ? "POST" : "GET") {
    const headers = {host, authorization, "content-type":"application/json"};
    const req = Object.assign([typeof fields === "string" ? fields : JSON.stringify(fields)],
      {headers, method, url:"/api/v1" + path});
    let code, result;
    await handle(req, {
      setHeader() {},
      writeHead(status, headers) { code = status; assert.equal(headers["Cache-Control"], "no-store"); },
      end(text) { assert.doesNotMatch(text, /private|sb_/); result = JSON.parse(text); },
    });
    return {code, result};
  }
  return {api, file, restart, manage, issue, call};
}

test("tokens are scoped, hashed, persistent, capped and revocable", t => {
  const {api, manage, issue, file, restart} = setup(t);
  const add = name => manage({action:"create", name, control:false}).code;
  for (const name of [" ", "a\nb", {}, "x".repeat(49)]) assert.equal(add(name), 400);
  assert.equal(manage({action:"create", name:"test", control:"false"}).code, 400);
  const key = issue();
  assert.match(key, /^Bearer sb_[a-zA-Z0-9_-]{43}$/);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /sb_/);
  assert.equal(api.list()[0].control, false);
  assert.deepEqual(Object.keys(api.list()[0]), ["id", "name", "control"]);
  assert.equal(add(" Monitor "), 409);
  for (let i=1; i<8; i++) assert.equal(add("App " + i), 201);
  assert.equal(add("Full"), 409);
  const remove = {action:"revoke", id:api.list()[0].id};
  assert.equal(manage(remove).code, 200);
  assert.equal(manage(remove).code, 404);
  assert.equal(restart().list().length, 7);
  assert.equal(add("Monitor"), 201);
});

test("failed persistence never grants access", t => {
  const {api, issue} = setup(t, {write() { throw Error("disk full"); }});
  assert.throws(issue, /disk full/);
  assert.deepEqual(api.list(), []);
});

test("API projections omit secrets and session credentials cannot authorize requests", async t => {
  const {call, issue, restart, api, manage} = setup(t);
  const key = issue();
  for (const bad of [undefined, "cookie", key + "a", "Basic " + key.slice(7)])
    assert.equal((await call("/health", bad)).code, 401);
  assert.equal((await call("/health", key)).result.uptimeSeconds, 123);
  assert.deepEqual((await call("", key)).result.post, []);
  assert.equal((await call("/system", key)).result.versions.herdsman, "11.4.3");
  assert.equal((await call("/updates", key)).result.system.time, "03:00");
  for (const path of ["/status", "/../status", "/devices/{id}", "/health?token=x", "/_owner", "/api-tokens"])
    assert.equal((await call(path, key)).code, 404);
  assert.equal((await call("/health", key, {})).code, 405);
  assert.equal((await call(url + "/set", key, {on:true})).code, 403);
  const restarted = restart();
  assert.equal(restarted.list()[0].id, api.list()[0].id);
  assert.equal((await call("/health", key)).code, 200);
  manage({action:"revoke", id:api.list()[0].id});
  restart();
  assert.equal((await call("/health", key)).code, 401);
});

async function mesh(t) {
  const server = new WS.Server({host:"127.0.0.1", port:0});
  await once(server, "listening");
  t.after(() => server.close());
  const packets = [], devices = [light, sensor, {type:"Coordinator", friendly_name:"Coordinator"}];
  server.on("connection", peer => {
    const emit = (topic, payload) => peer.send(JSON.stringify({topic, payload}));
    emit("bridge/state", {state:"online"});
    emit("bridge/info", {network:{channel:20}, coordinator:{meta:{revision:"8.0.2",build:397}},
      config:{network_key:"private"}});
    emit("bridge/devices", devices);
    emit("Bedroom", {state:"OFF", brightness:80, pin:"private"});
    emit("Hall", {occupancy:false, temperature:21.1, battery:0, humidity:{bad:"private"}});
    peer.on("message", data => packets.push(JSON.parse(data)));
  });
  const connect = () => snapshot(WS, "ws://127.0.0.1:" + server.address().port + "/api");
  return {...setup(t, {connect}), packets, devices};
}

test("live WebSocket snapshot excludes coordinator and only exposes known readings", async t => {
  const {call, issue, devices} = await mesh(t);
  const key = issue();
  const summary = (await call("/zigbee", key)).result;
  assert.equal(summary.deviceCount, 2);
  assert.equal(summary.coordinator.build, 397);
  const list = (await call("/devices", key)).result;
  assert.deepEqual(list[0].state, {on:false, brightness:80});
  assert.deepEqual(list[0].controls, ["on", "brightness"]);
  assert.deepEqual(list[1].state, {temperature:21.1, occupancy:false, battery:0});
  assert.deepEqual((await call(url, key)).result, list[0]);
  assert.equal((await call("/devices/0x0000000000000003", key)).code, 404);
  devices.push({...sensor, friendly_name:"Bedroom", ieee_address:"0x0000000000000004"});
  assert.deepEqual((await call(url, key)).result.controls, []);
});

test("only typed controls for supported devices are sent, addressed by IEEE", async t => {
  const {call, issue, packets, devices} = await mesh(t);
  const key = issue(true);
  for (const bad of [{}, true, "{", {on:1}, {brightness:255}, {brightness:1.5},
      {on:true, topic:"bridge/request"}, {on:true, color:{x:1,y:1}}])
    assert.equal((await call(url + "/set", key, bad)).code, 400);
  assert.equal((await call("/devices/" + sensor.ieee_address + "/set", key, {on:true})).code, 400);
  assert.equal((await call(url + "/set", key, {on:true, brightness:128})).code, 202);
  for (const change of [{disabled:true}, {friendly_name:"bridge/request"}, {supported:false}]) {
    devices[0] = {...light, ...change};
    assert.equal((await call(url + "/set", key, {on:true})).code, 400);
  }
  assert.deepEqual(packets, [{topic:id + "/set", payload:{state:"ON", brightness:128}}]);
});

test("revocation, busy gateway, failed snapshot and resource limits fail closed", async t => {
  let ready = true, refused = false;
  const waiting = [];
  const {call, issue, api, manage} = setup(t, {ready:() => ready, connect:async () => {
    if (refused) throw Error("private");
    return new Promise(resolve => { waiting.push(resolve); });
  }});
  const key = issue(true);
  const first = call(url + "/set", key, {on:true}), second = call("/devices", key);
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal((await call("/devices", key)).code, 429);
  manage({action:"revoke", id:api.list()[0].id});
  let closed = 0;
  for (const resolve of waiting) resolve({close() {closed++;}});
  assert.equal((await first).code, 401);
  assert.equal((await second).code, 401);
  assert.equal(closed, 2);
  const next = issue();
  refused = true;
  assert.equal((await call("/devices", next)).code, 503);
  ready = false;
  assert.equal((await call("/devices", next)).code, 503);
  assert.equal((await call("/health", next)).code, 200);
});
