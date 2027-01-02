"use strict";
const { snapshot } = require("./api-zigbee.cjs");
const tokens = require("./api-tokens.cjs");

function health(s) {
  return { phase: s.phase, uptimeSeconds: s.uptime, restarts: s.restarts,
    localBroker: s.broker, updateTrial: s.updateTrial, updateFailed: s.updateFailed };
}

function system(s) {
  return {
    versions: { bridge: s.release, zigbee2mqtt: s.version, herdsman: s.herdsman },
    cpuPercent: s.cpu, temperatureC: s.temp,
    memoryMiB: { total: s.total, available: s.available },
    storageMiB: { total: s.storage, free: s.free },
    network: { ethernet: !!s.radio?.lan, wifi: !!s.radio?.wifi?.connected,
      clockSynced: !!s.radio?.network?.synced },
  };
}

function updates(s) {
  function schedule(entry) {
    return entry ? { enabled: entry.enabled, time: entry.time, running: entry.running } : null;
  }
  return { trial: s.updateTrial, failed: s.updateFailed, timeZone: s.radio?.network?.zone,
    system: schedule(s.updateSchedule?.system), zigbee2mqtt: schedule(s.updateSchedule?.z2m) };
}

async function body(req) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"])) return;
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1024) return;
  }
  try { return JSON.parse(text); } catch { return; }
}

const endpoints = ["/health", "/system", "/updates", "/zigbee", "/devices"];
function create({ file, write, status, ready, connect = () => snapshot(require("ws")) }) {
  const store = tokens.create({ file, write });
  let active = 0;
  async function handle(req, res, send) {
    const fail = (code, error) => send(code, {error});
    const authorize = () => store.authorize(req.headers.authorization);
    const token = authorize();
    if (!token) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="SolioBridge"');
      return fail(401, "unauthorized");
    }
    const path = req.url.slice("/api/v1".length);
    const match = /^\/devices\/(0x[0-9a-f]{16})(\/set)?$/.exec(path);
    const control = !!match?.[2];
    if (path && !match && !endpoints.includes(path)) return fail(404, "not_found");
    if (req.method !== (control ? "POST" : "GET")) return fail(405, "method_not_allowed");
    if (control && !token.control) return fail(403, "read_only");
    if (!path) return send(200, { version: 1, get: [...endpoints, "/devices/{id}"],
      post: token.control ? ["/devices/{id}/set"] : [] });
    if (path === "/health") return send(200, health(status()));
    if (path === "/system") return send(200, system(status()));
    if (path === "/updates") return send(200, updates(status()));
    const fields = control && await body(req);
    if (control && !fields) return fail(400, "invalid_command");
    if (!ready()) return fail(503, "zigbee_unavailable");
    if (active >= 2) return fail(429, "busy");
    let mesh;
    active++;
    try {
      mesh = await connect();
      // The token may have been revoked or an update started while the snapshot loaded.
      if (authorize() !== token) return fail(401, "unauthorized");
      if (!ready() || res.destroyed) return fail(503, "zigbee_unavailable");
      if (path === "/zigbee") return send(200, mesh.summary);
      if (path === "/devices") return send(200, [...mesh.list.values()].map(item => item.device));
      const id = match[1], item = mesh.list.get(id);
      if (!item) return fail(404, "device_not_found");
      if (!control) return send(200, item.device);
      if (!await mesh.set(id, fields)) return fail(400, "invalid_command");
      return send(202, {id, accepted: true});
    } catch {
      return fail(503, "zigbee_unavailable");
    } finally {
      mesh?.close();
      active--;
    }
  }
  return { handle, list: store.list, manage: store.manage };
}

module.exports = { create };
