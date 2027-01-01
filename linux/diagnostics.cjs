"use strict";
// The Bridge-MT kernel reports the SSD2355 die temperature in whole °C.
function chipTemperature(read) {
  try {
    const sample = /^Temperature (-?\d{1,3})$/.exec(read("/sys/class/sstar/msys/TEMP_R").trim());
    return sample ? Number(sample[1]) : null;
  } catch {
    return null;
  }
}
// Only emit bounded counters, known service states and categorized events.
// Free-form device, MQTT, Wi-Fi and process output never enters this report.
const events = [
  [/Zigbee2MQTT started!/, "Gateway started"],
  [/Starting zigbee-herdsman/, "Radio initialization"],
  [/Onboarding page is available/, "Setup ready"],
  [/Zigbee2MQTT exited/, "Gateway exited"],
  [/Broker exited/, "Broker exited"],
  [/restart limit|retries paused/i, "Restart limit"],
  [/probe failed/i, "Broker probe failed"],
  [/failed|error|unavailable|denied/i, "Error"],
  [/warn/i, "Warning"],
  [/Persistent storage mounted/, "Storage ready"],
  [/Button pressed/, "Button pressed"],
];
const known = (value, list) => list.includes(value) ? value : "Unknown";
function report(s) {
  const recent = s.logs.slice(-120).map(line => {
    const [time, source] = /^(\d\d:\d\d:\d\d) {2}(Z2M|MQTT|Panel|Radio) {2}/.exec(line)?.slice(1) ||
      [/^\d\d:\d\d:\d\d/.exec(line)?.[0], "System"];
    const event = events.find(([pattern]) => pattern.test(line))?.[1] || "Activity";
    return { time, source, event };
  });
  const counters = {};
  for (const field of ["uptime", "restarts", "brokerRestarts", "free", "available", "peak", "total"])
    if (Number.isSafeInteger(s[field])) counters[field] = s[field];
  return {
    format: "soliobridge-diagnostics-1",
    board: s.board ? "Bridge-MT V1.1" : "Lab",
    // The full build ID incorporates the per-device certificate and MACs.
    build: s.board ? "personalized" : "virtual",
    software: require("./build-id.cjs")(),
    chipTemperatureC: s.board && Number.isSafeInteger(s.temp) ? s.temp : null,
    node: process.version,
    zigbee2mqtt: /^\d+\.\d+\.\d+$/.test(s.version) ? s.version : "Unknown",
    persistent: s.persistent === true,
    gateway: known(s.phase, ["Stopped", "Running", "Starting", "Configuration error", "Stopping",
      "Opening radio", "Setup ready", "Radio unavailable", "Restart limit", "Retry in 3s", "Retry in 10s", "Retry in 30s"]),
    broker: known(s.broker, ["Online", "Starting", "Retrying", "Failed", "Off"]),
    counters, recent,
  };
}
module.exports = { report, chipTemperature };
