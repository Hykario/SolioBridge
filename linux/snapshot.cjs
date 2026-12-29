"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const MAX_BODY = 4 * 1024 * 1024;
const format = "soliobridge-2";
const names = ["configuration.yaml", "coordinator_backup.json", "database.db", "state.json"];
function check(ok) {
  if (!ok) throw Error("Invalid Zigbee backup or coordinator identity.");
}

// Only the TLS listener can open the download. Use a domain-separated key
// tied to the personalized installation, independent of the admin password.
function protectedBackup(pem) {
  const der = crypto.createPrivateKey(pem).export({ type: "pkcs8", format: "der" });
  const key = crypto.hkdfSync("sha256", der, Buffer.alloc(0), "SolioBridge dashboard backup v2", 32);
  der.fill(0);
  return {
    seal(bytes) {
      check(bytes.length <= MAX_BODY);
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
      return { format, encrypted: data.toString("base64") };
    },
    open(envelope) {
      check(envelope?.format === format && typeof envelope.encrypted === "string");
      const data = Buffer.from(envelope.encrypted, "base64");
      check(data.length > 28 && data.length <= MAX_BODY + 28 && data.toString("base64") === envelope.encrypted);
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(-16));
      return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
    },
  };
}

function validateNetwork(files, expected, yaml) {
  check(files && Object.keys(files).every(k => names.includes(k) && typeof files[k] === "string"));
  check(names.slice(0, 3).every(k => files[k]));
  const config = yaml.load(files["configuration.yaml"]);
  const b = JSON.parse(files["coordinator_backup.json"]);
  const a = config.advanced;
  const matches = (bytes, hex, size) => Array.isArray(bytes) && bytes.length === size &&
    bytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255) && Buffer.from(bytes).toString("hex") === hex;
  check(config.serial?.adapter === "ember" && config.serial.port === "/dev/ttyS8" &&
    !config.onboarding && a?.enable_external_js === false &&
    [config.devices, config.groups].every(v => v === undefined ||
      (v && typeof v === "object" && !Array.isArray(v))) &&
    ![config.mqtt?.server, config.mqtt?.user, config.mqtt?.password, config.frontend?.auth_token]
      .some(v => typeof v === "string" && /^!\S+\s+/.test(v)) &&
    b.metadata?.format === "zigpy/open-coordinator-backup" && b.metadata.version === 1 &&
    b.metadata.internal?.ezspVersion === 14 && !!b.stack_specific?.ezsp && Array.isArray(b.devices) &&
    /^[0-9a-f]{16}$/.test(b.coordinator_ieee) &&
    "0x" + Buffer.from(b.coordinator_ieee, "hex").reverse().toString("hex") === expected &&
    Number.isInteger(b.channel) && b.channel >= 11 && b.channel <= 26 && (a.channel ?? 11) === b.channel &&
    /^[0-9a-f]{1,4}$/.test(b.pan_id) && a.pan_id === parseInt(b.pan_id, 16) &&
    matches(a.ext_pan_id, b.extended_pan_id, 8) && matches(a.network_key, b.network_key?.key, 16));
  const records = files["database.db"].trim().split(/\r?\n/).map(line => JSON.parse(line));
  const ids = new Set(), addresses = new Set();
  for (const row of records) {
    check(Number.isSafeInteger(row?.id) && row.id > 0 && !ids.has(row.id));
    ids.add(row.id);
    if (["Coordinator", "Router", "EndDevice"].includes(row.type)) {
      const address = row.ieeeAddr?.toLowerCase();
      check(/^0x[0-9a-f]{16}$/.test(address) && !addresses.has(address));
      addresses.add(address);
    }
  }
  const coordinator = records.filter(r => r.type === "Coordinator");
  check(coordinator.length === 1 && coordinator[0].ieeeAddr?.toLowerCase() === expected);
  if (files["state.json"] !== undefined) check(typeof JSON.parse(files["state.json"]) === "object");
  return records.filter(r => ["Router", "EndDevice"].includes(r.type)).length;
}

function store({ dir, write, yaml, validate }) {
  const app = name => path.join(dir, name);
  const target = name => path.join(dir, "z2m", name);
  const pending = app("restore-pending.json");
  const read = name => {
    const stat = fs.lstatSync(name);
    check(stat.isFile() && stat.nlink === 1 && stat.size <= MAX_BODY);
    return fs.readFileSync(name, "utf8");
  };
  const expected = () => read(app("coordinator.ieee")).trim();
  const valid = payload => {
    check(payload?.format === format && Buffer.byteLength(JSON.stringify(payload)) <= MAX_BODY);
    const cfg = validate(payload.settings);
    if (payload.zigbee) {
      check(cfg.port === "/dev/ttyS8");
      validateNetwork(payload.zigbee, expected(), yaml);
    } else check(payload.zigbee === null && cfg.mode === "setup" && !fs.existsSync(app("coordinator.ieee")) &&
      !fs.existsSync(target("database.db")) && !fs.existsSync(target("coordinator_backup.json")));
    return cfg;
  };
  function currentFiles() {
    const files = {};
    for (const name of names) if (fs.existsSync(target(name))) files[name] = read(target(name));
    check(Buffer.byteLength(JSON.stringify(files)) <= MAX_BODY);
    return files;
  }
  // Only after a running local Ember instance has shut down cleanly and
  // replaced its coordinator backup. Never infer identity from an upload.
  function recordCoordinator() {
    if (fs.existsSync(app("coordinator.ieee"))) return;
    const files = currentFiles();
    const b = JSON.parse(files["coordinator_backup.json"]);
    const ieee = "0x" + Buffer.from(b.coordinator_ieee, "hex").reverse().toString("hex");
    validateNetwork(files, ieee, yaml);
    write(app("coordinator.ieee"), ieee + "\n");
  }
  function revision() {
    const file = target("coordinator_backup.json");
    if (fs.existsSync(file)) {
      const meta = fs.lstatSync(file, { bigint: true });
      return String(meta.ino) + ":" + String(meta.mtimeNs);
    }
  }
  // Called with Zigbee2MQTT stopped. Never silently omit a paired database.
  function capture(settings) {
    const payload = { format, settings, zigbee: fs.existsSync(app("coordinator.ieee")) ? currentFiles() : null };
    valid(payload);
    return payload;
  }
  function replacements(payload, cfg) {
    const entries = payload.zigbee ? names.map(name => [target(name), payload.zigbee[name] ?? "{}\n"]) : [];
    entries.push([app("gateway.json"), JSON.stringify(cfg)]);
    return entries;
  }
  function syncDir(directory) {
    if (process.platform === "win32") return;
    const fd = fs.openSync(directory, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  // Stage all replacements before recording the intent. Finishing after
  // power loss only needs renames, even when the data volume is nearly full.
  function finish() {
    if (!fs.existsSync(pending)) return;
    const payload = JSON.parse(read(pending));
    const cfg = valid(payload);
    for (const [file, content] of replacements(payload, cfg)) {
      const stage = file + ".restore";
      if (fs.existsSync(stage)) {
        check(read(stage) === content);
        fs.renameSync(stage, file);
      } else check(read(file) === content);
      syncDir(path.dirname(file));
    }
    fs.unlinkSync(pending);
    syncDir(dir);
    return cfg;
  }
  function restore(payload, current, fresh = false) {
    const cfg = valid(payload);
    check(!fs.existsSync(pending));
    if (fresh) {
      // The same adapter may have joined another network since the export.
      const live = JSON.parse(read(target("coordinator_backup.json")));
      const saved = JSON.parse(payload.zigbee["coordinator_backup.json"]);
      check(live.coordinator_ieee === saved.coordinator_ieee && live.channel === saved.channel &&
        parseInt(live.pan_id, 16) === parseInt(saved.pan_id, 16) &&
        live.extended_pan_id === saved.extended_pan_id && live.network_key?.key === saved.network_key.key);
    }
    const files = replacements(payload, cfg);
    const previous = JSON.stringify({ format, settings: current, zigbee: currentFiles() });
    const intent = JSON.stringify(payload);
    const disk = fs.statfsSync(dir);
    const need = files.reduce((total, [, data]) => total + Buffer.byteLength(data),
      Buffer.byteLength(previous) + Buffer.byteLength(intent) + 1024 * 1024);
    if (disk.bavail * disk.bsize < need) throw Error("Insufficient space");
    for (const [file, content] of files) write(file + ".restore", content);
    write(app("before-restore.json"), previous);
    write(pending, intent);
    return finish();
  }
  return { capture, valid, restore, finish, revision, recordCoordinator, pending: () => fs.existsSync(pending) };
}
module.exports = { MAX_BODY, format, protectedBackup, validateNetwork, store };
