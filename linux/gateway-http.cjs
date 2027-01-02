"use strict";

const dashboard = require("./dashboard.json");
const shared = new Set(dashboard.shared);
const scripts = new Set([...dashboard.network, ...dashboard.managed]);

// The lab serves the same HTML without loading any board-only code.
function dashboardAssets(wired, read) {
  const page = read("index.html");
  const icon = !wired && read("soliobridge.png");
  return function serve(req, res) {
    if (icon && req.url === "/soliobridge.png") {
      if (!["GET", "HEAD"].includes(req.method)) {
        res.writeHead(405, { Allow: "GET, HEAD" }).end();
      } else {
        res
          .writeHead(200, {
            "Content-Type": "image/png",
            "Content-Length": icon.length,
            "Cache-Control": "max-age=86400",
            "Cross-Origin-Resource-Policy": "same-origin",
          })
          .end(icon);
      }
      return true;
    }
    if (req.method !== "GET") return false;
    const name = req.url.slice(1);
    if (req.url === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
      });
      res.end(page);
    } else if (req.url === "/inter.woff2") {
      const font = read(name);
      res.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "max-age=86400" });
      res.end(font);
    } else if (req.url.startsWith("/") && (shared.has(name) || scripts.has(name))) {
      const type = name.endsWith(".css") ? "text/css" : "text/javascript";
      const bytes = wired || shared.has(name) ? read(name) : "";
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-store" });
      res.end(bytes);
    } else {
      return false;
    }
    return true;
  };
}

const apiPath = path => path === "/api/v1" || path.startsWith("/api/v1/");

function createHandler({ host, wired, read, status, cpuLive, radio, owner, api, limits, blocked, handle }) {
  const serve = dashboardAssets(wired, read);
  return async function request(req, res) {
    function send(code, message) {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(message));
    }
    if (req.headers.host !== host) return send(403, "Use loopback");
    if (apiPath(req.url)) {
      if (!api) return send(404, { error: "not_found" });
      try { return await api.handle(req, res, send); }
      catch { return send(503, { error: "unavailable" }); }
    }
    try {
      if (serve(req, res)) return;
      if (req.method === "GET") {
        if (req.url === "/status") return send(200, status());
        if (req.url === "/cpu-live" && cpuLive) return send(200, cpuLive());
        if (req.url === "/setup-status" && radio) {
          const info = radio.status();
          if (!info?.wifi?.setup || info.lan) return send(503, "Setup unavailable.");
          return send(200, { radio: { wifi: info.wifi, lan: false } });
        }
      }
    } catch {
      return send(503, "Dashboard unavailable.");
    }
    if (
      req.method !== "POST" ||
      req.headers.origin !== "http://" + host ||
      req.headers["content-type"] !== "application/json"
    )
      return send(403, "Invalid request");

    const auth = req.url === "/_owner" && !!owner;
    const conflict = () => send(409, "Another operation is in progress");
    if (blocked(auth)) return conflict();
    const limit = limits.get(req.url) ?? 8192;
    try {
      let body = "",
        size = 0;
      req.setEncoding("utf8");
      for await (const part of req) {
        size += Buffer.byteLength(part);
        if (size > limit) return send(413, "Request too large");
        body += part;
      }
      // Another request or a scheduled update can start while the body arrives.
      if (blocked(auth)) return conflict();
      const data = JSON.parse(body);
      if (auth) return send(200, await owner.handle(data));
      await handle(req.url, data, send);
    } catch (error) {
      const message = error?.message;
      send(400, /^(Use|Invalid) /.test(message) ? message : "Check the settings and disk space.");
    }
  };
}

module.exports = { createHandler, apiPath };
