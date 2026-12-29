// Only adopt an existing, empty Bridge-MT network. Never start a new one
// from an unused onboarding template. The stock database is only a check.
const fs = require("node:fs");
const { join } = require("node:path");
const { isDeepStrictEqual } = require("node:util");

function seed(directory) {
  const load = (name) => JSON.parse(fs.readFileSync(join(directory, name), "utf8"));
  const b = load("coordinator_backup.json");
  const coordinator = load("nodeDatabase.db"); // exactly one JSON record
  const hex = (s, n) => typeof s === "string" && s.length === n && /^[0-9a-f]+$/i.test(s);
  const pan = Number.parseInt(b.pan_id, 16);
  if (b.metadata?.format !== "zigpy/open-coordinator-backup" || b.metadata.version !== 1 ||
      b.metadata.internal?.ezspVersion !== 14 || !Array.isArray(b.devices) || b.devices.length ||
      !hex(b.coordinator_ieee, 16) || !hex(b.extended_pan_id, 16) || !hex(b.network_key?.key, 32) ||
      typeof b.pan_id !== "string" || !/^[0-9a-f]{1,4}$/i.test(b.pan_id) || pan < 1 || pan >= 65535 ||
      !Number.isInteger(b.channel) || b.channel < 11 || b.channel > 26)
    throw Error("Unsupported coordinator backup");
  // Herdsman reverses the IEEE address in this backup format, but the
  // extended PAN ID and network key retain their original byte order.
  const ieee = "0x" + Buffer.from(b.coordinator_ieee, "hex").reverse().toString("hex");
  if (coordinator.type !== "Coordinator" || coordinator.ieeeAddr?.toLowerCase() !== ieee)
    throw Error("Coordinator mismatch");
  return {
    ieee,
    advanced: {
      channel: b.channel,
      pan_id: pan,
      ext_pan_id: [...Buffer.from(b.extended_pan_id, "hex")],
      network_key: [...Buffer.from(b.network_key.key, "hex")],
      enable_external_js: false,
    },
  };
}

function adopt({ source, dir, cfg, defaults, write, yaml }) {
  const coordinator = join(dir, "coordinator.ieee");
  const zfile = join(dir, "z2m", "configuration.yaml");
  if (!isDeepStrictEqual(cfg, defaults) || fs.existsSync(coordinator) || !fs.existsSync(source) ||
      fs.readdirSync(join(dir, "z2m")).length) return false;
  const radio = seed(source);
  const template = {
    version: 5,
    serial: { adapter: "ember", baudrate: 115200, rtscts: false, port: defaults.port },
    mqtt: { server: defaults.server, base_topic: defaults.topic },
    homeassistant: { enabled: defaults.ha },
    frontend: { enabled: true, port: 8080, host: "127.0.0.1", base_url: "/" },
    advanced: { ...radio.advanced, log_output: ["console"] },
  };
  // Persist the guard before allowing the first automatic start.
  write(coordinator, radio.ieee + "\n");
  write(zfile, yaml.dump(template));
  return true;
}

// Completing native onboarding clears the YAML flag but leaves the dashboard
// mode at "setup". Only edit fields the owner actually changed in that case.
function editSetup(native, edit) {
  if (native.onboarding) return;
  if (!edit || edit.previous.mode !== "setup" || edit.reopenSetup)
    return { ...native, onboarding: true };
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
  if (Object.keys(patch).length) return { ...native, ...patch };
}

// In 11.3.0 a PAN or key mismatch normally leaves the live Ember network,
// NOT_JOINED leads to network formation, and a channel mismatch triggers
// a broadcast change. Stop at those decision points, before any such write.
function protect(ieee, app) {
  if (!/^0x[0-9a-f]{16}$/.test(ieee) || app("zigbee-herdsman/package.json").version !== "11.3.0")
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
  protect(ieee, createRequire(require.resolve("zigbee2mqtt/package.json")));
}
module.exports = { adopt, protect, editSetup };
