"use strict";

window.createBridgeMqttUI = function ({ $, action, session }) {
  const enabled = $("bridgePublish"), discovery = $("bridgeDiscovery"), control = $("bridgeControl");
  const maintenance = $("bridgeMaintenance");
  const dialog = $("renameDialog"), name = $("bridgeName"), ids = $("renameIds");
  let current, pending = false;

  function notice(text) {
    $("renameError").hidden = !text;
    $("renameError").textContent = tr(text);
  }

  function indicator(id, state) {
    const label = $(id);
    const value = session.online ? state : "Offline";
    if (label.textContent !== tr(value)) label.textContent = tr(value);
    label.classList.toggle("paused", value !== "Connected");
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
    enabled.disabled = discovery.disabled = control.disabled = maintenance.disabled = locked;
    $("renameBridge").disabled = $("confirmRename").disabled = name.disabled = ids.disabled = locked;
    $("cancelRename").disabled = pending;
    $("renameDiscovery").hidden = !m.discovery;
    if (!m.discovery) ids.checked = false;
    $("renameWarning").hidden = !ids.checked;
    if (pending) return;
    enabled.checked = m.enabled;
    discovery.checked = m.discovery;
    $("bridgeDiscoveryHint").hidden = !m.discovery;
    control.checked = m.control;
    maintenance.checked = m.maintenance;
    $("bridgeMqttOptions").hidden = !m.enabled;
    $("bridgeFriendlyName").textContent = m.topic;
  }

  async function save(data) {
    if (pending || session.busy || !session.online || current.updateTrial) return draw();
    pending = true;
    draw();
    try { return await action("bridge-mqtt", data); }
    finally { pending = false; draw(); }
  }

  $("renameBridge").onclick = () => {
    name.value = current.bridgeMqtt.topic;
    ids.checked = false;
    $("renameWarning").hidden = true;
    notice("");
    dialog.showModal();
    name.select();
  };
  $("cancelRename").onclick = () => dialog.close();
  dialog.oncancel = event => { if (pending) event.preventDefault(); };
  ids.onchange = () => { $("renameWarning").hidden = !ids.checked; };
  $("renameForm").onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    const friendlyName = name.value.trim();
    if (!friendlyName) return notice("Enter a friendly name.");
    notice("");
    const response = await save({friendlyName, updateEntityIds:ids.checked});
    if (response?.ok) dialog.close();
    else notice(response?.result || "Gateway unavailable.");
  };
  enabled.onchange = discovery.onchange = control.onchange = maintenance.onchange = () => save({
    enabled:enabled.checked, discovery:enabled.checked && discovery.checked,
    control:enabled.checked && control.checked, maintenance:enabled.checked && maintenance.checked,
  });
  return {render(state) { current = state; draw(); }, offline:draw};
};
