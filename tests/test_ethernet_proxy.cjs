// Test LAN proxying and the restricted setup AP on separate loopback IPs.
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
const sshControl = require("../linux/ssh.cjs").control(crypto.randomBytes(32));
const { report } = require("../linux/diagnostics.cjs");
const icon = fs.readFileSync(path.join(__dirname, "../docs/assets/icon.png"));

const host = "127.0.0.2";
const setupHost = "127.0.0.3";
const origin = "https://" + host + ":8080";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-proxy-"));
const password = crypto.randomBytes(24).toString("hex");
// Simulate the already enrolled owner. test_enrollment.cjs exercises the
// manager and the physical approval path separately.
const sessions = new Map();
async function owner({ action, password: supplied, scope, id, token }) {
  if (action === "state") return "login";
  if (action === "login" && supplied === password) {
    sessions.set(id, scope);
    return "ok";
  }
  if (token && sessions.get(token) === scope) {
    if (action === "logout") sessions.delete(token);
    return "ok";
  }
  return "denied";
}
let cert, key;
try {
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-days", "1", "-subj", "/CN=fixture", "-addext",
    "subjectAltName=IP:" + host + ",IP:" + setupHost + ",DNS:soliobridge.local,DNS:kitchen.local",
    "-keyout", "key.pem", "-out", "cert.pem",
  ], { cwd: dir, stdio: "pipe" });
  cert = fs.readFileSync(path.join(dir, "cert.pem"));
  key = fs.readFileSync(path.join(dir, "key.pem"));
} finally {
  for (const file of ["cert.pem", "key.pem"]) fs.rmSync(path.join(dir, file), { force: true });
  fs.rmdirSync(dir);
}

const testPort = (port) => port < 1024 ? 18000 + port : port;
async function request(port, route, cookie, payload, override = {}, address = host, method = payload ? "POST" : "GET") {
  const headers = { cookie, host: port < 1024 ? address : address + ":" + port };
  if (payload) {
    headers.origin = (port === 80 ? "http://" : "https://") + headers.host;
    headers["content-type"] = route === "/bridge-login" ? "application/x-www-form-urlencoded" : "application/json";
  }
  const req = (port === 80 ? http : https).request({
    host: address, port: testPort(port), path: route, ca: cert, headers: {...headers, ...override},
    method,
  });
  const reply = once(req, "response");
  req.end(payload);
  const [res] = await reply;
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  return { status: res.statusCode, headers: res.headers, body: bytes.toString(), bytes };
}

async function checkIcon(port, address) {
  const route = "/soliobridge.png";
  for (const method of ["GET", "HEAD"]) {
    const reply = await request(port, route, "", "", {}, address, method);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers["content-type"], "image/png");
    assert.equal(reply.headers["content-length"], String(icon.length));
    assert.equal(reply.headers["x-content-type-options"], "nosniff");
    assert.equal(reply.headers["set-cookie"], undefined);
    assert.deepEqual(reply.bytes, method === "GET" ? icon : Buffer.alloc(0));
  }
  assert.equal((await request(port, route, "", "{}", {}, address)).status, 405);
  // The certificate covers this name, but it is not the active authority.
  const wrongHost = "kitchen.local" + (port === 8080 ? ":8080" : "");
  assert.equal((await request(port, route, "", "", {host: wrongHost}, address)).status, 403);
  assert.equal((await request(port, route, "", "", {origin: "https://foreign.invalid"}, address)).status, 403);
  assert.equal((await request(port, route + "?extra", "", "", {}, address)).status, 401);
  const login = await request(port, "/", "", "", {}, address);
  assert.match(login.headers["content-security-policy"], /img-src 'self';/);
}

const offline = JSON.stringify({ action: "inspect-package", package: { files: { "index.html": "ü".repeat(65536) } } });
async function testSystem(cookie) {
  for (const route of ["/backup", "/restore", "/diagnostics", "/updates"]) {
    assert.equal((await request(443, route, "", "{}")).status, 401);
    assert.equal((await request(443, route, cookie, "{}", { origin })).status, 403);
    assert.equal((await request(8080, route, cookie, "{}")).status, 403);
  }
  const download = await request(443, "/backup", cookie, "{}");
  assert.equal(download.status, 200);
  assert.equal(download.headers["cache-control"], "no-store");
  assert.doesNotMatch(download.body, /fixture-only|database\.db|settings/);
  const box = JSON.parse(download.body);
  assert.equal(box.format, "soliobridge-2");
  const bytes = Buffer.from(box.encrypted, "base64");
  assert.ok(bytes.length > 8192);
  bytes[8192] ^= 1;
  const invalid = JSON.stringify({ ...box, encrypted: bytes.toString("base64") });
  assert.equal((await request(443, "/restore", cookie, invalid)).status, 400);
  const restored = await request(443, "/restore", cookie, download.body);
  assert.equal(restored.status, 200);
  assert.equal(JSON.parse(restored.body), "Restored");
  const diagnostics = await request(443, "/diagnostics", cookie, "{}");
  assert.equal(diagnostics.status, 200);
  assert.equal(diagnostics.headers["cache-control"], "no-store");
  assert.equal(JSON.parse(diagnostics.body).format, "soliobridge-diagnostics-1");
  assert.doesNotMatch(diagnostics.body, /private|lan-only/);
  assert.equal((await request(443, "/updates", cookie, offline)).status, 200);
}

async function testSetup(lanCookie) {
  const ports = [], forwarded = [];
  const limited = { radio: { wifi: { setup: true, networks: [] }, lan: false } };
  const full = { ...limited, config: { topic: "lan-only" }, logs: ["private"] };
  // Exercise the real HTTPS envelope with a synthetic, multibyte manager response.
  const snapshot = Buffer.from(JSON.stringify({
    format: "soliobridge-2", settings: { password: "fixture-only" },
    zigbee: { "database.db": Array.from({ length: 512 }, (_, id) =>
      JSON.stringify({ id, type: "EndDevice", name: "Küche" })).join("\n") },
  }));
  assert.ok(snapshot.length > 8192);
  let active = true;
  const {createHandler, apiPath} = require("../linux/gateway-http.cjs");
  const api = require("../linux/bridge-api.cjs").create({
    file: path.join(dir, "tokens.json"), write() {}, status: () => ({phase:"Running"}), run: (_route, _data, send) => send(409),
  });
  const handler = createHandler({host:"127.0.0.1:8081", wired:true, read:() => "", api,
    blocked:() => false, limits:new Map(), handle:(_route, data, send) => api.manage(data, send)});
  const manager = http.createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    if (apiPath(req.url) || req.url === "/api-tokens") return handler(req, res);
    assert.equal(req.headers.authorization, undefined);
    forwarded.push([req.method, req.url]);
    if (req.url === "/status") return res.end(JSON.stringify(full));
    if (req.url === "/updates") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      assert.equal(Buffer.concat(chunks).toString(), offline);
      return res.end("{}");
    }
    if (["/backup", "/restore", "/diagnostics"].includes(req.url)) {
      assert.equal(req.headers.origin, "http://127.0.0.1:8081");
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      assert.deepEqual(Buffer.concat(chunks), req.url === "/restore" ? snapshot : Buffer.from("{}"));
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/backup") return res.end(snapshot);
      if (req.url === "/diagnostics") return res.end(JSON.stringify(report(full)));
      return res.end(JSON.stringify("Restored"));
    }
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
    key, cert, icon, device: "setup0", login: "{{service}}", owner, hostname: () => "soliobridge.local",
    interfaces: () => ({ setup0: [{ address: setupHost, family: "IPv4", netmask: "255.0.0.0" }] }),
    bind(server, port, address) {
      assert.equal(address, setupHost);
      ports.push(port);
      server.listen(testPort(port), address);
    },
    drop() {},
  });
  assert.deepEqual(ports, [80, 443]);
  await checkIcon(443, setupHost);
  const redirect = await request(80, "/", "", "", {}, setupHost);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, "https://" + setupHost + "/");
  const ap = (route, cookie, payload, override) => request(443, route, cookie, payload, override, setupHost);
  assert.equal((await ap("/", "", "", {host:"soliobridge.local"})).status, 403);
  assert.equal((await ap("/status", "")).status, 401);
  assert.equal((await ap("/status", lanCookie)).status, 401);
  const login = await ap("/bridge-login", "", "password=" + password);
  assert.equal(login.status, 303);
  assert.equal(login.headers.location, "/#network");
  const cookie = login.headers["set-cookie"][0].split(";")[0];
  assert.deepEqual((await ap("/soliobridge.png", cookie)).bytes, icon);
  assert.equal((await request(443, "/cpu-live", "")).status, 401);
  assert.equal((await request(443, "/status", cookie)).status, 401);
  assert.deepEqual(JSON.parse((await request(443, "/status", lanCookie)).body), full);
  const assets = require("../linux/dashboard.json");
  const paths = ["/", "/inter.woff2", ...[...assets.shared, ...assets.network].map(name => "/" + name)];
  for (const route of paths) assert.equal((await ap(route, cookie)).body, "static asset");
  for (const file of assets.managed) {
    const reply = await ap("/" + file, cookie);
    assert.equal(reply.status, 200);
    assert.equal(reply.body, "");
  }
  for (const route of ["/dashboard.json", "/manager.cjs", "/dashboard.js?extra=1"])
    assert.equal((await ap(route, cookie)).status, 403);
  assert.deepEqual(JSON.parse((await ap("/status", cookie)).body), limited);
  active = false;
  assert.equal((await ap("/status", cookie)).status, 503);
  active = true;
  for (const payload of [{ action: "scan" }, { action: "connect", ssid: "lab", security: "Open", password: "" }]) {
    const reply = await ap("/radio", cookie, JSON.stringify(payload));
    assert.equal(reply.status, 200);
    assert.deepEqual(JSON.parse(reply.body), payload);
  }
  for (const route of ["/setup-status", "/status?extra=1", "/cpu-live", "/api", "/radio", "/data"])
    assert.equal((await ap(route, cookie)).status, 403);
  for (const route of ["/test", "/apply", "/restore", "/backup", "/stop", "/restart", "/reboot", "/panel",
      "/password", "/diagnostics", "/updates"])
    assert.equal((await ap(route, cookie, "{}")).status, 403);
  for (const action of ["wifi", "bluetooth", "ble-scan", "forget", "ipv4", "ipv4-confirm", "network", "cpu", "ssh", "unknown", null])
    assert.equal((await ap("/radio", cookie, JSON.stringify({ action }))).status, 403);
  assert.equal((await ap("/radio", cookie, "{")).status, 400);
  assert.equal((await ap("/radio", cookie, '{"action":"scan"}', { origin })).status, 403);
  assert.equal((await ap("/bridge-mqtt", cookie, "{}")).status, 403);
  assert.equal((await request(443, "/bridge-mqtt", "", "{}")).status, 401);
  assert.equal((await request(443, "/bridge-mqtt", lanCookie, "{}", {origin})).status, 403);
  const create = JSON.stringify({action:"create", name:"Local", scope:"bridge"});
  assert.equal((await ap("/api-tokens", cookie, create)).status, 403);
  assert.equal((await request(443, "/api-tokens", "", create)).status, 401);
  assert.equal((await request(443, "/api-tokens", lanCookie, create, {origin})).status, 403);
  const created = await request(443, "/api-tokens", lanCookie, create);
  assert.equal(created.status, 201);
  const auth = {authorization:"Bearer " + JSON.parse(created.body).token};
  const pathApi = "/api/v1/health";
  assert.equal((await ap(pathApi, cookie, "", auth)).status, 403);
  assert.equal((await request(443, "/status", "", "", auth)).status, 401);
  assert.equal((await request(443, "/api-tokens", "", create, auth)).status, 401);
  const expired = await request(443, pathApi, lanCookie);
  assert.equal(expired.status, 401);
  assert.match(expired.headers["www-authenticate"], /^Bearer /);
  assert.equal((await request(443, pathApi, "", "", {...auth, origin})).status, 403);
  const health = await request(443, pathApi, "", "", auth);
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.body).phase, "Running");
  assert.equal(health.headers["cache-control"], "no-store");
  const set = "/api/v1/restart";
  assert.equal((await request(443, set, "", "{}", {...auth, origin})).status, 403);
  assert.equal((await request(443, set, "", "x".repeat(1025), auth)).status, 413);
  assert.equal((await request(443, set, "", '{"confirm":true}', auth)).status, 409);
  assert.equal((await ap("/bridge-logout", cookie)).status, 303);
  assert.equal((await ap("/radio", cookie, '{"action":"scan"}')).status, 401);
  await testSystem(lanCookie);
  const ssh = JSON.stringify({action:"ssh", operation:"root", enabled:true, revision:"one"});
  assert.equal((await request(443, "/radio", "", ssh)).status, 401);
  assert.equal((await request(443, "/radio", lanCookie, ssh, {origin})).status, 403);
  const authorized = await request(443, "/radio", lanCookie, ssh);
  assert.equal(authorized.status, 200);
  assert.equal(sshControl.valid(JSON.parse(authorized.body)), true);
  // Rejected requests must never reach the manager, even if it would accept them.
  assert.deepEqual(forwarded, [
    ["GET", "/status"], ...paths.map(route => ["GET", route]),
    ["GET", "/setup-status"], ["GET", "/setup-status"], ["POST", "/radio"], ["POST", "/radio"],
    ["POST", "/backup"], ["POST", "/restore"], ["POST", "/diagnostics"], ["POST", "/updates"], ["POST", "/radio"],
  ]);
  console.log("Authenticated large backup round trip, tamper rejection and restricted diagnostics passed.");
  console.log("Setup AP ports, isolated sessions, limited status and Wi-Fi action allowlist passed.");
}

async function test() {
  const upstream = http.createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/data");
    assert.equal(req.headers.cookie, undefined);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ page: "form" }));
  });
  const backend = new WS.Server({ server: upstream, path: "/api" });
  backend.on("connection", (peer, req) => {
    assert.equal(req.headers.cookie, undefined);
    peer.on("message", data => peer.send(data));
  });
  upstream.listen(8080, "127.0.0.1");
  await once(upstream, "listening");
  let dropped = false;
  let name = "soliobridge.local";
  const ports = [];
  await start({
    key, cert, icon, login: "{{service}}", owner, hostname: () => name, sshControl,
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
  for (const port of [443, 8080]) await checkIcon(port, host);
  const redirect = await request(80, "//foreign.invalid/?untrusted", "");
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, "https://" + host + "/");
  assert.equal(redirect.body, "");
  assert.equal(redirect.headers["set-cookie"], undefined);
  assert.equal((await request(80, "/", "", "", {host: "foreign.invalid"})).status, 403);
  const named = await request(80, "/", "", "", {host:name + ":80"});
  assert.equal(named.headers.location, "https://" + name + "/");
  assert.equal((await request(443, "/", "", "", {host:name})).status, 200);
  assert.equal((await request(443, "/bridge-login", "", "password=" + password, {host:name})).status, 403);
  const signedIn = await request(443, "/bridge-login", "", "password=" + password,
    {host:name, origin:"https://" + name});
  assert.equal(signedIn.status, 303);
  const namedCookie = signedIn.headers["set-cookie"][0].split(";")[0];
  assert.equal((await request(443, "/status", namedCookie)).status, 401);
  const probe = await request(8080, "/data", namedCookie, "", {host:name + ":8080",
    origin:"https://" + name + ":8080"});
  assert.equal(probe.status, 200);
  assert.deepEqual(JSON.parse(probe.body), { page: "form" });
  name = "kitchen.local";
  assert.equal((await request(443, "/", namedCookie, "", {host:"soliobridge.local"})).status, 403);
  assert.equal((await request(443, "/status", namedCookie, "", {host:name})).status, 401);
  assert.equal((await request(80, "/bridge-login", "", "ignored")).status, 405);
  assert.equal((await request(443, "/", "")).body, "SolioBridge");
  assert.equal((await request(443, "/status", "")).status, 401);
  assert.equal((await request(443, "/bridge-login", "", "ignored", {origin})).status, 403);
  assert.equal((await request(443, "/bridge-login", "", "password=incorrect")).status, 401);
  assert.equal((await request(8080, "/", "")).body, "Zigbee2MQTT");
  const response = await request(8080, "/bridge-login", "", "password=" + password);
  assert.equal(response.status, 303);
  const cookie = response.headers["set-cookie"][0].split(";")[0];
  assert.deepEqual((await request(443, "/soliobridge.png", cookie)).bytes, icon);
  await testSetup(cookie);
  for (const route of ["/submit", "/submit-zip"])
    assert.equal((await request(8080, route, cookie, "{}")).status, 403);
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
