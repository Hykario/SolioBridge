"use strict";

window.createRadioUI = function ({ $, put, message, confirmAction, session, refresh, updateRestart }) {
  let state,
    lastScan = 0,
    radioBusy = false,
    wifiList = "",
    bleList = "";
  const renderCpu = window.createCpuPower?.({ $, put, send: radioAction });
  const ipv4 = window.createIPv4Editor({
    $,
    put,
    send: radioAction,
    state: () => state,
    available: () => session.online && !session.setupOnly && !radioBusy,
  });

  function visit(tab, previous) {
    if (tab === "network") {
      if (previous !== tab) lastScan = 0;
      scanWhenVisible();
    } else $("wifiPassword").value = "";
    if (tab !== "bluetooth" && $("btKey")) $("btKey").value = "";
  }

  function wifiChoice() {
    const choice = $("wifiSsid").selectedOptions[0];
    if (choice?.value === "manual") return { ssid: $("wifiHidden").value, security: $("wifiSecurity").value };
    return { ssid: choice?.dataset.ssid, security: choice?.dataset.security };
  }
  function wifiFields() {
    const manual = $("wifiSsid").value === "manual",
      { security } = wifiChoice(),
      secret = ["WPA2", "WPA3"].includes(security);
    $("wifiManual").hidden = !manual;
    $("wifiHidden").required = manual;
    $("wifiSecret").hidden = !secret || (session.setupOnly && radioBusy);
    $("wifiPassword").required = secret;
    if (!secret) $("wifiPassword").value = "";
    $("wifiConnect").disabled = radioBusy || !(secret || security === "Open");
  }
  function networks(w) {
    const select = $("wifiSsid"),
      list = JSON.stringify(w.networks);
    if (list !== wifiList) {
      wifiList = list;
      const previous = select.value,
        selected = select.selectedOptions[0],
        seen = new Set();
      const choices = [new Option("Choose a network", "")];
      for (const n of [...w.networks].sort((a, b) => b.signal - a.signal)) {
        const id = JSON.stringify([n.ssid, n.security]);
        if (!n.ssid || seen.has(id)) continue;
        seen.add(id);
        const option = new Option(n.ssid + " · " + tr(n.security), id);
        option.dataset.ssid = n.ssid;
        option.dataset.security = n.security;
        option.disabled = !["WPA2", "WPA3", "Open"].includes(n.security);
        choices.push(option);
      }
      // A scan can briefly miss an AP. Don't erase the user's selection
      // or the password they are typing when the next results arrive.
      if (selected?.dataset.ssid && !seen.has(previous)) {
        seen.add(previous);
        choices.push(selected);
      }
      choices.push(new Option("Other network…", "manual"));
      select.replaceChildren(...choices);
      select.value = previous === "manual" || seen.has(previous) ? previous : "";
      if (previous !== select.value) $("wifiPassword").value = "";
    }
    const choice = wifiChoice();
    const changeIP = state.radio.ipv4?.wlan0?.mode === "static" && choice.ssid && choice.ssid !== w.saved;
    put(
      "wifiHint",
      changeIP
        ? "Switching networks resets Wi-Fi addressing to DHCP."
        : w.scanning
          ? "Scanning for networks…"
          : select.length === 2
            ? "No networks found."
            : "",
    );
    wifiFields();
  }
  function devices(bt) {
    const list = JSON.stringify(bt.devices);
    if (list === bleList) return;
    bleList = list;
    $("btDevices").replaceChildren();
    const names = new Set(),
      repeated = new Set();
    for (const d of bt.devices) {
      if (names.has(d.name)) repeated.add(d.name);
      names.add(d.name);
    }
    for (const d of [...bt.devices].sort((a, b) => b.rssi - a.rssi)) {
      const row = document.createElement("li"),
        name = document.createElement("bdi");
      row.className = "row";
      name.textContent = d.name ? d.name + (repeated.has(d.name) ? " · " + d.address : "") : d.address;
      row.append(name);
      $("btDevices").append(row);
    }
  }
  function render(current) {
    state = current;
    const r = state.radio;
    renderCpu?.(state.persistent && !session.setupOnly ? r?.cpu : undefined);
    $("radios").hidden = $("lanStatus").hidden = !r;
    if (!session.setupOnly) ipv4.render(r?.ipv4);
    if (!r) return;
    if (!session.setupOnly) window.renderNetwork?.(r, radioAction, state.dns);
    const w = r.wifi,
      bt = r.bluetooth,
      ap = w.enabled && w.setup && !r.lan && !w.connected;
    function status(id, text, active) {
      if ($(id).textContent !== text) put(id, text);
      $(id).classList.toggle("paused", !active);
    }
    status("lanStatus", r.lan ? "Cable connected" : "Cable disconnected", r.lan);
    for (const [prefix, radio] of [
      ["wifi", w],
      ["bt", bt],
    ]) {
      if (!radio) continue;
      $(prefix + "Enabled").checked = radio.enabled;
      $(prefix + "Enabled").disabled = radioBusy || !radio.available;
      $(prefix + "Error").hidden = !radio.error;
      if ($(prefix + "Error").textContent !== (radio.error || "")) put(prefix + "Error", radio.error || "");
    }
    status(
      "wifiStatus",
      !w.available
        ? "Unavailable"
        : !w.enabled
          ? "Off"
          : w.connected
            ? "Connected"
            : ap
              ? "Setup network active"
              : w.associated
                ? "Waiting for an IPv4 address"
                : "Not connected",
      w.connected,
    );
    $("apNotice").hidden = !ap;
    put("apName", w.apName || "");
    $("wifiNetworks").hidden = !w.available || !w.enabled;
    const name = session.setupOnly ? "" : w.connected ? w.ssid : w.saved;
    $("wifiDetails").hidden = !name && !w.ip;
    $("wifiNameLabel").hidden = $("wifiName").hidden = !name;
    put("wifiNameLabel", w.connected ? "Network" : "Saved network");
    put("wifiName", name || "—");
    put("wifiIP", w.ip || "—");
    $("wifiIPLabel").hidden = $("wifiIP").hidden = !w.ip;
    $("wifiScan").disabled = w.scanning || radioBusy;
    $("wifiForget").hidden = !w.saved;
    $("wifiForget").disabled = radioBusy;
    if ($("wifiNetworks").hidden) $("wifiPassword").value = "";
    else networks(w);
    if (session.setupOnly) return scanWhenVisible();
    const count = bt.devices.length;
    status(
      "btStatus",
      !bt.available
        ? "Unavailable"
        : !bt.enabled
          ? "Off"
          : bt.scanning
            ? "Scanning…"
            : count + (count === 1 ? " device" : " devices"),
      bt.enabled && bt.available,
    );
    $("btDiscovery").hidden = !bt.enabled || !bt.available;
    $("btEnabled").disabled = bt.scanning || radioBusy || !bt.available;
    $("btScan").disabled = bt.scanning || radioBusy;
    devices(bt);
    window.renderSensors?.(bt, state.sensors, radioAction);
    scanWhenVisible();
  }
  function scanWhenVisible() {
    const { online, busy, tab } = session;
    const w = state?.radio?.wifi;
    if (
      tab !== "network" ||
      document.hidden ||
      !online ||
      busy ||
      radioBusy ||
      ipv4.pending ||
      !w?.available ||
      !w.enabled ||
      w.scanning ||
      Date.now() - lastScan < 20000
    )
      return;
    radioAction({ action: "scan" }, true);
  }
  function lockControls(locked) {
    radioBusy = locked;
    updateRestart();
    const selector = ':is(#radios,#localNetwork,#cpuPower,[data-view="bluetooth"]) :is(button,input,select)';
    for (const control of document.querySelectorAll(selector)) control.disabled = locked;
  }

  async function radioAction(body, automatic = false) {
    const { online } = session;
    if (!online || !state?.radio) return message("Use the secure SolioBridge connection.");
    if (radioBusy || (session.setupOnly && !["scan", "connect"].includes(body.action))) return;
    if (body.action === "scan") lastScan = Date.now();
    const joining = session.setupOnly && body.action === "connect";
    if (joining) {
      $("wifiPassword").value = "";
      $("wifiSecret").hidden = true;
      $("wifiResult").hidden = false;
      put("wifiResult", "Joining Wi-Fi…");
    }
    if (!automatic) {
      lockControls(true);
      $("matterPage").disabled = true;
      message("Working…");
    }
    try {
      const response = await fetch("/radio", {
        method: "POST",
        redirect: "error",
        mode: "same-origin",
        signal: AbortSignal.timeout(30000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!automatic) message(result);
      if (joining && !response.ok) $("wifiResult").hidden = true;
      if (response.ok && ["connect", "forget"].includes(body.action)) {
        $("wifiSsid").value = "";
        $("wifiHidden").value = $("wifiPassword").value = "";
      }
      return response.ok;
    } catch {
      if (!automatic) message("Connection interrupted. Check the bridge’s network address.");
    } finally {
      if (!automatic) {
        lockControls(false);
        render(state);
        await refresh();
        // Lock replacement rows too, until the saved selection has arrived.
        $("matterPage").disabled = radioBusy;
      }
    }
  }
  for (const id of ["wifiSsid", "wifiSecurity"])
    $(id).onchange = () => {
      $("wifiPassword").value = "";
      $("wifiResult").hidden = true;
      networks(state.radio.wifi);
    };
  $("wifiLogin").onsubmit = e => {
    e.preventDefault();
    if (session.tab !== "network" || $("wifiNetworks").hidden || $("wifiConnect").disabled) return;
    const { ssid, security } = wifiChoice();
    if (!ssid || new TextEncoder().encode(ssid).length > 32) return message("Use an SSID of 1–32 bytes.");
    const password = security === "Open" ? "" : $("wifiPassword").value;
    const bytes = new TextEncoder().encode(password).length;
    if (
      security !== "Open" &&
      (bytes < 8 || bytes > 63) &&
      !(security === "WPA2" && /^[\da-f]{64}$/i.test(password))
    ) {
      $("wifiPassword").focus();
      return message(security === "WPA2" ? "Use 8–63 bytes or 64 hexadecimal digits." : "Use 8–63 bytes.");
    }
    radioAction({ action: "connect", ssid, password, security });
  };
  $("wifiEnabled").onchange = () => radioAction({ action: "wifi", enabled: $("wifiEnabled").checked });
  $("btEnabled").onchange = () => radioAction({ action: "bluetooth", enabled: $("btEnabled").checked });
  $("wifiScan").onclick = () => radioAction({ action: "scan" });
  $("btScan").onclick = () => radioAction({ action: "ble-scan" });
  $("wifiForget").onclick = () => {
    const notice =
      state.radio.ipv4?.wlan0?.mode === "static"
        ? "Wi-Fi will disconnect and return to DHCP."
        : "Wi-Fi will disconnect.";
    confirmAction("Forget network?", notice, "Forget network", () => radioAction({ action: "forget" }), true);
  };
  document.addEventListener("visibilitychange", scanWhenVisible);

  return {
    render,
    visit,
    send: radioAction,
    get busy() {
      return radioBusy;
    },
  };
};
