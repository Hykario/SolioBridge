"use strict";

window.createApiUI = function ({ $, message, confirmAction, refresh }) {
  const panel = $("api"), dialog = $("tokenDialog"), form = $("tokenForm"), secret = $("tokenValue");
  let pending = false, rendered, trial = false;

  function leave() {
    dialog.close();
    form.reset();
    secret.value = "";
  }
  dialog.onclose = () => { if (!dialog.open) leave(); };
  dialog.oncancel = event => { if (pending) event.preventDefault(); };
  $("closeToken").onclick = leave;
  $("apiUrl").textContent = location.origin + "/api/v1";
  $("copyUrl").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("apiUrl").textContent);
      message("API address copied.");
    } catch {
      getSelection().selectAllChildren($("apiUrl"));
      message("Address selected. Use your device’s copy action.");
    }
  };
  $("copyToken").onclick = async () => {
    try {
      await navigator.clipboard.writeText(secret.value);
      $("copyToken").textContent = tr("Copied");
    } catch {
      secret.select();
      notice("Token selected. Use your device’s copy action.");
    }
  };
  function notice(text) {
    $("tokenNotice").textContent = tr(text);
    $("tokenNotice").hidden = !text;
  }
  function showResult(value) {
    secret.value = value;
    $("tokenSettings").hidden = $("createToken").hidden = !!value;
    $("tokenResult").hidden = $("copyToken").hidden = !value;
    $("closeToken").textContent = tr(value ? "Done" : "Cancel");
    $("copyToken").textContent = tr("Copy");
    $("tokenTitle").textContent = tr(value ? "Token created" : "Create token");
    notice("");
    if (value) secret.select();
  }
  $("newToken").onclick = () => {
    showResult("");
    dialog.showModal();
  };
  function disable() {
    for (const button of panel.querySelectorAll("button:not(#copyUrl)")) button.disabled = pending || trial;
    $("closeToken").disabled = pending;
    $("createToken").disabled = pending || trial;
    $("tokenName").disabled = $("tokenControl").disabled = pending;
  }
  async function manage(data) {
    if (pending || trial) return;
    pending = true;
    disable();
    notice("");
    try {
      const response = await fetch("/api-tokens", { method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify(data), signal: AbortSignal.timeout(10000) });
      if (response.status === 401) return location.reload();
      const result = await response.json();
      if (dialog.open && data.action === "create") {
        if (response.ok) showResult(result.token);
        else notice(result);
      } else if (typeof result === "string") message(result);
    } catch {
      if (dialog.open) notice("Gateway unavailable.");
      else message("Gateway unavailable.");
    } finally {
      pending = false;
      disable();
      await refresh();
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (!secret.value) manage({action: "create", name: $("tokenName").value,
      scope: $("tokenControl").checked ? "bridge" : "read"});
  };
  function row(token) {
    const item = document.createElement("div");
    item.className = "row";
    item.innerHTML = '<div class="box"><div><b translate="no"></b><p class="sub"></p></div></div><button class="danger">Revoke</button>';
    item.querySelector("b").textContent = token.name;
    item.querySelector("p").textContent = tr(token.scope === "bridge" ? "Bridge control" : "Read only");
    const button = item.querySelector("button");
    button.setAttribute("aria-label", tr("Revoke") + " " + token.name);
    button.onclick = () => confirmAction("Revoke token?", tr("Access will stop immediately.") + " (" + token.name + ")",
      "Revoke", () => manage({action: "revoke", id: token.id}), true);
    return item;
  }
  function render(state) {
    panel.hidden = !state.persistent || !state.apiTokens;
    if (panel.hidden) return leave();
    trial = state.updateTrial;
    const signature = JSON.stringify(state.apiTokens);
    if (signature !== rendered) {
      rendered = signature;
      $("apiList").replaceChildren(...state.apiTokens.map(row));
      $("apiList").hidden = !state.apiTokens.length;
    }
    disable();
  }
  return { render, leave };
};
