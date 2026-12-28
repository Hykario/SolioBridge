// Test LAN onboarding and the restricted setup AP on separate loopback IPs.
// Use an ephemeral certificate and mock upstreams. No bridge or coordinator.
"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const WS = require("../dev/work/linux/app/node_modules/ws");
const { start } = require("../linux/ethernet.cjs");

const host = "127.0.0.2";
const setupHost = "127.0.0.3";
const origin = "https://" + host + ":8080";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-proxy-"));
const password = crypto.randomBytes(24).toString("hex");
// Simulate the already enrolled owner. test_enrollment.cjs exercises the
// manager and the physical approval path separately.
async function owner({ action, password: supplied }) {
  if (action === "state") return "login";
  return action === "login" && supplied === password ? "ok" : "denied";
}
let cert, key;
try {
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-days", "1", "-subj", "/CN=fixture", "-addext", "subjectAltName=IP:" + host + ",IP:" + setupHost,
    "-keyout", "key.pem", "-out", "cert.pem",
  ], { cwd: dir, stdio: "pipe" });
  cert = fs.readFileSync(path.join(dir, "cert.pem"));
  key = fs.readFileSync(path.join(dir, "key.pem"));
} finally {
  for (const file of ["cert.pem", "key.pem"]) fs.rmSync(path.join(dir, file), { force: true });
  fs.rmdirSync(dir);
}

const testPort = (port) => port < 1024 ? 18000 + port : port;
async function request(port, route, cookie, payload, override = {}, address = host) {
  const headers = { cookie, host: port < 1024 ? address : address + ":" + port };
  if (payload) {
    headers.origin = (port === 80 ? "http://" : "https://") + headers.host;
    headers["content-type"] = route === "/bridge-login" ? "application/x-www-form-urlencoded" : "application/json";
  }
  const req = (port === 80 ? http : https).request({
    host: address, port: testPort(port), path: route, ca: cert, headers: {...headers, ...override},
    method: payload ? "POST" : "GET",
  });
  const reply = once(req, "response");
  req.end(payload);
  const [res] = await reply;
  let body = "";
  for await (const chunk of res) body += chunk;
  return { status: res.statusCode, headers: res.headers, body };
}

async function testSetup(lanCookie) {
  const ports = [], forwarded = [];
  const limited = { radio: { wifi: { setup: true, networks: [] }, lan: false } };
  const full = { ...limited, config: { topic: "lan-only" }, logs: ["private"] };
  let active = true;
  const manager = http.createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    forwarded.push([req.method, req.url]);
    if (req.url === "/status") return res.end(JSON.stringify(full));
    if (req.url === "/setup-status") {
      if (!active) return res.writeHead(503).end("Setup unavailable");
      return res.end(JSON.stringify(limited));
    }
    if (req.url === "/radio") {
      assert.equal(req.headers.origin, "http://127.0.0.1:8081");
      assert.equal(req.headers["content-type"], "application/json");
      let payload = "";
      for await (const chunk of req) payload += chunk;
      return res.end(payload);
    }
    res.end("static asset");
  });
  manager.listen(8081, "127.0.0.1");
  await once(manager, "listening");
  await start({
    key, cert, device: "setup0", login: "{{service}}", owner,
    interfaces: () => ({ setup0: [{ address: setupHost, family: "IPv4", netmask: "255.0.0.0" }] }),
    bind(server, port, address) {
      assert.equal(address, setupHost);
      ports.push(port);
      server.listen(testPort(port), address);
    },
    drop() {},
  });
  assert.deepEqual(ports, [80, 443]);
  const redirect = await request(80, "/", "", "", {}, setupHost);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, "https://" + setupHost + "/");
  const ap = (route, cookie, payload, override) => request(443, route, cookie, payload, override, setupHost);
  assert.equal((await ap("/status", "")).status, 401);
  assert.equal((await ap("/status", lanCookie)).status, 401);
  const login = await ap("/bridge-login", "", "password=" + password);
  assert.equal(login.status, 303);
  assert.equal(login.headers.location, "/#network");
  const cookie = login.headers["set-cookie"][0].split(";")[0];
  assert.equal((await request(443, "/status", cookie)).status, 401);
  assert.deepEqual(JSON.parse((await request(443, "/status", lanCookie)).body), full);
  for (const route of ["/", "/inter.woff2"]) assert.equal((await ap(route, cookie)).body, "static asset");
  assert.deepEqual(JSON.parse((await ap("/status", cookie)).body), limited);
  active = false;
  assert.equal((await ap("/status", cookie)).status, 503);
  active = true;
  for (const payload of [{ action: "scan" }, { action: "connect", ssid: "lab", security: "Open", password: "" }]) {
    const reply = await ap("/radio", cookie, JSON.stringify(payload));
    assert.equal(reply.status, 200);
    assert.deepEqual(JSON.parse(reply.body), payload);
  }
  for (const route of ["/setup-status", "/status?extra=1", "/api", "/radio", "/data"])
    assert.equal((await ap(route, cookie)).status, 403);
  for (const route of ["/test", "/apply", "/restore", "/backup", "/stop", "/restart", "/reboot", "/panel"])
    assert.equal((await ap(route, cookie, "{}")).status, 403);
  for (const action of ["wifi", "bluetooth", "ble-scan", "forget", "ipv4", "ipv4-confirm", "unknown", null])
    assert.equal((await ap("/radio", cookie, JSON.stringify({ action }))).status, 403);
  assert.equal((await ap("/radio", cookie, "{")).status, 400);
  assert.equal((await ap("/radio", cookie, '{"action":"scan"}', { origin })).status, 403);
  assert.equal((await ap("/bridge-logout", cookie)).status, 303);
  assert.equal((await ap("/radio", cookie, '{"action":"scan"}')).status, 401);
  // Rejected requests must never reach the manager, even if it would accept them.
  assert.deepEqual(forwarded, [
    ["GET", "/status"], ["GET", "/"], ["GET", "/inter.woff2"],
    ["GET", "/setup-status"], ["GET", "/setup-status"], ["POST", "/radio"], ["POST", "/radio"],
  ]);
  console.log("Setup AP ports, isolated sessions, limited status and Wi-Fi action allowlist passed.");
}

async function test() {
  const upstream = http.createServer(async (req, res) => {
    assert.equal(req.url, "/submit");
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.origin, "http://127.0.0.1:8080");
    let payload = "";
    for await (const chunk of req) payload += chunk;
    assert.equal(payload, "{}");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true, frontendUrl: "http://127.0.0.1:8080/" }));
  });
  const backend = new WS.Server({ server: upstream, path: "/api" });
  backend.on("connection", (peer, req) => {
    assert.equal(req.headers.cookie, undefined);
    peer.on("message", data => peer.send(data));
  });
  upstream.listen(8080, "127.0.0.1");
  await once(upstream, "listening");
  let dropped = false;
  const ports = [];
  await start({
    key, cert, login: "{{service}}", owner,
    interfaces: () => ({ eth0: [{ address: host, family: "IPv4", netmask: "255.0.0.0" }] }),
    bind(server, port, address) {
      assert.equal(address, host);
      ports.push(port);
      server.listen(testPort(port), address);
    },
    drop: () => { dropped = true; },
  });
  assert.ok(dropped);
  assert.deepEqual(ports, [80, 443, 8080]);
  const redirect = await request(80, "//foreign.invalid/?untrusted", "");
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, "https://" + host + "/");
  assert.equal(redirect.body, "");
  assert.equal(redirect.headers["set-cookie"], undefined);
  assert.equal((await request(80, "/", "", "", {host: "foreign.invalid"})).status, 403);
  assert.equal((await request(80, "/bridge-login", "", "ignored")).status, 405);
  assert.equal((await request(443, "/", "")).body, "SolioBridge");
  assert.equal((await request(443, "/status", "")).status, 401);
  assert.equal((await request(443, "/bridge-login", "", "ignored", {origin})).status, 403);
  assert.equal((await request(443, "/bridge-login", "", "password=incorrect")).status, 401);
  assert.equal((await request(8080, "/", "")).body, "Zigbee2MQTT");
  const response = await request(443, "/bridge-login", "", "password=" + password);
  assert.equal(response.status, 303);
  const cookie = response.headers["set-cookie"][0].split(";")[0];
  await testSetup(cookie);
  const submit = await request(8080, "/submit", cookie, "{}");
  assert.deepEqual(JSON.parse(submit.body), { success: true, frontendUrl: "/" });
  const socket = () => new WS("wss://" + host + ":8080/api", { ca: cert, origin, headers: { cookie } });
  const client = socket();
  await once(client, "open");
  const echo = once(client, "message");
  client.send("test");
  assert.equal((await echo)[0].toString(), "test");
  const closed = once(client, "close");
  assert.equal((await request(443, "/bridge-logout", cookie)).status, 303);
  await closed;
  const rejected = await once(socket(), "unexpected-response");
  assert.equal(rejected[1].statusCode, 403);
  console.log("Loopback redirect, authenticated WebSocket, sign-out and revoked session passed.");
}
setTimeout(() => { throw Error("Proxy test timed out"); }, 10000);
test().then(() => process.exit(0), err => { console.error(err); process.exit(1); });
