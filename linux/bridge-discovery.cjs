"use strict";
const { maintenance } = require("./bridge-state.cjs");

// Home Assistant device discovery groups every entity under one stable bridge ID.
function discovery(id, state, settings, previous) {
  const topic = state.name;
  const prefix = topic.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || id;
  const components = {};
  function entity(key, platform, name, path, extra = {}) {
    components[key] = { platform, unique_id: id + "_" + key, name,
      default_entity_id: platform + "." + prefix + "_" + key,
      ...(path && {state_topic:topic + "/state", value_template:"{{ value_json." + path + " }}"}), ...extra };
  }
  function metric(key, name, path, unit, deviceClass) {
    entity(key, "sensor", name, path, { unit_of_measurement: unit, device_class: deviceClass,
      entity_category: "diagnostic" });
  }
  metric("cpu", "CPU usage", "system.cpuPercent", "%");
  metric("temperature", "Chip temperature", "system.temperatureC", "°C", "temperature");
  metric("memory", "Available memory", "system.memoryMiB.available", "MiB", "data_size");
  metric("storage", "Free storage", "system.storageMiB.free", "MiB", "data_size");
  metric("uptime", "Uptime", "health.uptimeSeconds", "s", "duration");
  entity("gateway", "sensor", "Gateway", "health.phase", {entity_category:"diagnostic"});
  entity("firmware", "sensor", "Firmware", "system.versions.bridge", {entity_category:"diagnostic"});
  if (settings.control) {
    for (const [key, name] of [["light", "Status light"], ["feedback", "Read IP address on tap"]]) {
      if (state.panel[key] == null) continue;
      entity(key, "switch", name, "panel." + key, {
        command_topic: topic + "/set/" + key, entity_category: "config",
        value_template: "{{ 'ON' if value_json.panel." + key + " else 'OFF' }}",
      });
    }
    if (state.panel.volume != null)
      entity("volume", "number", "Speaker volume", "panel.volume", {command_topic: topic + "/set/volume",
        min:0, max:100, step:1, unit_of_measurement:"%", entity_category:"config"});
  }
  if (!settings.control && previous?.control) {
    components.light = {platform:"switch"};
    components.feedback = {platform:"switch"};
    components.volume = {platform:"number"};
  }
  for (const {key, name, payload} of maintenance) {
    const command = {command_topic:topic + "/set/" + key, retain:false, entity_category:"config"};
    if (key === "install_firmware") {
      entity(key, "update", name, null, {device_class:"firmware", state_topic:topic + "/state",
        value_template:"{{ value_json.firmware | to_json }}",
        ...(settings.maintenance && {...command, payload_install:payload})});
    } else if (settings.maintenance) {
      entity(key, "button", name, null, {...command, payload_press:payload, device_class:"restart"});
    } else if (previous?.maintenance) components[key] = {platform:"button"};
  }
  const version = state.system.versions.bridge;
  return { device: {identifiers:[id], name:state.name, manufacturer:"SONOFF",
    model:"Bridge-MT", sw_version:version}, origin:{name:"SolioBridge", sw_version:version},
    availability:[{topic:topic + "/availability"}], components };
}

module.exports = { discovery };
