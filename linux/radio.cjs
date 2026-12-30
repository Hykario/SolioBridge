// Root owns the network tools and configuration. The HTTPS dashboard sends
// bounded requests over a local socket. Never put secrets in arguments or logs.
"use strict";
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: sleep } = require("node:timers/promises");
const { pbkdf2Sync } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const network = require("./network.cjs");
const ipv4 = require("./ipv4.cjs");
const exec = promisify(execFile);
const work = "/run/wireless";
const statePath = "/run/bridge-wireless.json";
const socket = "/run/bridge-wireless.sock";
const iface = (name) => fs.existsSync("/sys/class/net/" + name);
const address = (name) => os.networkInterfaces()[name]?.find((i) => i.family === "IPv4");
const ip = (name) => address(name)?.address;
function read(path) {
  try { return fs.readFileSync(path, "utf8").trim(); } catch { return ""; }
}
const carrier = (name = "eth0") => read("/sys/class/net/" + name + "/carrier") === "1";
function replace(path, text, publish = false) {
  const tmp = path + ".tmp";
  fs.writeFileSync(tmp, text, { mode: 0o600, flush: true });
  if (publish) {
    fs.chownSync(tmp, 0, 65534);
    fs.chmodSync(tmp, 0o640);
  }
  fs.renameSync(tmp, path);
  if (!publish) {
    const fd = fs.openSync(require("node:path").dirname(path), "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}

function decodeSSID(raw) {
  // wpa_cli escapes non-ASCII octets as \xNN.
  const bytes = raw.replace(/\\(x[0-9a-f]{2}|[\\"nret])/gi, (_, v) =>
    v.length === 3 ? String.fromCharCode(parseInt(v.slice(1), 16)) :
      ({ n: "\n", t: "\t", r: "\r", e: "\x1b" })[v] || v);
  return Buffer.from(bytes, "latin1").toString("utf8");
}
const validSSID = (s) => typeof s === "string" && s.length > 0 && Buffer.byteLength(s) <= 32 &&
  !/[\x00-\x1f\x7f\ufffd]/.test(s);
function networks(output) {
  const found = new Map();
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split("\t");
    const [, freq, level, flags, raw] = fields;
    if (fields.length !== 5 || !raw || !Number(freq) || !/^-?\d+$/.test(level)) continue;
    const ssid = decodeSSID(raw);
    if (!validSSID(ssid)) continue;
    // Transition-mode APs advertise two distinct choices. Never silently
    // replace an explicit SAE selection with a WPA2 association.
    const choices = [];
    if (/(?:WPA2|RSN)-[^\]]*\bSAE\b/.test(flags)) choices.push("WPA3");
    if (/(?:WPA2|RSN)-[^\]]*\bPSK\b/.test(flags)) choices.push("WPA2");
    if (!choices.length) choices.push(/WPA|RSN|WEP|OWE|EAP|PRIVACY|DPP|WAPI|SAE/.test(flags)
      ? "Unsupported" : "Open");
    const signal = Number(level);
    for (const security of choices) {
      const id = security + "/" + ssid;
      if (!found.has(id) || found.get(id).signal < signal) found.set(id, {ssid, signal, security});
    }
  }
  return [...found.values()].sort((a,b) => b.signal - a.signal).slice(0, 80);
}
function profile({ ssid, security, password }) {
  if (!validSSID(ssid) || typeof password !== "string" || /[\x00-\x1f\x7f]/.test(password))
    throw Error("Invalid network details");
  if (security === "Open" && !password) return { ssid, security };
  if (security === "WPA2" && /^[\da-f]{64}$/i.test(password)) return {ssid, security, key: password};
  if (Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 63) throw Error("Invalid password");
  if (security === "WPA2") return { ssid, security,
    key: pbkdf2Sync(password, ssid, 4096, 32, "sha1").toString("hex") };
  if (security === "WPA3") return { ssid, security, key: password };
  throw Error("Unsupported network");
}
function supplicant(network) {
  const header = "ctrl_interface=" + work + "/control\nupdate_config=0\np2p_disabled=1\n" +
    (network?.security === "WPA3" ? "sae_pwe=2\n" : "");
  if (!network) return header;
  const { ssid, security, key } = network;
  if (!validSSID(ssid)) throw Error("Invalid SSID");
  let auth;
  if (security === "WPA2" && typeof key === "string" && /^[a-f0-9]{64}$/i.test(key))
    auth = "key_mgmt=WPA-PSK\nproto=RSN\npsk=" + key;
  else if (security === "WPA3" && typeof key === "string" && !/[\x00-\x1f\x7f]/.test(key) &&
      Buffer.byteLength(key) >= 8 && Buffer.byteLength(key) <= 63)
    auth = "key_mgmt=SAE\nieee80211w=2\nsae_password=" + Buffer.from(key).toString("hex") + "\nproto=RSN";
  else if (security === "Open") auth = "key_mgmt=NONE";
  else throw Error("Invalid saved credentials");
  return header + "network={\nssid=" + Buffer.from(ssid).toString("hex") +
    "\nscan_ssid=1\n" + auth + "\n}\n";
}
function wantAP(enabled, lan, connected, elapsed, saved) {
  return enabled && !lan && !connected && elapsed >= (saved ? 35000 : 8000);
}
function negotiated(info) {
  const value = /^key_mgmt=([^\r\n]+)$/m.exec(info)?.[1];
  if (/^(?:FT-)?SAE(?:-EXT-KEY)?$/.test(value)) return "WPA3";
  if (/^(?:WPA2-PSK|WPA-PSK|FT-PSK)(?:-SHA256)?$/.test(value)) return "WPA2";
  return value === "NONE" ? "Open" : "";
}
const command = async (file, ...args) =>
  (await exec(file, args, { timeout: 5000, killSignal: "SIGKILL", maxBuffer: 256 * 1024 })).stdout;
const cli = (...args) => command("/sbin/wpa_cli", "-p", work + "/control", "-i", "wlan0", ...args);
function start(file, args, env = process.env) {
  const child = spawn(file, args, {stdio:"ignore", env});
  child.on("error", () => { child.failed = true; });
  return child;
}
const alive = (p) => p && !p.failed && p.exitCode === null && !p.signalCode;
async function stop(p) {
  if (!alive(p)) return;
  p.kill("SIGTERM");
  for (let i=0; i<20 && alive(p); i++) await sleep(50);
  if (alive(p)) p.kill("SIGKILL");
}
function request(data, internal = false) {
  if (!internal && data.action === "name-conflict") return Promise.resolve([400, "Invalid wireless action."]);
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socket);
    client.setTimeout(5000, () => client.destroy(Error("Timeout")));
    client.once("connect", () => client.write(JSON.stringify(data) + "\n"));
    let response = "";
    client.on("data", (chunk) => { response += chunk; });
    client.once("error", reject);
    client.once("end", () => {
      try { resolve(JSON.parse(response)); } catch { reject(Error("Radio service unavailable")); }
    });
  });
}
let mdns, zone = "UTC";
function status() {
  try {
    const state = JSON.parse(read(statePath));
    if (state.network) {
      zone = state.network.zone;
      state.network.clock = network.clock(zone).display;
      state.network.mdns = !!mdns?.active();
    }
    return state;
  } catch { return undefined; }
}
function timestamp() { return network.clock(zone).time; }
function announce() {
  mdns = network.discovery({
    conflict: name => request({action:"name-conflict", name}, true).catch(() => {}),
  });
  function update() {
    const info = status()?.network;
    const interfaces = os.networkInterfaces();
    const addresses = [];
    for (const dev of ["eth0", "wlan0"]) {
      if (!info?.links[dev].up) continue;
      const lease = read("/run/lease-" + dev);
      const binding = interfaces[dev]?.find(r => r.family === "IPv4" && r.address === lease);
      if (binding) addresses.push({address:binding.address, netmask:binding.netmask});
    }
    mdns.update(info?.name, addresses);
  }
  update();
  setInterval(update, 1000).unref();
}
module.exports = { profile, supplicant, networks, negotiated, wantAP, request, status, announce, timestamp };

async function supervise() {
  const bt = require("./bridge-bluetooth.cjs");
  process.umask(0o077);
  fs.mkdirSync(work, {recursive:true, mode:0o700});
  const persistent = fs.existsSync("/run/bridge-persistent");
  const directory = persistent ? "/run/private/p8/bridgemax" : work;
  // A damaged optional SSH configuration must not interrupt networking.
  let ssh;
  if (persistent) {
    try { ssh = require("./ssh.cjs").service({directory, replace, read}); }
    catch { console.error("SSH unavailable. Check persistent settings."); }
  }
  const config = directory + "/wireless.json";
  const ipv4Path = directory + "/ipv4.json";
  let prefs = {wifi:true, bluetooth:false, network:null};
  if (fs.existsSync(config)) {
    try {
      const saved = JSON.parse(read(config));
      if (typeof saved.wifi !== "boolean" || typeof saved.bluetooth !== "boolean") throw Error();
      supplicant(saved.network);
      prefs = saved;
    } catch { prefs.wifi = false; }
  }
  let local = network.defaults, duplicate = 1;
  if (prefs.local) {
    try { local = network.settings(prefs.local); }
    catch { local = {...network.defaults, ntp:""}; }
  }
  const name = () => network.nextName(local.hostname, duplicate);
  function setHostname() {
    try { fs.writeFileSync("/proc/sys/kernel/hostname", name() + "\n"); } catch { /* read-only proc */ }
  }
  setHostname();
  const suffix = read("/etc/bridge-web/eth0").replaceAll(":", "").slice(-4).toUpperCase();
  const wifi = {available:iface("wlan0"), enabled:prefs.wifi, connected:false, ssid:"", saved:"",
    ip:"", setup:false, apName:"SolioBridge-Setup-" + suffix, error:"", scanning:false, networks:[]};
  const bluetooth = {available:fs.existsSync("/sys/class/bluetooth/hci0"), enabled:false,
    scanning:false, error:"", devices:[]};
  const sensors = bt.registry(prefs.sensors, sensors => save({sensors}));
  let nextBLE = 0;
  let wpa, ap, leases, last = "", busy = false, btBusy = false;
  let offline = performance.now(), changed = true, lastScan = -Infinity, nextAP = 0;
  let missed = 0, uncertain = 0;
  wifi.associated = false;
  const links = {eth0:{}, wlan0:{}};
  const link = (dev) => carrier(dev) && (dev === "eth0" ?
    fs.existsSync("/run/eth0-ready") : prefs.wifi && wifi.associated && !changed);
  const probe = (dev, target) => command("/usr/sbin/arping", "-D", "-q", "-I", dev, "-c", "2", "-w", "2", target);
  function live(dev, selected) {
    const actual = address(dev);
    if (!actual || actual.address !== read("/run/lease-" + dev)) return;
    const mode = read("/run/mode-" + dev);
    if (selected && (mode !== selected.mode || links[dev]?.applied !== selected)) return;
    if (mode === "static" && selected &&
        (actual.address !== selected.address || actual.netmask !== ipv4.mask(selected.prefix))) return;
    const dns = read("/run/dns-" + dev).replace(/^nameserver /gm, "").split(/\s+/).slice(0, 2).join(" ");
    const prefix = Number(actual.cidr?.split("/")[1]) || 24;
    return {mode, address:actual.address, prefix, gateway:read("/run/gateway-" + dev), dns};
  }
  const addresses = ipv4.settings({
    raw:read(ipv4Path), write:(value) => replace(ipv4Path, value), link, live, probe
  });
  const hook = "/usr/lib/bridge/dhcp";
  async function apply(dev, selected) {
    const env = {PATH:process.env.PATH, interface:dev};
    if (selected) Object.assign(env, {ip:selected.address, subnet:ipv4.mask(selected.prefix),
      router:selected.gateway, dns:selected.dns});
    await exec(hook, [selected ? "static" : "deconfig"], {env, timeout:5000, killSignal:"SIGKILL"});
  }
  let generation = 0;
  // Only this loop starts an address client on real dashboard hardware. Invalidate
  // old hooks before stopping the worker, including orphans after a process crash.
  async function reconcile(dev, up) {
    const state = links[dev];
    const pidFile = "/run/udhcpc-" + dev + ".pid";
    const token = work + "/client-" + dev;
    if (!state.initialized) {
      state.initialized = true;
      const pid = Number(read(pidFile));
      if (Number.isSafeInteger(pid) && pid > 1 &&
          read("/proc/" + pid + "/cmdline").startsWith("/sbin/udhcpc\0-f\0-i\0" + dev + "\0")) {
        fs.rmSync(token, {force:true});
        try { process.kill(pid, "SIGTERM"); } catch {}
      }
      if (read("/run/lease-" + dev)) state.applied = {};
    }
    if (!up) addresses.disconnected(dev);
    let selected = up ? addresses.target(dev) : null;
    if (selected === state.applied && (selected?.mode === "static" ? live(dev, selected) : alive(state.client)))
      return;
    if (selected?.mode === "static" && addresses.trial()?.next !== selected && ip(dev) !== selected.address) {
      // Recheck saved profiles on boot and reconnection. A conflicting address
      // gets temporary DHCP until link loss. Never overwrite the saved profile.
      try { await probe(dev, selected.address); }
      catch { addresses.failed(dev, selected); selected = ipv4.dhcp; }
      if (!link(dev) || selected !== addresses.target(dev)) return;
    }
    if (state.client || state.applied) {
      if (state.applied === ipv4.dhcp) state.previous = live(dev)?.address || state.previous;
      fs.rmSync(token, {force:true});
      await stop(state.client);
      state.client = null;
      await apply(dev);
      state.applied = null;
    }
    if (!selected || !link(dev)) return;
    if (selected.mode === "static") {
      try { await apply(dev, selected); }
      catch {
        // A failed gateway or address must never strand a static trial.
        await apply(dev);
        addresses.failed(dev, selected);
        selected = addresses.target(dev);
        if (selected.mode !== "dhcp") return;
      }
    }
    if (selected.mode === "dhcp") {
      const id = process.pid + "-" + (++generation);
      replace(token, id);
      const hostname = name();
      const request = state.previous ? ["-r", state.previous] : [];
      state.client = start("/sbin/udhcpc", ["-f","-i",dev,"-x","hostname:" + hostname,
        "-T","3","-t","4","-A","8","-p",pidFile,...request,"-s",hook], {...process.env, bridge_client:id});
    }
    state.applied = selected;
  }
  let ntpd, serverName, instance, retry = 0;
  const ntpStatus = work + "/ntp-status", ntpPid = work + "/ntp-pid";
  const orphan = Number(read(ntpPid));
  if (Number.isSafeInteger(orphan) && orphan > 1 &&
      read("/proc/" + orphan + "/cmdline").startsWith("/usr/sbin/ntpd\0-n\0-S\0/usr/sbin/bridge-hardware\0")) {
    try { process.kill(orphan, "SIGTERM"); } catch {}
  }
  function syncClock() {
    const target = (live("eth0") || live("wlan0")) ? local.ntp : "";
    if (target !== serverName) {
      if (alive(ntpd)) ntpd.kill("SIGTERM");
      serverName = target;
      instance = ntpd = null;
      retry = 0;
    }
    if (!target || alive(ntpd) || performance.now() < retry) return;
    retry = performance.now() + 30000;
    instance = process.pid + "-" + (++generation);
    ntpd = start("/usr/sbin/ntpd", ["-n", "-S", "/usr/sbin/bridge-hardware", "-p", target],
      {PATH:process.env.PATH, bridge_ntp:instance});
    if (ntpd.pid) replace(ntpPid, String(ntpd.pid));
  }
  function publish() {
    bluetooth.bthome = sensors.status();
    wifi.saved = prefs.network?.ssid || "";
    wifi.enabled = prefs.wifi;
    wifi.ssid = wifi.connected ? wifi.saved : "";
    wifi.ip = wifi.connected ? ip("wlan0") || "" : wifi.setup ? "192.168.4.1" : "";
    const info = {...local, name:name(), links:network.linkDetails(os.networkInterfaces(), read),
      synced:!!alive(ntpd) && network.synchronized(read(ntpStatus), instance, os.uptime())};
    const text = JSON.stringify({wifi, bluetooth, ssh:ssh?.status(), lan:carrier(), ipv4:addresses.status(), network:info});
    if (text !== last) { replace(statePath, text, true); last = text; }
  }
  function save(changes) {
    const next = {...prefs, ...changes};
    if (Object.hasOwn(changes, "network") &&
        (!changes.network || prefs.network?.ssid !== changes.network.ssid)) addresses.resetWifi();
    replace(config, JSON.stringify(next));
    prefs = next;
  }
  async function power(enable) {
    btBusy = true;
    try {
      bluetooth.enabled = enable ? await bt.enable() : await bt.disable();
      if (!enable) { bluetooth.devices = []; sensors.clear(); }
      bluetooth.error = "";
      if (enable !== prefs.bluetooth) save({bluetooth:enable});
    } catch {
      bluetooth.error = "Unable to change Bluetooth power.";
    } finally { btBusy = false; publish(); }
  }
  async function scanBLE() {
    bluetooth.scanning = btBusy = true;
    bluetooth.error = "";
    publish();
    try {
      bluetooth.devices = await bt.scan(packets => {
        if (packets) sensors.observe(packets);
        else bluetooth.error = "BTHome receiver unavailable.";
      });
    }
    catch { bluetooth.error = "Bluetooth scan failed."; }
    finally {
      nextBLE = performance.now() + 4000 + Math.random() * 3000;
      bluetooth.scanning = btBusy = false;
      publish();
    }
  }
  async function scan() {
    if (wifi.scanning || !alive(wpa) || performance.now() - lastScan < 4000) return;
    wifi.scanning = true;
    lastScan = performance.now();
    publish();
    try {
      await cli("scan");
      await sleep(4200);
      if (!prefs.wifi) return;
      const output = await cli("scan_results");
      wifi.networks = networks(output).filter((n) => n.ssid !== wifi.apName);
    } catch { if (prefs.wifi) wifi.error = "Wi-Fi scan failed. Try again."; }
    finally { wifi.scanning = false; publish(); }
  }
  async function stopAP() {
    fs.rmSync("/run/lease-setup0", {force:true});
    await stop(leases);
    await stop(ap);
    leases = ap = null;
    if (iface("setup0")) {
      await command("/sbin/ip","link","set","setup0","down").catch(()=>{});
      await command("/usr/sbin/iw","dev","setup0","del").catch(()=>{});
    }
    wifi.setup = false;
  }
  async function startAP() {
    nextAP = performance.now() + 20000;
    if (carrier() || read("/proc/sys/net/ipv4/ip_forward") !== "0") return;
    await stopAP();
    try {
      await command("/usr/sbin/iw","dev","wlan0","interface","add","setup0","type","__ap");
      replace(work + "/ap.conf", [
        "interface=setup0", "driver=nl80211", "ssid=" + wifi.apName, "hw_mode=g", "channel=6",
        "auth_algs=1", "wpa=0", "ap_isolate=1", "max_num_sta=4", "wmm_enabled=1", ""
      ].join("\n"));
      if (carrier()) return await stopAP();
      ap = start("/usr/sbin/hostapd", [work + "/ap.conf"]);
      await sleep(900);
      if (!alive(ap) || carrier()) throw Error();
      await command("/sbin/ifconfig","setup0","192.168.4.1","netmask","255.255.255.0","up");
      leases = start("/usr/sbin/dnsmasq", ["--keep-in-foreground","--conf-file=/dev/null",
        "--user=nobody","--group=nobody","--port=0","--interface=setup0","--bind-interfaces",
        "--dhcp-range=192.168.4.20,192.168.4.49,255.255.255.0,10m","--dhcp-option=3",
        "--dhcp-option=6","--dhcp-leasefile=" + work + "/leases","--pid-file=" + work + "/dns.pid"]);
      await sleep(400);
      if (!alive(leases) || !alive(ap) || carrier()) throw Error();
      replace("/run/lease-setup0", "192.168.4.1\n", true);
      wifi.setup = true;
    } catch {
      await stopAP();
      wifi.error = "Setup Wi-Fi unavailable. Reconnect Ethernet.";
    }
  }
  function clearAssociation() {
    wifi.connected = wifi.associated = false;
    wifi.security = "";
    missed = uncertain = 0;
  }
  async function disconnect() {
    clearAssociation();
    await reconcile("wlan0", false);
  }
  async function station() {
    await disconnect();
    await stop(wpa);
    wpa = null;
    wifi.error = "";
    offline = performance.now();
    if (!prefs.wifi) {
      await stopAP();
      await command("/sbin/ip","link","set","wlan0","down");
      fs.rmSync(work + "/station.conf", {force:true});
      wifi.networks = [];
      return;
    }
    replace(work + "/station.conf", supplicant(prefs.network));
    await command("/sbin/ip","link","set","wlan0","up");
    wpa = start("/sbin/wpa_supplicant", ["-i","wlan0","-D","nl80211","-c",work + "/station.conf"]);
    for (let i=0; i<25; i++) {
      if (alive(wpa) && (await cli("ping").catch(()=>"")).includes("PONG")) break;
      await sleep(120);
    }
    if (!alive(wpa)) throw Error();
    void scan();
  }
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      wifi.available = iface("wlan0");
      const hadBluetooth = bluetooth.available;
      bluetooth.available = fs.existsSync("/sys/class/bluetooth/hci0");
      if (!hadBluetooth && bluetooth.available && prefs.bluetooth && !btBusy) void power(true);
      if (bluetooth.available && bluetooth.enabled && !btBusy && prefs.sensors?.length &&
          performance.now() >= nextBLE) void scanBLE();
      const lan = carrier();
      if (wifi.setup && (lan || !prefs.wifi || !alive(ap) || !alive(leases))) await stopAP();
      await reconcile("eth0", link("eth0"));
      if (!wifi.available) return await disconnect();
      if (changed || (prefs.wifi && !alive(wpa))) {
        changed = false;
        await station();
      }
      if (!prefs.wifi) return;
      const info = await cli("status").catch(()=>"");
      // Keep an established connection through two uncertain scan samples
      // while carrier stays up. Still reconcile address trials and rollbacks.
      // An explicit disconnect or profile change takes effect immediately.
      const state = /^wpa_state=([^\r\n]+)$/m.exec(info)?.[1];
      if (!state) {
        if (++missed >= 3) {
          // A live process with a wedged control socket needs restarting.
          changed = true;
          missed = 0;
        }
      } else missed = 0;
      uncertain = !state || state === "SCANNING" ? uncertain + 1 : 0;
      const holding = wifi.associated && uncertain > 0 && uncertain < 3;
      wifi.associated = !changed && carrier("wlan0") && (state === "COMPLETED" || holding);
      if (!wifi.associated) wifi.security = "";
      else if (!holding) wifi.security = negotiated(info);
      await reconcile("wlan0", link("wlan0"));
      wifi.connected = link("wlan0") && !!live("wlan0");
      if (wifi.connected) {
        offline = performance.now();
        wifi.error = "";
        if (wifi.setup) await stopAP();
      } else if (prefs.network && performance.now() - offline >= 35000) {
        wifi.error = wifi.associated ? "Waiting for a Wi-Fi address." : "Unable to connect. Check the Wi-Fi password and signal.";
      }
      if (!wifi.setup && performance.now() >= nextAP &&
          wantAP(prefs.wifi, lan, wifi.connected, performance.now() - offline, prefs.network)) await startAP();
    } catch { wifi.error = "Wi-Fi service unavailable. Retrying."; }
    finally { busy = false; syncClock(); publish(); }
  }
  async function action(data) {
    const {action, enabled} = data;
    const ok = (text) => [200, text];
    if (action === "name-conflict") {
      if (data.name === name()) {
        duplicate++;
        setHostname();
        publish();
      }
      return ok("Name checked.");
    }
    if (action === "ssh") {
      if (!ssh) return [503,"SSH unavailable."];
      try {
        const result = ssh.change(data);
        publish();
        return result;
      } catch { return [503,"Cannot apply SSH settings."]; }
    }
    if (action === "network") {
      let next;
      try { next = network.settings(data); } catch (error) { return [400, error.message]; }
      save({local:next});
      if (local.hostname !== next.hostname) duplicate = 1;
      local = next;
      setHostname();
      syncClock();
      publish();
      return ok("Network and time settings saved.");
    }
    if (action === "ipv4" || action === "ipv4-confirm") {
      const result = await addresses.action(data);
      publish();
      return result;
    }
    if (action === "bthome-save" || action === "bthome-remove") {
      const result = sensors.action(data);
      publish();
      return result;
    }
    if (action === "bluetooth" || action === "ble-scan") {
      if (!bluetooth.available || btBusy) return [409,"Bluetooth busy or unavailable."];
      if (action === "bluetooth" && typeof enabled === "boolean") {
        void power(enabled);
        return ok("Changing Bluetooth power.");
      }
      if (action === "ble-scan" && bluetooth.enabled) {
        void scanBLE();
        return ok("Scanning for BLE devices.");
      }
      return [400,"Check Bluetooth settings."];
    }
    if (!wifi.available) return [409,"Wi-Fi unavailable."];
    if (action === "scan" && prefs.wifi) {
      void scan();
      return ok("Scanning nearby networks.");
    }
    if (addresses.busy()) return [409, "Finish the pending address change first."];
    if (action === "wifi" && typeof enabled === "boolean") save({wifi:enabled});
    else if (action === "forget") save({network:null});
    else if (action === "connect" && prefs.wifi) {
      let network;
      try { network = profile(data); } catch { return [400,"Check the SSID, security and password."]; }
      if (network.ssid === wifi.apName) return [400,"Select your home network."];
      save({network});
    } else return [400,"Invalid wireless action."];
    changed = true;
    // Never label the previous network's IP and security with a new SSID.
    clearAssociation();
    wifi.error = "";
    publish();
    return ok(action === "connect" ? "Connecting. Setup Wi-Fi closes when connected." :
      action === "forget" ? "Saved Wi-Fi network removed." : "Wi-Fi preference saved.");
  }
  fs.rmSync(socket, {force:true});
  const server = net.createServer((client) => {
    let text = "", received = false;
    client.on("error", () => client.destroy());
    client.setEncoding("utf8");
    client.setTimeout(5000, () => client.destroy());
    client.on("data", async (chunk) => {
      if (received || client.writableEnded || text.length + chunk.length > 2048) return client.destroy();
      text += chunk;
      if (!text.includes("\n")) return;
      received = true;
      try { client.end(JSON.stringify(await action(JSON.parse(text)))); }
      catch { client.end('[400,"Cannot apply radio settings."]'); }
    });
  });
  server.maxConnections = 8;
  server.listen(socket, () => {
    fs.chownSync(socket, 0, 65534);
    fs.chmodSync(socket, 0o660);
  });
  publish();
  if (prefs.bluetooth && bluetooth.available) void power(true);
  setInterval(tick, 1000);
  await tick();
}
if (require.main === module) supervise().catch(() => process.exit(1));
