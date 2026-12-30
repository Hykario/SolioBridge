window.deUpdates = {
  "Check GitHub Releases": "GitHub-Releases prüfen",
  "Choose update package": "Update-Paket auswählen",
  "Use a signed .sbu file to update the dashboard and gateway offline. Full firmware upgrades require a PC, UART, Ethernet and the private recovery archive.":
    "Mit einer signierten .sbu-Datei kannst du Dashboard und Gateway offline aktualisieren. Für die komplette Firmware brauchst du einen PC, UART, Ethernet und das private Wiederherstellungsarchiv.",
  "The application update could not start. Check the running version above.": "Das Update konnte nicht gestartet werden. Prüfe die oben angezeigte Version.",
  "Install offline update?": "Offline-Update installieren?",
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
  "Prepare upgrade": "Aktualisierung vorbereiten",
  "Save the signed approval file for your PC? The bridge will remain unchanged.":
    "Die signierte Freigabedatei für deinen PC speichern? Die Bridge bleibt unverändert.",
  "Use the approval file with the update tool on your PC. Keep your original archive.":
    "Verwende die Freigabedatei mit dem Update-Werkzeug auf deinem PC. Bewahre das Originalarchiv auf.",
};
(() => {
  if (location.protocol !== "https:" || location.hostname === "192.168.4.1") return;
  const section = document.createElement("section");
  section.className = "board-only";
  section.innerHTML = `
    <p class="sub" id="packageFailed" hidden>The application update could not start. Check the running version above.</p>
    <p class="sub" id="packageHelp" hidden>Use a signed .sbu file to update the dashboard and gateway offline. Full firmware upgrades require a PC, UART, Ethernet and the private recovery archive.</p>
    <div class="actions">
      <button type="button" id="checkUpdates">Check GitHub Releases</button>
      <button type="button" id="chooseUpdate" hidden>Choose update package</button>
      <input type="file" id="packageFile" accept=".sbu" hidden>
    </div>
    <p role="status" class="sub" id="packageStatus"></p>
    <p role="status" class="sub" id="releaseStatus"></p><div class="actions" id="releases"></div>
    <dialog id="packageReview" aria-labelledby="packageTitle">
      <h2 id="packageTitle">Install offline update?</h2>
      <p class="sub" id="packageName" translate="no"></p>
      <dl><dt>Dashboard &amp; gateway</dt><dd id="packageVersions" translate="no"></dd></dl>
      <p class="sub">The bridge will restart. Your settings and paired devices will be kept.</p>
      <div class="actions">
        <button type="button" id="cancelPackage" autofocus>Cancel</button>
        <button type="button" class="primary" id="installPackage">Install &amp; restart</button>
      </div>
    </dialog>`;
  document.getElementById("updates").append(section);
  const find = id => section.querySelector("#" + id);
  const chooser = find("chooseUpdate"), input = find("packageFile"), review = find("packageReview");
  const report = text => { find("packageStatus").textContent = window.tr(text); };
  let selected;
  chooser.onclick = () => input.click();
  find("cancelPackage").onclick = () => review.close();
  review.onclose = () => { selected = undefined; };
  async function submit(action, pkg) {
    const response = await fetch("/updates", {
      method: "POST", redirect: "error", mode: "same-origin", signal: AbortSignal.timeout(45000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, package: pkg }),
    });
    if (response.status === 400) return report("Package rejected. Use a newer signed update for this firmware.");
    if (response.status === 507) return report("Could not save the package. Check free space on the bridge.");
    if (!response.ok) throw Error();
    return response.json();
  }
  const unavailable = () => report("Could not verify the update status. Reconnect and check the running version.");
  // Verify every section on the PC. Only send the signed manifest and the
  // application to the bridge, which authenticates both before staging.
  async function readPackage(file) {
    if (!/\.sbu$/i.test(file.name) || !file.size || file.size > 114 * 1048576) throw Error();
    const prefix = new Uint8Array(await file.slice(0, 2048).arrayBuffer());
    const end = prefix.indexOf(10);
    if (end < 1 || prefix[end + 89] !== 10) throw Error();
    const decode = bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const header = JSON.parse(decode(prefix.slice(0, end)));
    const signature = decode(prefix.slice(end + 1, end + 89));
    if (header.format !== "soliobridge-sbu-1" || header.sections?.length !== 4) throw Error();
    let offset = end + 90, files;
    for (const [i, [size, hash]] of header.sections.entries()) {
      if (!Number.isSafeInteger(size) || size <= 0 || size > [1, 64, 16, 32][i] * 1048576) throw Error();
      const bytes = await file.slice(offset, offset + size).arrayBuffer();
      const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if (bytes.byteLength !== size || Array.from(sum, b => b.toString(16).padStart(2, "0")).join("") !== hash) throw Error();
      if (i === 0) files = JSON.parse(decode(bytes));
      offset += size;
    }
    if (offset !== file.size) throw Error();
    return { ...header, signature, files };
  }
  input.onchange = async () => {
    const [file] = input.files;
    input.value = "";
    if (!file) return;
    chooser.disabled = true;
    report("Verifying package…");
    try {
      selected = await readPackage(file);
    } catch {
      chooser.disabled = false;
      return report("Choose an intact signed .sbu package.");
    }
    try {
      const result = await submit("inspect-package", selected);
      if (!result) return;
      report("");
      find("packageName").textContent = file.name;
      find("packageVersions").textContent = result.current + " → " + result.tag;
      review.showModal();
    } catch { unavailable(); }
    finally {
      if (!review.open) selected = undefined;
      chooser.disabled = false;
    }
  };
  find("installPackage").onclick = async () => {
    const pkg = selected;
    review.close();
    chooser.disabled = true;
    report("Saving package…");
    try {
      if (await submit("install-package", pkg)) {
        report("Restarting the bridge. Sign in again to check the running version.");
        return;
      }
    } catch { unavailable(); }
    chooser.disabled = false;
  };
  const button = find("checkUpdates");
  const status = find("releaseStatus");
  const list = find("releases");
  const show = (text) => { status.textContent = window.tr(text); };
  let retryTimer;
  button.onclick = async () => {
    button.disabled = true;
    list.replaceChildren();
    show("Checking releases…");
    try {
      const response = await fetch("/updates", {
        method: "POST", redirect: "error", mode: "same-origin", signal: AbortSignal.timeout(22000),
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "check" }),
      });
      if (response.status === 429) {
        const { retryAfter } = await response.json();
        if (!Number.isSafeInteger(retryAfter) || retryAfter < 1 || retryAfter > 86400) throw Error();
        const time = new Date(Date.now() + retryAfter * 1000).toLocaleTimeString(document.documentElement.lang);
        status.textContent = window.tr("GitHub request limit reached. Try again at {time} (local time).")
          .replace("{time}", time);
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          button.disabled = false;
          show("You can check for updates again.");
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
        prepare.textContent = window.tr("Prepare upgrade") + " " + release.tag;
        prepare.onclick = () => {
          if (!confirm(release.tag + "\n" + window.tr("Save the signed approval file for your PC? The bridge will remain unchanged."))) return;
          const link = document.createElement("a");
          link.download = "SolioBridge-" + release.tag + ".json";
          link.href = URL.createObjectURL(new Blob([JSON.stringify(release)], { type: "application/json" }));
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
          show("Use the approval file with the update tool on your PC. Keep your original archive.");
        };
        list.append(prepare);
      }
    } catch { show("Could not check GitHub Releases. Try again later."); }
    finally { if (!retryTimer) button.disabled = false; }
  };
})();
