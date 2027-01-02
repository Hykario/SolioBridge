"use strict";
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { readFileSync } = require("node:fs");
const limit = 8;
const digest = token => createHash("sha256").update(token).digest();
const validName = name => typeof name === "string" && name.length <= 48 &&
  name.trim().length > 0 && !/[\p{C}]/u.test(name);

function create({ file, write }) {
  // A damaged token file disables integrations without blocking dashboard access.
  let entries = [];
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(saved) || saved.length > limit ||
        !saved.every(t => validName(t.name) && ["read", "bridge"].includes(t.scope) &&
          typeof t.id === "string" && /^[a-f0-9]{24}$/.test(t.id) &&
          typeof t.hash === "string" && /^[a-f0-9]{64}$/.test(t.hash))) throw Error();
    entries = saved;
  } catch (error) {
    if (error.code !== "ENOENT") console.error("API tokens unavailable. Create new tokens in Security.");
  }

  function authorize(header) {
    const token = /^Bearer (sb_[A-Za-z0-9_-]{43})$/i.exec(header)?.[1];
    if (!token) return;
    const hash = digest(token);
    return entries.find(t => timingSafeEqual(hash, Buffer.from(t.hash, "hex")));
  }
  function save(next) {
    write(file, JSON.stringify(next));
    entries = next;
  }
  function manage(data, send) {
    if (data?.action === "revoke") {
      const next = entries.filter(t => t.id !== data.id);
      if (next.length === entries.length) return send(404, "Token not found.");
      save(next);
      return send(200, "Token revoked.");
    }
    if (data?.action !== "create" || !validName(data.name) || !["read", "bridge"].includes(data.scope))
      return send(400, "Enter a token name.");
    if (entries.length >= limit) return send(409, "Revoke a token before adding another.");
    const name = data.name.trim();
    if (entries.some(t => t.name === name)) return send(409, "Choose a different token name.");
    const token = "sb_" + randomBytes(32).toString("base64url");
    save([...entries, { id: randomBytes(12).toString("hex"), name, scope: data.scope,
      hash: digest(token).toString("hex") }]);
    return send(201, { token });
  }
  return { authorize, manage, list: () => entries.map(({id, name, scope}) => ({id, name, scope})) };
}

module.exports = { create };
