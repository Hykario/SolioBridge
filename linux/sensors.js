"use strict";
window.deSensors = {
  "BTHome sensors":"BTHome-Sensoren",
  "BTHome receiver unavailable.":"BTHome-Empfänger nicht verfügbar.",
  "Scan for nearby BTHome v2 sensors. Saved sensors are scanned automatically.":"Suche nach BTHome-v2-Sensoren. Gespeicherte Sensoren werden automatisch gesucht.",
  "Saving a sensor publishes its readings and address to the configured MQTT broker.":"Beim Speichern werden Messwerte und Adresse an den konfigurierten MQTT-Broker gesendet.",
  "Encrypted":"Verschlüsselt", "Unencrypted":"Unverschlüsselt", "Save sensor":"Sensor speichern",
  "Check the bindkey and supported measurements.":"Prüfe den Bindkey und die unterstützten Messwerte.",
  "Scan again or remove a saved sensor.":"Suche erneut oder entferne einen gespeicherten Sensor.",
  "Bindkey (32 hex digits)":"Bindkey (32 Hex-Zeichen)", "Remove":"Entfernen",
  "Sensor removed.":"Sensor entfernt.", "Sensor saved.":"Sensor gespeichert.",
  "Waiting for a reading":"Warten auf einen Messwert", "Reading rejected":"Messwert abgelehnt",
  "MQTT connected":"MQTT verbunden", "Waiting for MQTT":"Warten auf MQTT",
  "Matter needs persistent storage. Start the bridge from its installed firmware.":"Matter benötigt dauerhaften Speicher. Starte die Bridge mit der installierten Firmware.",
  "This firmware does not include Matter. Install a system update with Matter.":"Diese Firmware enthält kein Matter. Installiere ein Systemupdate mit Matter.",
  "Cannot read the saved Matter settings. Check /data/app/matter.json before restarting.":"Die gespeicherten Matter-Einstellungen sind nicht lesbar. Prüfe /data/app/matter.json vor dem Neustart.",
  "Waiting for gateway settings.":"Warten auf die Gateway-Einstellungen.",
  "Enable “Run Mosquitto on this gateway” in MQTT broker settings and save.":"Aktiviere unter MQTT-Broker „Mosquitto auf diesem Gateway ausführen“ und speichere die Einstellungen.",
  "Matter is not ready to pair.":"Matter ist noch nicht bereit zur Kopplung.",
  "Opening the pairing window…":"Kopplung wird vorbereitet…",
  "Pairing is closed.":"Kopplungsfenster geschlossen.",
  "Starting Matter…":"Matter wird gestartet…",
  "Matter stopped unexpectedly. Retry to restart it without opening pairing.":"Matter wurde unerwartet beendet. Starte Matter erneut, ohne die Kopplung zu öffnen.",
  "Connect the bridge to Ethernet or home Wi-Fi to use Matter.":"Verbinde die Bridge über Ethernet oder dein WLAN, um Matter zu verwenden.",
  "No compatible devices yet. Pair a switch, button or sensor in Zigbee2MQTT or save a BTHome sensor under Bluetooth.":"Noch keine kompatiblen Geräte. Kopple einen Schalter, Taster oder Sensor in Zigbee2MQTT oder speichere einen BTHome-Sensor unter Bluetooth.",
  "Add a device to start Matter.":"Füge ein Gerät hinzu, um Matter zu starten.",
  "Ready to pair. Keep the controller on the same local network.":"Bereit zur Kopplung. Der Controller muss sich im selben lokalen Netzwerk befinden.",
  "Controller paired.":"Controller gekoppelt.",
  "Enter this private code in your Matter controller. Time left":"Gib diesen privaten Code in deinem Matter-Controller ein. Verbleibende Zeit",
  "Check the Matter selection.":"Prüfe die Matter-Auswahl.",
  "Check the network and selected devices.":"Prüfe das Netzwerk und die ausgewählten Geräte.",
  "Matter settings saved.":"Matter-Einstellungen gespeichert.",
  "button":"Taster", "Waiting for a button press":"Warten auf einen Tastendruck",
  "Last action":"Letzte Aktion", "Single press":"Einmal gedrückt", "Double press":"Zweimal gedrückt",
  "Long press":"Lange gedrückt", "event":"Ereignis", "events":"Ereignisse",
  "switch":"Schalter", "temperature":"Temperatur", "humidity":"Luftfeuchtigkeit", "battery":"Batterie",
  "pressure":"Luftdruck", "illuminance":"Beleuchtungsstärke", "motion":"Bewegung", "voltage":"Spannung",
  "moisture":"Feuchtigkeit", "power":"Leistung", "current":"Stromstärke", "energy":"Energie",
  "dewpoint":"Taupunkt", "count":"Zähler", "window":"Fenster", "door":"Tür", "occupancy":"Belegung",
  "presence":"Anwesenheit", "connected":"verbunden", "moving":"in Bewegung", "light":"Licht",
  "heat":"Hitze", "cold":"Kälte", "unlocked":"entriegelt", "wet":"nass", "mass":"Masse",
  "battery_low":"Batterie schwach", "powered":"eingeschaltet", "charging":"Lädt", "safe":"sicher",
  "garage_door":"Garagentor", "carbon_monoxide":"Kohlenmonoxid", "gas_detected":"Gas erkannt",
  "smoke":"Rauch", "vibration":"Vibration", "plug":"Stecker", "problem":"Problem", "tamper":"Manipulation",
  "opening":"Öffnung", "sound":"Geräusch", "running":"läuft", "boolean":"Zustand",
};
(() => {
  const tr = text => window.tr ? window.tr(text) : text;
  const byId = id => document.getElementById(id);
  const create = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  function mount(send) {
    const root = byId("sensors");
    root.innerHTML =
      '<section id="bthome"><hr><h2>BTHome sensors</h2>' +
      '<p class="sub">Scan for nearby BTHome v2 sensors. Saved sensors are scanned automatically.</p>' +
      '<div id="btAdd"><div class="fields"><label>BTHome v2<select id="btSensor"></select></label>' +
      '<label id="btKeyLabel">Bindkey (32 hex digits)<input type="password" maxlength="32" autocomplete="off" id="btKey"></label></div>' +
      '<p class="sub">Saving a sensor publishes its readings and address to the configured MQTT broker.</p>' +
      '<div class="actions"><button type="button" id="btSave">Save sensor</button></div></div>' +
      '<p id="btMqtt" class="sub"></p><div id="btSaved"></div></section>';
    for (const n of root.querySelectorAll("h2,p,label,button"))
      if (n.firstChild?.nodeType === Node.TEXT_NODE) n.firstChild.data = tr(n.firstChild.data);
    byId("btSensor").onchange = () => {
      byId("btKey").value = "";
      byId("btKeyLabel").hidden = byId("btSensor").selectedOptions[0]?.dataset.encrypted !== "true";
    };
    byId("btSave").onclick = () => {
      const bindkey = byId("btKey").value;
      byId("btKey").value = "";
      send({action:"bthome-save", address:byId("btSensor").value, bindkey});
    };
  }
  function options(select, choices) {
    const key = JSON.stringify(choices);
    if (select.dataset.options === key) return;
    select.dataset.options = key;
    const old = select.value, encrypted = select.selectedOptions[0]?.dataset.encrypted;
    select.replaceChildren();
    for (const choice of choices) {
      const opt = new Option(choice.label, choice.id);
      opt.dataset.encrypted = String(!!choice.encrypted);
      select.add(opt);
      if (choice.id === old) opt.selected = true;
    }
    if (select.value !== old || select.selectedOptions[0]?.dataset.encrypted !== encrypted) select.onchange?.();
  }
  function list(target, items, send) {
    const key = JSON.stringify(items);
    if (target.dataset.items === key) return;
    target.dataset.items = key;
    target.replaceChildren();
    for (const {title, detail, remove} of items) {
      const row = create("div", "", "row actions"), body = create("div", "", "sub");
      body.append(create("bdi", title), create("small", detail));
      const button = create("button", tr("Remove"));
      button.type = "button";
      button.onclick = () => send(remove);
      row.append(body, button);
      target.append(row);
    }
  }
  const label = s => s.replace(/ (switch|button|temperature|humidity)$/, (_, type) => " " + tr(type));
  function buttonDetail({press, count}) {
    const actions = {single:"Single press", double:"Double press", hold:"Long press"};
    if (!Object.hasOwn(actions, press) || !count) return tr("Waiting for a button press");
    return tr("Last action") + " · " + tr(actions[press]) + " · " + count + " " + tr(count === 1 ? "event" : "events");
  }
  const device = s => s.address + " · " + tr(s.encrypted ? "Encrypted" : "Unencrypted");
  function format(sensor) {
    if (!sensor.readings) return tr(sensor.error ? "Reading rejected" : "Waiting for a reading");
    return Object.entries(sensor.readings).map(([field, {value, unit}]) => {
      const text = typeof value === "boolean" ? tr(value ? "On" : "Off") : value + " " + unit;
      return field.replace(/^(.+?)(_\d+)?$/, (_, name, suffix) => tr(name) + (suffix || "")) + " " + text;
    }).join(" · ") + " · " + new Date(sensor.at).toLocaleString(document.documentElement.lang);
  }
  window.renderSensors = (bt, state, send) => {
    if (!bt?.bthome || !state) return;
    if (!byId("bthome")) mount(send);
    const {saved, nearby} = bt.bthome;
    byId("bthome").hidden = !bt.enabled && !saved.length;
    byId("btAdd").hidden = !nearby.length || saved.length >= 16;
    byId("btMqtt").hidden = !bt.bthome.error && !saved.length;
    byId("btMqtt").textContent = tr(bt.bthome.error ? "BTHome receiver unavailable." :
      state.mqtt ? "MQTT connected" : "Waiting for MQTT");
    options(byId("btSensor"), nearby.map(s => ({label:device(s), id:s.address, encrypted:s.encrypted})));
    list(byId("btSaved"), saved.map(s => ({title:device(s), detail:format(s),
      remove:{action:"bthome-remove", address:s.address}})), send);
  };
  function matterStatus(state) {
    if (!state) return tr("Gateway offline.");
    if (!state.available) return tr(state.reason);
    if (!state.online) return tr("Connect the bridge to Ethernet or home Wi-Fi to use Matter.");
    if (state.failed) return tr("Matter stopped unexpectedly. Retry to restart it without opening pairing.");
    if (!state.selected.length) {
      if (state.options.length) return tr("Add a device to start Matter.");
      return state.mqtt ? tr("No compatible devices yet. Pair a switch, button or sensor in Zigbee2MQTT or save a BTHome sensor under Bluetooth.") :
        tr("Waiting for MQTT");
    }
    if (state.remaining) {
      if (!state.code) return tr("Opening the pairing window…");
      const time = Math.floor(state.remaining / 60) + ":" + String(state.remaining % 60).padStart(2, "0");
      return tr("Enter this private code in your Matter controller. Time left") + " " + time;
    }
    if (!state.ready) return tr("Starting Matter…");
    return tr(state.paired ? "Controller paired." : "Ready to pair. Keep the controller on the same local network.");
  }
  window.renderMatter = (s, send) => {
    const state = s?.sensors, available = state?.available && !!s.radio;
    const empty = available && !state.selected.length && !state.options.length;
    const active = available && state.online && state.selected.length;
    const pairing = active && !state.failed && state.remaining;
    const status = byId("matterState");
    const text = matterStatus(s?.radio ? state : null);
    if (status.textContent !== text) status.textContent = text;
    status.classList.toggle("error", !!state?.failed);
    const code = byId("matterCode");
    code.hidden = !pairing || !state.code;
    const value = code.hidden ? "" : state.code;
    if (code.textContent !== value) code.textContent = value;
    byId("matterPair").hidden = !active || state.failed || !state.ready || state.paired || !!pairing;
    byId("matterCancel").hidden = !pairing;
    byId("matterRetry").hidden = !active || !state.failed;
    byId("matterSelect").hidden = !available || !!pairing || !state.options.length || state.selected.length >= 16;
    byId("matterDevices").hidden = !available || !!pairing;
    const link = name => byId("matter").querySelector('[data-go="' + name + '"]');
    link("gateway").hidden = link("bluetooth").hidden = !empty || !state.online;
    link("mqtt").hidden = !state?.installed || !s.persistent || s.config.local;
    link("updates").hidden = !state || state.installed || !s.persistent;
    link("network").hidden = !available || state.online;
    if (!available) return;
    byId("matterAdd").onclick = () => send({action:"matter-add", id:byId("matterOptions").value});
    byId("matterPair").onclick = () => send({action:"matter-pair"});
    byId("matterCancel").onclick = () => send({action:"matter-cancel"});
    byId("matterRetry").onclick = () => send({action:"matter-retry"});
    options(byId("matterOptions"), state.options.map(d => ({...d, label:label(d.label)})));
    list(byId("matterDevices"), state.selected.map(d => ({title:label(d.label),
      remove:{action:"matter-remove", id:d.id}})), send);
    // Keep keyboard focus on the selected row when a new press arrives.
    const rows = byId("matterDevices").children;
    state.selected.forEach((item, index) => {
      if (item.type !== "button") return;
      const detail = rows[index].querySelector("small"), text = buttonDetail(item);
      detail.setAttribute("role", "status");
      if (detail.textContent !== text) detail.textContent = text;
    });
  };
})();
