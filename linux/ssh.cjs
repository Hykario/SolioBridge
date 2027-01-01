// Owned by the root network supervisor. Only public metadata leaves this module.
"use strict";
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const { execFileSync, spawn } = require("node:child_process");
const { createHash, createHmac, ECDH, randomBytes, timingSafeEqual } = require("node:crypto");

// The manager and other local services share the radio socket. Bind every
// credential change to the authenticated HTTPS request and its SSH revision.
function control(secret = fs.readFileSync("/run/private/ssh-control")) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32) throw Error("SSH control unavailable");
  const mac = data => createHmac("sha256", secret).update(JSON.stringify(data)).digest();
  return {
    approve({ approval: _previous, ...data }) {
      return { ...data, approval: mac(data).toString("hex") };
    },
    valid({approval, ...data}) {
      return typeof approval === "string" && /^[a-f0-9]{64}$/.test(approval) &&
        timingSafeEqual(mac(data), Buffer.from(approval, "hex"));
    },
  };
}

function publicKey(line) {
  // Accept one OpenSSH public key without options. Discard the comment.
  if (typeof line !== "string" || line.length > 512 || /[\r\n\0]/.test(line.trim())) return;
  const match = /^(ssh-ed25519|ecdsa-sha2-nistp384)[ \t]+([A-Za-z0-9+/]+={0,2})(?:[ \t]+.*)?$/.exec(line.trim());
  if (!match) return;
  const [, type, encoded] = match;
  const raw = Buffer.from(encoded, "base64");
  if (raw.toString("base64") !== encoded) return;
  // SSH strings have a four-byte length. Check the inner type and consume the entire blob.
  let offset = 0;
  function field() {
    const length = raw.readUInt32BE(offset);
    offset += 4;
    const bytes = raw.subarray(offset, offset + length);
    offset += length;
    return bytes;
  }
  try {
    if (!field().equals(Buffer.from(type))) return;
    if (type === "ssh-ed25519") {
      if (field().length !== 32) return;
    } else {
      if (!field().equals(Buffer.from("nistp384"))) return;
      const point = field();
      if (point.length !== 97 || point[0] !== 4) return;
      ECDH.convertKey(point, "secp384r1"); // OpenSSL rejects points outside the curve.
    }
    if (offset !== raw.length) return;
  } catch { return; }
  return {key:type + " " + encoded,
    fingerprint:"SHA256:" + createHash("sha256").update(raw).digest("base64").replace(/=+$/, "")};
}
function entry({name, key}) {
  const value = publicKey(key);
  if (!value || typeof name !== "string" || !name.trim() || name.length > 48 || /[\x00-\x1f\x7f]/.test(name))
    throw Error("Invalid SSH key");
  return {name:name.trim(), ...value};
}
const validHash = hash => typeof hash === "string" && /^\$6\$[./A-Za-z0-9]{1,16}\$[./A-Za-z0-9]{86}$/.test(hash);
function hashPassword(password) {
  const hash = execFileSync("/usr/bin/mkpasswd", ["-m","sha512","-P","0"],
    {input:password + "\n", encoding:"utf8", timeout:3000}).trim();
  if (!validHash(hash)) throw Error("Invalid password hash");
  return hash;
}
function readConfig(file) {
  if (!fs.existsSync(file)) return {enabled:false, root:false, hash:null, keys:[]};
  const {enabled, root = false, hash, keys} = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof enabled !== "boolean" || typeof root !== "boolean" || (hash !== null && !validHash(hash)) ||
      !Array.isArray(keys) || keys.length > 12 || (enabled && !hash && !keys.length))
    throw Error("Invalid SSH settings");
  return {enabled, root, hash, keys:keys.map(entry)};
}
function settings({file, replace, passwordHash = hashPassword, apply}) {
  let config = readConfig(file), revision = randomBytes(12).toString("hex");
  function status() {
    return {enabled:config.enabled, root:config.root, revision, password:!!config.hash,
      keys:config.keys.map(({name,fingerprint}) => ({name,fingerprint}))};
  }
  function change(data) {
    if (data.revision !== revision) return [409,"SSH settings changed. Try again."];
    const next = {...config};
    let message;
    switch (data.operation) {
      case "enable":
        if (!config.hash && !config.keys.length) return [400,"Set a password or add a public key first."];
        next.enabled = true;
        message = "SSH enabled.";
        break;
      case "disable":
        next.enabled = false;
        message = "SSH disabled.";
        break;
      case "root":
        if (typeof data.enabled !== "boolean") return [400,"Invalid SSH action."];
        next.root = data.enabled;
        message = next.root ? "Root login enabled." : "Root login disabled.";
        break;
      case "password":
        if (typeof data.password !== "string" || data.password.length < 15 || data.password.length > 128 ||
            /[\x00-\x1f\x7f\ufffd]/.test(data.password))
          return [400,"Enter 15–128 characters without control characters."];
        next.hash = passwordHash(data.password);
        message = "SSH sign-in password saved.";
        break;
      case "clear":
        next.hash = null;
        message = "SSH sign-in password removed.";
        break;
      case "add": {
        let added;
        try { added = entry(data); } catch { return [400,"Enter a name and one Ed25519 or ECDSA P-384 public key."]; }
        if (config.keys.length >= 12) return [400,"Remove a key before adding another."];
        if (config.keys.some(k => k.key === added.key)) return [400,"This public key is already listed."];
        next.keys = [...config.keys, added];
        message = "SSH public key added.";
        break;
      }
      case "remove":
        next.keys = config.keys.filter(k => k.fingerprint !== data.fingerprint);
        if (next.keys.length === config.keys.length) return [404,"SSH key not found."];
        message = "SSH public key removed.";
        break;
      default: return [400,"Invalid SSH action."];
    }
    if (config.enabled && !next.hash && !next.keys.length) {
      next.enabled = false;
      message = "Last sign-in method removed. SSH disabled.";
    }
    if ((data.operation === "remove" || data.operation === "clear") && !next.hash && !next.keys.length)
      next.root = false;
    // Stage under root control before committing. Revert to the previous
    // policy if persistence fails. Never acknowledge a partial update.
    try {
      apply(next);
      replace(file, JSON.stringify(next));
    } catch {
      apply(config);
      throw Error("Cannot save SSH settings");
    }
    config = next;
    revision = randomBytes(12).toString("hex");
    return [200,message];
  }
  apply(config);
  return {status,change};
}

function allowed(peer, address, mask) {
  if (![peer,address,mask].every(net.isIPv4) || mask === "0.0.0.0" ||
      peer.startsWith("192.168.4.") || address.startsWith("192.168.4.")) return false;
  const octets = peer.split("."), local = address.split(".");
  return mask.split(".").every((m,i) => (octets[i] & m) === (local[i] & m));
}

function service({directory, replace, read}) {
  const run = "/run/ssh", host = directory + "/ssh.host";
  const listeners = new Map(), sessions = new Map();
  let active = false, fingerprint, usePassword, allowRoot, retry = 0, remaining = 6;
  function account() {
    if (!fs.existsSync(host)) {
      fs.rmSync(host + ".tmp", {force:true});
      execFileSync("/usr/bin/dropbearkey", ["-t","ed25519","-f",host + ".tmp"],
        {stdio:"ignore", timeout:3000});
      fs.renameSync(host + ".tmp", host);
    }
    const meta = fs.lstatSync(host);
    if (!meta.isFile() || meta.uid !== 0 || meta.nlink !== 1 || (meta.mode & 0o077)) throw Error();
    const line = execFileSync("/usr/bin/dropbearkey", ["-y","-f",host],
      {encoding:"utf8", timeout:3000}).split("\n").find(s => s.startsWith("ssh-ed25519 "));
    const identity = publicKey(line).fingerprint;
    // Keep the home, .ssh and authorized_keys root-owned so shell users cannot
    // add their own login methods. Dropbear reads authorized_keys as solio.
    for (const dir of [run, run + "/home", run + "/home/.ssh"]) {
      fs.mkdirSync(dir, {recursive:true});
      fs.chmodSync(dir, 0o755);
    }
    for (const [file, value] of [["passwd","solio:x:2200:2200:SolioBridge:/run/ssh/home:/bin/sh"],
                                 ["group","solio:x:2200:solio,root"]]) {
      const base = read("/etc/" + file);
      if (!base || /^(solio:|[^:]+:[^:]*:2200:)/m.test(base)) throw Error();
      replace(run + "/" + file, base + "\n" + value + "\n");
      fs.chmodSync(run + "/" + file, 0o644);
    }
    execFileSync("/usr/bin/unshare", ["-nm","/bin/true"], {timeout:3000});
    fingerprint = identity;
  }
  function stop(address) {
    const listener = listeners.get(address);
    listeners.delete(address);
    listener?.close();
    for (const [child, local] of sessions) if (local === address) child.kill("SIGKILL");
  }
  function apply(config) {
    // Stop first. A failed write must never expose mixed old and new credentials.
    active = false;
    for (const address of listeners.keys()) stop(address);
    if (config.enabled) {
      if (!fingerprint) account();
      const users = config.root ? ["solio", "root"] : ["solio"];
      replace(run + "/shadow", users.map(user => user + ":" + (config.hash || "*") + ":0:0:99999:7:::\n").join(""));
      replace(run + "/home/.ssh/authorized_keys", config.keys.map(k => k.key + "\n").join(""));
      fs.chmodSync(run + "/home/.ssh/authorized_keys", 0o644);
    }
    allowRoot = config.root;
    active = config.enabled;
    usePassword = !!config.hash;
  }
  const store = settings({file:directory + "/ssh.json",replace,apply});
  function accept(socket, link) {
    socket.on("error", () => socket.destroy());
    try {
      if (!active || sessions.size >= 4 || !allowed(socket.remoteAddress,link.address,link.netmask)) return;
      const now = performance.now();
      if (now >= retry) { retry = now + 60000; remaining = 6; }
      if (!remaining) return;
      remaining--;
      const args = ["-nm","/opt/ssh-session.sh"];
      if (!allowRoot) args.push("-w");
      if (!usePassword) args.push("-s");
      const child = spawn("/usr/bin/unshare", args, {stdio:[socket, socket, "ignore"]});
      sessions.set(child, link.address);
      child.on("error", () => sessions.delete(child));
      child.once("exit", () => sessions.delete(child));
    } finally { socket.destroy(); }
  }
  function reconcile() {
    if (!active) return;
    const interfaces = os.networkInterfaces(), current = new Map();
    for (const dev of ["eth0","wlan0"]) {
      const lease = read("/run/lease-" + dev);
      const link = interfaces[dev]?.find(l => l.family === "IPv4" && l.address === lease);
      if (link && allowed(lease,lease,link.netmask)) current.set(lease,link);
    }
    for (const [addr,server] of listeners) {
      if (current.get(addr)?.netmask !== server.mask) stop(addr);
    }
    for (const [addr,link] of current) {
      if (listeners.has(addr)) continue;
      const server = net.createServer({pauseOnConnect:true}, socket => accept(socket,link));
      server.mask = link.netmask;
      server.on("error", () => { if (listeners.get(addr) === server) stop(addr); });
      listeners.set(addr,server);
      server.listen(22,addr, () => {
        if (listeners.get(addr) !== server) server.close();
      });
    }
  }
  return {
    change(data) { const result = store.change(data); reconcile(); return result; },
    status() {
      reconcile();
      return {...store.status(), fingerprint,
        listening:[...listeners.values()].some(s => s.listening)};
    },
  };
}
module.exports = {allowed, publicKey, settings, service, control};
