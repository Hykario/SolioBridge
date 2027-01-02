"use strict";
const { zigbee, command } = require("./sensors.cjs");

const fields = ["temperature", "humidity", "pressure", "illuminance", "battery", "voltage",
  "current", "power", "energy", "brightness", "color_temp", "linkquality", "co2", "pm25"];
const flags = ["contact", "occupancy", "presence", "water_leak", "smoke", "tamper", "battery_low"];
const label = value => typeof value === "string" ? value.slice(0, 128) : null;

function readings(data) {
  const values = {};
  if (data?.state === "ON" || data?.state === "OFF") values.on = data.state === "ON";
  for (const key of fields) if (Number.isFinite(data?.[key])) values[key] = data[key];
  for (const key of flags) if (typeof data?.[key] === "boolean") values[key] = data[key];
  if (Number.isFinite(data?.last_seen) || typeof data?.last_seen === "string")
    values.last_seen = typeof data.last_seen === "string" ? label(data.last_seen) : data.last_seen;
  return values;
}

function inventory(devices, states) {
  const names = new Set(), duplicates = new Set(), result = new Map();
  for (const d of devices) {
    if (names.has(d.friendly_name)) duplicates.add(d.friendly_name);
    names.add(d.friendly_name);
  }
  for (const d of devices) {
    if (d.type === "Coordinator" || typeof d.ieee_address !== "string" ||
        !/^0x[0-9a-f]{16}$/i.test(d.ieee_address)) continue;
    const id = d.ieee_address.toLowerCase(), name = d.friendly_name;
    if (result.has(id)) throw Error("Duplicate address");
    const unique = typeof name === "string" && !duplicates.has(name) && !/^bridge(\/|$)/.test(name);
    const features = unique ? [...zigbee([d]).values()] : [];
    const output = features.find(f => ["dimmable", "color"].includes(f.type)) ??
      features.find(f => ["light", "switch"].includes(f.type));
    const controls = output ? ["on"] : [];
    if (["dimmable", "color"].includes(output?.type)) controls.push("brightness");
    result.set(id, { output, device: { id, name: label(name), type: label(d.type),
      model: label(d.definition?.model ?? d.model_id), vendor: label(d.definition?.vendor ?? d.manufacturer),
      supported: d.supported === true, disabled: !!d.disabled, controls,
      state: unique ? readings(states.get(name)) : {} } });
  }
  return result;
}

// The pinned frontend sends its retained bridge topics and cached device states
// synchronously on connect. A pong marks the end of those frames, even on a busy mesh.
function snapshot(WebSocket, url = "ws://127.0.0.1:8080/api") {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
    const timer = setTimeout(fail, 5000);
    const states = new Map();
    let info, devices, online = false;
    function close() {
      clearTimeout(timer);
      ws.terminate();
    }
    function fail() {
      reject(Error("Zigbee2MQTT unavailable"));
      close();
    }
    ws.on("error", fail);
    ws.once("close", () => { clearTimeout(timer); reject(Error("Disconnected")); });
    ws.once("open", () => ws.ping());
    ws.on("message", bytes => {
      try {
        const {topic, payload} = JSON.parse(bytes);
        if (topic === "bridge/info") info = payload;
        else if (topic === "bridge/devices") devices = payload;
        else if (topic === "bridge/state") online = (payload?.state ?? payload) === "online";
        else if (typeof topic === "string" && !topic.startsWith("bridge/")) states.set(topic, payload);
      } catch { fail(); }
    });
    ws.once("pong", () => {
      if (!online || !Array.isArray(devices) || !info?.coordinator) return fail();
      try {
        const list = inventory(devices, states);
        const {coordinator, network} = info;
        const summary = { channel: Number.isInteger(network?.channel) ? network.channel : null,
          permitJoin: info.permit_join === true, deviceCount: list.size,
          coordinator: { id: label(coordinator.ieee_address), type: label(coordinator.type),
            revision: label(coordinator.meta?.revision), build: Number.isInteger(coordinator.meta?.build)
              ? coordinator.meta.build : null } };
        resolve({ list, summary, close, set(id, fields) {
          const {output, device} = list.get(id);
          if (!output || !fields || typeof fields !== "object" || Array.isArray(fields) ||
              Object.keys(fields).some(key => !device.controls.includes(key))) return false;
          const payload = command(output, output.type === "switch" ? fields.on : fields);
          if (!payload) return false;
          return new Promise((done, error) => {
            ws.send(JSON.stringify({topic: id + "/set", payload}), err => {
              if (err) error(err);
              else done(true);
            });
          });
        } });
      } catch { fail(); }
    });
  });
}

module.exports = { snapshot };
