// BTHome v2 service data. See https://bthome.io/format/ and /encryption/.
// Only the root radio service sees raw packets, keys and counters.
"use strict";
const {createDecipheriv} = require("node:crypto");

// Name, byte count (negative for signed), divisor and unit.
const fields = {
  0x00: [null, 1], // packet ID
  0x01: ["battery", 1, 1, "%"], 0x02: ["temperature", -2, 100, "°C"],
  0x03: ["humidity", 2, 100, "%"], 0x04: ["pressure", 3, 100, "hPa"],
  0x05: ["illuminance", 3, 100, "lx"], 0x06: ["mass", 2, 100, "kg"],
  0x07: ["mass", 2, 100, "lb"], 0x08: ["dewpoint", -2, 100, "°C"],
  0x09: ["count", 1], 0x0a: ["energy", 3, 1000, "kWh"],
  0x0b: ["power", 3, 100, "W"], 0x0c: ["voltage", 2, 1000, "V"],
  0x0d: ["pm2_5", 2, 1, "µg/m³"], 0x0e: ["pm10", 2, 1, "µg/m³"],
  0x12: ["co2", 2, 1, "ppm"], 0x13: ["tvoc", 2, 1, "µg/m³"],
  0x14: ["moisture", 2, 100, "%"], 0x2e: ["humidity", 1, 1, "%"],
  0x2f: ["moisture", 1, 1, "%"], 0x3d: ["count", 2], 0x3e: ["count", 4],
  0x43: ["current", 2, 1000, "A"], 0x45: ["temperature", -2, 10, "°C"],
  0x4a: ["voltage", 2, 10, "V"], 0x4d: ["energy", 4, 1000, "kWh"],
  0x57: ["temperature", -1, 1, "°C"], 0x58: ["temperature", -1, 100, "°C"],
  0x5c: ["power", -4, 100, "W"], 0x5d: ["current", -2, 1000, "A"],
};
const binary = [
  "boolean", "powered", "opening", null, null, null,
  "battery_low", "charging", "carbon_monoxide", "cold", "connected", "door", "garage_door",
  "gas_detected", "heat", "light", "unlocked", "wet", "motion", "moving", "occupancy",
  "plug", "presence", "problem", "running", "safe", "smoke", "sound", "tamper", "vibration", "window",
];
binary.forEach((name, i) => { if (name) fields[i + 15] = [name, 1, 1, "", true]; });

function decode(address, service, key) {
  if (service.length < 5 || service.readUInt16LE() !== 0xfcd2 || (service[2] & 0xfa) !== 0x40 ||
      Boolean(service[2] & 1) !== Boolean(key)) throw Error("Unexpected sensor format");
  let data = service.subarray(3), counter;
  if (key) {
    if (data.length < 10) throw Error("Incomplete sensor data");
    const tail = data.subarray(-8);
    counter = tail.readUInt32LE();
    const nonce = Buffer.concat([Buffer.from(address.replaceAll(":", ""), "hex"),
      service.subarray(0, 3), tail.subarray(0, 4)]);
    const cipher = createDecipheriv("aes-128-ccm", Buffer.from(key, "hex"), nonce, {authTagLength:4});
    cipher.setAuthTag(tail.subarray(4));
    data = Buffer.concat([cipher.update(data.subarray(0, -8)), cipher.final()]);
  }
  const readings = {};
  for (let i = 0; i < data.length;) {
    const id = data[i++];
    if (!fields[id]) break; // Unknown sizes cannot be skipped.
    const [name, bytes, divisor = 1, unit = "", flag] = fields[id];
    const value = bytes < 0 ? data.readIntLE(i, -bytes) : data.readUIntLE(i, bytes);
    i += Math.abs(bytes);
    if (!name) continue;
    if (flag && value > 1) throw Error("Invalid binary reading");
    let field = name;
    for (let n = 2; readings[field]; n++) field = name + "_" + n;
    readings[field] = {value:flag ? Boolean(value) : (id === 0x58 ? 35 : 1) * value / divisor, unit};
  }
  if (!Object.keys(readings).length) throw Error("No supported readings");
  return {readings, counter};
}

// Capture both legacy and complete extended LE advertising reports. The HCI
// event contains a count, then a different length-prefixed body per report.
function reports(packet) {
  const extended = packet[3] === 0x0d;
  if (packet[0] !== 4 || packet[1] !== 0x3e || packet[2] !== packet.length - 3 ||
      (!extended && packet[3] !== 2)) return [];
  const result = [];
  let offset = 5;
  for (let i = 0; i < packet[4]; i++) {
    const start = offset + (extended ? 24 : 9);
    const end = start + packet[start - 1];
    const addr = offset + (extended ? 3 : 2);
    const truncated = extended && (packet[offset] & 0x60);
    offset = end + (extended ? 0 : 1);
    if (!(offset <= packet.length)) return [];
    if (truncated || packet[addr - 1] > 3) continue;
    const address = Buffer.from(packet.subarray(addr, addr + 6)).reverse()
      .toString("hex").toUpperCase().match(/../g).join(":");
    for (let p = start, len; p < end && (len = packet[p++]); p += len) {
      if (p + len > end) break;
      if (len >= 6 && packet[p] === 0x16 && packet.readUInt16LE(p + 1) === 0xfcd2 &&
          (packet[p + 3] & 0xfa) === 0x40)
        result.push({address, service:packet.subarray(p + 1, p + len)});
    }
  }
  return offset === packet.length ? result : [];
}

// BlueZ hcidump -R prints one direction marker and wraps long events.
function advertisements(dump) {
  const found = [];
  for (const text of dump.split(/(?=^[<>] )/m)) {
    if (!text.startsWith("> 04 3E ") || text.length > 1024) continue;
    const hex = text.slice(2).replace(/\s/g, "");
    if (/^(?:[\da-f]{2})+$/i.test(hex)) found.push(...reports(Buffer.from(hex, "hex")));
  }
  return found;
}

function registry(saved = [], write, now = Date.now) {
  const latest = new Map(), nearby = new Map();
  // A damaged record must neither break the network supervisor nor silently
  // downgrade a protected sensor to plaintext.
  if (!Array.isArray(saved) || saved.length > 16 || !saved.every(s =>
    typeof s?.address === "string" && /^(?:[A-F0-9]{2}:){5}[A-F0-9]{2}$/.test(s.address) &&
    (s.key === "" ? s.counter === undefined : typeof s.key === "string" && /^[a-f0-9]{32}$/i.test(s.key) &&
      Number.isInteger(s.counter) && s.counter >= 0 && s.counter <= 0xffffffff))) {
    return {
      observe() {}, clear() {}, status:() => ({nearby:[], saved:[], error:true}),
      action:() => [409, "BTHome receiver unavailable."],
    };
  }
  function persist(next) {
    write(next);
    saved = next;
  }
  function observe(packets) {
    const updates = new Map(), next = saved.map(s => ({...s}));
    let changed = false;
    for (const {address, service} of packets) {
      const sensor = next.find(s => s.address === address);
      if (!sensor) {
        if (nearby.size >= 64 && !nearby.has(address)) nearby.delete(nearby.keys().next().value);
        nearby.set(address, {service, at:now()});
        continue;
      }
      try {
        const {readings, counter} = decode(address, service, sensor.key);
        if (sensor.key) {
          if (counter <= sensor.counter) continue;
          sensor.counter = counter;
          changed = true;
        }
        updates.set(address, {readings, at:now()});
      } catch {
        if (!updates.has(address)) updates.set(address, {error:true});
      }
    }
    if (changed) persist(next); // commit counters before releasing data to MQTT
    for (const [address, result] of updates) latest.set(address, result);
  }
  function action({action, address, bindkey}) {
    const existing = saved.find(s => s.address === address);
    if (action === "bthome-remove" && existing) {
      persist(saved.filter(s => s !== existing));
      latest.delete(address);
      return [200, "Sensor removed."];
    }
    const event = nearby.get(address);
    if (action !== "bthome-save" || existing || !event || now() - event.at > 120000 || saved.length >= 16)
      return [409, "Scan again or remove a saved sensor."];
    const key = bindkey ?? "";
    let decoded;
    try {
      if (typeof key !== "string" || (key && !/^[0-9a-f]{32}$/i.test(key))) throw Error();
      decoded = decode(address, event.service, key);
    } catch { return [400, "Check the bindkey and supported measurements."]; }
    persist([...saved, {address, key, counter:decoded.counter}]);
    nearby.delete(address);
    latest.set(address, {readings:decoded.readings, at:event.at});
    return [200, "Sensor saved."];
  }
  function status() {
    return {
      nearby:[...nearby].filter(([,e]) => now() - e.at <= 120000)
        .map(([address,e]) => ({address, encrypted:Boolean(e.service[2] & 1)})),
      saved:saved.map(s => ({address:s.address, encrypted:Boolean(s.key), ...latest.get(s.address)})),
    };
  }
  return {observe, action, status, clear() { nearby.clear(); latest.clear(); }};
}
module.exports = {decode, advertisements, registry};
