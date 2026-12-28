// Only confirmed profiles reach disk. Losing power or restarting the supervisor
// during a trial therefore always brings back the last committed settings.
"use strict";
const { isIPv4 } = require("node:net");
const { performance } = require("node:perf_hooks");
const devices = ["eth0", "wlan0"];
const dhcp = Object.freeze({mode:"dhcp", address:"", prefix:24, gateway:"", dns:""});
const numeric = (ip) => ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);

function mask(prefix) {
  const n = (0xffffffff << (32 - prefix)) >>> 0;
  return [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join(".");
}
function prefixLength(value) {
  if (typeof value === "string" && isIPv4(value))
    value = 32 - Math.log2(2 ** 32 - numeric(value));
  if (typeof value === "string" && /^[1-9]\d?$/.test(value)) value = Number(value);
  if (!Number.isInteger(value) || value < 1 || value > 30)
    throw Error("Use a prefix from 1 to 30 or a contiguous subnet mask.");
  return value;
}
function host(value) {
  if (typeof value !== "string" || !isIPv4(value)) return false;
  const [a, b, c] = value.split(".").map(Number);
  return a > 0 && a !== 127 && a < 224 && !(a === 169 && b === 254) &&
    !(a === 192 && b === 168 && c === 4);
}
function profile({mode, address, prefix, gateway = "", dns = ""}) {
  if (mode === "dhcp") return dhcp;
  if (mode !== "static" || !host(address))
    throw Error("Use a unicast IPv4 address outside the setup network (192.168.4.0/24).");
  prefix = prefixLength(prefix);
  const size = 2 ** (32 - prefix);
  const network = Math.floor(numeric(address) / size) * size;
  const broadcast = network + size - 1;
  const endpoint = (v) => numeric(v) === network || numeric(v) === broadcast;
  if (endpoint(address)) throw Error("The network and broadcast addresses cannot be assigned.");
  if (gateway !== "" && (!host(gateway) || gateway === address ||
      numeric(gateway) <= network || numeric(gateway) >= broadcast))
    throw Error("The gateway must be another host in the same subnet.");
  if (typeof dns !== "string" || (dns && !/^[0-9.]+(?:(?: *, *| +)[0-9.]+)?$/.test(dns)))
    throw Error("Use up to two IPv4 DNS servers, separated by a comma or space.");
  const servers = dns ? dns.split(/ *, *| +/) : [];
  if (servers.some((v) => !host(v) || v === address || endpoint(v)))
    throw Error("Check the IPv4 DNS server addresses.");
  return {mode, address, prefix, gateway, dns:[...new Set(servers)].join(" ")};
}

function settings({raw, write, live, link, probe, now = () => performance.now()}) {
  let saved = {eth0:dhcp, wlan0:dhcp};
  const unavailable = {};
  let pending = null, checking = false;
  try {
    const data = JSON.parse(raw);
    for (const dev of devices) {
      try { saved[dev] = profile(data[dev]); } catch { /* Invalid profile uses DHCP. */ }
    }
    if (saved.eth0.address && saved.eth0.address === saved.wlan0.address) saved.wlan0 = dhcp;
  } catch { /* First boot or malformed file. */ }
  function save(device, next) {
    const data = {...saved, [device]:next};
    write(JSON.stringify(data));
    saved = data;
    delete unavailable[device];
  }
  function trial() {
    if (pending && now() >= pending.until) pending = null;
    return pending;
  }
  function target(device) {
    // Let the browser receive its reply before changing the listening address.
    return trial()?.device === device && now() >= pending.start ? pending.next :
      unavailable[device] ? dhcp : saved[device];
  }
  function describe(dev) {
    const testing = trial()?.device === dev;
    const selected = testing ? pending.next : target(dev);
    if (selected.mode !== "dhcp") return selected;
    const current = live(dev, selected) || selected;
    return !testing && unavailable[dev] ? {...current, fallback:true} : current;
  }
  function status() {
    const t = trial();
    return {eth0:describe("eth0"), wlan0:describe("wlan0"),
      pending:t ? {device:t.device, seconds:Math.max(1, Math.ceil((t.until - now()) / 1000))} : null};
  }
  function conflict(dev, next) {
    if (!next.address) return false;
    const other = dev === "eth0" ? "wlan0" : "eth0";
    const unavailable = [saved[other].address, live(other)?.address, live("eth1")?.address].filter(Boolean);
    return [next.address, next.gateway, ...next.dns.split(" ")].some((v) => unavailable.includes(v));
  }
  async function action(data) {
    const {device} = data;
    if (!devices.includes(device)) return [400, "Select Ethernet or Wi-Fi."];
    if (data.action === "ipv4-confirm") {
      const t = trial();
      if (t?.device !== device) return [409, "No active trial for this interface."];
      if (now() < t.start || !link(device) || !live(device, t.next) ||
          conflict(device, t.next)) return [409, "Wait for the new address on the selected link."];
      save(device, t.next);
      pending = null;
      return [200, "IPv4 settings confirmed."];
    }
    if (trial() || checking) return [409, "Finish the pending address change first."];
    let next;
    try { next = profile(data); } catch (e) { return [400, e.message]; }
    if (!link(device)) return [409, "Connect the selected interface first."];
    if (conflict(device, next)) return [409, "An address belongs to another bridge interface."];
    if (next.address && next.address !== live(device)?.address) {
      checking = true;
      try { await probe(device, next.address); }
      catch { return [409, "Address in use or unavailable. Choose a different address."]; }
      finally { checking = false; }
      if (!link(device) || conflict(device, next)) return [409, "Link changed. Check your connection."];
    }
    const time = now();
    pending = {device, next, start:time + 1000, until:time + 90000};
    return [200, "Confirm the new settings within 90 seconds or they will revert."];
  }
  function resetWifi() {
    if (saved.wlan0.mode !== "dhcp") save("wlan0", dhcp);
  }
  function failed(device, selected) {
    if (pending?.next === selected) pending = null;
    if (saved[device] === selected) unavailable[device] = true;
  }
  const disconnected = (device) => { delete unavailable[device]; };
  return {action, status, target, resetWifi, trial, failed, disconnected, busy:() => checking || !!trial()};
}
module.exports = {profile, mask, prefixLength, settings, dhcp};
