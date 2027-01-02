"use strict";
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { broker } = require("./gateway-broker.cjs");
const { discovery } = require("./bridge-discovery.cjs");
const { health, system, updates, panel, panelAction } = require("./bridge-state.cjs");

const off = { enabled:false, discovery:false, control:false };
const flags = Object.keys(off);
const valid = data => data && flags.every(key => typeof data[key] === "boolean") &&
  (data.enabled || (!data.discovery && !data.control));
const fingerprint = text => createHash("sha256").update(text).digest("hex");
const destination = cfg => fingerprint(JSON.stringify([cfg.local, broker(cfg).server]));
const retained = {retain:true};

function validIdentity(name, topic) {
  return typeof name === "string" && name.length <= 48 && name.trim() === name && !!name &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) &&
    typeof topic === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(topic) && topic !== "homeassistant";
}

function topics(base) {
  return {availability:base + "/availability", state:base + "/state",
    commands:["light", "feedback", "volume"].map(key => base + "/set/" + key)};
}

function create({ file, write, mqtt, mac, run, status, now = Date.now }) {
  if (!/^([a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(mac)) return null;
  const id = "soliobridge_" + fingerprint(mac.toLowerCase()).slice(0, 12);
  const configTopic = "homeassistant/device/" + id + "/config";
  const defaults = {name:"SolioBridge " + id.slice(-6), topic:id};
  let settings = {...off, ...defaults}, client, last = "", due = 0, failed = false;
  try {
    const saved = {...defaults, ...JSON.parse(fs.readFileSync(file, "utf8"))};
    if (valid(saved) && validIdentity(saved.name, saved.topic) && typeof saved.destination === "string")
      settings = saved;
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Bridge MQTT settings unavailable.");
  }

  let paths = topics(settings.topic);

  function view(cfg) {
    const active = settings.destination === destination(cfg) ? settings : off;
    return { enabled:active.enabled, discovery:active.discovery, control:active.control,
      name:settings.name, topic:settings.topic, connected:active.enabled && !!client?.connected, failed };
  }

  function publish(s, announce = false) {
    if (!client?.connected) return;
    const state = { name:settings.name, health:health(s), system:system(s), updates:updates(s), panel:panel(s) };
    const signature = JSON.stringify([state.panel, s.phase, s.broker, s.zigbeeMqtt, state.updates, state.system.network]);
    if (!announce && signature === last && now() < due) return;
    last = signature;
    due = now() + 30000;
    if (announce && settings.discovery)
      client.publish(configTopic, JSON.stringify(discovery(id, settings.topic, state, settings.control)), retained);
    client.publish(paths.state, JSON.stringify(state), retained);
    if (announce) client.publish(paths.availability, "online", retained);
  }

  async function receive(source, topic, bytes, packet) {
    if (client !== source || !source.connected || packet.retain || bytes.length > 12) return;
    const text = bytes.toString();
    if (settings.discovery && topic === "homeassistant/status" && text === "online")
      return publish(status(), true);
    if (!settings.control || !paths.commands.includes(topic)) return;
    const key = topic.slice(topic.lastIndexOf("/") + 1);
    const value = key === "volume" ? (/^(0|[1-9]\d{0,2})(\.0+)?$/.test(text) ? Number(text) : null)
      : text === "ON" ? true : text === "OFF" ? false : null;
    const state = panel(status()), action = panelAction({[key]:value}, state);
    if (!action || state[key] === value) return;
    await run("/panel", action, () => {});
    if (client === source) publish(status());
  }

  function tick(cfg, s) {
    if (!settings.enabled || settings.destination !== destination(cfg) || cfg.topic === settings.topic) return;
    if (client) return publish(s);
    const {server, user, password} = broker(cfg);
    const next = mqtt.connect(server, { username:user, password, clientId:id, connectTimeout:8000,
      reconnectPeriod:5000, resubscribe:false, queueQoSZero:false,
      will:{topic:paths.availability, payload:"offline", qos:1, retain:true} });
    client = next;
    next.on("close", () => { if (next === client) failed = true; });
    next.on("error", () => { if (next === client) failed = true; });
    next.on("connect", () => {
      if (next !== client) return;
      failed = false;
      const topics = settings.control ? [...paths.commands] : [];
      if (settings.discovery) topics.push("homeassistant/status");
      if (topics.length) next.subscribe(topics, (error, granted) => {
        if (next === client && (error || granted?.some(entry => entry.qos > 2))) failed = true;
      });
      publish(status(), true);
    });
    next.on("message", (...args) => {
      receive(next, ...args).catch(() => { if (next === client) failed = true; });
    });
  }

  async function stop({clear = false, keepDiscovery = false} = {}) {
    const old = client;
    client = undefined;
    failed = false;
    if (!old) return false;
    if (!old.connected) {
      old.end(true);
      return false;
    }
    // Flush retained removals before disconnect, but never block shutdown on a lost broker.
    return new Promise(resolve => {
      const timer = setTimeout(() => { old.end(true); resolve(false); }, 2000);
      if (clear) {
        if (settings.discovery && !keepDiscovery) old.publish(configTopic, "", retained);
        old.publish(paths.state, "", retained);
      }
      old.publish(paths.availability, clear ? "" : "offline", {qos:1, retain:true}, error => {
        clearTimeout(timer);
        // A graceful MQTT disconnect suppresses the retained offline will.
        old.end(!!error);
        resolve(!error);
      });
    });
  }

  async function configure(cfg, data, send) {
    const previous = view(cfg);
    const rename = validIdentity(data?.name, data?.topic) && Object.keys(data).length === 2;
    if (!rename && (!valid(data) || Object.keys(data).length !== flags.length))
      return send(400, "Invalid bridge MQTT settings.");
    const {enabled, discovery, control, name, topic} = {...previous, ...data};
    if ((rename || enabled) && cfg.topic === topic) return send(400, "Use a different base topic.");
    const moving = topic !== previous.topic;
    if (moving && previous.enabled && !previous.connected)
      return send(409, "Reconnect to the broker before changing the base topic.");
    const next = {enabled, discovery, control, name, topic, destination:destination(cfg)};
    write(file, JSON.stringify(next));
    if (rename && !moving) {
      settings = next;
      publish(status(), true);
      return send(200, "Bridge MQTT settings saved.");
    }
    const clear = moving || !enabled || (previous.discovery && (!discovery || control !== previous.control));
    const flushed = await stop({clear, keepDiscovery:moving});
    settings = next;
    paths = topics(topic);
    return send(200, clear && previous.enabled && !flushed
      ? "Broker offline. Remove retained messages manually." : "Bridge MQTT settings saved.");
  }

  return { view, configure, tick, stop, changed:(cfg, next) => destination(cfg) !== destination(next) };
}

module.exports = { create };
