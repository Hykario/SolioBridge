// Offline. No network, root filesystem, sysfs, subprocesses or timers are used.
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { EventEmitter } = require("node:events");
const ipv4 = require("../linux/ipv4.cjs");
const wired = {mode:"static", address:"192.168.10.22", prefix:24,
  gateway:"192.168.10.1", dns:"192.168.10.1 1.1.1.1"};
const wireless = {mode:"static", address:"192.168.10.33", prefix:24, gateway:"", dns:""};
const change = (dev, profile) => ({action:"ipv4", device:dev, ...profile});
const confirm = (device) => ({action:"ipv4-confirm", device});

test("Normalize masks, prefixes, optional gateway/DNS and DHCP without trusting arbitrary fields", () => {
  for (let prefix = 1; prefix <= 30; prefix++) {
    assert.equal(ipv4.prefixLength(ipv4.mask(prefix)), prefix);
    assert.equal(ipv4.prefixLength(String(prefix)), prefix);
  }
  assert.equal(ipv4.mask(22), "255.255.252.0");
  assert.deepEqual(ipv4.profile({...wired, prefix:"255.255.255.0", dns:"192.168.10.1, 1.1.1.1"}), wired);
  assert.deepEqual(ipv4.profile({...wireless, dns:undefined, gateway:undefined}), wireless);
  assert.deepEqual(ipv4.profile({...wired, key:"nope", mode:"dhcp"}), ipv4.dhcp);
  assert.doesNotThrow(() => ipv4.profile({...wired, address:"192.168.11.0", prefix:22}));
  assert.doesNotThrow(() => ipv4.profile({...wired, address:"192.168.10.2", prefix:30}));
});

test("Reject ambiguous, reserved, off-subnet, injected and malformed values", () => {
  for (const prefix of ["24.0", "024", "1e1", "/24", " 24", "255.255.250.0", "0.0.0.0",
      "255.255.255.255", "255.255.255.254", -1, 0, 1.5, 31, 32, true, null, [24]])
    assert.throws(() => ipv4.profile({...wired, prefix}), /prefix/);
  for (const value of ["0.0.0.0", "127.1.1.1", "169.254.1.1", "192.168.4.20", "224.1.1.1", "240.1.1.1",
      "255.255.255.255", "::1", "192.168.10.256", "192.168.10.010", "192.168.10.0", "192.168.10.255",
      "192.168.10.4\n", "192.168.10.7;true", "1.1.1", "1.2.3.4\0", true, null, ["192.168.10.23"]]) {
    for (const field of ["address", "gateway", "dns"]) assert.throws(() => ipv4.profile({...wired, [field]:value}));
  }
  assert.throws(() => ipv4.profile({...wired, mode:"manual"}));
  assert.throws(() => ipv4.profile({...wired, gateway:"192.168.11.1"}));
  assert.throws(() => ipv4.profile({...wired, gateway:wired.address}));
  assert.throws(() => ipv4.profile({...wired, dns:wired.address}));
  assert.throws(() => ipv4.profile({...wired, dns:"1.1.1.1 2.2.2.2 3.3.3.3"}));
});

// Exercise the actual supervisor through its Unix-socket request handler. The
// simulated hook only delivers DHCP on demand, so a stale lease is detectable.
async function bridge({saved, persistent = true, conflict = false, wifi = true, local} = {}) {
  const module = {}, interfaces = {}, children = [], events = [];
  let connect, tick, now = 0, noRoute = false, wifiStatus = "wpa_state=COMPLETED";
  const directory = persistent ? "/run/private/p8/bridgemax" : "/run/wireless";
  const config = directory + "/ipv4.json", prefs = directory + "/wireless.json";
  const files = new Map([
    ["/run/eth0-ready", ""], ["/sys/class/net/eth0/carrier", "1"],
    ["/sys/class/net/wlan0", ""], ["/sys/class/net/wlan0/carrier", "1"],
    [prefs, JSON.stringify({wifi, bluetooth:false, local, network:{ssid:"Home", security:"Open"}})],
  ]);
  if (persistent) files.set("/run/bridge-persistent", "");
  if (saved) files.set(config, JSON.stringify(saved));
  function lease(dev, addr, mode = "dhcp", prefix = 24, gateway = "", dns = "") {
    if (!addr) {
      delete interfaces[dev];
      for (const field of ["lease","mode","gateway","dns"]) files.delete("/run/" + field + "-" + dev);
      return;
    }
    interfaces[dev] = [{family:"IPv4", address:addr, cidr:addr + "/" + prefix, netmask:ipv4.mask(prefix)}];
    files.set("/run/lease-" + dev, addr);
    files.set("/run/mode-" + dev, mode);
    files.set("/run/gateway-" + dev, gateway);
    files.set("/run/dns-" + dev, dns.split(" ").filter(Boolean).map((v) => "nameserver " + v).join("\n"));
  }
  const fs = {
    existsSync:(p) => files.has(p), readFileSync:(p) => files.get(p) || "",
    writeFileSync:(p, data) => files.set(p, data),
    renameSync:(a, b) => { files.set(b, files.get(a)); files.delete(a); },
    rmSync:(p) => files.delete(p),
    mkdirSync() {}, chownSync() {}, chmodSync() {}, openSync() {}, fsyncSync() {}, closeSync() {},
  };
  function spawn(file, args, options) {
    const child = {file, args, options, exitCode:null, on() {}, kill() { this.exitCode = 0; }};
    children.push(child);
    return child;
  }
  function execFile(file, args, {env}, cb) {
    events.push({file, args, env});
    if (file === "/usr/sbin/arping" && conflict) return cb(Error("Duplicate"));
    if (file === "/usr/lib/bridge/dhcp") {
      if (args[0] === "static") {
        if (noRoute) return cb(Error("Route"));
        lease(env.interface, env.ip, "static", ipv4.prefixLength(env.subnet), env.router, env.dns);
      } else lease(env.interface);
    }
    cb(null, {stdout:args.includes("status") ? wifiStatus : "PONG"});
  }
  const stubs = {
    "node:fs":fs, "node:os":{networkInterfaces:() => interfaces, uptime:() => now / 1000},
    "node:perf_hooks":{performance:{now:() => now}}, "./network.cjs":require("../linux/network.cjs"),
    "node:net":{createServer:(accept) => { connect = accept; return {listen() {}}; }},
    "node:child_process":{execFile, spawn}, "node:timers/promises":{setTimeout:async () => {}},
    "./ssh.cjs": {service:() => ({status:() => ({enabled:false})})},
    "./wifi.cjs": require("../linux/wifi.cjs"),
    "./cpu-power.cjs": require("../linux/cpu-power.cjs"),
    "./bridge-bluetooth.cjs":require("../linux/bridge-bluetooth.cjs"),
    "./ipv4.cjs":{...ipv4, settings:(opts) => ipv4.settings({...opts, now:() => now})},
  };
  const load = (id) => {
    if (Object.hasOwn(stubs, id)) return stubs[id];
    assert.ok(["node:util","node:crypto","node:path"].includes(id));
    return require(id);
  };
  const script = readFileSync(require.resolve("../linux/radio.cjs"), "utf8");
  await runInNewContext(script + "\nsupervise()", {module, require:load, Buffer,
    setInterval:(fn) => { tick = fn; }, process:{umask() {}, pid:9, env:{PATH:"/fake"}}});
  const request = (data) => new Promise((resolve, reject) => {
    const client = Object.assign(new EventEmitter(), {setEncoding() {}, setTimeout() {},
      end:(json) => resolve(JSON.parse(json)[0]), destroy:reject});
    connect(client);
    client.emit("data", JSON.stringify(data) + "\n");
  });
  return {
    request, lease, events, files, prefs,
    children, network:() => JSON.parse(files.get("/run/bridge-wireless.json")).network,
    wifi:() => JSON.parse(files.get("/run/bridge-wireless.json")).wifi,
    supplicant:(reply) => { wifiStatus = reply; },
    tick:async (ms = 1000) => { now += ms; await tick(); },
    status:() => JSON.parse(files.get("/run/bridge-wireless.json")).ipv4,
    saved:() => JSON.parse(files.get(config) || "null"),
    dhcp:(dev) => children.filter((p) => p.file === "/sbin/udhcpc" && p.args.includes(dev) && p.exitCode === null),
    carrier:(dev, ready) => files.set("/sys/class/net/" + dev + "/carrier", ready ? "1" : "0"),
    noRoute:() => { noRoute = true; },
  };
}

test("Transient scan delays keep HTTPS leases, while router loss restarts both address clients", async () => {
  const b = await bridge();
  b.lease("eth0", "10.0.0.5");
  b.lease("wlan0", "10.0.0.6");
  const [before] = b.dhcp("wlan0");
  b.supplicant("FAIL");
  await b.tick();
  await b.tick();
  assert.equal(b.dhcp("wlan0")[0], before);
  assert.equal(b.files.get("/run/lease-wlan0"), "10.0.0.6");
  b.supplicant("wpa_state=COMPLETED");
  await b.tick();
  assert.equal(b.dhcp("wlan0")[0], before);
  b.carrier("eth0", false);
  b.supplicant("wpa_state=DISCONNECTED");
  await b.tick();
  for (const dev of ["eth0", "wlan0"]) {
    assert.equal(b.dhcp(dev).length, 0);
    assert.ok(!b.files.has("/run/lease-" + dev));
    b.carrier(dev, true);
  }
  b.supplicant("wpa_state=COMPLETED");
  await b.tick();
  assert.deepEqual([...b.dhcp("eth0")[0].args].slice(-4), ["-r", "10.0.0.5", "-s", "/usr/lib/bridge/dhcp"]);
  assert.deepEqual([...b.dhcp("wlan0")[0].args].slice(-4), ["-r", "10.0.0.6", "-s", "/usr/lib/bridge/dhcp"]);
});

test("A scan retains live Wi-Fi details briefly and never creates an association", async () => {
  const b = await bridge();
  const [before] = b.dhcp("wlan0");
  b.lease("wlan0", "10.0.0.6");
  b.supplicant("wpa_state=COMPLETED\nkey_mgmt=SAE");
  await b.tick();
  b.supplicant("wpa_state=SCANNING");
  for (let i = 0; i < 2; i++) {
    await b.tick();
    assert.equal(b.dhcp("wlan0")[0], before);
    assert.equal(b.wifi().connected, true);
    assert.equal(b.wifi().ip, "10.0.0.6");
    assert.equal(b.wifi().security, "WPA3");
  }
  await b.tick();
  assert.equal(b.dhcp("wlan0").length, 0);
  assert.equal(b.wifi().connected, false);
  assert.equal(b.wifi().security, "");
  assert.equal(b.files.has("/run/lease-wlan0"), false);
  b.supplicant("wpa_state=COMPLETED");
  await b.tick();
  assert.equal(b.dhcp("wlan0").length, 1);
  b.carrier("wlan0", false);
  b.supplicant("wpa_state=SCANNING");
  await b.tick();
  assert.equal(b.dhcp("wlan0").length, 0);
  b.carrier("wlan0", true);
  await b.tick();
  assert.equal(b.dhcp("wlan0").length, 0);
});

test("An uncertain Wi-Fi sample cannot extend a static address trial", async () => {
  const b = await bridge();
  assert.equal(await b.request(change("wlan0", wireless)), 200);
  await b.tick();
  assert.equal(b.wifi().ip, wireless.address);
  b.supplicant("FAIL");
  await b.tick(89000);
  assert.equal(b.status().pending, null);
  assert.equal(b.files.has("/run/lease-wlan0"), false);
  assert.equal(b.dhcp("wlan0").length, 1);
});

test("NTP starts automatically on the first Ethernet or Wi-Fi lease and respects a saved opt-out", async () => {
  for (const dev of ["eth0", "wlan0"]) {
    const b = await bridge();
    assert.equal(b.network().ntp, "time.cloudflare.com");
    const isNtp = p => p.file === "/usr/sbin/ntpd";
    assert.equal(b.children.some(isNtp), false);
    b.lease(dev, "10.0.0.5");
    await b.tick();
    await b.tick();
    const clients = b.children.filter(isNtp);
    assert.equal(clients.length, 1);
    assert.deepEqual([...clients[0].args].slice(-2), ["-p", "time.cloudflare.com"]);
    assert.equal(await b.request({action:"network", hostname:"soliobridge", zone:"UTC", ntp:""}), 200);
    assert.equal(clients[0].exitCode, 0);
    const boot = await bridge({local:JSON.parse(b.files.get(b.prefs)).local});
    boot.lease(dev, "10.0.0.5");
    await boot.tick();
    assert.equal(boot.network().ntp, "");
    assert.equal(boot.children.some(isNtp), false);
  }
});

test("Saved network identity and NTP survive reboot, wait offline and recover on link-up", async () => {
  const b = await bridge({ wifi:false });
  const local = {hostname:"unit-test", zone:"Europe/Berlin", ntp:"10.0.0.1"};
  assert.equal(await b.request({action:"network", ...local, hostname:"fake/host"}), 400);
  assert.equal(await b.request({action:"network", ...local}), 200);
  const saved = JSON.parse(b.files.get(b.prefs));
  assert.deepEqual(saved.local, local);
  assert.deepEqual(saved.network, {ssid:"Home", security:"Open"});
  const boot = await bridge({wifi:false, local:saved.local});
  assert.equal(boot.network().name, "unit-test");
  assert.equal(boot.files.get("/proc/sys/kernel/hostname"), "unit-test\n");
  assert.ok(boot.dhcp("eth0")[0].args.includes("hostname:unit-test"));
  const clients = () => boot.children.filter(p => p.file === "/usr/sbin/ntpd" && p.exitCode === null);
  assert.equal(clients().length, 0);
  boot.lease("eth0", "10.0.0.5");
  await boot.tick();
  const [first] = clients();
  assert.deepEqual([...first.args], ["-n", "-S", "/usr/sbin/bridge-hardware", "-p", "10.0.0.1"]);
  assert.equal(boot.network().synced, false);
  boot.files.set("/run/wireless/ntp-status", first.options.env.bridge_ntp + " 3 1.1");
  await boot.tick();
  assert.equal(boot.network().synced, true);
  boot.carrier("eth0", false);
  await boot.tick();
  assert.equal(clients().length, 0);
  assert.equal(boot.network().synced, false);
  boot.carrier("eth0", true);
  await boot.tick();
  boot.lease("eth0", "10.0.0.5");
  await boot.tick();
  assert.equal(clients().length, 1);
  assert.equal(boot.network().synced, false);
  assert.equal(await boot.request({action:"name-conflict", name:"unit-test"}), 200);
  assert.equal(boot.network().name, "unit-test-2");
  assert.equal(boot.network().hostname, "unit-test");
  assert.equal(await boot.request({action:"network", ...local, ntp:""}), 200);
  assert.equal(clients().length, 0);
});

test("Repeated missing Wi-Fi control replies restart only the stalled supplicant", async () => {
  const b = await bridge();
  const [eth] = b.dhcp("eth0");
  const stations = () => b.children.filter(p => p.file === "/sbin/wpa_supplicant");
  assert.equal(stations().length, 1);
  b.supplicant("FAIL");
  for (let i = 0; i < 3; i++) await b.tick();
  assert.equal(b.dhcp("wlan0").length, 0);
  b.supplicant("wpa_state=COMPLETED");
  await b.tick();
  assert.equal(stations().length, 2);
  assert.equal(stations()[0].exitCode, 0);
  assert.equal(b.dhcp("eth0")[0], eth);
  assert.equal(b.dhcp("wlan0").length, 1);
});

test("Simulated board boot applies both static profiles before DHCP and respects carrier changes", async () => {
  const b = await bridge({saved:{eth0:wired, wlan0:wireless}});
  assert.deepEqual(b.status(), {eth0:wired, wlan0:wireless, pending:null});
  assert.deepEqual(b.dhcp("eth0"), []);
  assert.deepEqual(b.dhcp("wlan0"), []);
  assert.equal(b.files.get("/run/lease-eth0"), wired.address);
  assert.equal(b.files.get("/run/lease-wlan0"), wireless.address);
  b.carrier("eth0", false);
  await b.tick();
  assert.equal(b.files.has("/run/lease-eth0"), false);
  assert.equal(b.files.get("/run/lease-wlan0"), wireless.address);
  assert.equal(await b.request(change("eth0", ipv4.dhcp)), 409);
  b.carrier("eth0", true);
  await b.tick();
  assert.equal(b.files.get("/run/lease-eth0"), wired.address);
  assert.equal(b.events.filter((e) => e.file.endsWith("/arping")).length, 3);
});

test("Trial leaves DHCP running until reply and requests the previous lease after 90 seconds", async () => {
  const b = await bridge();
  b.lease("eth0", "10.0.0.24", "dhcp", 22, "10.0.0.1", "1.1.1.1 1.0.0.1");
  await b.tick();
  assert.deepEqual(b.status().eth0, {mode:"dhcp", address:"10.0.0.24", prefix:22,
    gateway:"10.0.0.1", dns:"1.1.1.1 1.0.0.1"});
  assert.equal(await b.request(change("eth0", wired)), 200);
  assert.equal(b.dhcp("eth0").length, 1);
  assert.deepEqual(b.status().pending, {device:"eth0", seconds:90});
  assert.equal(await b.request(confirm("eth0")), 409);
  assert.equal(await b.request(change("wlan0", wireless)), 409);
  await b.tick();
  assert.equal(b.dhcp("eth0").length, 0);
  assert.equal(b.files.get("/run/lease-eth0"), wired.address);
  assert.equal(b.saved(), null);
  await b.tick(88999);
  assert.equal(b.status().pending.seconds, 1);
  await b.tick(1);
  assert.equal(b.status().pending, null);
  assert.equal(b.saved(), null);
  assert.equal(b.files.has("/run/lease-eth0"), false);
  const [dhcp] = b.dhcp("eth0");
  assert.ok(dhcp.args.includes("hostname:soliobridge"));
  assert.equal(dhcp.args[dhcp.args.indexOf("-r") + 1], "10.0.0.24");
  assert.equal(await b.request(confirm("eth0")), 409);
  assert.equal(b.dhcp("wlan0").length, 1);
  assert.ok(b.dhcp("wlan0")[0].args.includes("hostname:soliobridge"));
});

test("Confirm checks the target interface, current lease and carrier, and writes only the selected profile", async () => {
  const b = await bridge({saved:{eth0:wired}});
  const before = b.files.get(b.prefs);
  assert.equal(await b.request(change("wlan0", wireless)), 200);
  await b.tick();
  assert.equal(await b.request(confirm("eth0")), 409);
  b.carrier("wlan0", false);
  assert.equal(await b.request(confirm("wlan0")), 409);
  b.carrier("wlan0", true);
  b.lease("wlan0", wired.address, "static");
  assert.equal(await b.request(confirm("wlan0")), 409);
  b.lease("wlan0", wireless.address, "static");
  assert.equal(await b.request(confirm("wlan0")), 200);
  assert.equal(b.status().pending, null);
  assert.deepEqual(b.saved(), {eth0:wired, wlan0:wireless});
  assert.equal(b.files.get(b.prefs), before);
  assert.equal(await b.request(change("eth0", {mode:"dhcp"})), 200);
  await b.tick();
  assert.equal(await b.request(confirm("eth0")), 409);
  b.lease("eth0", "10.0.0.25");
  assert.equal(await b.request(confirm("eth0")), 200);
  assert.deepEqual(b.saved(), {eth0:ipv4.dhcp, wlan0:wireless});
});

test("A DHCP trial without a lease restores static, RAM-only confirmation leaves p8 alone", async () => {
  const b = await bridge({saved:{eth0:wired}, persistent:false, wifi:false});
  assert.equal(await b.request(change("eth0", {mode:"dhcp"})), 200);
  await b.tick();
  assert.equal(b.dhcp("eth0").length, 1);
  await b.tick(89000);
  assert.equal(b.files.get("/run/lease-eth0"), wired.address);
  assert.equal(await b.request(change("eth0", wireless)), 200);
  await b.tick();
  assert.equal(await b.request(confirm("eth0")), 200);
  assert.equal(b.files.has("/run/wireless/ipv4.json"), true);
  assert.equal([...b.files.keys()].some((p) => p.includes("/p8/")), false);
});

test("ARP conflict, duplicate local address and invalid interface never stop DHCP", async () => {
  const b = await bridge({conflict:true});
  b.lease("eth0", "10.0.0.2");
  b.lease("wlan0", wireless.address);
  const [client] = b.dhcp("eth0");
  assert.equal(await b.request(change("eth0", wired)), 409);
  assert.equal(await b.request(change("eth0", wireless)), 409);
  assert.equal(await b.request(change("eth0", {...wired, gateway:wireless.address})), 409);
  for (const d of ["eth1", "setup0", "__proto__", "../eth0", null, 3])
    assert.equal(await b.request(change(d, wired)), 400);
  assert.equal(b.events.filter((e) => e.file.endsWith("/arping")).length, 1);
  assert.equal(b.dhcp("eth0")[0], client);
  assert.equal(b.files.get("/run/lease-eth0"), "10.0.0.2");
  assert.equal(b.saved(), null);
});

test("A failed static route reverts the trial and a conflict at boot uses temporary DHCP", async () => {
  const b = await bridge();
  b.noRoute();
  assert.equal(await b.request(change("eth0", wired)), 200);
  await b.tick();
  assert.equal(b.status().pending, null);
  assert.equal(b.dhcp("eth0").length, 1);
  assert.equal(await b.request(confirm("eth0")), 409);
  const backup = await bridge({saved:{eth0:wired}, conflict:true});
  assert.equal(backup.dhcp("eth0").length, 1);
  assert.equal(backup.status().eth0.mode, "dhcp");
  assert.equal(backup.status().eth0.fallback, true);
  assert.deepEqual(backup.saved(), {eth0:wired});
  backup.lease("eth0", "10.0.0.21");
  assert.equal(await backup.request(change("eth0", ipv4.dhcp)), 200);
  await backup.tick();
  assert.equal(await backup.request(confirm("eth0")), 200);
  assert.equal(backup.status().eth0.fallback, undefined);
  assert.deepEqual(backup.saved().eth0, ipv4.dhcp);
});

test("Only changing or forgetting SSID clears the static WLAN profile, preserving Ethernet", async () => {
  for (const action of [{action:"connect", ssid:"Next", security:"Open", password:""}, {action:"forget"}]) {
    const b = await bridge({saved:{eth0:wired, wlan0:wireless}});
    for (const enabled of [false, true]) {
      assert.equal(await b.request({action:"wifi", enabled}), 200);
      await b.tick();
      assert.deepEqual(b.saved().wlan0, wireless);
    }
    assert.equal(await b.request({action:"connect", ssid:"Home", security:"WPA2", password:"fixture only"}), 200);
    await b.tick();
    assert.deepEqual(b.saved().wlan0, wireless);
    assert.equal(b.wifi().ip, wireless.address);
    assert.equal(await b.request(action), 200);
    assert.equal(b.wifi().connected, false);
    assert.equal(b.wifi().ip, "");
    assert.equal(b.wifi().ssid, "");
    assert.deepEqual(b.saved(), {eth0:wired, wlan0:ipv4.dhcp});
  }
});
