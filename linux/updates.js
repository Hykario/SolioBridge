window.deUpdates = {
  "Check GitHub Releases": "GitHub-Releases prüfen",
  "Checks GitHub on request. Installation requires a PC, UART, Ethernet and the private recovery archive.":
    "Prüft GitHub auf Anfrage. Für die Installation brauchst du einen PC, UART, Ethernet und das private Wiederherstellungsarchiv.",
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
  section.innerHTML = '<p class="sub">Checks GitHub on request. Installation requires a PC, UART, Ethernet and the private recovery archive.</p>' +
    '<button type="button" id="checkUpdates">Check GitHub Releases</button>' +
    '<p role="status" class="sub"></p><div class="actions"></div>';
  document.getElementById("updates").append(section);
  const button = section.querySelector("button");
  const status = section.querySelector('[role="status"]');
  const list = section.querySelector(".actions");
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
