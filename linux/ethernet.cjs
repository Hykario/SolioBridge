// One HTTPS process per assigned IPv4 address. Both upstreams stay on loopback.
"use strict";
const { setTimeout: delay } = require("node:timers/promises");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const { once } = require("node:events");
const { ownerPage, ownerRequest } = require("./enrollment.cjs");
const { localName } = require("./network.cjs");
const { protectedBackup, MAX_BODY } = require("./snapshot.cjs");
const { translatePage } = require("./language.js");
const { apiPath } = require("./gateway-http.cjs");
const dashboard = require("./dashboard.json");
const setupPaths = new Set(["/", "/inter.woff2", "/status",
  ...[...dashboard.shared, ...dashboard.network].map(name => "/" + name)]);
const managedScripts = new Set(dashboard.managed.map(name => "/" + name));

const cookie = "__Host-bridge";
const flags = "; Path=/; HttpOnly; Secure; SameSite=Strict";
const lifetime = 12 * 60 * 60;
const v4 = (ip) => ip.split(".").reduce((n, octet) => (n << 8) | Number(octet), 0);

async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > limit) throw Error("Oversized request");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function proxy(req, res, port, payload, backup) {
  const host = "127.0.0.1:" + port;
  const headers = { host };
  const api = port === 8081 && apiPath(req.url);
  if (api && req.headers.authorization) headers.authorization = req.headers.authorization;
  for (const key of ["accept", "accept-language", "content-type", "accept-encoding"]) {
    if (req.headers[key]) headers[key] = req.headers[key];
  }
  if (payload) {
    headers.origin = "http://" + host;
    headers["content-length"] = payload.length;
  }
  const up = http.request({
    host: "127.0.0.1", port, method: req.method, path: req.url, headers,
    agent: false, timeout: 30000,
  });
  const fail = () => {
    if (res.headersSent) return res.destroy();
    if (api) return res.writeHead(503, {"Content-Type": "application/json"}).end('{"error":"unavailable"}');
    res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Retry-After": "5" });
    res.end('<!doctype html><meta http-equiv="refresh" content="5">' +
      '<title>SolioBridge</title><p>Service unavailable. Retrying in five seconds.</p>');
  };
  up.on("timeout", () => up.destroy());
  up.on("error", fail);
  res.on("close", () => up.destroy());
  up.on("response", async (reply) => {
    reply.on("error", () => res.destroy());
    res.statusCode = reply.statusCode;
    if (api && reply.headers["www-authenticate"]) res.setHeader("WWW-Authenticate", reply.headers["www-authenticate"]);
    for (const key of ["content-type", "content-encoding", "content-disposition"]) {
      if (reply.headers[key]) res.setHeader(key, reply.headers[key]);
    }
    if (port === 8081 && req.url === "/backup" && reply.statusCode === 200) {
      try { res.end(JSON.stringify(backup.seal(await body(reply, MAX_BODY)))); }
      catch { res.writeHead(500).end(JSON.stringify("Backup unavailable.")); }
    } else reply.pipe(res);
  });
  up.end(payload);
}

function upgrade(req, client, head, session) {
  const headers = { host: "127.0.0.1:8080", connection: "Upgrade", upgrade: "websocket" };
  for (const key of ["sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol"]) {
    if (req.headers[key]) headers[key] = req.headers[key];
  }
  const up = http.request({host: "127.0.0.1", port: 8080, path: req.url, headers, agent: false});
  up.on("error", () => client.destroy());
  up.on("response", (reply) => { reply.destroy(); client.destroy(); });
  client.on("error", () => client.destroy());
  client.on("close", () => { session.clients.delete(client); up.destroy(); });
  session.clients.add(client);
  up.on("upgrade", (reply, socket, extra) => {
    socket.on("error", () => client.destroy());
    socket.on("close", () => client.destroy());
    client.on("close", () => socket.destroy());
    if (client.destroyed) return socket.destroy();
    client.write("HTTP/1.1 101 Switching Protocols\r\n");
    for (const [k,v] of Object.entries(reply.headers)) client.write(k + ": " + v + "\r\n");
    client.write("\r\n");
    if (extra.length) client.write(extra);
    if (head.length) socket.write(head);
    socket.pipe(client).pipe(socket);
  });
  up.end();
}

function lease(interfaces, device) {
  return (interfaces()[device] || []).find((i) => i.family === "IPv4" && i.netmask);
}

function dropPrivileges() {
  process.setgroups([]);
  process.setgid("nobody");
  process.setuid("nobody");
  if (!process.getuid() || !process.getgid() || process.getgroups().includes(0))
    throw Error("Cannot drop web service privileges");
}

async function start({ key, cert, login, icon, owner = ownerRequest, interfaces = os.networkInterfaces, device = "eth0",
    hostname = localName, sshControl,
    drop = dropPrivileges, bind = (server, port, address) => server.listen(port, address) }) {
  const tls = {key, cert, minVersion: "TLSv1.2", handshakeTimeout: 8000, requestTimeout: 30000};
  const sockets = new Map();
  const backup = protectedBackup(key);
  if (!["eth0", "wlan0", "setup0"].includes(device)) throw Error("Unknown interface");
  const setup = device === "setup0";
  if (!setup && fs.existsSync("/run/bridge-persistent")) {
    try { sshControl = require("./ssh.cjs").control(); }
    catch { console.error("SSH control unavailable."); }
  }
  const instance = crypto.randomBytes(16).toString("hex");
  const { address, netmask } = lease(interfaces, device);
  const sameSubnet = (req) => (v4(req.socket.remoteAddress) & v4(netmask)) ===
    (v4(address) & v4(netmask));
  // Match exact provisioned authorities. Never trust a wildcard .local suffix
  // or accept a request from one bridge address with the other's Origin.
  function authority(req, port) {
    const host = req.headers.host?.toLowerCase();
    const suffix = port === 8080 ? ":8080" : "";
    const matches = (name) => host === name + suffix || host === name + ":" + port;
    if (matches(address)) return address + suffix;
    const name = !setup && hostname();
    if (name && matches(name)) return name + suffix;
  }
  function redirect(req, res) {
    res.setHeader("Connection", "close");
    const target = authority(req, 80);
    if (!sameSubnet(req) || !target)
      return res.writeHead(403).end();
    if (!["GET", "HEAD"].includes(req.method))
      return res.writeHead(405, { Allow: "GET, HEAD" }).end();
    // Neither the Host header nor the request path is reflected.
    res.writeHead(308, { Location: "https://" + target + "/" }).end();
  }
  function sessionScope(req, listener) {
    const name = authority(req, listener)?.split(":")[0];
    return name === address ? instance : name;
  }
  function revoke(id) {
    for (const sock of sockets.get(id)?.clients || []) sock.destroy();
    sockets.delete(id);
  }
  const token = (req) => /(?:^|;\s*)__Host-bridge=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
  async function ask(data) {
    try { return await owner(data); }
    catch { return "offline"; }
  }
  async function sessionState(id, scope) {
    return id ? ask({ action: "session", token: id, scope }) : "denied";
  }
  function secure(listener) {
    const port = listener === 443 ? 8081 : listener;
    const valid = (req, requireOrigin = false) => {
      const target = authority(req, listener);
      return sameSubnet(req) && target && req.url.startsWith("/") && !req.url.startsWith("//") &&
        ((!requireOrigin && req.headers.origin === undefined) || req.headers.origin === "https://" + target);
    };
    const server = https.createServer(tls, async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Referrer-Policy", "same-origin");
      const deny = (status) => res.writeHead(status).end();
      const page = (wrong, content = login) => {
        res.writeHead(wrong ? 401 : 200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; img-src 'self'; form-action 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
        res.end(translatePage(content.replace("{{service}}", port === 8081 ? "SolioBridge" : "Zigbee2MQTT")
          .replace("{{message}}", wrong ? "Incorrect password. Try again." : ""), req.headers.cookie));
      };
      const api = port === 8081 && apiPath(req.url);
      if (!valid(req, req.method === "POST" && !api)) return deny(403);
      if (api) {
        const fail = (code, error) => res.writeHead(code, {"Content-Type":"application/json"}).end(JSON.stringify({error}));
        if (setup) return fail(403, "forbidden");
        if (!["GET", "POST"].includes(req.method)) return fail(405, "method_not_allowed");
        let payload;
        try {
          payload = req.method === "POST" ? await body(req, 1024) : null;
        } catch { return fail(413, "request_too_large"); }
        try { return proxy(req, res, port, payload); }
        catch { return fail(400, "invalid_request"); }
      }
      if (!["GET", "HEAD", "POST"].includes(req.method)) return deny(405);
      const post = req.method === "POST";
      if (post && req.url !== "/bridge-login" && fs.existsSync("/run/update-trial")) return deny(409);
      // Serve only the packaged logo before sign-in, even on the setup AP.
      if (req.url === "/soliobridge.png") {
        if (post) return res.writeHead(405, { Allow: "GET, HEAD" }).end();
        return res.writeHead(200, {
          "Content-Type": "image/png", "Content-Length": icon.length,
          "Cache-Control": "max-age=86400", "Cross-Origin-Resource-Policy": "same-origin",
        }).end(icon);
      }
      try {
        const scope = sessionScope(req, listener);
        if (post && /^\/bridge-language\/(en|de)$/.test(req.url)) {
          res.setHeader("Set-Cookie", "__Host-language=" + req.url.slice(-2) +
            "; Path=/; Secure; SameSite=Strict; Max-Age=31536000");
          return res.writeHead(303, { Location: "/" }).end();
        }
        const ticket = /(?:^|;\s*)__Host-owner=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
        const back = () => res.writeHead(303, { Location: "/" }).end();
        if (post && ["/bridge-begin", "/bridge-cancel"].includes(req.url)) {
          if (req.url === "/bridge-cancel") {
            await ask({ action: "cancel", token: ticket });
            res.setHeader("Set-Cookie", "__Host-owner=" + flags + "; Max-Age=0");
          } else {
            const id = crypto.randomBytes(32).toString("hex");
            if (await ask({ action: "begin", token: id }) === "pending")
              res.setHeader("Set-Cookie", "__Host-owner=" + id + flags + "; Max-Age=390");
          }
          return back();
        }
        if (post && (req.url === "/bridge-login" || req.url === "/bridge-enroll")) {
          const form = new URLSearchParams((await body(req, 4096)).toString());
          const password = form.get("password") || "";
          const enroll = req.url === "/bridge-enroll";
          const id = crypto.randomBytes(32).toString("hex");
          const request = { action: enroll ? "create" : "login", token: ticket, scope, id,
            previous: token(req), password, confirm: enroll ? form.get("confirm") : undefined };
          let result = await ask(request);
          // A simultaneous sign-in on the other interface can occupy scrypt.
          for (let i = 0; result === "busy" && !enroll && i < 6; i++) {
            await delay(500);
            result = await ask(request);
          }
          if (result === "busy" || result === "offline") return page(false, ownerPage(login, result));
          if (enroll && ["mismatch", "length"].includes(result))
            return page(false, ownerPage(login, "create", result));
          if (result !== "ok") return enroll ? back() : setTimeout(() => page(true), 500);
          revoke(token(req));
          const cookies = [cookie + "=" + id + flags + "; Max-Age=" + lifetime];
          if (enroll) cookies.push("__Host-owner=" + flags + "; Max-Age=0");
          res.setHeader("Set-Cookie", cookies);
          return res.writeHead(303, { Location: setup ? "/#network" : "/" }).end();
        }
        if (req.url === "/bridge-logout") {
          await ask({ action: "logout", token: token(req), scope });
          revoke(token(req));
          res.setHeader("Set-Cookie", cookie + "=" + flags + "; Max-Age=0");
          return res.writeHead(303, { Location: "/" }).end();
        }
        const session = await sessionState(token(req), scope);
        if (session !== "ok") {
          if (!post && req.url === "/") {
            const state = session === "offline" ? session : await ask({ action: "state", token: ticket });
            return page(false, ownerPage(login, state === "new" && ticket ? "expired" : state));
          }
          // A 401 tells the dashboard to reload and discard unsaved inputs.
          // Leave polling active during a password-service interruption.
          if (session === "offline") return res.writeHead(503, { "Retry-After": "2" }).end();
          return deny(401);
        }
        // The installer only reads the Zigbee2MQTT probe. The frontend uses WebSockets.
        if (post && port === 8080) return deny(403);
        if (setup && post && req.url !== "/radio") return deny(403);
        if (setup && !post) {
          if (managedScripts.has(req.url))
            return res.writeHead(200, {"Content-Type": "text/javascript"}).end();
          if (!setupPaths.has(req.url)) return deny(403);
          if (req.url === "/status") req.url = "/setup-status";
        }
        if (post && req.url === "/password") {
          if (req.headers["content-type"] !== "application/json") return deny(400);
          const { current, password, confirm } = JSON.parse(await body(req, 4096));
          const result = await ask({ action: "change", token: token(req), scope, current, password, confirm });
          if (result === "ok") {
            for (const id of sockets.keys()) revoke(id);
            res.setHeader("Set-Cookie", cookie + "=" + flags + "; Max-Age=0");
          }
          const error = { length: "Enter 15–128 characters without control characters.",
            mismatch: "The passwords don’t match. Try again.", busy: "Please wait and try again.",
            offline: "Password service unavailable.", denied: "Check your current password and choose a different new password." };
          return res.writeHead(result === "ok" ? 200 : 400, {"Content-Type": "application/json"})
            .end(JSON.stringify(error[result] || "Password changed. Sign in again."));
        }
        if (post && !["/test","/apply","/restore","/backup","/diagnostics","/updates","/stop","/restart","/reboot","/panel","/radio","/api-tokens","/bridge-mqtt"].includes(req.url))
          return deny(403);
        let payload = post ? await body(req,
          req.url === "/updates" ? require("./app-update.cjs").MAX_BODY :
          req.url === "/restore" ? 2 * MAX_BODY : 8192) : null;
        if (post && req.url === "/restore") {
          try { payload = backup.open(JSON.parse(payload)); }
          catch { return res.writeHead(400, {"Content-Type": "application/json"})
            .end(JSON.stringify("Use an intact backup from this bridge.")); }
        }
        if (post && req.url === "/radio") {
          const data = JSON.parse(payload);
          if (setup && !["scan", "connect"].includes(data.action)) return deny(403);
          if (data.action === "ssh") {
            if (!sshControl) return deny(503);
            payload = Buffer.from(JSON.stringify(sshControl.approve(data)));
          }
        }
        if (port === 8081 && req.url === "/status") res.setHeader("X-Bridge-Interface", device);
        proxy(req, res, port, payload, backup);
      } catch { deny(400); }
    });
    server.on("upgrade", async (req, client, head) => {
      client.on("error", () => client.destroy());
      const id = token(req), scope = sessionScope(req, listener);
      if (fs.existsSync("/run/update-trial") || !valid(req, true) || port !== 8080 ||
          req.headers.upgrade?.toLowerCase() !== "websocket" || !/^\/api(?:\?|$)/.test(req.url) ||
          await sessionState(id, scope) !== "ok")
        return client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      if (client.destroyed) return;
      const session = sockets.get(id) || { scope, clients: new Set() };
      sockets.set(id, session);
      upgrade(req, client, head, session);
    });
    return server;
  }
  // Disable the HTTP and TLS connection handlers until all sockets are
  // listening and we have irreversibly dropped root and supplementary groups.
  const servers = (setup ? [80, 443] : [80, 443, 8080]).map((port) => {
    const server = port === 80 ? http.createServer({requestTimeout: 10000}, redirect) : secure(port);
    const handlers = server.rawListeners("connection");
    const reject = (socket) => socket.destroy();
    server.removeAllListeners("connection");
    server.on("connection", reject);
    server.maxConnections = 32;
    const ready = once(server, "listening");
    bind(server, port, address);
    return { server, ready, enable() {
      server.off("connection", reject);
      for (const handle of handlers) server.on("connection", handle);
    }};
  });
  await Promise.all(servers.map(({ready}) => ready));
  drop();
  for (const entry of servers) entry.enable();
  setInterval(() => {
    const current = lease(interfaces, device);
    // Init restarts this process on a new lease.
    if (current?.address !== address || current.netmask !== netmask) process.exit(0);
    if (!setup && fs.existsSync("/run/update-trial"))
      fs.writeFileSync("/run/bridge-control/https-ready", "1");
    for (const [id, session] of sockets) {
      if (!session.clients.size) sockets.delete(id);
      else sessionState(id, session.scope).then(state => { if (state !== "ok") revoke(id); });
    }
  }, 2000).unref();
}

module.exports = {start};
if (require.main === module) {
  const read = path => fs.readFileSync(path, "utf8").trim();
  start({
    device: process.argv[2] || "eth0",
    key: read("/etc/bridge-web/key.pem"), cert: read("/etc/bridge-web/cert.pem"),
    login: read("/opt/login.html"), icon: fs.readFileSync("/opt/soliobridge.png"),
  }).catch(() => process.exit(1));
}
