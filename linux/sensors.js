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
  "No compatible devices yet. Pair a device in Zigbee2MQTT or save a BTHome sensor under Bluetooth.":"Noch keine kompatiblen Geräte. Kopple ein Gerät in Zigbee2MQTT oder speichere einen BTHome-Sensor unter Bluetooth.",
  "Share a device to start Matter.":"Teile ein Gerät, um Matter zu starten.",
  "Ready to pair":"Bereit zur Kopplung", "shared":"geteilt", "of":"von", "0 results":"0 Ergebnisse",
  "Controller paired":"Controller gekoppelt",
  "Scan the QR code or enter the manual code in your controller. Time left":"Scanne den QR-Code oder gib den Kopplungscode in deinem Controller ein. Verbleibende Zeit",
  "Enter the manual code in your controller. Time left":"Gib den Kopplungscode in deinem Controller ein. Verbleibende Zeit",
  "Check the Matter selection.":"Prüfe die Matter-Auswahl.",
  "Check the network and selected devices.":"Prüfe das Netzwerk und die ausgewählten Geräte.",
  "Matter settings saved.":"Matter-Einstellungen gespeichert.",
  "Smart button":"Taster", "Waiting for a button press":"Warten auf einen Tastendruck",
  "On/off light":"Schaltbare Leuchte", "Dimmable light":"Dimmbare Leuchte", "Color light":"Farbleuchte",
  "Contact sensor":"Kontaktsensor", "Occupancy sensor":"Belegungssensor", "Light sensor":"Lichtsensor",
  "Switch":"Schalter", "Temperature":"Temperatur", "Humidity":"Luftfeuchtigkeit",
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
  const names = {light:"On/off light", dimmable:"Dimmable light", color:"Color light",
    contact:"Contact sensor", occupancy:"Occupancy sensor", illuminance:"Light sensor",
    switch:"Switch", button:"Smart button", temperature:"Temperature", humidity:"Humidity"};
  const colors = {light:"gold", dimmable:"gold", color:"purple", contact:"green", occupancy:"green",
    illuminance:"gold", button:"purple"};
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
      if (state.options.length) return tr("Share a device to start Matter.");
      return state.mqtt ? tr("No compatible devices yet. Pair a device in Zigbee2MQTT or save a BTHome sensor under Bluetooth.") :
        tr("Waiting for MQTT");
    }
    if (state.remaining) {
      if (!state.code) return tr("Opening the pairing window…");
      const time = Math.floor(state.remaining / 60) + ":" + String(state.remaining % 60).padStart(2, "0");
      return tr(byId("matterQr").hidden ? "Enter the manual code in your controller. Time left" :
        "Scan the QR code or enter the manual code in your controller. Time left") + " " + time;
    }
    if (!state.ready) return tr("Starting Matter…");
    return tr(state.paired ? "Controller paired" : "Ready to pair");
  }
  const pageSize = 6;
  const order = new Intl.Collator(document.documentElement.lang, {numeric:true});
  let page = 0, filter = 0;
  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  function matterRow({id, name, type, source}, send) {
    const row = byId("matterRow").content.firstElementChild.cloneNode(true);
    if (colors[type]) row.querySelector(".tile").classList.add(colors[type]);
    row.querySelector(".tile use").setAttribute("href", "#i-" + type);
    row.querySelector("bdi").textContent = name;
    row.querySelector(".matter-type").textContent = tr(names[type]);
    row.querySelector(".matter-origin use").setAttribute("href", source === "BTHome" ? "#i-bt" : "#i-zigbee");
    row.querySelector(".matter-origin").append(source);
    const input = row.querySelector("input");
    input.value = id;
    input.setAttribute("aria-label", [tr("Share"), name, tr(names[type]), source].join(" "));
    input.onchange = async () => {
      const focused = document.activeElement === input;
      const action = input.checked ? "matter-add" : "matter-remove";
      // The refresh after the request owns the saved state, including rejected changes.
      input.checked = !input.checked;
      await send({action, id});
      if (focused && document.activeElement === document.body && !byId("matterList").hidden) {
        (input.isConnected ? input : byId("matterFilters").children[filter]).focus({preventScroll:true});
      }
    };
    return row;
  }
  function quickList({selected, options}, send) {
    const search = byId("matterSearch"), filters = byId("matterFilters").children;
    const prev = byId("matterPrev"), next = byId("matterNext"), rows = byId("matterDevices");
    const shared = new Set(selected.map(item => item.id));
    // Sharing must not move an entry to another page in the All view.
    const all = [...selected, ...options].sort((a, b) =>
      order.compare(a.name, b.name) || order.compare(a.type, b.type) || order.compare(a.id, b.id));
    // A replacement may reuse a saved device's name. Keep both switches
    // distinguishable even if a filter hides one of the two.
    const same = (a, b) => a.name === b?.name && a.type === b.type;
    const entries = all.map((item, i) => same(item, all[i-1]) || same(item, all[i+1]) ?
      {...item, name:item.name + " · " + item.id.split("-")[1]} : item);
    const counts = [all.length, selected.length, options.length];
    function render() {
      const term = search.value.trim().toLowerCase();
      const matches = entries.filter(item => (!filter || shared.has(item.id) === (filter === 1)) &&
        (!term || [item.name, tr(names[item.type]), item.source].join(" ").toLowerCase().includes(term)));
      const last = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
      page = Math.max(0, Math.min(page, last));
      const start = page * pageSize, items = matches.slice(start, start + pageSize);
      for (let i = 0; i < filters.length; i++) filters[i].setAttribute("aria-pressed", i === filter);
      // Reuse focused controls on status polls, even when a button event arrives.
      const key = JSON.stringify(items.map(({id, name}) => [id, name]));
      if (key !== rows.dataset.page) {
        rows.dataset.page = key;
        rows.replaceChildren(...items.map(item => matterRow(item, send)));
      }
      items.forEach((item, index) => {
        const row = rows.children[index], checked = shared.has(item.id);
        row.querySelector("input").checked = checked;
        if (item.type === "button") {
          const detail = row.querySelector("small");
          detail.hidden = !checked;
          setText(detail, checked ? buttonDetail(item) : "");
        }
      });
      byId("matterEmpty").hidden = !!matches.length;
      setText(byId("matterRange"), items.length ?
        (start + 1) + "–" + (start + items.length) + " " + tr("of") + " " + matches.length : tr("0 results"));
      prev.disabled = page === 0;
      next.disabled = page === last;
    }
    ["All", "Shared", "Available"].forEach((label, index) => {
      setText(filters[index], tr(label) + " " + counts[index]);
      filters[index].onclick = () => { filter = index; page = 0; render(); };
    });
    search.oninput = () => { page = 0; render(); };
    prev.onclick = () => { page--; render(); };
    next.onclick = () => { page++; render(); };
    render();
  }
  let pairingExpiry;
  function clearPairing() {
    clearTimeout(pairingExpiry);
    const panel = byId("matterPairing");
    if (panel.hidden) return;
    panel.hidden = true;
    byId("matterCode").textContent = "";
    const canvas = byId("matterQr");
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }
  function drawQr(qr) {
    const canvas = byId("matterQr"), ctx = canvas.getContext("2d");
    canvas.hidden = !ctx || !/^[01]{441}$/.test(qr);
    if (canvas.hidden) {
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    // Keep a white border of four modules, including in the dark theme.
    const size = canvas.width / 29;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000";
    for (let i = 0; i < qr.length; i++) {
      if (qr[i] === "1") ctx.fillRect((4 + i % 21) * size, (4 + Math.floor(i / 21)) * size, size, size);
    }
  }
  function showPairing({code, qr, remaining}) {
    drawQr(qr);
    if (byId("matterCode").textContent !== code) byId("matterCode").textContent = code;
    byId("matterPairing").hidden = false;
    // Expire the display even if status polling stalls.
    clearTimeout(pairingExpiry);
    pairingExpiry = setTimeout(() => {
      clearPairing();
      byId("matterState").textContent = tr("Pairing is closed.");
      byId("matterCancel").hidden = true;
    }, remaining * 1000);
  }
  window.renderMatter = (s, send) => {
    const state = s?.sensors, available = state?.available && !!s.radio;
    const empty = available && !state.selected.length && !state.options.length;
    const active = available && state.online && state.selected.length;
    const pairing = active && !state.paired && !state.failed && state.remaining;
    if (pairing && state.code) showPairing(state);
    else clearPairing();
    const status = byId("matterState");
    const text = matterStatus(s?.radio ? state : null);
    setText(status, text);
    status.classList.toggle("error", !!state?.failed);
    status.classList.toggle("ready", !!(active && state.ready && !state.failed && !pairing));
    setText(byId("matterCount"), active && !pairing && !state.failed ? state.selected.length + " " + tr("shared") : "");
    byId("matterPair").hidden = !active || state.failed || !state.ready || state.paired || !!pairing;
    byId("matterCancel").hidden = !pairing;
    byId("matterRetry").hidden = !active || !state.failed;
    byId("matterList").hidden = !available || !!pairing || empty;
    const link = name => byId("matter").querySelector('[data-go="' + name + '"]');
    link("gateway").hidden = link("bluetooth").hidden = !empty || !state.online;
    link("mqtt").hidden = !state?.installed || !s.persistent || s.config.local;
    link("updates").hidden = !state || state.installed || !s.persistent;
    link("network").hidden = !available || state.online;
    if (!available) return;
    byId("matterPair").onclick = () => send({action:"matter-pair"});
    byId("matterCancel").onclick = () => { clearPairing(); send({action:"matter-cancel"}); };
    byId("matterRetry").onclick = () => send({action:"matter-retry"});
    if (!empty && !pairing) quickList(state, send);
  };
})();
