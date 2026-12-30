// Unprivileged integration. The radio sends decoded values only. Zigbee2MQTT
// retains exclusive ownership of the coordinator, including during commissioning.
"use strict";
const fs = require("node:fs");
const {fork} = require("node:child_process");
const {randomBytes} = require("node:crypto");
const {join} = require("node:path");
const bundle = join(__dirname, "matter.mjs");
const types = ["switch", "button", "temperature", "humidity"];
const presses = ["single", "double", "hold"];
function endpoint(source, address, type, name) {
  const id = source + "-" + address + "-" + type;
  const label = (name + " " + type).slice(0, 32);
  return {id, label:Buffer.byteLength(label) <= 32 ? label : address + " " + type, type};
}
function zigbee(devices) {
  const found = new Map();
  if (!Array.isArray(devices)) return found;
  for (const device of devices.slice(0, 256)) {
    const name = device?.friendly_name, ieee = device?.ieee_address;
    if (!device?.supported || device.disabled || device.type === "Coordinator" ||
        typeof ieee !== "string" || !/^0x[0-9a-f]{16}$/i.test(ieee) ||
        typeof name !== "string" || !name || name.length > 128 || /[\p{C}+#/]/u.test(name) ||
        name === "bridge" || !Array.isArray(device.definition?.exposes)) continue;
    for (const e of device.definition.exposes) {
      let type;
      const state = e?.type === "switch" && Array.isArray(e.features) && e.features.find(f =>
        f?.property === "state" && (f.access & 2) && f.value_on === "ON" && f.value_off === "OFF");
      if (state) type = "switch";
      else if (e?.type === "enum" && e.property === "action" && (e.access & 1) &&
               Array.isArray(e.values) && e.values.includes("single")) type = "button";
      else if (e?.type === "numeric" && ((e.property === "temperature" && e.unit === "°C") ||
               (e.property === "humidity" && e.unit === "%"))) type = e.property;
      if (type) {
        const info = endpoint("z", ieee.slice(2).toLowerCase(), type, name);
        found.set(info.id, {...info, name, query:!!(state?.access & 4)});
      }
    }
  }
  return found;
}
function reading(type, value) {
  if (type === "switch") return value === "ON" ? true : value === "OFF" ? false : null;
  if (!Number.isFinite(value)) return null;
  return type === "temperature" ? value >= -273.15 && value <= 327.67 ? value : null :
    value >= 0 && value <= 100 ? value : null;
}

function create({dir, write, mqtt, broker, terminate, persistent,
  installed = fs.existsSync(bundle), launch = fork, now = () => performance.now()}) {
  const path = join(dir, "matter.json");
  let settings = {serial:randomBytes(12).toString("hex"), devices:[]};
  let invalid = false;
  if (installed && fs.existsSync(path)) {
    try {
      const saved = JSON.parse(fs.readFileSync(path, "utf8"));
      if (typeof saved.serial !== "string" || !/^[a-f0-9]{24}$/.test(saved.serial) ||
          !Array.isArray(saved.devices) || saved.devices.length > 16) throw Error();
      const ids = new Set();
      const devices = saved.devices.map(({id, type, label}) => {
        if (typeof id !== "string" || ids.has(id) || !types.includes(type) ||
            !/^(z-[a-f0-9]{16}-(switch|button|temperature|humidity)|b-[A-F0-9]{12}-(temperature|humidity))$/.test(id) ||
            !id.endsWith("-" + type) ||
            typeof label !== "string" || !label || Buffer.byteLength(label) > 32) throw Error();
        ids.add(id);
        return {id, type, label};
      });
      settings = {serial:saved.serial, devices};
    } catch { invalid = true; }
  }
  let client, config, worker, closing, failed = false, pairingUntil = 0;
  let state = {}, inventory = new Map(), sensors = new Map(), online = false, zigbeeOnline = false;
  let subscribed = new Set();
  const values = new Map(), published = new Map(), sent = new Map(), actions = new Map();
  const selected = id => settings.devices.some(d => d.id === id);
  function restriction() {
    if (!persistent) return "Matter needs persistent storage. Start the bridge from its installed firmware.";
    if (!installed) return "This firmware does not include Matter. Install a system update with Matter.";
    if (invalid) return "Cannot read the saved Matter settings. Check /data/app/matter.json before restarting.";
    if (!config) return "Waiting for gateway settings.";
    if (!config.local) return "Enable “Run Mosquitto on this gateway” in MQTT broker settings and save.";
    return "";
  }
  const available = () => !restriction();
  const connection = () => available() && online && settings.devices.length;
  function report(id, value) {
    if (value === null) values.delete(id);
    else values.set(id, value);
    if (worker?.connected && state.ready && selected(id) && sent.get(id) !== value) {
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
    const topics = new Set();
    for (const {id, name} of inventory.values()) if (selected(id)) topics.add(config.topic + "/" + name);
    for (const old of subscribed) if (!topics.has(old)) client.unsubscribe(old);
    const added = [...topics].filter(topic => !subscribed.has(topic));
    if (added.length) client.subscribe(added);
    subscribed = topics;
    if (zigbeeOnline) requestState(added);
  }
  function requestState(topics) {
    for (const {id, name, query, type} of inventory.values()) {
      const topic = config.topic + "/" + name;
      if (!selected(id)) continue;
      if (type === "button") report(id, true);
      if (query && topics.includes(topic)) client.publish(topic + "/get", '{"state":""}');
    }
  }
  function receive(topic, buffer, packet) {
    if (buffer.length > 2097152) return;
    let data;
    try { data = JSON.parse(buffer); } catch { return; }
    if (topic === config.topic + "/bridge/state") {
      zigbeeOnline = (data?.state ?? data) === "online";
      if (zigbeeOnline) requestState([...subscribed]);
      else for (const id of inventory.keys()) report(id, null);
      return;
    }
    if (topic === config.topic + "/bridge/devices") {
      const next = zigbee(data);
      for (const {id, name} of inventory.values()) {
        if (next.get(id)?.name === name || !selected(id)) continue;
        report(id, null);
      }
      inventory = next;
      subscribe();
      return;
    }
    // Retained device messages can arrive after Zigbee2MQTT has gone offline.
    if (!zigbeeOnline) return;
    for (const {id, name, type} of inventory.values()) {
      if (!selected(id) || topic !== config.topic + "/" + name) continue;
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
      for (const type of ["temperature", "humidity"]) {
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
    child.on("error", () => { if (child === worker) failed = true; });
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
        state = {ready:true, paired:event.paired, code:event.code};
        // The SDK may close a commissioning window before our timer expires.
        if (event.paired || !event.code) pairingUntil = 0;
        for (const {id} of settings.devices) report(id, values.get(id) ?? null);
      } else {
        const item = inventory.get(event.id);
        if (client?.connected && zigbeeOnline && item?.type === "switch" && selected(item.id) &&
            typeof event.value === "boolean") {
          sent.delete(item.id);
          client.publish(config.topic + "/" + item.name + "/set", JSON.stringify({state:event.value ? "ON" : "OFF"}));
        }
      }
    });
    child.send({...settings, commission:pairingUntil > now()});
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
      const devices = settings.devices.filter(d => d.id !== id);
      if (action === "matter-add" && device && !selected(id) && devices.length < 16) {
        devices.push({id, type:device.type, label:device.label});
      } else if (action !== "matter-remove" || !selected(id)) return [400, "Check the Matter selection."];
      const updated = {...settings, devices};
      write(path, JSON.stringify(updated));
      settings = updated;
      if (!selected(id)) {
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
  function status() {
    const remaining = Math.max(0, Math.ceil((pairingUntil - now()) / 1000));
    return {mqtt:!!client?.connected, installed, available:available(), reason:restriction(), online,
      ready:!!state.ready, paired:!!state.paired, failed, remaining, code:remaining ? state.code || "" : "",
      selected:settings.devices.map(d => actions.has(d.id) ? {...d, ...actions.get(d.id)} : d),
      options:[...inventory.values(), ...sensors.values()]
        .filter(d => !selected(d.id)).map(({id, label}) => ({id, label}))};
  }
  return {tick, status, action, stop};
}
module.exports = {create, zigbee};
