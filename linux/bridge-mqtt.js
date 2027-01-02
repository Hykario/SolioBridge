"use strict";

window.createBridgeMqttUI = function ({ $, action, session, message }) {
  const enabled = $("bridgePublish"), discovery = $("bridgeDiscovery"), control = $("bridgeControl");
  const form = $("bridgeIdentity"), name = $("bridgeName"), topic = $("bridgeTopic");
  let current, pending = false, editing = false;

  function indicator(id, state) {
    const label = $(id);
    const value = session.online ? state : "Offline";
    if (label.textContent !== tr(value)) label.textContent = tr(value);
    label.classList.toggle("paused", value !== "Connected");
  }

  function draft() {
    const m = current.bridgeMqtt;
    editing = name.value !== m.name || topic.value !== m.topic;
    $("bridgeIdentityActions").hidden = !editing;
    $("bridgeTopicHint").hidden = topic.value === m.topic;
  }

  function draw() {
    indicator("mqttStatus", current?.zigbeeMqtt || "Unavailable");
    const m = current?.bridgeMqtt;
    $("bridgeMqtt").hidden = !current?.persistent || !m;
    if (!m) return;
    indicator("bridgeMqttStatus", !m.enabled ? "Off" : m.connected ? (m.failed ? "Check broker access" : "Connected")
      : m.failed ? "Not connected" : "Connecting");
    $("bridgeMqttHint").textContent = tr(current.config.local ? "The local broker is only accessible on the bridge."
      : "Publish bridge status to the saved broker.");
    const locked = pending || !!current.updateTrial || !session.online;
    enabled.disabled = discovery.disabled = control.disabled = locked;
    for (const field of form.elements) field.disabled = locked;
    if (pending) return;
    enabled.checked = m.enabled;
    discovery.checked = m.discovery;
    control.checked = m.control;
    $("bridgeMqttOptions").hidden = !m.enabled;
    if (!editing) {
      name.value = m.name;
      topic.value = m.topic;
    }
    draft();
  }

  async function save(data) {
    if (pending || session.busy || !session.online || current.updateTrial) return draw();
    pending = true;
    draw();
    try { await action("bridge-mqtt", data); }
    finally { pending = false; draw(); }
  }

  form.oninput = draft;
  form.onreset = event => {
    event.preventDefault();
    editing = false;
    draw();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!editing) return;
    if (!name.value.trim()) return message("Enter a bridge name.");
    if (!/^[A-Za-z0-9_-]+$/.test(topic.value)) return message("Use letters A-Z, numbers, underscores or hyphens.");
    if (topic.value === "homeassistant" || topic.value === current.config.topic) return message("Use a different base topic.");
    name.value = name.value.trim();
    return save({name:name.value, topic:topic.value});
  };
  enabled.onchange = discovery.onchange = control.onchange = () => save({
    enabled:enabled.checked, discovery:enabled.checked && discovery.checked,
    control:enabled.checked && control.checked,
  });
  return {render(state) { current = state; draw(); }, offline:draw};
};
