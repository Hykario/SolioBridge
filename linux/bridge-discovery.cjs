"use strict";

// Home Assistant device discovery groups every entity under one stable bridge ID.
function discovery(id, state, control) {
  const topic = state.name;
  const prefix = topic.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || id;
  const components = {};
  function entity(key, platform, name, path, extra = {}) {
    components[key] = { platform, unique_id: id + "_" + key, name,
      default_entity_id: platform + "." + prefix + "_" + key,
      value_template: "{{ value_json." + path + " }}", ...extra };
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
  if (control) {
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
  const version = state.system.versions.bridge;
  return { device: {identifiers:[id], name:state.name, manufacturer:"SONOFF",
    model:"Bridge-MT", sw_version:version}, origin:{name:"SolioBridge", sw_version:version},
    state_topic:topic + "/state", availability:[{topic:topic + "/availability"}], components };
}

module.exports = { discovery };
