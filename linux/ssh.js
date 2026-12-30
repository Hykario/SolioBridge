"use strict";
// Use the dashboard's authenticated radio action and status refresh. Only
// metadata comes back. Editing credentials never implicitly opens a port.
window.sshUI = (() => {
  const el = id => document.getElementById(id);
  const text = (id, value) => { el(id).textContent = tr(value); };
  const modal = el("modal"), toggle = el("sshToggle");
  let current, editing = false, pending = false, submit, rendered;
  function leave() {
    editing = false;
    modal.close();
    el("modalForm").reset();
    el("host").open = false;
    if (current) draw();
  }
  function render(s) {
    current = s.persistent && s.radio?.ssh;
    el("ssh").hidden = !current;
    if (!current) return leave();
    if (current.enabled) editing = false;
    el("command").textContent = "ssh solio@" + location.hostname;
    el("hostfp").textContent = current.fingerprint || "";
    draw();
  }
  function draw() {
    const {enabled, password, keys, listening, revision} = current;
    const methods = Number(password) + Number(!!keys.length);
    el("ssh").dataset.state = enabled ? "on" : editing ? "setup" : "off";
    toggle.checked = enabled || editing;
    text("sshStatus", enabled ? listening ? "On" : "Waiting" : editing ? "Setup" : "Off");
    el("sshStatus").classList.toggle("live", enabled && listening);
    text("sshSubtitle", enabled ? listening ? "Local network only · Port 22 · Root login blocked" :
      "SSH cannot listen yet. Check the network and port 22." :
      editing ? "Port 22 stays closed until you enable SSH." :
        "Open a terminal on the bridge from your local network. Port 22 is closed.");
    el("panelBody").hidden = !enabled && !editing;
    el("connect").hidden = !enabled || !listening;
    el("draftbar").hidden = enabled;
    text("hint", methods === 2 ? "Sign in as solio with either a public key or the SSH password." :
      password ? "Sign in as solio with the SSH password." :
      keys.length ? "Sign in as solio with an authorized public key." :
      "Choose one or both methods for the solio account. Root login is blocked.");
    text("hasKey", enabled ? "Enabled" : "Saved");
    text("hasPwd", enabled ? "Enabled" : "Saved");
    el("hasKey").hidden = !keys.length;
    el("hasPwd").hidden = !password;
    text("keyDesc", keys.length ? "Ed25519" : "Add an Ed25519 key from your computer.");
    text("passDesc", password ? "Separate from the administrator password." : "Set a separate password for solio.");
    text("passBtn", password ? "Change" : "Set password");
    el("rmPass").hidden = !password;
    text("draftInfo", methods ? "Saved methods are kept when SSH is off." : "Add a key or set a password to continue.");
    if (rendered !== revision) {
      rendered = revision;
      el("keys").replaceChildren(...keys.map(key => {
        const row = document.createElement("div");
        row.className = "row keyrow";
        row.innerHTML = '<div translate="no"><b></b><small class="mono"></small></div><button class="simple danger">Remove</button>';
        row.querySelector("b").textContent = key.name;
        row.querySelector("small").textContent = key.fingerprint;
        const button = row.querySelector("button");
        button.setAttribute("aria-label", tr("Remove") + " " + key.name);
        button.onclick = () => remove(key);
        return row;
      }));
    }
    for (const control of el("ssh").querySelectorAll("input,button")) control.disabled = pending;
    el("enable").disabled = pending || !methods;
  }
  async function send(operation, revision, fields = {}) {
    if (pending || !current) return;
    pending = true;
    draw();
    el("submit").disabled = true;
    try {
      if (await radioAction({action:"ssh", operation, revision, ...fields})) {
        modal.close();
        if (operation === "enable" || operation === "disable") editing = false;
      } else text("sshError", el("message").textContent || "Cannot apply SSH settings.");
    } finally {
      pending = false;
      el("submit").disabled = false;
      if (current) draw();
    }
  }
  function ask(operation, title, description, label, fields = () => ({})) {
    const revision = current.revision;
    text("modalHeading", title);
    text("modalText", description);
    text("submit", label);
    el("keyBox").hidden = operation !== "add";
    el("passwordBox").hidden = operation !== "password";
    text("sshError", "");
    submit = () => {
      const data = fields();
      if (data) send(operation, revision, data);
    };
    modal.showModal();
  }
  modal.onclose = () => { el("modalForm").reset(); submit = null; };
  el("modalForm").onsubmit = event => { event.preventDefault(); submit?.(); };
  el("close").onclick = () => modal.close();
  toggle.onchange = () => {
    if (current.enabled) {
      toggle.checked = true;
      ask("disable", "Turn off SSH?", "Active SSH sessions will end. Saved sign-in methods will be kept.", "Turn off SSH");
    } else {
      editing = toggle.checked;
      draw();
    }
  };
  el("cancel").onclick = leave;
  el("enable").onclick = () => send("enable", current.revision);
  el("passBtn").onclick = () => ask("password", current.password ? "Change SSH password" : "Set SSH password",
    "Use 15–128 characters for solio. Your dashboard password stays the same.", "Save password", () => {
      const password = el("sshPassword").value;
      if (!password || password !== el("sshConfirm").value) {
        text("sshError", "The passwords don’t match. Try again.");
        return;
      }
      el("modalForm").reset();
      return {password};
    });
  el("keyBtn").onclick = () => ask("add", "Add a public key",
    "Paste one line from a .pub file. Never paste your private key.", "Add key",
    () => ({name:el("keyName").value, key:el("keyData").value}));
  function remove(key) {
    const last = current.enabled && Number(current.password) + current.keys.length === 1;
    ask(key ? "remove" : "clear", key ? "Remove public key?" : "Remove SSH password?",
      last ? "Removing the last sign-in method turns off SSH and ends active sessions." :
      "This sign-in method will stop working. Active SSH sessions will end.",
      last ? "Remove and turn off SSH" : "Remove", () => key ? {fingerprint:key.fingerprint} : {});
  }
  el("rmPass").onclick = () => remove();
  el("copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(el("command").textContent);
      message("Command copied.");
    } catch {
      getSelection().selectAllChildren(el("command"));
      message("Command selected. Use your device’s copy action.");
    }
  };
  return {render, leave};
})();
