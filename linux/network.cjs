// Network settings are owned by the privileged radio supervisor. Only the
// unprivileged manager joins mDNS groups or handles packets from the LAN.
"use strict";
const fs = require("node:fs");
const { isIPv4 } = require("node:net");
const { performance } = require("node:perf_hooks");
const defaults = Object.freeze({ hostname: "soliobridge", zone: "UTC", ntp: "time.cloudflare.com" });
const label = (name) => typeof name === "string" &&
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name);

function settings({ hostname, zone, ntp }) {
  if (!label(hostname) || !/[a-z]/.test(hostname) || hostname === "localhost")
    throw Error("Enter a host name with letters, digits and internal hyphens.");
  if (typeof zone !== "string" || zone.length > 64 || !/^[a-zA-Z0-9_+/-]+$/.test(zone))
    throw Error("Choose a valid time zone.");
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); }
  catch { throw Error("Choose a valid time zone."); }
  if (typeof ntp !== "string" || ntp.length > 253 ||
      (ntp && !isIPv4(ntp) && (!/[a-z]/.test(ntp) || !ntp.split(".").every(label))))
    throw Error("Enter an NTP server name or IPv4 address, or leave it empty.");
  return { hostname, zone, ntp };
}

function localName() {
  try {
    const state = JSON.parse(fs.readFileSync("/run/bridge-wireless.json", "utf8"));
    if (label(state.network.name)) return state.network.name + ".local";
  } catch { /* IP access stays available while the radio service starts. */ }
}

function linkDetails(interfaces, read) {
  const links = {};
  for (const dev of ["eth0", "wlan0"]) {
    const base = "/sys/class/net/" + dev + "/";
    const records = interfaces[dev] || [];
    links[dev] = {
      up: read(base + "carrier") === "1",
      mac: read(base + "address"),
      ipv4: records.filter(r => r.family === "IPv4").map(r => r.address),
      ipv6: records.filter(r => r.family === "IPv6").map(r => r.address),
    };
  }
  return links;
}

// Avoid formatting every log line with a newly constructed ICU object.
let formatter, activeZone;
function clock(zone, now = new Date()) {
  if (!formatter || activeZone !== zone) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
      minute: "2-digit", second: "2-digit", timeZoneName: "shortOffset" });
    activeZone = zone;
  }
  const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type, p.value]));
  const date = [parts.year, parts.month, parts.day].join("-");
  const time = [parts.hour, parts.minute, parts.second].join(":");
  return { date, time, display: date + " " + time + " " + parts.timeZoneName };
}

// BusyBox ntpd emits stratum on synchronization, periodic every 11 minutes
// and unsync on loss. Check the supervised instance and monotonic sample age.
function synchronized(sample, id, uptime) {
  const [instance, stratum, since] = sample.split(" ");
  const age = uptime - Number(since);
  return !!id && instance === id && Number.isInteger(+stratum) && +stratum >= 1 && +stratum <= 15 &&
    age >= 0 && age < 15 * 60;
}

function nextName(hostname, counter) {
  if (counter === 1) return hostname;
  const suffix = "-" + counter;
  return hostname.slice(0, 63 - suffix.length) + suffix;
}

const numeric = (ip) => ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);
// RFC 6762 §§8–10. Probe before claiming a name, break simultaneous ties
// using the address bytes and retire old records on lease or name changes.
function discovery({ conflict, create = require("multicast-dns"), later = setTimeout,
    cancel = clearTimeout, now = () => performance.now() }) {
  const running = [];
  let generation = 0, signature, active = false;
  function update(name, bindings) {
    const key = JSON.stringify([name, bindings]);
    if (key === signature) return;
    signature = key;
    const current = ++generation;
    for (const close of running.splice(0)) close();
    active = false;
    if (!label(name)) return;
    const fqdn = name + ".local";
    const mine = new Set(bindings.map(r => r.address));
    for (const { address, netmask } of bindings) {
      const mdns = create({ bind: "0.0.0.0", interface: address, loopback: false, ttl: 255 });
      const record = { name: fqdn, type: "A", data: address, ttl: 120 };
      const matches = question => question.name?.toLowerCase() === fqdn &&
        ["A", "ANY"].includes(question.type);
      let probes = 0, ready = false, timer, last = -Infinity;
      function announce() {
        if (generation !== current || now() - last < 950) return;
        last = now();
        mdns.respond([{ ...record, flush: true }]);
      }
      function probe() {
        if (current !== generation) return;
        if (++probes <= 3) {
          mdns.query({ questions: [{ name: fqdn, type: "ANY" }], authorities: [record] });
          timer = later(probe, 250);
        } else {
          active = ready = true;
          announce();
          timer = later(announce, 1000);
        }
      }
      const retry = () => {
        if (current === generation) signature = undefined;
      };
      mdns.on("error", retry);
      mdns.on("warning", error => {
        if (["EADDRNOTAVAIL", "ENETDOWN", "ENODEV", "ENETUNREACH"].includes(error.code)) retry();
      });
      mdns.on("networkInterface", () => { timer = later(probe, Math.random() * 250); });
      mdns.on("packet", (packet, remote) => {
        if (generation !== current || !isIPv4(remote.address) ||
            ((numeric(remote.address) ^ numeric(address)) & numeric(netmask)) !== 0) return;
        const query = packet.type === "query";
        const records = query ? packet.authorities : [...packet.answers, ...packet.additionals];
        const competitor = records.find(r => matches(r) && r.type === "A" && r.ttl > 0 &&
          isIPv4(r.data) && !mine.has(r.data));
        if (competitor && remote.port === 5353 &&
            (!query || (!ready && numeric(competitor.data) > numeric(address)))) {
          update("", []);
          conflict(name);
          return;
        }
        if (!query || !ready || !packet.questions.some(matches)) return;
        if (remote.port !== 5353) {
          // Legacy unicast replies retain the request ID and use a short TTL.
          const questions = packet.questions.filter(matches).slice(0, 1);
          mdns.respond({ id: packet.id, questions, answers: [{ ...record, ttl: 10 }] }, remote);
        } else if (!packet.answers.some(r => matches(r) && r.data === address && r.ttl >= 60)) announce();
      });
      running.push(() => {
        cancel(timer);
        if (ready) mdns.respond([{ ...record, ttl: 0, flush: true }], () => mdns.destroy());
        else mdns.destroy();
      });
    }
  }
  return { update, active: () => active };
}

module.exports = { settings, defaults, localName, linkDetails, clock, synchronized, nextName, discovery };
