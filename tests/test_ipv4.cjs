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
async function bridge({saved, persistent = true, conflict = false, wifi = true} = {}) {
  const module = {}, interfaces = {}, children = [], events = [];
  let connect, tick, now = 0, noRoute = false;
  const directory = persistent ? "/run/private/p8/bridgemax" : "/run/wireless";
  const config = directory + "/ipv4.json", prefs = directory + "/wireless.json";
  const files = new Map([
    ["/run/eth0-ready", ""], ["/sys/class/net/eth0/carrier", "1"],
    ["/sys/class/net/wlan0", ""], ["/sys/class/net/wlan0/carrier", "1"],
    [prefs, JSON.stringify({wifi, bluetooth:false, network:{ssid:"Home", security:"Open"}})],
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
    cb(null, {stdout:args.includes("status") ? "wpa_state=COMPLETED" : "PONG"});
  }
  const stubs = {
    "node:fs":fs, "node:os":{networkInterfaces:() => interfaces},
    "node:net":{createServer:(accept) => { connect = accept; return {listen() {}}; }},
    "node:child_process":{execFile, spawn}, "node:timers/promises":{setTimeout:async () => {}},
    "./bridge-bluetooth.cjs":{}, "./ipv4.cjs":{...ipv4, settings:(opts) => ipv4.settings({...opts, now:() => now})},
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
    tick:async (ms = 1000) => { now += ms; await tick(); },
    status:() => JSON.parse(files.get("/run/bridge-wireless.json")).ipv4,
    saved:() => JSON.parse(files.get(config) || "null"),
    dhcp:(dev) => children.filter((p) => p.file === "/sbin/udhcpc" && p.args.includes(dev) && p.exitCode === null),
    carrier:(dev, ready) => files.set("/sys/class/net/" + dev + "/carrier", ready ? "1" : "0"),
    noRoute:() => { noRoute = true; },
  };
}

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
  assert.ok(dhcp.args.includes("hostname:bridge-mt-test"));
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
    assert.equal(await b.request(action), 200);
    assert.deepEqual(b.saved(), {eth0:wired, wlan0:ipv4.dhcp});
  }
});
