"use strict";

// Both integrations use the same fixed actions. Never accept a dashboard route from a client.
const maintenance = [
  {key:"restart", payload:"PRESS", name:"Restart bridge", path:"/restart", route:"/reboot"},
  {key:"restart_z2m", payload:"PRESS", name:"Restart Zigbee2MQTT", path:"/z2m/restart", route:"/restart"},
  {key:"install_firmware", name:"Firmware update", payload:"INSTALL", path:"/firmware/install", route:"/firmware/install"},
];

// Only these fields may leave the dashboard through either integration.
function health(s) {
  return { phase: s.phase, uptimeSeconds: s.uptime, restarts: s.restarts,
    localBroker: s.broker, zigbeeMqtt: s.zigbeeMqtt, updateTrial: s.updateTrial, updateFailed: s.updateFailed };
}

function system(s) {
  return {
    versions: { bridge: s.release, zigbee2mqtt: s.version, herdsman: s.herdsman },
    cpuPercent: s.cpu, temperatureC: s.temp,
    memoryMiB: { total: s.total, available: s.available },
    storageMiB: { total: s.storage, free: s.free },
    network: { ethernet: !!s.radio?.lan, wifi: !!s.radio?.wifi?.connected,
      clockSynced: !!s.radio?.network?.synced },
  };
}

function updates(s) {
  function schedule(entry) {
    return entry ? { enabled: entry.enabled, time: entry.time, running: entry.running,
      ...(entry.request && {request:entry.request}), ...(entry.offer && {latest:entry.offer.version}) } : null;
  }
  return { trial: s.updateTrial, failed: s.updateFailed, timeZone: s.radio?.network?.zone,
    system: schedule(s.updateSchedule?.system), zigbee2mqtt: schedule(s.updateSchedule?.z2m) };
}

function panel(s) {
  const p = s.panel;
  return { light: p?.led ? p.light : null, volume: p?.speaker ? p.volume : null,
    feedback: p?.key && p.voice ? p.feedback : null, buttonPresses: p?.key ? p.presses : null };
}

function panelAction(values, state) {
  if (!values || typeof values !== "object" || Array.isArray(values) || Object.keys(values).length !== 1) return;
  const [action, value] = Object.entries(values)[0];
  if (state[action] == null) return;
  if (action === "volume" && Number.isInteger(value) && value >= 0 && value <= 100)
    return {action, volume: value};
  if (["light", "feedback"].includes(action) && typeof value === "boolean")
    return {action, enabled: value};
}

module.exports = { maintenance, health, system, updates, panel, panelAction };
