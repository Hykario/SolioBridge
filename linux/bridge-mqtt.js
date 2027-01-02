"use strict";

window.createBridgeMqttUI = function ({ $, action, session }) {
  const enabled = $("bridgePublish"), discovery = $("bridgeDiscovery"), control = $("bridgeControl");
  let current, pending = false;
  function draw() {
    const m = current?.bridgeMqtt;
    $("bridgeMqtt").hidden = !current?.persistent || !m;
    if (!m) return;
    const label = $("bridgeMqttStatus");
    label.textContent = tr(!m.enabled ? "Off" : m.failed ? "Check broker access" : m.connected ? "Online" : "Waiting");
    label.classList.toggle("paused", !m.connected || m.failed);
    $("bridgeTopic").textContent = m.topic;
    $("bridgeMqttHint").textContent = tr(current.config.local ? "The local broker is only accessible on the bridge."
      : "Publish bridge status to the saved broker.");
    enabled.disabled = discovery.disabled = control.disabled = pending || !!current.updateTrial;
    if (pending) return;
    enabled.checked = m.enabled;
    discovery.checked = m.discovery;
    control.checked = m.control;
    $("bridgeMqttOptions").hidden = !m.enabled;
  }
  async function change() {
    if (pending || session.busy || !session.online) return draw();
    const data = { enabled:enabled.checked, discovery:enabled.checked && discovery.checked,
      control:enabled.checked && control.checked };
    pending = true;
    draw();
    try { await action("bridge-mqtt", data); }
    finally { pending = false; draw(); }
  }
  enabled.onchange = discovery.onchange = control.onchange = change;
  return {render(state) { current = state; draw(); }};
};
