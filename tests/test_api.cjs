"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { create } = require("../linux/bridge-api.cjs");
const { createHandler } = require("../linux/gateway-http.cjs");

const fixture = { phase: "Running", uptime: 123, release: "v1.2.2-beta.4", version: "2.15.0", herdsman: "11.4.3",
  logs: ["private"], sensors: {code:"private"}, config: {server:"private"}, radio: {
    wifi:{ connected:true, ssid:"private" }, network:{ zone:"Europe/Berlin", synced:true } },
  updateSchedule: {system:{enabled:true, time:"03:00", extra:"private"}} };

function setup(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-api-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, "tokens.json");
  const opts = {file, write:fs.writeFileSync, status:() => fixture, run:() => assert.fail("Unexpected write"), ...overrides};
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
    const {result} = manage({action:"create", name:control ? "Bridge" : "Monitor", scope:control ? "bridge" : "read"});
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
  const add = name => manage({action:"create", name, scope:"read"}).code;
  for (const name of [" ", "a\nb", {}, "x".repeat(49)]) assert.equal(add(name), 400);
  assert.equal(manage({action:"create", name:"test", control:"false"}).code, 400);
  const key = issue();
  assert.match(key, /^Bearer sb_[a-zA-Z0-9_-]{43}$/);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /sb_/);
  assert.equal(api.list()[0].scope, "read");
  assert.deepEqual(Object.keys(api.list()[0]), ["id", "name", "scope"]);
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

test("a previous device permission cannot authorize a bridge restart", async t => {
  const {issue, file, restart, call} = setup(t);
  const key = issue(true);
  const [record] = JSON.parse(fs.readFileSync(file, "utf8"));
  delete record.scope;
  fs.writeFileSync(file, JSON.stringify([{...record, control:true}]));
  t.mock.method(console, "error", () => {});
  assert.deepEqual(restart().list(), []);
  assert.equal((await call("/restart", key, {confirm:true})).code, 401);
});

test("revoking a token during request upload cancels the command", async t => {
  const {issue, api, manage} = setup(t);
  const key = issue(true);
  const req = {
    method:"POST", url:"/api/v1/restart", headers:{authorization:key, "content-type":"application/json"},
    async *[Symbol.asyncIterator]() {
      yield '{"confirm":';
      manage({action:"revoke", id:api.list()[0].id});
      yield "true}";
    },
  };
  assert.equal(await api.handle(req, {}, code => code), 401);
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
  assert.equal((await call("/panel", key, {light:true})).code, 403);
  assert.equal((await call("/restart", key, {confirm:true})).code, 403);
  const restarted = restart();
  assert.equal(restarted.list()[0].id, api.list()[0].id);
  assert.equal((await call("/health", key)).code, 200);
  manage({action:"revoke", id:api.list()[0].id});
  restart();
  assert.equal((await call("/health", key)).code, 401);
});

test("bridge control cannot read or operate Zigbee devices or administrative routes", async t => {
  const {call, issue} = setup(t);
  const key = issue(true);
  assert.deepEqual((await call("", key)).result, {version:1,
    get:["/health", "/system", "/updates", "/panel"], post:["/panel", "/restart", "/z2m/restart", "/firmware/install"]});
  for (const path of ["/zigbee", "/devices", "/devices/0x0000000000000001",
    "/devices/0x0000000000000001/set", "/radio", "/bridge-mqtt", "/reboot", "/backup", "/restore"]) {
    assert.equal((await call(path, key)).code, 404);
    assert.equal((await call(path, key, {on:true})).code, 404);
  }
  assert.equal((await call("/updates", key, {action:"install-package"})).code, 405);
});

test("panel accepts one supported setting and reboot requires explicit confirmation", async t => {
  const p = { light:true, volume:15, feedback:false, led:true, speaker:true, voice:true, key:true,
    presses:8, enrollment:"private" };
  const calls = [];
  const {issue, call} = setup(t, {status:() => ({...fixture,panel:p}), run(route, data, send) {
    calls.push([route, data]);
    if (route === "/panel") p[data.action] = data.volume ?? data.enabled;
    return send(200);
  }});
  const key = issue(true);
  for (const bad of [{}, true, "{", {volume:101}, {volume:-1}, {volume:1.5}, {light:0},
    {feedback:"true"}, {action:"cycle"}, {volume:0,light:true}, {reset:true}, {on:false}])
    assert.equal((await call("/panel", key, bad)).code, 400);
  for (const bad of [{}, {confirm:1}, {confirm:true, extra:1}])
    assert.equal((await call("/restart", key, bad)).code, 400);
  assert.deepEqual(calls, []);
  for (const setting of [{volume:0}, {volume:100}, {feedback:true}, {light:false}])
    assert.equal((await call("/panel", key, setting)).code, 200);
  assert.deepEqual((await call("/panel", key)).result, {volume:100, feedback:true, light:false, buttonPresses:8});
  p.speaker = false;
  assert.equal((await call("/panel", key, {volume:1})).code, 400);
  assert.equal((await call("/restart", key, {confirm:true})).code, 202);
  assert.deepEqual(calls.at(-1), ["/reboot", {}]);
});

test("busy bridge reports conflict", async t => {
  const {issue, call} = setup(t, {run:(_route,_data,send) => send(409)});
  assert.equal((await call("/restart", issue(true), {confirm:true})).code, 409);
});

test("maintenance actions require bridge scope, exact confirmation and a free manager", async t => {
  const calls = [];
  let busy = false;
  const {issue, call} = setup(t, {run(route,data,send) {
    calls.push({route,data});
    send(busy ? 409 : route === "/firmware/install" ? 202 : 200);
  }});
  const read = issue(), write = issue(true);
  for (const [path,route] of [["/restart","/reboot"],["/z2m/restart","/restart"],["/firmware/install","/firmware/install"]]) {
    const before = calls.length;
    assert.equal((await call(path,read,{confirm:true})).code,403);
    for (const bad of [{},{confirm:1},{confirm:false},{confirm:true,scope:"z2m"},{confirm:true,url:"private"}])
      assert.equal((await call(path,write,bad)).code,400);
    assert.equal(calls.length,before);
    busy = false;
    assert.deepEqual(await call(path,write,{confirm:true}),{code:202,
      result:path === "/firmware/install" ? {checking:true} : {restarting:true}});
    assert.deepEqual(calls.at(-1),{route,data:{}});
    busy = true;
    assert.equal((await call(path,write,{confirm:true})).code,409);
  }
});
