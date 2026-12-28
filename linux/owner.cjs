// One enrollment state machine for all HTTPS listeners. The only approval
// source is the manager's physical button callback. Never persist a ticket.
"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const scrypt = promisify(crypto.scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };

function create({ file, write, now = () => performance.now() }) {
  let credential = null;
  if (fs.existsSync(file)) {
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    if (stored?.version !== 1 || !/^[a-f0-9]{32}$/.test(stored.salt) ||
        !/^[a-f0-9]{64}$/.test(stored.hash)) throw Error("Invalid bridge credential");
    credential = stored;
  }
  let pending = null, busy = false, retry = 0;
  function expire() {
    if (pending && now() >= pending.until) pending = null;
  }
  function enrollment() {
    expire();
    if (credential) return "";
    return pending ? pending.approved ? "" : "pending" : "new";
  }
  function claim(pressedAt = now()) {
    if (enrollment() !== "pending" || pressedAt < pending.start) return false;
    pending.approved = true;
    pending.until = now() + 300000;
    return true;
  }
  async function handle({ action, token, password, confirm }) {
    expire();
    const valid = typeof token === "string" && /^[0-9a-f]{64}$/.test(token);
    if (action === "state") {
      if (credential) return "login";
      if (!pending) return "new";
      if (token !== pending.token) return "occupied";
      return pending.approved ? "create" : "pending";
    }
    if (busy) return "busy";
    if (action === "begin" && !credential && valid && !pending) {
      const start = now();
      pending = { token, approved: false, start, until: start + 60000 };
      return "pending";
    }
    if (action === "cancel" && valid && pending?.token === token) {
      pending = null;
      return "new";
    }
    const login = action === "login" && credential;
    const setup = action === "create" && !credential && pending?.approved && valid &&
      token === pending.token;
    if (!(login || setup)) return "denied";
    if (typeof password !== "string" || password.length > 128 ||
        [...password].length < 15 || /[\x00-\x1f\x7f]/.test(password))
      return setup ? "length" : "denied";
    if (setup && password !== confirm) return "mismatch";
    if (login && now() < retry) return "busy";
    busy = true;
    try {
      const salt = login ? credential.salt : crypto.randomBytes(16).toString("hex");
      const key = await scrypt(password, Buffer.from(salt, "hex"), 32, options);
      if (login) {
        if (crypto.timingSafeEqual(key, Buffer.from(credential.hash, "hex"))) return "ok";
        retry = now() + 1000;
        return "denied";
      }
      expire();
      if (!pending?.approved || token !== pending.token) return "denied";
      const record = { version: 1, salt, hash: key.toString("hex") };
      write(file, JSON.stringify(record));
      credential = record;
      pending = null;
      return "ok";
    } finally { busy = false; }
  }
  return { enrollment, claim, handle };
}
module.exports = { create };
