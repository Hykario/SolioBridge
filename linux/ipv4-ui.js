"use strict";

window.createIPv4Editor = function ({ $, put, state, available, send }) {
  const links = { eth0: "Ethernet", wlan0: "Wi-Fi" };
  const linkIP = device =>
    device === "eth0" ? state().address : state().radio.wifi.connected ? state().radio.wifi.ip : "";
  function ipv4Number(raw) {
    const parts = raw.split(".");
    if (parts.length !== 4 || parts.some(p => !/^(0|[1-9]\d{0,2})$/.test(p) || +p > 255)) return null;
    return parts.reduce((n, octet) => n * 256 + Number(octet), 0);
  }
  function usableIP(raw) {
    return (
      ipv4Number(raw) !== null &&
      Number(raw.split(".")[0]) < 224 &&
      !/^(0|127|169\.254|192\.168\.4)\./.test(raw)
    );
  }
  function prefixLength(raw) {
    if (/^([1-9]|[12]\d|30)$/.test(raw)) return Number(raw);
    const bits = ipv4Number(raw)?.toString(2).padStart(32, "0");
    return /^1{1,30}0+$/.test(bits) ? bits.indexOf("0") : 0;
  }
  function checkStatic(c) {
    const hosts = 2 ** (32 - c.prefix);
    const valid = value => usableIP(value) && ![0, hosts - 1].includes(ipv4Number(value) % hosts);
    if (!c.prefix) return ["prefix", "Use a prefix from 1 to 30 or a matching subnet mask."];
    if (!valid(c.address))
      return ["address", "Choose a usable IPv4 host outside the 192.168.4.0/24 setup subnet."];
    if (c.address === linkIP(c.device === "eth0" ? "wlan0" : "eth0"))
      return ["address", "Ethernet and Wi-Fi need different addresses."];
    if (
      c.gateway &&
      (!valid(c.gateway) ||
        c.address === c.gateway ||
        Math.floor(ipv4Number(c.address) / hosts) !== Math.floor(ipv4Number(c.gateway) / hosts))
    )
      return ["gateway", "Use a different host on the same subnet for the gateway."];
    const dns = c.dns.split(/[ ,]+/);
    if (c.dns && (dns.length > 2 || !dns.every(usableIP)))
      return ["dns", "Enter one or two DNS addresses separated by a comma or space."];
  }
  let trial;

  function countdown() {
    if (!trial) return;
    const seconds = Math.max(0, Math.ceil((trial.deadline - Date.now()) / 1000));
    put("ipv4Seconds", seconds ? seconds + " s to confirm" : "Confirmation expired");
    $("ipv4Confirm").disabled = !seconds || !available();
    if (!seconds) {
      $("ipv4Link").hidden = $("ipv4Confirm").hidden = true;
      put("ipv4Message", "Reconnect at the previous address.");
    }
  }
  setInterval(countdown, 1000);
  function showTrial(device, address, seconds, active) {
    trial = { device, deadline: Date.now() + seconds * 1000, active };
    $("ipv4Pending").hidden = false;
    put("ipv4Title", "Verify " + links[device] + " settings");
    const here = active && location.hostname === address;
    put(
      "ipv4Message",
      here
        ? "Confirm to keep this address."
        : address
          ? "Sign in at the new address to confirm."
          : "Find the new address on your router and sign in.",
    );
    const link = $("ipv4Link");
    link.hidden = here || !address || !usableIP(address);
    if (!link.hidden) {
      link.href = "https://" + address + "/#network";
      link.textContent = "Open " + address + " ↗";
    }
    $("ipv4Confirm").hidden = !active;
    countdown();
  }
  $("ipv4Confirm").onclick = () => {
    if (trial?.active && trial.deadline > Date.now() && state().radio.ipv4.pending?.device === trial.device)
      send({ action: "ipv4-confirm", device: trial.device });
  };
  const editors = {};
  function ipv4Editor(device) {
    const root = $(device + "IPv4");
    root.append($("ipv4Editor").content.cloneNode(true));
    const fields = {};
    for (const control of root.querySelectorAll("[data-ip]")) {
      const key = control.dataset.ip;
      fields[key] = control;
      control.id = device + "-" + key;
      control.autocomplete = "off";
    }
    const preview = root.querySelector(".preview");
    const summary = root.querySelector("summary");
    summary.setAttribute("aria-label", links[device] + " network details");
    let dirty = false,
      previous;
    function update(config, locked) {
      const current = config?.[device];
      root.hidden = !current;
      if (!current) return;
      const connected =
        device === "eth0" ? state().radio.lan : state().radio.wifi.connected || state().radio.wifi.associated;
      const key = JSON.stringify(current);
      if (!dirty && previous !== key) {
        previous = key;
        fields.mode.value = current.mode;
        fields.address.value = current.address || linkIP(device) || "";
        fields.prefix.value = current.prefix || "24";
        fields.gateway.value = current.gateway || "";
        fields.dns.value = current.dns || "";
      }
      const mode = fields.mode.value,
        fixed = mode === "static";
      const label = m => (m === "static" ? "Static" : "DHCP");
      summary.querySelector("span").textContent =
        mode === current.mode
          ? fixed
            ? "Static"
            : current.fallback
              ? "Temporary DHCP"
              : "Automatic"
          : label(current.mode) + " → " + label(mode);
      root.querySelector(".fields").hidden = !fixed;
      const body = { action: "ipv4", device, mode };
      if (fixed) {
        for (const key of ["address", "gateway", "dns"]) body[key] = fields[key].value.trim();
        body.prefix = prefixLength(fields.prefix.value.trim());
      }
      const invalid = fixed && checkStatic(body);
      for (const input of root.querySelectorAll("input"))
        input.setAttribute("aria-invalid", String(invalid?.[0] === input.dataset.ip));
      const changed =
        current.fallback ||
        mode !== current.mode ||
        (fixed && ["address", "prefix", "gateway", "dns"].some(k => body[k] !== (current[k] || "")));
      const hint = !connected
        ? "Connect " + links[device] + " before changing its address."
        : locked
          ? "Finish verifying the current change first."
          : invalid
            ? invalid[1]
            : fixed
              ? "https://" + body.address + "/"
              : current.fallback
                ? "The saved static address is unavailable. Apply and confirm to keep DHCP."
                : "";
      if (preview.textContent !== hint) preview.textContent = hint;
      preview.classList.toggle("invalid", !!invalid && connected && !locked);
      fields.apply.disabled = locked || !available() || !connected || !changed || !!invalid;
      return body;
    }
    const redraw = () => update(state().radio.ipv4, !!trial);
    root.oninput = () => {
      dirty = true;
      redraw();
    };
    fields.cancel.onclick = () => {
      dirty = false;
      previous = null;
      root.open = false;
      redraw();
    };
    fields.apply.onclick = async () => {
      const body = redraw();
      if (fields.apply.disabled || !available()) return;
      showTrial(device, body.address || "", 90);
      $("ipv4Pending").scrollIntoView({ block: "nearest" });
      fields.apply.disabled = true;
      const accepted = await send(body);
      if (accepted === false) {
        trial = null;
        $("ipv4Pending").hidden = true;
        redraw();
      } else {
        dirty = false;
        previous = null;
        root.open = false;
      }
    };
    return update;
  }
  function render(config) {
    const pending = config?.pending;
    if (pending) {
      const device = pending.device,
        fixed = config[device].mode === "static";
      const ip = linkIP(device),
        target = fixed ? config[device].address : ip;
      showTrial(device, target, pending.seconds, !!target && usableIP(target) && target === ip);
    } else if (trial?.active !== undefined || trial?.deadline <= Date.now()) {
      trial = null;
      $("ipv4Pending").hidden = true;
    }
    for (const device of Object.keys(links)) (editors[device] ??= ipv4Editor(device))(config, !!trial);
  }

  return {
    render,
    get pending() {
      return !!trial;
    },
  };
};
