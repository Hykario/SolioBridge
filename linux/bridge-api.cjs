"use strict";
const tokens = require("./api-tokens.cjs");
const { maintenance, health, system, updates, panel, panelAction } = require("./bridge-state.cjs");

async function body(req) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"])) return;
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1024) return;
  }
  try { return JSON.parse(text); } catch { return; }
}

const reads = { "/health": health, "/system": system, "/updates": updates, "/panel": panel };
const writes = ["/panel", ...maintenance.map(item => item.path)];

function create({ file, write, status, run }) {
  const store = tokens.create({ file, write });
  async function handle(req, res, send) {
    const fail = (code, error) => send(code, {error});
    const authorize = () => store.authorize(req.headers.authorization);
    const token = authorize();
    if (!token) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="SolioBridge"');
      return fail(401, "unauthorized");
    }
    const path = req.url.slice("/api/v1".length);
    const control = token.scope === "bridge";
    if (req.method === "GET") {
      if (!path) return send(200, {version: 1, get: Object.keys(reads), post: control ? writes : []});
      if (Object.hasOwn(reads, path)) return send(200, reads[path](status()));
    }
    if (path && !Object.hasOwn(reads, path) && !writes.includes(path)) return fail(404, "not_found");
    if (req.method !== "POST" || !writes.includes(path)) return fail(405, "method_not_allowed");
    if (!control) return fail(403, "read_only");
    const fields = await body(req);
    if (authorize() !== token) return fail(401, "unauthorized");
    if (res.destroyed) return;
    const command = maintenance.find(item => item.path === path);
    if (command) {
      if (fields?.confirm !== true || Object.keys(fields).length !== 1) return fail(400, "confirmation_required");
      return run(command.route, {}, code => {
        if (code === 202) return send(202, {checking:true});
        return code === 200 ? send(202, {restarting:true}) : fail(code, "busy");
      });
    }
    const action = panelAction(fields, panel(status()));
    if (!action) return fail(400, "invalid_setting");
    return run("/panel", action, code => code === 200 ? send(200, panel(status())) : fail(code, "busy"));
  }
  return { handle, list: store.list, manage: store.manage };
}

module.exports = { create };
