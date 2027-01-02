"use strict";

window.deUpdates = {
  "Check for updates": "Updates suchen",
  "Choose file": "Datei wählen",
  "Automatic updates": "Automatische Updates",
  "Updates the system and Zigbee2MQTT, then restarts the bridge.":
    "Aktualisiert das System und Zigbee2MQTT und startet die Bridge neu.",
  "Updates Zigbee2MQTT and its driver, then restarts the bridge.":
    "Aktualisiert Zigbee2MQTT und den Treiber und startet die Bridge neu.",
  "Both checks have the same time. System updates take priority.":
    "Beide Prüfungen sind zur selben Zeit geplant. Systemupdates haben Vorrang.",
  "Daily check": "Tägliche Prüfung",
  "Clock out of sync. Check the time server in General.":
    "Uhr nicht synchron. Prüfe den Zeitserver unter „Allgemein“.",
  "Unsaved changes.": "Ungespeicherte Änderungen.",
  "Schedule saved.": "Zeitplan gespeichert.",
  "Choose a valid update time.": "Wähle eine gültige Uhrzeit für das Update.",
  "Bridge busy. Try again shortly.": "Bridge belegt. Versuche es gleich erneut.",
  "Save failed. Check connection and free storage.": "Speichern fehlgeschlagen. Prüfe Verbindung und Speicherplatz.",
  "Automatic update in progress.": "Automatisches Update läuft.",
  "Automatic update failed.": "Automatisches Update fehlgeschlagen.",
  "Automatic update skipped.": "Automatisches Update übersprungen.",
  "Automatic installation started.": "Automatische Installation gestartet.",
  "Automatic update installed.": "Automatisches Update installiert.",
  "Previous version restored.": "Vorherige Version wiederhergestellt.",
  "Previous version restored. This schedule is off.":
    "Vorherige Version wiederhergestellt. Dieser Zeitplan ist aus.",
  "Update failed. Check free storage.": "Update fehlgeschlagen. Prüfe den Speicherplatz.",
  "Validating the update.": "Das Update wird geprüft.",
  "Install update?": "Update installieren?",
  "Review": "Ansehen",
  "Update available": "Update verfügbar",
  "No compatible Zigbee2MQTT update available.": "Kein kompatibles Zigbee2MQTT-Update verfügbar.",
  "Waiting for a signed SolioBridge package.": "Ein signiertes SolioBridge-Paket steht noch aus.",
  "Try again after startup.": "Versuche es nach dem Start erneut.",
  "Downloading update…": "Update wird heruntergeladen…",
  "The bridge will restart. Keep power connected.": "Die Bridge startet neu. Trenne sie nicht vom Strom.",
  "Install": "Installieren",
  "Checking file…": "Datei wird geprüft…",
  "Choose a valid .sbu file.": "Wähle eine gültige .sbu-Datei.",
  "Update rejected. Try a newer version.": "Update abgelehnt. Wähle eine neuere Version.",
  "Could not save the update. Check free storage.": "Speichern fehlgeschlagen. Prüfe den Speicherplatz.",
  "Update status unknown. Reconnect and check the version.": "Update-Status unbekannt. Verbinde dich erneut und prüfe die Version.",
  "Saving update…": "Update wird gespeichert…",
  "Restarting the bridge. Sign in again shortly.": "Die Bridge startet neu. Melde dich gleich wieder an.",
  "Checking for updates…": "Suche nach Updates…",
  "Too many checks. Try again at {time} (local time).": "Zu viele Anfragen. Versuche es um {time} Uhr (Ortszeit) erneut.",
  "You can check for updates again.": "Du kannst wieder nach Updates suchen.",
  "No updates available.": "Keine Updates verfügbar.",
  "Could not verify an update.": "Ein Update konnte nicht geprüft werden.",
  "Update check failed. Try again later.": "Suche fehlgeschlagen. Versuche es später erneut.",
};
(() => {
  if (location.protocol !== "https:" || location.hostname === "192.168.4.1") return;
  const find = id => document.getElementById(id);
  const panels = ["system", "z2m"].map(scope => {
    const zigbee = scope === "z2m";
    const section = document.createElement("section");
    section.id = zigbee ? "zigbeeUpdates" : "systemUpdates";
    section.className = "board-only update-panel";
    section.hidden = true;
    section.innerHTML = `
      <p class="sub" data-failed hidden>Update failed. Check free storage.</p>
      <p class="sub" data-trial hidden>Validating the update.</p>
      <div data-options hidden>
        <div data-manual>
          <div class="actions">
            <button type="button" class="primary" id="${zigbee ? "checkZigbeeUpdates" : "checkUpdates"}">
              <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-scan"/></svg>Check for updates
            </button>
            <button type="button" id="${zigbee ? "chooseZigbeeUpdate" : "chooseUpdate"}">
              <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-up"/></svg>Choose file
            </button>
            <input type="file" accept=".sbu" hidden>
          </div>
          <p role="status" class="sub" data-release></p>
          <div data-releases aria-live="polite"></div>
        </div>
        <div class="package-status">
          <div class="line">
            <p role="status" id="${scope}Transfer" data-package></p>
            <strong aria-hidden="true" hidden></strong>
          </div>
          <div class="track" role="progressbar" aria-labelledby="${scope}Transfer"
            aria-describedby="${scope}Target" hidden><i></i></div>
          <bdi id="${scope}Target" hidden></bdi>
        </div>
      </div>`;
    find(zigbee ? "zigbeeFirmware" : "updates").append(section);
    const [button, chooser] = section.querySelectorAll("button");
    return { scope, section, button, chooser, input: section.querySelector("input[type=file]"),
      schedule: scheduleForm(section, scope),
      status: section.querySelector("[data-release]"), list: section.querySelector("[data-releases]"),
      transfer: transferStatus(section) };
  });
  function transferStatus(section) {
    const manual = section.querySelector("[data-manual]");
    const status = section.querySelector(".package-status");
    const message = status.querySelector("[data-package]");
    const target = status.querySelector("bdi"), percent = status.querySelector("strong");
    const track = status.querySelector(".track"), fill = track.querySelector("i");
    function report(text, version = "") {
      manual.hidden = !!version;
      target.hidden = !version;
      target.textContent = version;
      message.textContent = window.tr(text);
      track.hidden = percent.hidden = true;
    }
    function progress(offset, length) {
      if (!Number.isSafeInteger(length) || length <= 0 ||
          !Number.isSafeInteger(offset) || offset < 0 || offset > length) throw Error();
      const value = Math.floor(100 * offset / length);
      track.setAttribute("aria-valuenow", value);
      fill.style.width = percent.textContent = value + "%";
      track.hidden = percent.hidden = false;
    }
    return { report, progress };
  }
  const releaseLabel = (scope, pkg) => (scope === "system" ? pkg.tag + " · " : "") + "Zigbee2MQTT " + pkg.z2m;
  function releaseRow(list, title, detail) {
    const row = document.createElement("div");
    row.className = "actions row";
    const description = document.createElement("div");
    const heading = document.createElement("strong");
    heading.textContent = title;
    description.append(heading, detail);
    row.append(description);
    list.append(row);
    return row;
  }
  function scheduleForm(section, scope) {
    const form = document.createElement("form");
    form.className = "update-schedule";
    form.hidden = true;
    form.innerHTML = `
      <div class="row">
        <h2 class="line" id="${scope}ScheduleTitle">
          <span class="tile purple"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-clock"/></svg></span>
          Automatic updates
        </h2>
        <label class="radio-toggle"><input type="checkbox" role="switch" name="enabled"
          aria-labelledby="${scope}ScheduleTitle" aria-describedby="${scope}ScheduleHelp"></label>
      </div>
      <p class="sub" id="${scope}ScheduleHelp">${scope === "system"
        ? "Updates the system and Zigbee2MQTT, then restarts the bridge."
        : "Updates Zigbee2MQTT and its driver, then restarts the bridge."}</p>
      <div class="actions">
        <div><label for="${scope}ScheduleTime">Daily check</label><bdi id="${scope}ScheduleZone"></bdi></div>
        <input id="${scope}ScheduleTime" name="time" type="time" required aria-describedby="${scope}ScheduleZone">
        <button class="primary">Save</button>
      </div>
      <p class="sub" data-priority role="status" hidden>Both checks have the same time. System updates take priority.</p>
      <p class="sub" data-sync hidden>Clock out of sync. Check the time server in General.</p>
      <p class="sub" role="status" data-result></p>
      <p class="sub" role="status" data-notice></p>`;
    section.querySelector("[data-options]").append(form);
    const { enabled, time } = form.elements;
    const save = form.querySelector("button"), notice = form.querySelector("[data-notice]");
    const result = form.querySelector("[data-result]"), zone = form.querySelector("bdi");
    let saved, synced;
    const changed = () => saved && (enabled.checked !== saved.enabled || time.value !== saved.time);
    function controls(locked) {
      enabled.disabled = locked;
      time.disabled = locked || !enabled.checked;
      save.disabled = locked || !changed();
      form.querySelector("[data-sync]").hidden = synced || !enabled.checked;
      form.querySelector("[data-priority]").hidden = !enabled.checked || !panels.some(panel =>
        panel.scope !== scope && panel.schedule.saved?.enabled && panel.schedule.saved.time === time.value);
    }
    function render(value, network) {
      form.hidden = !value;
      if (!value) { saved = undefined; return; }
      // Preserve each panel's unsaved edits across status polls.
      if (!saved || (!changed() && (saved.enabled !== value.enabled || saved.time !== value.time))) {
        enabled.checked = value.enabled;
        time.value = value.time;
        notice.textContent = "";
      }
      saved = value;
      synced = !!network?.synced;
      zone.textContent = network?.zone || "—";
      const last = value.last;
      const message = value.running ? window.tr("Automatic update in progress.") : !last ? "" :
        last.date + " · " + window.tr({
          current: scope === "z2m" ? "No compatible Zigbee2MQTT update available." : "No updates available.",
          failed: "Automatic update failed.",
          installing: "Automatic installation started.", skipped: "Automatic update skipped.",
          updated: "Automatic update installed.",
          rollback: value.enabled ? "Previous version restored." :
            "Previous version restored. This schedule is off.",
        }[last.result]);
      if (result.textContent !== message) result.textContent = message;
    }
    form.oninput = () => {
      if (!enabled.checked) time.value = saved.time;
      notice.textContent = changed() ? window.tr("Unsaved changes.") : "";
      controls(false);
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      busy(true);
      try {
        saved = await submit("schedule", { scope, enabled: enabled.checked, time: time.value });
        notice.textContent = window.tr("Schedule saved.");
      } catch (error) {
        notice.textContent = window.tr(Object.hasOwn(window.deUpdates, error.message) ? error.message :
          "Save failed. Check connection and free storage.");
      } finally { busy(false); }
    };
    return { render, controls, get saved() { return saved; } };
  }
  document.body.insertAdjacentHTML("beforeend", `
    <dialog id="packageReview" aria-labelledby="packageTitle" aria-describedby="packageWarning">
      <h2 id="packageTitle">Install update?</h2>
      <p class="sub" id="packageName" translate="no"></p>
      <dl>
        <dt id="packageComponent"></dt><dd id="packageVersions" translate="no"></dd>
        <dt id="packageZigbeeLabel">Zigbee2MQTT</dt><dd id="packageZigbee" translate="no"></dd>
        <dt id="packageDriverLabel" translate="no">zigbee-herdsman</dt><dd id="packageDriver" translate="no"></dd>
      </dl>
      <p class="sub" id="packageWarning">The bridge will restart. Keep power connected.</p>
      <div class="actions">
        <button type="button" id="cancelPackage" autofocus>Cancel</button>
        <button type="button" class="primary" id="installPackage">Install</button>
      </div>
    </dialog>`);
  const review = find("packageReview");
  let selected, retryTimer, working = false, available = false;
  find("cancelPackage").onclick = () => review.close();
  review.onclose = () => { selected = undefined; };
  function busy(value) {
    working = value;
    const locked = !available || working || panels.some(panel => panel.schedule.saved?.running);
    find("installPackage").disabled = locked;
    for (const {button, chooser, list, schedule} of panels) {
      schedule.controls(locked);
      chooser.disabled = locked;
      button.disabled = chooser.disabled || !!retryTimer;
      for (const item of list.querySelectorAll("button")) item.disabled = chooser.disabled;
    }
  }
  window.renderUpdates = s => {
    available = s.persistent && !s.updateTrial;
    for (const {section, scope, schedule} of panels) {
      schedule.render(s.updateSchedule?.[scope], s.radio?.network);
      section.hidden = !s.persistent;
      section.querySelector("[data-failed]").hidden = !s.updateFailed;
      section.querySelector("[data-trial]").hidden = !s.updateTrial;
      section.querySelector("[data-options]").hidden = !available;
    }
    busy(working);
  };
  async function submit(action, data) {
    const response = await fetch("/updates", {
      method: "POST", redirect: "error", mode: "same-origin", signal: AbortSignal.timeout(45000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...data }),
    });
    if (action === "schedule" && !response.ok) {
      if (response.status === 400) throw Error("Choose a valid update time.");
      if (response.status === 409) throw Error("Bridge busy. Try again shortly.");
      throw Error("Save failed. Check connection and free storage.");
    }
    if (response.status === 400) throw Error("Update rejected. Try a newer version.");
    if (response.status === 409) throw Error("Try again after startup.");
    if (response.status === 507) throw Error("Could not save the update. Check free storage.");
    if (!response.ok) throw Error();
    return response.json();
  }
  const unavailable = (report, error) => report(Object.hasOwn(window.deUpdates, error.message) ? error.message :
    "Update status unknown. Reconnect and check the version.");
  async function readPackage(file) {
    if (!/\.sbu$/i.test(file.name) || !file.size || file.size > 242 * 1048576) throw Error();
    const prefix = new Uint8Array(await file.slice(0, 2048).arrayBuffer());
    const end = prefix.indexOf(10);
    if (end < 1 || prefix[end + 89] !== 10) throw Error();
    const decode = bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const header = JSON.parse(decode(prefix.slice(0, end)));
    const signature = decode(prefix.slice(end + 1, end + 89));
    if (header.format !== "soliobridge-sbu-2" || header.sections?.length !== 6) throw Error();
    let offset = end + 90;
    for (const [i, [size, hash]] of header.sections.entries()) {
      if (!Number.isSafeInteger(size) || size <= 0 || size > [1, 64, 16, 32, 80, 48][i] * 1048576) throw Error();
      const bytes = await file.slice(offset, offset + size).arrayBuffer();
      const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if (bytes.byteLength !== size || Array.from(sum, b => b.toString(16).padStart(2, "0")).join("") !== hash) throw Error();
      offset += size;
    }
    if (offset !== file.size) throw Error();
    return { ...header, signature };
  }
  async function stage({pkg, file, scope, transfer}) {
    const index = scope === "system" ? 4 : 5;
    const length = pkg.sections[index][0];
    transfer.progress(0, length);
    if (!file) {
      const { id } = await submit("download-package", { signature: pkg.signature, scope });
      for (;;) {
        await new Promise(resolve => { setTimeout(resolve, 1000); });
        const progress = await submit("download-status", { id });
        if (progress.failed) throw Error();
        if (!progress.running) {
          transfer.progress(length, length);
          return id;
        }
        transfer.progress(progress.offset, progress.length);
      }
    }
    const { id } = await submit("begin-package", { package: pkg, scope });
    const start = file.size - pkg.sections.slice(index).reduce((n, pair) => n + pair[0], 0);
    const payload = file.slice(start, start + length);
    for (let offset = 0; offset < length;) {
      const block = new Uint8Array(await payload.slice(offset, offset + 384 * 1024).arrayBuffer());
      let raw = "";
      for (let i = 0; i < block.length; i += 8192) raw += String.fromCharCode(...block.subarray(i, i + 8192));
      const result = await submit("package-chunk", { id, offset, bytes: btoa(raw) });
      offset += block.length;
      if (result.offset !== offset) throw Error();
      transfer.progress(offset, length);
    }
    return id;
  }
  find("installPackage").onclick = async () => {
    const choice = selected;
    const { transfer, pkg, scope } = choice;
    const version = releaseLabel(scope, pkg);
    review.close();
    busy(true);
    transfer.report(choice.file ? "Saving update…" : "Downloading update…", version);
    try {
      const id = await stage(choice);
      await submit("install-package", { id });
      transfer.report("Restarting the bridge. Sign in again shortly.", version);
    } catch (error) { unavailable(transfer.report, error); busy(false); }
  };
  for (const { scope, chooser, input, button, list, status, transfer } of panels) {
    const { report } = transfer;
    chooser.onclick = () => input.click();
    const show = text => { status.textContent = window.tr(text); };
    async function preview(pkg, file) {
      const result = await submit("inspect-package", { package: pkg, scope });
      selected = { pkg, file, scope, transfer };
      report("");
      find("packageName").hidden = !file;
      find("packageName").textContent = file?.name || "";
      find("packageComponent").textContent = scope === "system" ? "SolioBridge" : "Zigbee2MQTT";
      find("packageVersions").textContent = result.current + " → " + result.tag;
      find("packageZigbeeLabel").hidden = find("packageZigbee").hidden = scope !== "system";
      find("packageZigbee").textContent = result.z2m;
      find("packageDriverLabel").hidden = find("packageDriver").hidden = scope !== "z2m";
      find("packageDriver").textContent = scope === "z2m" ? result.currentHerdsman + " → " + result.herdsman : "";
      review.showModal();
    }
    input.onchange = async () => {
      const [file] = input.files;
      input.value = "";
      if (!file) return;
      busy(true);
      report("Checking file…");
      let pkg;
      try {
        pkg = await readPackage(file);
        await preview(pkg, file);
      } catch (error) {
        if (!pkg) report("Choose a valid .sbu file.");
        else unavailable(report, error);
      } finally { busy(false); }
    };
    button.onclick = async () => {
      busy(true);
      report("");
      list.replaceChildren();
      show("Checking for updates…");
      try {
        const response = await fetch("/updates", {
          method: "POST", redirect: "error", mode: "same-origin", signal: AbortSignal.timeout(22000),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "check", scope }),
        });
        if (response.status === 429) {
          const { retryAfter } = await response.json();
          if (!Number.isSafeInteger(retryAfter) || retryAfter < 1 || retryAfter > 86400) throw Error();
          const time = new Date(Date.now() + retryAfter * 1000).toLocaleTimeString(document.documentElement.lang);
          for (const panel of panels) panel.status.textContent =
            window.tr("Too many checks. Try again at {time} (local time).").replace("{time}", time);
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            busy(working);
            for (const panel of panels) panel.status.textContent = window.tr("You can check for updates again.");
          }, retryAfter * 1000);
          return;
        }
        if (!response.ok) throw Error();
        const { state, releases, upstream } = await response.json();
        if (state === "rejected") show("Could not verify an update.");
        else if (scope === "z2m" && upstream) {
          show("");
          const detail = document.createElement("p");
          detail.textContent = window.tr("Waiting for a signed SolioBridge package.");
          releaseRow(list, "Zigbee2MQTT " + upstream, detail);
        } else if (!releases.length) {
          show(scope === "z2m" ? "No compatible Zigbee2MQTT update available." : "No updates available.");
        } else show("");
        for (const release of releases) {
          const versions = document.createElement("bdi");
          versions.id = scope + "-release-" + release.tag;
          versions.textContent = releaseLabel(scope, release);
          const row = releaseRow(list, window.tr("Update available"), versions);
          const prepare = document.createElement("button");
          prepare.type = "button";
          prepare.textContent = window.tr("Review");
          prepare.setAttribute("aria-describedby", versions.id);
          prepare.onclick = async () => {
            busy(true);
            try { await preview(release); }
            catch (error) { unavailable(report, error); }
            finally { busy(false); }
          };
          row.append(prepare);
        }
      } catch { show("Update check failed. Try again later."); }
      finally { busy(false); }
    };
  }
})();
