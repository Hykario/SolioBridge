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
  "Local Matter bridge":"Lokale Matter-Bridge", "Add to Matter":"Zu Matter hinzufügen",
  "Matter requires a persistent Matter build and local MQTT.":"Matter benötigt eine installierte Matter-Firmware und lokales MQTT.",
  "Select a switch or sensor reading":"Schalter oder Messwert auswählen",
  "Pair controller":"Controller koppeln", "Paired":"Gekoppelt",
  "Unpaired":"Nicht gekoppelt", "Matter unavailable":"Matter nicht verfügbar",
  "Check the Matter selection.":"Prüfe die Matter-Auswahl.",
  "Check the network and selected devices.":"Prüfe das Netzwerk und die ausgewählten Geräte.",
  "Matter settings saved.":"Matter-Einstellungen gespeichert.",
  "Enter this code in your controller within five minutes.":"Gib diesen Code innerhalb von fünf Minuten im Controller ein.",
  "Experimental. Select up to 16 local Zigbee switches or temperature and humidity readings.":"Experimentell. Wähle bis zu 16 lokale Zigbee-Schalter oder Temperatur- und Luftfeuchtigkeitswerte.",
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
      '<p id="btMqtt" class="sub"></p><div id="btSaved"></div></section>' +
      '<section id="matter"><h2>Local Matter bridge</h2>' +
      '<p class="sub">Experimental. Select up to 16 local Zigbee switches or temperature and humidity readings.</p>' +
      '<div id="matterSelect"><label>Select a switch or sensor reading<select id="matterOptions"></select></label>' +
      '<div class="actions"><button type="button" id="matterAdd">Add to Matter</button></div></div>' +
      '<div id="matterDevices"></div><p id="matterState" class="sub" role="status"></p>' +
      '<div class="actions"><button type="button" id="matterPair">Pair controller</button></div></section>';
    for (const n of root.querySelectorAll("h2,p,label,button"))
      if (n.firstChild?.nodeType === Node.TEXT_NODE) n.firstChild.data = tr(n.firstChild.data);
    byId("matterPage").append(byId("matter"));
    byId("btSensor").onchange = () => {
      byId("btKey").value = "";
      byId("btKeyLabel").hidden = byId("btSensor").selectedOptions[0]?.dataset.encrypted !== "true";
    };
    byId("btSave").onclick = () => {
      const bindkey = byId("btKey").value;
      byId("btKey").value = "";
      send({action:"bthome-save", address:byId("btSensor").value, bindkey});
    };
    byId("matterAdd").onclick = () => send({action:"matter-add", id:byId("matterOptions").value});
    byId("matterPair").onclick = () => send({action:"matter-pair"});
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
  const label = s => s.replace(/ (switch|temperature|humidity)$/, (_, type) => " " + tr(type));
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
    byId("matter").hidden = !state.installed;
    if (!state.installed) return;
    byId("matterSelect").hidden = !state.available || state.selected.length >= 16;
    options(byId("matterOptions"), state.options.map(d => ({...d, label:label(d.label)})));
    byId("matterAdd").disabled = !state.options.length;
    list(byId("matterDevices"), state.selected.map(d => ({title:label(d.label),
      remove:{action:"matter-remove", id:d.id}})), send);
    byId("matterPair").hidden = !state.available || !!state.code || state.paired || !state.selected.length;
    byId("matterState").textContent = !state.available ? tr("Matter requires a persistent Matter build and local MQTT.") :
      state.failed ? tr("Matter unavailable") : state.code ?
        tr("Enter this code in your controller within five minutes.") + " " + state.code :
        tr(state.paired ? "Paired" : "Unpaired");
  };
})();
