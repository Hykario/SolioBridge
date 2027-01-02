// Resume this board's MG24 network. Never form a network from a setup template.
const fs = require("node:fs");
const { join } = require("node:path");
const { isDeepStrictEqual } = require("node:util");

function seed(directory) {
  const backup = fs.readFileSync(join(directory, "coordinator_backup.json"), "utf8");
  const b = JSON.parse(backup);
  const hex = (s, n) => typeof s === "string" && s.length === n && /^[0-9a-f]+$/i.test(s);
  const pan = Number.parseInt(b.pan_id, 16);
  if (b.metadata?.format !== "zigpy/open-coordinator-backup" || b.metadata.version !== 1 ||
      b.metadata.internal?.ezspVersion !== 14 || !Array.isArray(b.devices) ||
      !hex(b.coordinator_ieee, 16) || !hex(b.extended_pan_id, 16) || !hex(b.network_key?.key, 32) ||
      typeof b.pan_id !== "string" || !/^[0-9a-f]{1,4}$/i.test(b.pan_id) || pan < 1 || pan >= 65535 ||
      !Number.isInteger(b.channel) || b.channel < 11 || b.channel > 26)
    throw Error("Unsupported coordinator backup");
  // Herdsman reverses the IEEE address in this backup format, but the
  // extended PAN ID and network key retain their original byte order.
  const ieee = "0x" + Buffer.from(b.coordinator_ieee, "hex").reverse().toString("hex");
  const network = {
    channel: b.channel,
    pan_id: pan,
    ext_pan_id: [...Buffer.from(b.extended_pan_id, "hex")],
    network_key: [...Buffer.from(b.network_key.key, "hex")],
  };
  // Herdsman owns the database format. The MG24 and its backup establish
  // identity independently of the records or exported link-key count.
  return { ieee, network, database: fs.readFileSync(join(directory, "nodeDatabase.db")) };
}

function adopt({ source, dir, cfg, defaults, write, yaml }) {
  const coordinator = join(dir, "coordinator.ieee");
  const target = join(dir, "z2m");
  if (fs.existsSync(coordinator) || !isDeepStrictEqual(cfg, defaults) || !fs.existsSync(source)) return false;
  const entries = fs.readdirSync(target);
  const zfile = join(target, "configuration.yaml");
  if (entries.length && (entries.length !== 1 || entries[0] !== "configuration.yaml")) return false;
  const config = {
    version: 5,
    serial: { adapter: "ember", baudrate: 115200, rtscts: false, port: defaults.port },
    mqtt: { server: defaults.server, base_topic: defaults.topic },
    homeassistant: { enabled: defaults.ha },
    frontend: { enabled: true, port: 8080, host: "127.0.0.1", base_url: "/" },
    advanced: { enable_external_js: false, log_output: ["console"] },
  };
  if (entries.length) {
    // A previous boot may have written the unused setup form. Only replace
    // an exact blank template. A custom setting or network always wins.
    const saved = yaml.load(fs.readFileSync(zfile, "utf8"));
    const blank = { ...config, onboarding: true, advanced: { ...config.advanced,
      network_key: "GENERATE", pan_id: "GENERATE", ext_pan_id: "GENERATE" } };
    if (saved?.frontend && saved.frontend.base_url === undefined) saved.frontend.base_url = "/";
    if (!isDeepStrictEqual(saved, blank)) return false;
  }
  const { ieee, network, database } = seed(source);
  Object.assign(config.advanced, network);
  const settings = yaml.dump(config);
  // Persist the guard before allowing the first automatic start.
  write(coordinator, ieee + "\n");
  write(join(target, "database.db"), database);
  write(zfile, settings);
  return true;
}

// Dashboard values can differ from native settings. Only apply actual edits.
function editSettings(native, edit) {
  const a = native?.advanced;
  if (!native?.serial?.port || !native.mqtt?.server || !Number.isInteger(a?.pan_id) ||
      !Array.isArray(a.ext_pan_id) || a.ext_pan_id.length !== 8 ||
      !((Array.isArray(a.network_key) && a.network_key.length === 16) ||
        (typeof a.network_key === "string" && /^!\S+\s+\S+/.test(a.network_key))))
    throw Error("Missing Zigbee network settings");
  let updated;
  if (native.onboarding) {
    updated = { ...native };
    delete updated.onboarding;
  }
  if (!edit) return updated;
  const { previous, next, broker } = edit;
  const patch = {}, mqtt = {};
  if (previous.port !== next.port) patch.serial = { ...native.serial, port: next.port };
  if (previous.ha !== next.ha) patch.homeassistant = { ...native.homeassistant, enabled: next.ha };
  if (previous.topic !== next.topic) mqtt.base_topic = next.topic;
  if (previous.local !== next.local || (!next.local && previous.server !== next.server)) {
    // Never carry private native credentials over to a different broker.
    Object.assign(mqtt, { user: undefined, password: undefined }, broker);
  } else if (!next.local) {
    for (const key of ["user", "password"])
      if (previous[key] !== next[key]) mqtt[key] = broker[key];
  }
  if (Object.keys(mqtt).length) patch.mqtt = { ...native.mqtt, ...mqtt };
  if (Object.keys(patch).length) return { ...(updated || native), ...patch };
  return updated;
}

// In 11.4.3 a PAN or key mismatch normally leaves the live Ember network,
// NOT_JOINED leads to network formation, and a channel mismatch triggers
// a broadcast change. Stop at those decision points, before any such write.
function protect(ieee, app) {
  if (!/^0x[0-9a-f]{16}$/.test(ieee) || app("zigbee-herdsman/package.json").version !== "11.4.3")
    throw Error("Check Bridge-MT coordinator identity and supported herdsman version");
  const { Controller } = app("zigbee-herdsman");
  const { Ezsp } = app("zigbee-herdsman/dist/adapter/ember/ezsp/ezsp.js");
  const proto = Ezsp.prototype;
  const init = proto.ezspNetworkInit;
  if (![init, proto.ezspGetEui64, proto.ezspLeaveNetwork, Controller.prototype.changeChannel]
    .every((f) => typeof f === "function")) throw Error("Unsupported Ember startup implementation");
  proto.ezspNetworkInit = async function (...args) {
    if ((await this.ezspGetEui64()).toLowerCase() !== ieee)
      throw Error("Different MG24 detected. Check the original coordinator backup.");
    const status = await init.apply(this, args);
    if (status !== 0) throw Error("No running MG24 network. Automatic formation disabled.");
    return status;
  };
  proto.ezspLeaveNetwork = async () => {
    throw Error("MG24 network mismatch. Restore matching Zigbee2MQTT settings before retrying.");
  };
  Controller.prototype.changeChannel = async () => {
    throw Error("MG24 channel mismatch. Restore the original Zigbee2MQTT channel.");
  };
}

// Resolve the very same module used by Zigbee2MQTT in the child process.
if (process.env.BRIDGE_RESUME === "1") {
  const { createRequire } = require("node:module");
  const ieee = fs.readFileSync("/data/app/coordinator.ieee", "utf8").trim();
  protect(ieee, createRequire(process.argv[1]));
}
module.exports = { adopt, protect, editSettings };
