"use strict";
// Use the dashboard's authenticated radio action and status refresh. Only
// metadata comes back. Editing credentials never implicitly opens a port.
window.createSshUI = function ({ send: radioAction, message }) {
  const el = id => document.getElementById(id);
  const text = (id, value) => { el(id).textContent = tr(value); };
  const modal = el("modal"), toggle = el("sshToggle"), root = el("sshRoot");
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
    el("sshWaiting").hidden = !enabled || listening;
    el("panelBody").hidden = !enabled && !editing;
    el("connect").hidden = !enabled || !listening;
    if (!pending) root.checked = !!current.root;
    el("rootCommand").hidden = !current.root;
    el("draftbar").hidden = enabled;
    text("hasKey", enabled ? "Enabled" : "Saved");
    text("hasPwd", enabled ? "Enabled" : "Saved");
    el("hasKey").hidden = !keys.length;
    el("hasPwd").hidden = !password;
    text("passBtn", password ? "Change" : "Set password");
    el("rmPass").hidden = !password;
    el("draftInfo").hidden = !!methods;
    if (rendered !== revision) {
      rendered = revision;
      el("keys").replaceChildren(...keys.map(key => {
        const row = document.createElement("div");
        row.className = "row keyrow";
        row.innerHTML = '<details translate="no"><summary><b></b></summary><small class="mono"></small></details><button class="danger">Remove</button>';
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
    el("modalText").hidden = !description;
    text("submit", label);
    el("submit").className = ["disable", "remove", "clear"].includes(operation) ? "danger" : "primary";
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
      ask("disable", "Turn off SSH?", "Active SSH sessions will end.", "Turn off SSH");
    } else {
      editing = toggle.checked;
      draw();
    }
  };
  el("cancel").onclick = leave;
  el("enable").onclick = () => send("enable", current.revision);
  root.onchange = () => send("root", current.revision, {enabled:root.checked});
  el("passBtn").onclick = () => ask("password", current.password ? "Change SSH password" : "Set SSH password",
    "Separate from your dashboard password.", "Save password", () => {
      const password = el("sshPassword").value;
      if (!password || password !== el("sshConfirm").value) {
        text("sshError", "The passwords don’t match. Try again.");
        return;
      }
      el("modalForm").reset();
      return {password};
    });
  el("keyBtn").onclick = () => ask("add", "Add a public key",
    "Use a .pub file. Never paste a private key.", "Add key",
    () => ({name:el("keyName").value, key:el("keyData").value}));
  function remove(key) {
    const last = current.enabled && Number(current.password) + current.keys.length === 1;
    ask(key ? "remove" : "clear", key ? "Remove public key?" : "Remove SSH password?",
      last ? "This turns off SSH and ends active sessions." :
      current.enabled ? "Active SSH sessions will end." : "",
      "Remove", () => key ? {fingerprint:key.fingerprint} : {});
  }
  el("rmPass").onclick = () => remove();
  for (const row of el("connect").querySelectorAll(".ssh-command")) {
    const command = row.querySelector("code");
    command.textContent = "ssh " + row.dataset.user + "@" + location.hostname;
    row.querySelector("button").onclick = async () => {
      try {
        await navigator.clipboard.writeText(command.textContent);
        message("Command copied.");
      } catch {
        getSelection().selectAllChildren(command);
        message("Command selected. Use your device’s copy action.");
      }
    };
  }
  return {render, leave};
};
