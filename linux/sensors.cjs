// Unprivileged integration. The radio sends decoded values only. Zigbee2MQTT
// retains exclusive ownership of the coordinator, including during commissioning.
"use strict";
const fs = require("node:fs");
const {fork} = require("node:child_process");
const {randomBytes} = require("node:crypto");
const {join} = require("node:path");
const {isDeepStrictEqual} = require("node:util");
const bundle = join(__dirname, "matter.mjs");
const lights = ["light", "dimmable", "color"];
const bthome = ["temperature", "humidity", "illuminance", "occupancy"];
const types = ["switch", "button", "contact", ...lights, ...bthome];
const presses = ["single", "double", "hold"];
function endpoint(source, address, type, name) {
  const id = source + "-" + address + "-" + type;
  const label = name.slice(0, 31 - type.length) + " " + type;
  return {id, label:Buffer.byteLength(label) <= 32 ? label : address + " " + type, type};
}
const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const miredRange = (min, max) => integer(min, 1, 65279) && integer(max, min, 65279);
function selection({id, type, label, colorTempMin, colorTempMax}) {
  const saved = {id, type, label};
  if (colorTempMin !== undefined || colorTempMax !== undefined) {
    if (type !== "color" || !miredRange(colorTempMin, colorTempMax)) throw Error();
    Object.assign(saved, {colorTempMin, colorTempMax});
  }
  return saved;
}
function capability(e) {
  // Zigbee2MQTT access bits are state, set and get. Only control features
  // with standard unsuffixed properties, never another endpoint's state.
  if ((e?.type === "switch" || e?.type === "light") && Array.isArray(e.features)) {
    const writable = e.features.filter(f => integer(f?.access, 1, 7) && (f.access & 2));
    const state = writable.find(f => f.property === "state" && f.value_on === "ON" && f.value_off === "OFF");
    if (!state) return;
    const info = {type:e.type, query:[]};
    const query = f => { if (f.access & 4) info.query.push(f.property); };
    query(state);
    if (e.type === "switch") return info;
    const level = writable.find(f => f.property === "brightness" && f.type === "numeric");
    if (!level) return info;
    info.type = "dimmable";
    query(level);
    // Both hue/saturation and XY composites use the property "color".
    const xy = writable.find(f => f.property === "color" && f.type === "composite" && f.name === "color_xy");
    if (!xy) return info;
    info.type = "color";
    query(xy);
    const temp = writable.find(f => f.property === "color_temp" && f.type === "numeric" &&
      f.unit === "mired" && miredRange(f.value_min, f.value_max));
    if (temp) {
      info.colorTempMin = temp.value_min;
      info.colorTempMax = temp.value_max;
      // The combined Zigbee2MQTT converter reads color and temperature together.
      if (!(xy.access & 4)) query(temp);
    }
    return info;
  }
  if (e?.type === "enum" && e.property === "action" && (e.access & 1) &&
      Array.isArray(e.values) && e.values.includes("single")) return {type:"button"};
  const type = e?.property;
  if (e?.type === "numeric" && ((type === "temperature" && e.unit === "°C") ||
      (type === "humidity" && e.unit === "%") || (type === "illuminance" && e.unit === "lx" && (e.access & 1)))) {
    return {type, query:e.access & 4 ? [type] : []};
  }
  if (e?.type === "binary" && (e.access & 1) && (type === "contact" || type === "occupancy") &&
      e.value_on === (type === "occupancy") && e.value_off === (type === "contact")) {
    return {type, query:e.access & 4 ? [type] : []};
  }
}
function zigbee(devices) {
  const found = new Map();
  if (!Array.isArray(devices)) return found;
  for (const device of devices) {
    const name = device?.friendly_name, ieee = device?.ieee_address;
    if (!device?.supported || device.disabled || device.type === "Coordinator" ||
        typeof ieee !== "string" || !/^0x[0-9a-f]{16}$/i.test(ieee) ||
        typeof name !== "string" || !name || name.length > 128 || /[\p{C}+#/]/u.test(name) ||
        name === "bridge" || !Array.isArray(device.definition?.exposes)) continue;
    for (const e of device.definition.exposes) {
      const feature = capability(e);
      if (!feature) continue;
      const info = endpoint("z", ieee.slice(2).toLowerCase(), feature.type, name);
      found.set(info.id, {...info, name, ...feature});
    }
  }
  return found;
}
function reading(type, value) {
  if (type === "switch") return value === "ON" ? true : value === "OFF" ? false : null;
  if (type === "contact" || type === "occupancy") return typeof value === "boolean" ? value : null;
  if (!Number.isFinite(value)) return null;
  if (type === "illuminance") return value >= 0 ? value : null;
  return type === "temperature" ? value >= -273.15 && value <= 327.67 ? value : null :
    value >= 0 && value <= 100 ? value : null;
}
const coordinate = n => Number.isFinite(n) && n >= 0 && n <= 1;
function lightState(item, data, previous) {
  const value = {...previous};
  if (data?.state !== undefined) {
    value.on = reading("switch", data.state);
    if (value.on === null) return null;
  }
  if (item.type !== "light" && integer(data?.brightness, 0, 254)) value.brightness = data.brightness;
  if (item.type !== "color") return value;
  // Color sync can publish both representations, even for an XY-only bulb.
  if ((data?.color_mode === "color_temp" || (!data?.color_mode && !data?.color)) &&
      integer(data?.color_temp, item.colorTempMin, item.colorTempMax)) {
    value.colorTemp = data.color_temp;
    delete value.color;
    delete value.hs;
  } else if (data?.color && (data.color_mode === "hs" || (!data.color_mode && data.color.x === undefined)) &&
             Number.isFinite(data.color.hue) && data.color.hue >= 0 && data.color.hue <= 360 &&
             Number.isFinite(data.color.saturation) && data.color.saturation >= 0 && data.color.saturation <= 100) {
    value.hs = {hue:data.color.hue, saturation:data.color.saturation};
    delete value.color;
    delete value.colorTemp;
  } else if (data?.color && (data.color.x !== undefined || data.color.y !== undefined)) {
    const {x, y} = data.color;
    if ((x !== undefined && !coordinate(x)) || (y !== undefined && !coordinate(y))) return value;
    value.color = {...value.color};
    if (x !== undefined) value.color.x = x;
    if (y !== undefined) value.color.y = y;
    delete value.colorTemp;
    delete value.hs;
  }
  return value;
}
function command(item, value) {
  if (item.type === "switch" && typeof value === "boolean") return {state:value ? "ON" : "OFF"};
  if (!lights.includes(item.type) || !value || typeof value !== "object" || Array.isArray(value)) return;
  const payload = {};
  for (const [key, field] of Object.entries(value)) {
    if (key === "on" && typeof field === "boolean") payload.state = field ? "ON" : "OFF";
    else if (key === "brightness" && item.type !== "light" && integer(field, 0, 254)) payload.brightness = field;
    else if (key === "color" && item.type === "color" && coordinate(field?.x) && coordinate(field?.y))
      payload.color = {x:field.x, y:field.y};
    else if (key === "colorTemp" && item.type === "color" && integer(field, item.colorTempMin, item.colorTempMax))
      payload.color_temp = field;
    else return;
  }
  if (!Object.keys(payload).length || (payload.color && payload.color_temp)) return;
  // Without an explicit null state Zigbee2MQTT powers on for a level-only change.
  if (payload.brightness !== undefined && payload.state === undefined) payload.state = null;
  return payload;
}

function create({dir, write, mqtt, broker, terminate, persistent,
  installed = fs.existsSync(bundle), launch = fork, now = () => performance.now()}) {
  const path = join(dir, "matter.json");
  let serial = randomBytes(12).toString("hex"), selected = new Map();
  let invalid = false;
  if (installed && fs.existsSync(path)) {
    try {
      const saved = JSON.parse(fs.readFileSync(path, "utf8"));
      if (typeof saved.serial !== "string" || !/^[a-f0-9]{24}$/.test(saved.serial) ||
          !Array.isArray(saved.devices)) throw Error();
      const devices = new Map();
      for (const device of saved.devices) {
        const {id, type, label} = device;
        if (typeof id !== "string" || devices.has(id) || !types.includes(type) ||
            !/^(z-[a-f0-9]{16}|b-[A-F0-9]{12})-[a-z]+$/.test(id) ||
            (id.startsWith("b-") && !bthome.includes(type)) ||
            !id.endsWith("-" + type) ||
            typeof label !== "string" || !label || Buffer.byteLength(label) > 32) throw Error();
        devices.set(id, selection(device));
      }
      serial = saved.serial;
      selected = devices;
    } catch { invalid = true; }
  }
  let client, config, worker, closing, failed = false, pairingUntil = 0;
  let state = {}, inventory = new Map(), sensors = new Map(), online = false, zigbeeOnline = false;
  let subscribed = new Map();
  const values = new Map(), published = new Map(), sent = new Map(), actions = new Map();
  function restriction() {
    if (!persistent) return "Matter needs persistent storage. Start the bridge from its installed firmware.";
    if (!installed) return "This firmware does not include Matter. Install a system update with Matter.";
    if (invalid) return "Cannot read the saved Matter settings. Check /data/app/matter.json before restarting.";
    if (!config) return "Waiting for gateway settings.";
    if (!config.local) return "Enable “Run Mosquitto on this gateway” in MQTT broker settings and save.";
    return "";
  }
  const available = () => !restriction();
  const connection = () => available() && online && selected.size;
  function report(id, value) {
    if (value === null) values.delete(id);
    else values.set(id, value);
    if (!worker?.connected || !state.ready || !selected.has(id)) return;
    // Keep partial light reports in the cache until power and each XY pair are known.
    if (value && typeof value === "object") {
      if (value.on === undefined) return;
      if (value.color && (value.color.x === undefined || value.color.y === undefined)) {
        value = {...value};
        delete value.color;
      }
    }
    if (!isDeepStrictEqual(sent.get(id), value)) {
      worker.send({id, value});
      sent.set(id, value);
    }
  }
  function clearZigbee() {
    for (const id of inventory.keys()) report(id, null);
    inventory.clear();
    subscribed.clear();
    zigbeeOnline = false;
  }
  function subscribe() {
    // A single Zigbee topic can feed several selected Matter endpoints.
    const topics = new Map();
    for (const id of selected.keys()) {
      const item = inventory.get(id);
      if (!item) continue;
      const topic = config.topic + "/" + item.name;
      if (!topics.has(topic)) topics.set(topic, []);
      topics.get(topic).push(item);
    }
    const previous = subscribed;
    for (const old of previous.keys()) if (!topics.has(old)) client.unsubscribe(old);
    // Re-subscribe when adding a reading on an existing topic so the broker
    // also replays its retained state for read-only sensors without /get.
    const added = [...topics.keys()].filter(topic =>
      topics.get(topic).some(({id}) => !previous.get(topic)?.some(item => item.id === id)));
    subscribed = topics;
    if (added.length) client.subscribe(added);
    if (zigbeeOnline) requestState(previous);
  }
  function requestState(previous) {
    for (const [topic, items] of subscribed) {
      const request = {};
      for (const {id, query, type} of items) {
        if (previous?.get(topic)?.some(item => item.id === id)) continue;
        if (type === "button") report(id, true);
        for (const key of query ?? []) request[key] = "";
      }
      if (Object.keys(request).length) client.publish(topic + "/get", JSON.stringify(request));
    }
  }
  function receive(topic, buffer, packet) {
    if (buffer.length > 2097152) return;
    let data;
    try { data = JSON.parse(buffer); } catch { return; }
    if (topic === config.topic + "/bridge/state") {
      zigbeeOnline = (data?.state ?? data) === "online";
      if (zigbeeOnline) requestState();
      else for (const id of inventory.keys()) report(id, null);
      return;
    }
    if (topic === config.topic + "/bridge/devices") {
      const next = zigbee(data);
      for (const {id, name} of inventory.values()) {
        if (next.get(id)?.name === name || !selected.has(id)) continue;
        report(id, null);
      }
      inventory = next;
      subscribe();
      return;
    }
    // Retained device messages can arrive after Zigbee2MQTT has gone offline.
    if (!zigbeeOnline) return;
    for (const item of subscribed.get(topic) ?? []) {
      const {id, type} = item;
      if (lights.includes(type)) {
        report(id, lightState(item, data, values.get(id)));
        continue;
      }
      if (type === "button") {
        // A press is an event. Never replay a retained press or cache one as
        // the endpoint state. Two consecutive identical clicks are distinct.
        if (!packet?.retain && presses.includes(data?.action)) {
          actions.set(id, {press:data.action, count:(actions.get(id)?.count ?? 0) + 1});
          if (worker?.connected && state.ready) worker.send({id, value:data.action});
        }
        continue;
      }
      const key = type === "switch" ? "state" : type;
      if (data?.[key] !== undefined) report(id, reading(type, data[key]));
    }
  }
  function connect() {
    const b = broker(config);
    const next = mqtt.connect(b.server, {username:b.user, password:b.password, reconnectPeriod:5000,
      queueQoSZero:false, resubscribe:false, connectTimeout:8000});
    next.on("error", () => {}); // Never log a broker URL or credentials.
    next.on("close", () => { if (next === client) clearZigbee(); });
    next.on("connect", () => {
      if (next === client && available())
        client.subscribe([config.topic + "/bridge/devices", config.topic + "/bridge/state"]);
    });
    next.on("message", (topic, data, packet) => { if (next === client && available()) receive(topic, data, packet); });
    client = next;
  }
  function disconnect() {
    client?.end(true);
    client = undefined;
    published.clear();
    clearZigbee();
  }
  function updateSensors(saved) {
    const next = new Map();
    for (const sensor of saved) {
      const {address, at, readings} = sensor;
      if (!readings || !/^(?:[A-F0-9]{2}:){5}[A-F0-9]{2}$/.test(address)) continue;
      const code = address.replaceAll(":", "");
      if (client?.connected && at !== published.get(address)) {
        client.publish("soliobridge/bthome/" + code, JSON.stringify({at, readings}));
        published.set(address, at);
      }
      for (const type of bthome) {
        if (type === "illuminance" && readings[type]?.unit !== "lx") continue;
        const value = reading(type, readings[type]?.value);
        if (value === null) continue;
        const info = endpoint("b", code, type, "BTHome " + code);
        next.set(info.id, info);
        report(info.id, value);
      }
    }
    for (const id of sensors.keys()) if (!next.has(id)) report(id, null);
    for (const addr of published.keys()) if (!saved.some(s => s.address === addr)) published.delete(addr);
    sensors = next;
  }
  function start() {
    const child = launch(bundle, [], {stdio:["ignore","ignore","ignore","ipc"],
      env:{HOME:dir}, execArgv:["--max-old-space-size=128","--max-semi-space-size=2","--optimize-for-size"]});
    worker = child;
    child.on("error", () => {
      if (child !== worker) return;
      pairingUntil = 0;
      failed = true;
      void stopWorker().catch(() => { failed = true; });
    });
    child.once("close", () => {
      if (child !== worker) return;
      worker = undefined;
      state = {};
      sent.clear();
      pairingUntil = 0;
      failed = true;
    });
    child.on("message", event => {
      if (child !== worker || !connection()) return;
      if (event.ready) {
        state = {ready:true, paired:event.paired, code:event.code, qr:typeof event.qr === "string" ? event.qr : ""};
        // The SDK may close a commissioning window before our timer expires.
        if (event.paired || !event.code) pairingUntil = 0;
        for (const id of selected.keys()) report(id, values.get(id) ?? null);
      } else {
        const item = inventory.get(event.id);
        if (!client?.connected || !zigbeeOnline || !item || !selected.has(item.id)) return;
        const payload = command(item, event.value);
        if (payload) {
          sent.delete(item.id);
          client.publish(config.topic + "/" + item.name + "/set", JSON.stringify(payload));
        }
      }
    });
    child.send({serial, devices:[...selected.values()], commission:pairingUntil > now()});
  }
  async function stopWorker() {
    const old = worker;
    worker = undefined;
    state = {};
    sent.clear();
    if (!old) return closing;
    closing = terminate(old);
    try { await closing; } finally { closing = undefined; }
  }
  async function stop() {
    disconnect();
    pairingUntil = 0;
    await stopWorker();
  }
  function tick(cfg, radio) {
    if (cfg !== config) { disconnect(); config = cfg; }
    online = !!(radio && !radio.wifi?.setup && (radio.lan || radio.wifi?.connected));
    const saved = radio?.bluetooth?.enabled ? radio.bluetooth.bthome?.saved ?? [] : [];
    if (!client && (available() || saved.length)) connect();
    if (client && !available() && !saved.length) disconnect();
    updateSensors(saved);
    if (!connection() || (pairingUntil && now() >= pairingUntil)) {
      pairingUntil = 0;
      if (worker) void stopWorker().catch(() => { failed = true; });
    } else if (!worker && !closing && !failed) start();
  }
  async function action({action, id}) {
    if (!available()) return [409, restriction()];
    let message = "Matter settings saved.";
    if (action === "matter-pair") {
      if (!connection() || failed || !state.ready || state.paired || pairingUntil)
        return [409, "Matter is not ready to pair."];
      pairingUntil = now() + 300000;
      message = "Opening the pairing window…";
    } else if (action === "matter-cancel") {
      if (!pairingUntil) return [409, "Pairing is closed."];
      pairingUntil = 0;
      message = "Pairing is closed.";
    } else if (action === "matter-retry") {
      if (!failed || !connection()) return [409, "Check the network and selected devices."];
      pairingUntil = 0;
      message = "Starting Matter…";
    } else {
      const device = inventory.get(id) ?? sensors.get(id);
      const updated = new Map(selected);
      if (action === "matter-add" && device && !selected.has(id)) {
        updated.set(id, selection(device));
      } else if (action !== "matter-remove" || !updated.delete(id)) return [400, "Check the Matter selection."];
      write(path, JSON.stringify({serial, devices:[...updated.values()]}));
      selected = updated;
      if (!selected.has(id)) {
        values.delete(id);
        actions.delete(id);
      }
      pairingUntil = 0;
      if (client?.connected) subscribe();
    }
    failed = false;
    await stopWorker();
    return [200, message];
  }
  function listItem({id, type, label}) {
    // Keep the full, current Zigbee name searchable even when the Matter
    // node label had to be shortened to 32 bytes.
    const savedName = label.endsWith(" " + type) ? label.slice(0, -type.length - 1) : label;
    return {id, type, source:id.startsWith("b-") ? "BTHome" : "Zigbee2MQTT",
      name:inventory.get(id)?.name ?? savedName, ...actions.get(id)};
  }
  function status() {
    const remaining = Math.max(0, Math.ceil((pairingUntil - now()) / 1000));
    const code = remaining ? state.code || "" : "";
    return {mqtt:!!client?.connected, installed, available:available(), reason:restriction(), online,
      ready:!!state.ready, paired:!!state.paired, failed, remaining, code, qr:code ? state.qr || "" : "",
      selected:[...selected.values()].map(listItem),
      options:[...inventory.values(), ...sensors.values()]
        .filter(d => !selected.has(d.id)).map(listItem)};
  }
  return {tick, status, action, stop};
}
module.exports = {create, zigbee};
