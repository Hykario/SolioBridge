"use strict";

window.dashboard = (() => {
  const $ = id => document.getElementById(id),
    form = $("settings"),
    field = k => form.elements.namedItem(k);
  const base = Number(location.port) - 1,
    wired = location.protocol === "https:" && !location.port,
    setupHost = wired && location.hostname === "192.168.4.1";
  let board = wired,
    setupOnly = setupHost,
    state,
    busy = false,
    restarting = false,
    paused = false,
    notice;
  const put = (id, text) => {
    $(id).textContent = text;
  };
  $("language").value = document.documentElement.lang;
  $("language").onchange = () => window.setLanguage($("language").value);
  function setProfile(isBoard) {
    board = isBoard;
    document.documentElement.classList.toggle("board", board);
    document.documentElement.classList.toggle("setup", setupOnly);
    if (board) $("tcp")?.remove();
    put("diskLabel", board ? "App data" : "Data disk");
    $("open").href = board
      ? "https://" + location.hostname + ":8080/"
      : "http://" + location.hostname + ":" + base + "/";
  }

  function message(text) {
    clearTimeout(notice);
    put("message", text);
    notice = setTimeout(() => put("message", ""), 6500);
  }

  function confirmAction(title, description, label, run, destructive = false) {
    const dialog = $("confirmation");
    put("confirmTitle", title);
    put("confirmText", description);
    put("confirmAction", label);
    $("confirmAction").className = destructive ? "danger" : "primary";
    dialog.returnValue = "";
    dialog.onclose = () => {
      if (dialog.open) return;
      dialog.onclose = null;
      if (dialog.returnValue === "accept") run();
    };
    dialog.showModal();
  }

  function theme(dark) {
    document.documentElement.classList.toggle("dark", dark);
    $("theme").checked = dark;
    localStorage.setItem("theme", dark ? "dark" : "light");
  }
  theme(localStorage.getItem("theme") === "dark");
  $("theme").onchange = () => theme($("theme").checked);
  function updateOptions() {
    const local = field("local").checked,
      mode = field("mode").value;
    $("external").hidden = local;
    $("discovery").hidden = $("topicRow").hidden = mode === "tcp";
    $("static").hidden = field("network").value === "dhcp";
    field("password").disabled = field("clear").checked;
  }
  form.onchange = updateOptions;

  let entries = [],
    online = false;
  // Give the controls live, read-only access to the current profile and request state.
  const session = {
    get board() {
      return board;
    },
    get setupOnly() {
      return setupOnly;
    },
    get online() {
      return online;
    },
    get busy() {
      return busy;
    },
    get tab() {
      return sidebar.tab;
    },
  };
  const radio = wired
    ? window.createRadioUI({
        $,
        put,
        message,
        confirmAction,
        refresh,
        updateRestart,
        session,
      })
    : null;
  const ssh = window.createSshUI?.({ send: radio?.send, message });
  const api = window.createApiUI?.({ $, message, confirmAction, refresh });
  const bridgeMqtt = window.createBridgeMqttUI?.({ $, action, session });
  const cpuLive = window.createCpuLive?.({ $, put, session, cpuReadings });
  const sidebar = window.createNavigation({
    $,
    put,
    session,
    onChange(tab, previous) {
      radio?.visit(tab, previous);
      cpuLive?.sync();
      if (tab !== "security") {
        if (!$("adminEditor").hidden) $("adminBtn").click();
        ssh?.leave();
        api?.leave();
      }
      renderLogs();
    },
  });

  function updateRestart() {
    const radioBusy = radio?.busy;
    const switching = !online || busy || restarting || state?.phase === "Stopping";
    $("service").disabled = $("restart").disabled = switching;
    const reason = restarting
      ? "Restarting bridge…"
      : !online
        ? "Reconnect to restart the bridge."
        : !wired || setupOnly || !board
          ? "Restart requires a secure dashboard connection."
          : state?.persistent !== true
            ? "Restart is unavailable during a RAM trial."
            : busy || radioBusy
              ? "Wait for the current action to finish."
              : "";
    const button = $("reboot"),
      hint = $("rebootReason");
    button.disabled = !!reason;
    button.title = tr(reason || "Restart bridge");
    hint.hidden = !reason || !$("ramWarning").hidden || ((busy || radioBusy) && !restarting);
    const description = tr(reason);
    if (hint.textContent !== description) hint.textContent = description;
  }
  $("reboot").onclick = () => {
    confirmAction("Restart bridge?", "Both web apps will disconnect.", "Restart", () => {
      if (!$("reboot").disabled) action("reboot");
    });
  };

  $("filter").oninput = renderLogs;
  function renderLogs() {
    const { tab } = sidebar;
    const query = tab === "activity" ? $("filter").value.toLowerCase() : "";
    const lines = entries
      .map(line => {
        const [stamp, ...rest] = line.split("  ");
        const service = ["MQTT", "Z2M", "SSH"].includes(rest[0]) ? rest.shift() : "System";
        return [stamp, service, rest.join("  ")];
      })
      .filter(parts => parts.join(" ").toLowerCase().includes(query))
      .slice(tab === "diagnostics" ? -5 : 0)
      .reverse();
    $("logs").replaceChildren();
    for (const [stamp, service, text] of lines) {
      const row = $("logs").insertRow(),
        time = document.createElement("time");
      time.textContent = stamp;
      row.insertCell().append(time);
      row.insertCell().textContent = service;
      row.insertCell().textContent = text;
    }
    if (!lines.length) {
      const cell = $("logs").insertRow().insertCell();
      cell.colSpan = 3;
      cell.textContent = query ? "No matching events" : "Waiting for events…";
    }
    $("live").checked = !paused;
  }
  setProfile(wired);
  sidebar.navigate();
  function loadSettings(s) {
    const changedProfile = !state || board !== (wired || s.board === true);
    setProfile(wired || s.board === true);
    if (board && s.persistent) $("setupMode")?.remove();
    if (changedProfile) sidebar.navigate();
    for (const [k, v] of Object.entries(s.config)) {
      if (typeof v === "boolean") field(k).checked = v;
      else field(k).value = v;
    }
    field("password").value = "";
    field("clear").checked = false;
    $("clearRow").hidden = !s.hasPassword;
    field("password").placeholder = s.hasPassword ? "Saved · leave blank to keep" : "Optional";
    updateOptions();
  }

  function gatewaySettings() {
    const c = {};
    for (const [k, v] of Object.entries(state.config))
      c[k] = typeof v === "boolean" ? field(k).checked : field(k).value.trim();
    c.password = field("clear").checked ? "" : field("password").value || null;
    return c;
  }

  function metric(id, n, unit, desc, pct) {
    const box = $(id),
      suffix = document.createElement("span");
    suffix.textContent = n === null ? "" : unit;
    box.querySelector("b").replaceChildren(n === null ? "—" : String(n), suffix);
    box.querySelector("small").textContent = desc;
    box.querySelector(".track").classList.toggle("empty", pct === null);
    box.querySelector("i").style.width = Math.max(0, Math.min(100, pct)) + "%";
  }

  function overview(s) {
    const net = s.radio?.network;
    const host = net?.name ? net.name + ".local" : location.hostname;
    put("langValue", $("language").selectedOptions[0].textContent);
    put("hostValue", host);
    put("zoneValue", net?.zone || "—");
    put("zone", net?.zone || "—");
    put("clockTime", net?.clock || "—");
    put("gatewayValue", s.phase);
    put("brokerValue", s.config.local ? s.broker : s.zigbeeMqtt);
    put("volumeValue", !s.panel?.speaker ? "—" : s.panel.volume === 0 ? "Muted" : s.panel.volume + "%");
    put("lightValue", s.panel?.led ? (s.panel.light ? "On" : "Off") : "—");
    put("lanValue", s.radio ? (s.radio.lan ? "Connected" : "Not connected") : s.address || "—");
    put("wifiValue", s.radio?.wifi.connected ? "Connected" : s.radio?.wifi.enabled ? "Not connected" : "Off");
    put("btValue", s.radio?.bluetooth?.enabled ? "On" : "Off");
    $("ramWarning").hidden = !wired || setupOnly || s.persistent !== false;
    $("panelMissing").hidden = !!s.panel;
  }

  const volume = $("volume");
  let queuedVolume;
  function renderSpeaker(p) {
    const level = volume.valueAsNumber;
    volume.style.setProperty("--level", level + "%");
    $("speakerIcon").setAttribute("href", level === 0 ? "#i-silent" : "#i-sound");
    put("level", p.speaker ? level + " %" : "—");
    put("panelSpeaker", !p.speaker ? "Unavailable" : level === 0 ? "Muted" : "");
    $("voiceLabel").hidden = typeof p.voice !== "boolean" || (p.voice && level > 0);
    put("panelVoice", p.voice ? "Muted" : "Unavailable");
    $("beep").disabled = volume.disabled || level === 0;
  }

  function cpuReadings(load, temp, formatted = load) {
    metric("cpu", formatted, "%", "", load);
    if (board) {
      const valid = Number.isSafeInteger(temp);
      put("chipCelsius", valid ? temp : "—");
      put("chipUnit", valid ? " °C" : " " + tr("Unavailable"));
    }
  }

  function render(s) {
    online = true;
    overview(s);
    bridgeMqtt?.render(s);
    const time = [Math.floor(s.uptime / 3600), Math.floor(s.uptime / 60) % 60, s.uptime % 60]
      .map(n => String(n).padStart(2, "0"))
      .join(":");
    const viaWifi =
      s.interface === "wlan0" || (s.radio?.wifi?.connected && s.radio.wifi.ip === location.hostname);
    const address = (viaWifi ? s.radio?.wifi?.ip : s.address) || "—";
    put("ipValue", address);
    put("lab", board ? (viaWifi ? "Wi-Fi" : "Ethernet") : s.fixture ? "Test fixture" : "QEMU lab");
    put("serviceTitle", s.config.mode === "tcp" ? "Network coordinator · TCP" : "Zigbee2MQTT");
    put("zigbeeVersion", s.version);
    $("service").checked = !["Stopped", "Configuration error", "Restart limit", "Radio unavailable"].includes(
      s.phase,
    );
    $("restart").hidden = !$("service").checked;
    const used = s.total - s.available,
      storage = s.storage - s.free;
    if (!cpuLive?.active()) cpuReadings(s.cpu, s.temp);
    metric("memory", used, " MiB", s.available + " MiB available", (100 * used) / s.total);
    metric(
      "disk",
      storage,
      " MiB",
      s.free + " of " + s.storage + " MiB free",
      s.storage ? (100 * storage) / s.storage : null,
    );
    $("temp").hidden = !board;
    put("phase", s.phase);
    const installed = board && s.persistent;
    const configError = installed && s.phase === "Configuration error";
    $("gatewayError").hidden = !configError;
    const ready = s.phase === "Running" || (!installed && s.phase === "Setup ready");
    $("phase").classList.toggle("warn", !ready && !["Listening", "Client attached"].includes(s.phase));
    $("open").hidden = !ready;
    const labRadio = s.fixture && s.config.port === "/tmp/test-radio" ? "Test loopback" : "Not attached";
    const activeIP = s.radio?.ipv4?.[viaWifi ? "wlan0" : "eth0"];
    const facts = {
      Uptime: time,
      "IPv4 address": address,
      Network: (activeIP?.mode || s.network).toUpperCase(),
      DNS: activeIP?.dns || s.dns || "—",
      Radio: board ? s.config.port : labRadio,
      Mosquitto: s.broker,
      "Auto restarts": s.restarts,
      ...(s.panel?.key ? { "Button presses": s.panel.presses } : {}),
    };
    $("facts").replaceChildren();
    for (const [k, v] of Object.entries(facts)) {
      const dt = document.createElement("dt"),
        dd = document.createElement("dd");
      dt.textContent = k;
      dd.textContent = v;
      $("facts").append(dt, dd);
    }
    if (!paused && JSON.stringify(entries) !== JSON.stringify(s.logs)) {
      entries = s.logs;
      renderLogs();
    }
    put("build", s.board ? s.release : s.build);
    if (board) {
      const p = s.panel;
      $("panel").hidden = !p;
      if (p) {
        const reset = {
          holding: "Amber warning · Release now to cancel the reset.",
          release: "Flashing red · Release the button. A second tap confirms the reset.",
          confirm: "Tap once within 15 seconds of releasing to erase SolioBridge data. Wait to cancel.",
          resetting: "Resetting SolioBridge. Leave the power connected.",
        }[p.reset];
        $("resetNotice").hidden = !reset;
        if ($("resetNotice").textContent !== (reset || "")) put("resetNotice", reset || "");
        const names = {
          green: "Green · Running",
          amber: "Amber · Starting or setup",
          red: "Red · Check gateway",
          blue: "Blue · Test",
          off: "Off",
        };
        const colors = { green: "#1eb479", amber: "#eea322", red: "#e54335", blue: "#387df0" };
        $("panelColor").style.background = (p.led && colors[p.color]) || "transparent";
        put(
          "panelLed",
          !p.led
            ? "Unavailable"
            : p.reset === "holding"
              ? "Amber · Reset warning"
              : reset
                ? "Red · Reset"
                : p.testing
                  ? "Testing colors"
                  : names[p.color],
        );
        $("light").checked = p.light;
        $("feedback").checked = p.feedback;
        volume.disabled = !!reset || !p.speaker;
        // Status polling must not move the thumb under the user's pointer.
        if (volume.disabled || (!volume.matches(":active") && queuedVolume === undefined))
          volume.value = p.volume;
        renderSpeaker(p);
        $("cycle").disabled = !!reset || !p.led || p.testing;
        $("light").disabled = !!reset || !p.led;
        $("feedback").disabled = !!reset || !p.key || !p.voice;
      }
      put("diskLabel", s.persistent ? "Persistent data" : "App data in RAM");
      $("backup").disabled = $("restore").disabled = !s.persistent;
      window.renderUpdates?.(s);
      put("wiredAddress", s.address || "—");
      radio?.render(s);
      cpuLive?.sync();
      window.renderMatter?.(s, radio?.send);
      ssh?.render(s);
      api?.render(s);
      return;
    }
    put("slot", s.slot);
    for (const [k, v] of Object.entries({ upgrade: "--z2m", rollback: "--rollback", reuse: "--reuse" }))
      put(k, "python linux/lab.py " + v + (s.fixture ? " --fixture" : ""));
  }
  let requested = 0,
    rendered = 0;
  async function refresh(force = false) {
    const sequence = ++requested;
    try {
      const response = await fetch("/status", { signal: AbortSignal.timeout(6000) });
      if (sequence < rendered) return;
      if (response.status === 401 && wired) return location.reload();
      if (!response.ok) throw Error("Status unavailable");
      const s = await response.json();
      if (sequence < rendered) return;
      rendered = sequence;
      s.interface = response.headers.get("X-Bridge-Interface");
      if (!state && setupHost && !s.radio?.wifi?.setup && s.config) {
        setupOnly = false;
        setProfile(true);
      }
      if (setupOnly) {
        if (!s.radio?.wifi?.setup) throw Error("Setup unavailable");
        state = s;
        online = true;
        radio?.render(s);
        return;
      }
      if (force || !state) loadSettings(s);
      state = s;
      render(s);
    } catch {
      if (sequence < rendered) return;
      rendered = sequence;
      put("phase", "Offline");
      $("temp").hidden = true;
      $("phase").classList.add("warn");
      $("open").hidden = true;
      online = false;
      cpuLive?.sync();
      put("brokerValue", "Offline");
      bridgeMqtt?.offline();
      window.renderMatter?.();
      renderLogs();
    } finally {
      updateRestart();
    }
  }

  async function action(route, body = {}) {
    if (setupOnly) return;
    if (!online) return message("Gateway offline.");
    if (busy || !state) return;
    busy = true;
    updateRestart();
    message("Working…");
    try {
      const response = await fetch("/" + route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (route === "reboot" && response.ok) restarting = true;
      if (route === "password" && response.ok) return location.replace("/");
      if (["backup", "diagnostics"].includes(route) && response.ok) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(
          new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
        );
        a.download = "soliobridge-" + route + ".json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        message(
          route === "backup" ? "Backup downloaded. Keep this file private." : "Diagnostics downloaded.",
        );
      } else message(result);
      if (!["shutdown", "reboot"].includes(route))
        await refresh(response.ok && ["restore", "apply"].includes(route));
      return {ok:response.ok, result};
    } catch {
      message("Gateway unavailable.");
    } finally {
      busy = false;
      updateRestart();
      if (queuedVolume !== undefined) {
        const level = queuedVolume;
        queuedVolume = undefined;
        if (!volume.disabled) await action("panel", { action: "volume", volume: level });
      }
    }
  }
  form.onsubmit = e => {
    const { tab } = sidebar;
    e.preventDefault();
    if (!["gateway", "mqtt"].includes(tab) && (board || tab !== "network")) return;
    for (const input of form.querySelectorAll("#gateway input[required], #mqtt input[required]")) {
      if (!input.value.trim() && !input.closest("#topicRow[hidden], #external[hidden]")) {
        location.hash = input.closest("#mqtt") ? "mqtt" : "gateway";
        const advanced = input.closest("details");
        if (advanced) advanced.open = true;
        setTimeout(() => {
          input.focus();
          input.reportValidity();
        }, 50);
        return;
      }
    }
    if (!state) return;
    action("apply", gatewaySettings());
  };
  $("test").onclick = () => state && action("test", gatewaySettings());
  $("live").onchange = () => {
    paused = !$("live").checked;
    if (!paused && state) entries = state.logs;
    renderLogs();
  };
  $("adminBtn").onclick = () => {
    const open = $("adminEditor").hidden;
    $("adminEditor").hidden = !open;
    $("adminBtn").setAttribute("aria-expanded", String(open));
    put("adminBtn", open ? "Cancel" : "Change");
    if (!open) $("credentials").reset();
  };
  $("credentials").onsubmit = e => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.target));
    if (values.password !== values.confirm) return message("The passwords don’t match. Try again.");
    e.target.reset();
    action("password", values);
  };
  for (const id of ["backup", "diagnostics", "restart"]) $(id).onclick = () => action(id);
  $("service").onchange = () => action($("service").checked ? "restart" : "stop");
  for (const id of ["cycle", "beep"]) $(id).onclick = () => action("panel", { action: id });
  volume.oninput = () => renderSpeaker(state.panel);
  volume.onchange = () => {
    if (busy) queuedVolume = volume.valueAsNumber;
    else action("panel", { action: "volume", volume: volume.valueAsNumber });
  };
  for (const id of ["light", "feedback"])
    $(id).onchange = () => action("panel", { action: id, enabled: $(id).checked });
  $("shutdown").onclick = () =>
    confirmAction(
      "Power off VM?",
      "Start it from the host to reconnect.",
      "Power off VM",
      () => action("shutdown"),
      true,
    );
  $("restore").onclick = () => $("upload").click();
  $("upload").onchange = async e => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f || f.size > 8 * 1024 * 1024) return message("Choose a JSON backup up to 8 MiB.");
    try {
      const b = JSON.parse(await f.text());
      confirmAction(
        "Restore backup?",
        "Replaces gateway settings and Zigbee data. Zigbee2MQTT will restart.",
        "Restore",
        () => action("restore", b),
        true,
      );
    } catch {
      message("Invalid JSON backup.");
    }
  };
  refresh();
  setInterval(() => refresh(), 2500);

  return { refresh };
})();
