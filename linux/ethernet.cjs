// One HTTPS process per assigned IPv4 address. Both upstreams stay on loopback.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const { once } = require("node:events");
const { ownerPage, ownerRequest } = require("./enrollment.cjs");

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

function proxy(req, res, port, payload) {
  const host = "127.0.0.1:" + port;
  const headers = { host };
  for (const key of ["accept", "accept-language", "content-type", "accept-encoding"]) {
    if (req.headers[key]) headers[key] = req.headers[key];
  }
  if (payload) {
    headers.origin = "http://" + host;
    headers["content-length"] = payload.length;
  }
  const submitting = port === 8080 && req.url === "/submit" && payload;
  if (submitting) headers["accept-encoding"] = "identity";
  const up = http.request({
    host: "127.0.0.1", port, method: req.method, path: req.url, headers,
    agent: false, timeout: 30000,
  });
  const fail = () => {
    if (res.headersSent) return res.destroy();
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
    for (const key of ["content-type", "content-encoding", "content-disposition"]) {
      if (reply.headers[key]) res.setHeader(key, reply.headers[key]);
    }
    if (submitting && reply.statusCode === 200) {
      // Windfront follows this URL after setup. Never send a browser to localhost.
      try {
        const result = JSON.parse(await body(reply, 65536));
        if (result.frontendUrl) result.frontendUrl = "/";
        res.end(JSON.stringify(result));
      } catch { fail(); }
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

async function start({ key, cert, login, owner = ownerRequest, interfaces = os.networkInterfaces, device = "eth0",
    drop = dropPrivileges, bind = (server, port, address) => server.listen(port, address) }) {
  const tls = {key, cert, minVersion: "TLSv1.2", handshakeTimeout: 8000, requestTimeout: 30000};
  const sessions = new Map();
  if (!["eth0", "wlan0", "setup0"].includes(device)) throw Error("Unknown interface");
  const setup = device === "setup0";
  const { address, netmask } = lease(interfaces, device);
  const sameSubnet = (req) => (v4(req.socket.remoteAddress) & v4(netmask)) ===
    (v4(address) & v4(netmask));
  function redirect(req, res) {
    res.setHeader("Connection", "close");
    if (!sameSubnet(req) || ![address, address + ":80"].includes(req.headers.host))
      return res.writeHead(403).end();
    if (!["GET", "HEAD"].includes(req.method))
      return res.writeHead(405, { Allow: "GET, HEAD" }).end();
    // Neither the Host header nor the request path is reflected.
    res.writeHead(308, { Location: "https://" + address + "/" }).end();
  }
  function revoke(id) {
    for (const sock of sessions.get(id)?.clients || []) sock.destroy();
    sessions.delete(id);
  }
  const token = (req) => /(?:^|;\s*)__Host-bridge=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
  function authenticate(req) {
    const id = token(req), session = sessions.get(id);
    if (!session) return;
    if (session.until <= Date.now()) return revoke(id);
    return session;
  }
  function secure(listener) {
    const port = listener === 443 ? 8081 : listener;
    const authority = listener === 443 ? address : address + ":" + listener;
    const origin = "https://" + authority;
    const valid = (req) => sameSubnet(req) &&
      (req.headers.host === authority || (listener === 443 && req.headers.host === address + ":443")) &&
      req.url.startsWith("/") && !req.url.startsWith("//") &&
      (!req.headers.origin || req.headers.origin === origin);
    const server = https.createServer(tls, async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Referrer-Policy", "same-origin");
      const deny = (status) => res.writeHead(status).end();
      const page = (wrong, content = login) => {
        res.writeHead(wrong ? 401 : 200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; form-action 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
        res.end(content.replace("{{service}}", port === 8081 ? "SolioBridge" : "Zigbee2MQTT")
          .replace("{{message}}", wrong ? "Incorrect password. Try again." : ""));
      };
      if (!valid(req)) return deny(403);
      if (!["GET", "HEAD", "POST"].includes(req.method)) return deny(405);
      const post = req.method === "POST";
      if (post && req.headers.origin !== origin) return deny(403);
      try {
        const ticket = /(?:^|;\s*)__Host-owner=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
        const back = () => res.writeHead(303, { Location: "/" }).end();
        const ask = async (data) => {
          try { return await owner(data); }
          catch { return "offline"; }
        };
        if (!post && req.url === "/" && !authenticate(req)) {
          const state = await ask({ action: "state", token: ticket });
          return page(false, ownerPage(login, state === "new" && ticket ? "expired" : state));
        }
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
          const result = await ask({ action: enroll ? "create" : "login", token: ticket,
            password, confirm: enroll ? form.get("confirm") : undefined });
          if (result === "busy" || result === "offline") return page(false, ownerPage(login, result));
          if (enroll && ["mismatch", "length"].includes(result))
            return page(false, ownerPage(login, "create", result));
          if (result !== "ok") return enroll ? back() : setTimeout(() => page(true), 500);
          revoke(token(req));
          if (sessions.size >= 16) revoke(sessions.keys().next().value);
          const id = crypto.randomBytes(32).toString("hex");
          sessions.set(id, { until: Date.now() + lifetime * 1000, clients: new Set() });
          const cookies = [cookie + "=" + id + flags + "; Max-Age=" + lifetime];
          if (enroll) cookies.push("__Host-owner=" + flags + "; Max-Age=0");
          res.setHeader("Set-Cookie", cookies);
          return res.writeHead(303, { Location: setup ? "/#network" : "/" }).end();
        }
        if (req.url === "/bridge-logout") {
          revoke(token(req));
          res.setHeader("Set-Cookie", cookie + "=" + flags + "; Max-Age=0");
          return res.writeHead(303, { Location: "/" }).end();
        }
        if (!authenticate(req)) return !post && req.url === "/" ? page(false) : deny(401);
        if (setup && post && req.url !== "/radio") return deny(403);
        if (setup && !post) {
          if (!["/", "/inter.woff2", "/status"].includes(req.url)) return deny(403);
          if (req.url === "/status") req.url = "/setup-status";
        }
        if (post && port === 8081 && !["/test","/apply","/restore","/backup","/stop","/restart","/reboot","/panel","/radio"].includes(req.url))
          return deny(403);
        if (post && port === 8080 && !["/submit","/submit-zip"].includes(req.url)) return deny(403);
        const payload = post ? await body(req, port === 8081 ? 8192 : 4 * 1024 * 1024) : null;
        if (setup && post && !["scan", "connect"].includes(JSON.parse(payload).action)) return deny(403);
        proxy(req, res, port, payload);
      } catch { deny(400); }
    });
    server.on("upgrade", (req, client, head) => {
      const session = authenticate(req);
      if (!valid(req) || !session || port !== 8080 || req.headers.origin !== origin ||
          req.headers.upgrade?.toLowerCase() !== "websocket" || !/^\/api(?:\?|$)/.test(req.url))
        return client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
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
    // Init restarts this process with a clean session map on a new lease.
    if (current?.address !== address || current.netmask !== netmask) process.exit(0);
    for (const [id, session] of sessions) if (session.until <= Date.now()) revoke(id);
  }, 2000).unref();
}

module.exports = {start};
if (require.main === module) {
  const read = path => fs.readFileSync(path, "utf8").trim();
  start({
    device: process.argv[2] || "eth0",
    key: read("/etc/bridge-web/key.pem"), cert: read("/etc/bridge-web/cert.pem"),
    login: read("/opt/login.html"),
  }).catch(() => process.exit(1));
}
