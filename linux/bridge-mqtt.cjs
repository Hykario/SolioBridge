"use strict";
const fs = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const { createHash } = require("node:crypto");
const { broker } = require("./gateway-broker.cjs");
const { discovery } = require("./bridge-discovery.cjs");
const { maintenance, health, system, updates, panel, panelAction } = require("./bridge-state.cjs");

const off = { enabled:false, discovery:false, control:false, maintenance:false };
const flags = Object.keys(off);
const valid = data => data && flags.every(key => typeof data[key] === "boolean") &&
  (data.enabled || (!data.discovery && !data.control && !data.maintenance));
const fingerprint = text => createHash("sha256").update(text).digest("hex");
const destination = cfg => fingerprint(JSON.stringify([cfg.local, broker(cfg).server]));
const retained = {retain:true};

function validName(name) {
  return typeof name === "string" && name.length <= 64 && name.trim() === name &&
    /^[\p{L}\p{M}\p{N} _.-]+$/u.test(name) && name !== "homeassistant";
}

function topics(base) {
  return {availability:base + "/availability", state:base + "/state",
    commands:["light", "feedback", "volume"].map(key => base + "/set/" + key),
    buttons:new Map(maintenance.map(item => [base + "/set/" + item.key, item]))};
}

function create({ file, write, mqtt, mac, run, status, now = Date.now }) {
  if (!/^([a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(mac)) return null;
  const id = "soliobridge_" + fingerprint(mac.toLowerCase()).slice(0, 12);
  const configTopic = "homeassistant/device/" + id + "/config";
  const defaults = {topic:id, maintenance:false};
  let settings = {...off, ...defaults}, client, last = "", due = 0, failed = false;
  try {
    const saved = {...defaults, ...JSON.parse(fs.readFileSync(file, "utf8"))};
    if (valid(saved) && validName(saved.topic) && typeof saved.destination === "string")
      settings = saved;
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Bridge MQTT settings unavailable.");
  }

  let paths = topics(settings.topic);

  function view(cfg) {
    const active = settings.destination === destination(cfg) ? settings : off;
    return { enabled:active.enabled, discovery:active.discovery, control:active.control, maintenance:active.maintenance,
      topic:settings.topic, connected:active.enabled && !!client?.connected, failed };
  }

  function publish(s, announce = false, previous) {
    if (!client?.connected) return;
    const state = { name:settings.topic, health:health(s), system:system(s), updates:updates(s), panel:panel(s) };
    const firmware = s.updateSchedule?.system;
    state.firmware = {installed_version:s.release, latest_version:firmware?.offer?.version,
      release_url:firmware?.offer?.url, title:"SolioBridge", in_progress:!!firmware?.running};
    const signature = JSON.stringify([state.panel, s.phase, s.broker, s.zigbeeMqtt, state.updates, state.system.network]);
    if (!announce && signature === last && now() < due) return;
    last = signature;
    due = now() + 30000;
    if (announce && settings.discovery)
      client.publish(configTopic, JSON.stringify(discovery(id, state, settings, previous)), retained);
    client.publish(paths.state, JSON.stringify(state), retained);
    if (announce) client.publish(paths.availability, "online", retained);
  }

  async function receive(source, topic, bytes, packet) {
    if (client !== source || !source.connected || packet.retain || bytes.length > 12) return;
    const text = bytes.toString();
    if (settings.discovery && topic === "homeassistant/status" && text === "online")
      return publish(status(), true);
    const button = paths.buttons.get(topic);
    if (button && settings.maintenance) {
      if (text !== button.payload || packet.dup) return;
      await run(button.route, {}, code => {
        if (client !== source || !source.connected) return;
        const result = code === 200 || code === 202 ? "accepted" : "busy";
        source.publish(settings.topic + "/result", JSON.stringify({command:button.key, result}), {retain:false});
      });
      if (client === source) publish(status());
      return;
    }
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
      if (settings.maintenance) topics.push(...paths.buttons.keys());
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
        if (settings.discovery && !keepDiscovery) old.publish(configTopic, "", {qos:1, retain:true});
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
    const rename = typeof data?.updateEntityIds === "boolean" && Object.keys(data).length === 2 &&
      typeof data.friendlyName === "string";
    if (!rename && (!valid(data) || Object.keys(data).length !== flags.length))
      return send(400, "Invalid bridge MQTT settings.");
    const {enabled, discovery, control, maintenance:allowMaintenance} = rename ? previous : data;
    const topic = rename ? data.friendlyName : previous.topic;
    if (!validName(topic) || ((rename || enabled) && cfg.topic === topic))
      return send(400, "Choose a different friendly name.");
    const resetIds = rename && data.updateEntityIds;
    if (resetIds && !discovery) return send(400, "Enable Home Assistant discovery first.");
    if (rename && previous.enabled && !previous.connected)
      return send(409, "Reconnect to the broker before renaming.");
    if (rename && topic === previous.topic && !resetIds) return send(200, "Bridge MQTT settings saved.");
    const next = {enabled, discovery, control, maintenance:allowMaintenance, topic, destination:destination(cfg)};
    write(file, JSON.stringify(next));
    const removed = discovery && previous.discovery &&
      ((previous.control && !control) || (previous.maintenance && !allowMaintenance));
    if (removed && client?.connected) {
      // Remove only the affected HA components while keeping all other registry entries intact.
      settings = next;
      publish(status(), true, previous);
    }
    const clear = rename || !enabled || (previous.discovery && !discovery);
    const flushed = await stop({clear, keepDiscovery:rename && !resetIds});
    // Like Zigbee2MQTT, give Home Assistant time to remove entities before rediscovery.
    if (resetIds && flushed) await delay(2000);
    settings = next;
    paths = topics(topic);
    return send(200, (clear || removed) && previous.enabled && !flushed
      ? "Broker offline. Remove retained messages manually." : "Bridge MQTT settings saved.");
  }

  return { view, configure, tick, stop, changed:(cfg, next) => destination(cfg) !== destination(next) };
}

module.exports = { create };
