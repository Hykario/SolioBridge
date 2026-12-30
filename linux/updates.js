window.deUpdates = {
  "Check GitHub Releases": "GitHub-Releases prüfen",
  "Choose update package": "Update-Paket auswählen",
  "Only Zigbee2MQTT will be updated. Choose a compatible signed SolioBridge release or .sbu file.":
    "Nur Zigbee2MQTT wird aktualisiert. Wähle ein kompatibles signiertes SolioBridge-Release oder eine .sbu-Datei.",
  "Bridge system including Zigbee2MQTT": "Bridge-System mit Zigbee2MQTT",
  "Zigbee2MQTT only": "Nur Zigbee2MQTT",
  "System updates include Zigbee2MQTT. The factory kernel and recovery partition stay in place.":
    "Systemupdates enthalten Zigbee2MQTT. Werkskernel und Wiederherstellungspartition bleiben erhalten.",
  "Update failed. Check the running versions and free storage.": "Update fehlgeschlagen. Prüfe die laufenden Versionen und den freien Speicher.",
  "Checking startup. Wait before changing settings.": "Start wird geprüft. Warte, bevor du Einstellungen änderst.",
  "Install update?": "Update installieren?",
  "Review update": "Update prüfen",
  "Wait for gateway startup and try again.": "Warte, bis das Gateway gestartet ist, und versuche es erneut.",
  "Downloading update…": "Update wird heruntergeladen…",
  "The bridge will restart. Your settings and paired devices will be kept.": "Die Bridge startet neu. Einstellungen und gekoppelte Geräte bleiben erhalten.",
  "Install & restart": "Installieren und neu starten",
  "Verifying package…": "Paket wird geprüft…",
  "Choose an intact signed .sbu package.": "Wähle ein intaktes, signiertes .sbu-Paket aus.",
  "Package rejected. Use a newer signed update for this firmware.": "Paket abgelehnt. Verwende ein neueres signiertes Update für diese Firmware.",
  "Could not save the package. Check free space on the bridge.": "Paket konnte nicht gespeichert werden. Prüfe den freien Speicher der Bridge.",
  "Could not verify the update status. Reconnect and check the running version.": "Update-Status nicht verfügbar. Verbinde dich erneut und prüfe die laufende Version.",
  "Saving package…": "Paket wird gespeichert…",
  "Restarting the bridge. Sign in again to check the running version.": "Die Bridge startet neu. Melde dich erneut an und prüfe die laufende Version.",
  "Checking releases…": "Releases werden geprüft…",
  "GitHub request limit reached. Try again at {time} (local time).": "GitHub-Anfragelimit erreicht. Versuche es um {time} Uhr (Ortszeit) erneut.",
  "You can check for updates again.": "Du kannst wieder nach Updates suchen.",
  "No newer compatible stable releases found.": "Keine neuere kompatible stabile Version gefunden.",
  "An update failed signature or compatibility checks.": "Die Signatur- oder Kompatibilitätsprüfung einer Aktualisierung ist fehlgeschlagen.",
  "Could not check GitHub Releases. Try again later.": "GitHub-Releases konnten nicht geprüft werden. Versuche es später erneut.",
};
(() => {
  if (location.protocol !== "https:" || location.hostname === "192.168.4.1") return;
  const find = id => document.getElementById(id);
  const toggle = find("updateZigbee");
  const gateway = document.createElement("div");
  gateway.dataset.view = "gateway";
  gateway.hidden = true;
  find("controls").append(gateway);
  const panels = ["system", "z2m"].map(scope => {
    const zigbee = scope === "z2m";
    const section = document.createElement("section");
    section.id = zigbee ? "zigbeeUpdates" : "systemUpdates";
    section.className = "board-only update-panel";
    section.hidden = true;
    section.innerHTML = `
      <p class="sub" data-failed hidden>Update failed. Check the running versions and free storage.</p>
      <p class="sub" data-trial hidden>Checking startup. Wait before changing settings.</p>
      <div data-options hidden>
        <p class="sub">${zigbee
          ? "Only Zigbee2MQTT will be updated. Choose a compatible signed SolioBridge release or .sbu file."
          : "System updates include Zigbee2MQTT. The factory kernel and recovery partition stay in place."}</p>
        <div class="actions">
          <button type="button" id="${zigbee ? "checkZigbeeUpdates" : "checkUpdates"}">Check GitHub Releases</button>
          <button type="button" id="${zigbee ? "chooseZigbeeUpdate" : "chooseUpdate"}">Choose update package</button>
          <input type="file" accept=".sbu" hidden>
        </div>
        <p role="status" class="sub" data-package></p>
        <p role="status" class="sub" data-release></p>
        <div class="actions" data-releases></div>
      </div>`;
    (zigbee ? gateway : find("updates")).append(section);
    const [button, chooser] = section.querySelectorAll("button");
    return { scope, section, button, chooser, input: section.querySelector("input"),
      status: section.querySelector("[data-release]"), list: section.querySelector("[data-releases]"),
      report: text => { section.querySelector("[data-package]").textContent = window.tr(text); } };
  });
  const zigbeePanel = find("zigbeeUpdates");
  toggle.onclick = () => {
    zigbeePanel.hidden = !zigbeePanel.hidden;
    toggle.setAttribute("aria-expanded", String(!zigbeePanel.hidden));
  };
  document.body.insertAdjacentHTML("beforeend", `
    <dialog id="packageReview" aria-labelledby="packageTitle">
      <h2 id="packageTitle">Install update?</h2>
      <p class="sub" id="packageName" translate="no"></p>
      <dl><dt id="packageComponent"></dt><dd id="packageVersions" translate="no"></dd></dl>
      <p class="sub">The bridge will restart. Your settings and paired devices will be kept.</p>
      <div class="actions">
        <button type="button" id="cancelPackage" autofocus>Cancel</button>
        <button type="button" class="primary" id="installPackage">Install &amp; restart</button>
      </div>
    </dialog>`);
  const review = find("packageReview");
  let selected, retryTimer, working = false, available = false;
  find("cancelPackage").onclick = () => review.close();
  review.onclose = () => { selected = undefined; };
  function busy(value) {
    working = value;
    for (const {button, chooser, list} of panels) {
      chooser.disabled = !available || working;
      button.disabled = chooser.disabled || !!retryTimer;
      for (const item of list.children) item.disabled = chooser.disabled;
    }
  }
  window.renderUpdates = s => {
    available = s.persistent && !s.updateTrial;
    toggle.hidden = !s.persistent;
    for (const {section, scope} of panels) {
      if (scope === "system") section.hidden = !s.persistent;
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
    if (response.status === 400) throw Error("Package rejected. Use a newer signed update for this firmware.");
    if (response.status === 409) throw Error("Wait for gateway startup and try again.");
    if (response.status === 507) throw Error("Could not save the package. Check free space on the bridge.");
    if (!response.ok) throw Error();
    return response.json();
  }
  const unavailable = (report, error) => report(Object.hasOwn(window.deUpdates, error.message) ? error.message :
    "Could not verify the update status. Reconnect and check the running version.");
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
  async function stage({pkg, file, scope, report}) {
    if (!file) {
      const { id } = await submit("download-package", { signature: pkg.signature, scope });
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        const progress = await submit("download-status", { id });
        if (progress.failed) throw Error();
        if (!progress.running) return id;
        report(window.tr("Downloading update…") + " " + Math.floor(100 * progress.offset / progress.length) + "%");
      }
    }
    const { id } = await submit("begin-package", { package: pkg, scope });
    const index = scope === "system" ? 4 : 5;
    const length = pkg.sections[index][0];
    const start = file.size - pkg.sections.slice(index).reduce((n, pair) => n + pair[0], 0);
    const payload = file.slice(start, start + length);
    for (let offset = 0; offset < length;) {
      const block = new Uint8Array(await payload.slice(offset, offset + 384 * 1024).arrayBuffer());
      let raw = "";
      for (let i = 0; i < block.length; i += 8192) raw += String.fromCharCode(...block.subarray(i, i + 8192));
      const result = await submit("package-chunk", { id, offset, bytes: btoa(raw) });
      offset += block.length;
      if (result.offset !== offset) throw Error();
      report(window.tr("Saving package…") + " " + Math.floor(100 * offset / length) + "%");
    }
    return id;
  }
  find("installPackage").onclick = async () => {
    const choice = selected;
    const { report } = choice;
    review.close();
    busy(true);
    report(choice.file ? "Saving package…" : "Downloading update…");
    try {
      const id = await stage(choice);
      await submit("install-package", { id });
      report("Restarting the bridge. Sign in again to check the running version.");
    } catch (error) { unavailable(report, error); busy(false); }
  };
  for (const { scope, chooser, input, button, list, status, report } of panels) {
    chooser.onclick = () => input.click();
    const show = text => { status.textContent = window.tr(text); };
    async function preview(pkg, file) {
      const result = await submit("inspect-package", { package: pkg, scope });
      selected = { pkg, file, scope, report };
      report("");
      find("packageName").textContent = file?.name || "SolioBridge " + pkg.tag;
      find("packageComponent").textContent = window.tr(scope === "system" ? "Bridge system including Zigbee2MQTT" : "Zigbee2MQTT only");
      find("packageVersions").textContent = result.current + " → " + result.tag +
        (scope === "system" ? " · Zigbee2MQTT " + result.z2m : "");
      review.showModal();
    }
    input.onchange = async () => {
      const [file] = input.files;
      input.value = "";
      if (!file) return;
      busy(true);
      report("Verifying package…");
      let pkg;
      try {
        pkg = await readPackage(file);
        await preview(pkg, file);
      } catch (error) {
        if (!pkg) report("Choose an intact signed .sbu package.");
        else unavailable(report, error);
      } finally { busy(false); }
    };
    button.onclick = async () => {
      busy(true);
      list.replaceChildren();
      show("Checking releases…");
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
            window.tr("GitHub request limit reached. Try again at {time} (local time).").replace("{time}", time);
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            busy(working);
            for (const panel of panels) panel.status.textContent = window.tr("You can check for updates again.");
          }, retryAfter * 1000);
          return;
        }
        if (!response.ok) throw Error();
        const { state, releases } = await response.json();
        if (state === "rejected") show("An update failed signature or compatibility checks.");
        else if (!releases.length) show("No newer compatible stable releases found.");
        else status.textContent = "";
        for (const release of releases) {
          const prepare = document.createElement("button");
          prepare.type = "button";
          prepare.textContent = window.tr("Review update") + " " + release.tag + " · Zigbee2MQTT " + release.z2m;
          prepare.onclick = async () => {
            busy(true);
            try { await preview(release); }
            catch (error) { unavailable(report, error); }
            finally { busy(false); }
          };
          list.append(prepare);
        }
      } catch { show("Could not check GitHub Releases. Try again later."); }
      finally { busy(false); }
    };
  }
})();
