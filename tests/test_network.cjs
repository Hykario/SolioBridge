"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { defaults, settings, nextName, clock, synchronized, discovery, linkDetails } = require("../linux/network.cjs");

test("Names and NTP peers accept only bounded arguments, never command options", () => {
  assert.deepEqual(settings(defaults), { hostname: "soliobridge", zone: "UTC", ntp: "time.cloudflare.com" });
  for (const hostname of ["", "router.local", "space space", "localhost", "-start", "end-", "abc\n", "123", "a".repeat(64), []])
    assert.throws(() => settings({ ...defaults, hostname }), /host name/);
  for (const ntp of ["0..pool", "-S", "1.2.3.400", "a:123", "a#", "server\n", ["example.org"]])
    assert.throws(() => settings({ ...defaults, ntp }), /NTP/);
  for (const ntp of ["", "192.168.10.1", "localhost", "time.cloudflare.com", "0.example.org"])
    assert.equal(settings({ ...defaults, ntp }).ntp, ntp);
  assert.throws(() => settings({ ...defaults, zone:"Invalid/Name" }), /time zone/);
  assert.equal(nextName("a".repeat(63), 11), "a".repeat(60) + "-11");
});

test("Clock uses the selected zone and distinguishes the repeated hour at the DST boundary", () => {
  const first = new Date("2025-10-26T00:30:00Z");
  const second = new Date("2025-10-26T01:30:00Z");
  assert.equal(clock("UTC", first).time, "00:30:00");
  assert.equal(clock("Europe/Berlin", first).display, "2025-10-26 02:30:00 GMT+2");
  assert.equal(clock("Europe/Berlin", second).display, "2025-10-26 02:30:00 GMT+1");
  assert.equal(clock("Europe/Berlin", new Date("2025-03-30T00:59:59Z")).time, "01:59:59");
  assert.equal(clock("Europe/Berlin", new Date("2025-03-30T01:00:00Z")).time, "03:00:00");
  assert.equal(synchronized("1-2 2 3.14", "1-2", 900), true);
  for (const sample of ["", "1-1 2 3.14", "1-2 16 3.14", "1-2 0 3.14", "1-2 2 930", "1-2 2 0"])
    assert.equal(synchronized(sample, "1-2", 900), false);
});

test("Link details report both stacks for managed links, including disconnected interfaces", () => {
  const sys = { "/sys/class/net/eth0/carrier":"1", "/sys/class/net/eth0/address":"00:00:5e:00:53:55" };
  const details = linkDetails({
    eth0: [{family:"IPv4", address:"10.1.1.1"}, {family:"IPv6", address:"fe80::1"}, {family:"IPv6", address:"2001:db8::1"}],
    setup0: [{family:"IPv4", address:"192.168.4.1"}],
  }, key => sys[key] || "");
  assert.deepEqual(details, {
    eth0: {up:true, mac:"00:00:5e:00:53:55", ipv4:["10.1.1.1"], ipv6:["fe80::1", "2001:db8::1"]},
    wlan0: {up:false, mac:"", ipv4:[], ipv6:[]},
  });
});

function fixture() {
  let time = 0;
  const sockets = [], conflicts = [], jobs = new Map();
  function create(options) {
    const socket = Object.assign(new EventEmitter(), {
      queries:[], answers:[], options, query(record) { this.queries.push(record); },
      respond(reply, remote) { this.answers.push(reply); if (typeof remote === "function") remote(); },
      destroy() { this.closed = true; },
      receive(addr, packet) {
        this.emit("packet", {type:"query", questions:[], authorities:[], answers:[], additionals:[], ...packet},
          {address:addr, port:5353});
      },
    });
    sockets.push(socket);
    return socket;
  }
  const service = discovery({ create, conflict:name => conflicts.push(name), now:() => time,
    later(job, ms) { jobs.set(job, ms); return job; }, cancel(job) { jobs.delete(job); } });
  function flush() {
    for (const [job, ms] of jobs) {
      jobs.delete(job);
      time += ms;
      job();
    }
  }
  const addresses = ["10.0.0.10", "10.0.1.10"];
  const update = (name = "soliobridge", links = addresses) => {
    const first = sockets.length;
    service.update(name, links.map(address => ({address, netmask:"255.255.255.0"})));
    for (const socket of sockets.slice(first)) socket.emit("networkInterface");
  };
  return { sockets, conflicts, flush, service, update, advance:ms => { time += ms; } };
}
const record = { name:"soliobridge.local", type:"A", ttl:120 };

test("mDNS probes both links and answers local peers only, then withdraws stale records", () => {
  const f = fixture();
  f.update();
  const [a, b] = f.sockets;
  assert.equal(f.service.active(), false);
  f.flush();
  assert.equal(f.service.active(), true);
  for (const socket of [a, b]) {
    assert.equal(socket.queries.length, 3);
    assert.equal(socket.answers.length, 2);
    assert.deepEqual(socket.answers[0], [{...record, data:socket.options.interface, flush:true}]);
  }
  f.advance(1000);
  a.receive("10.0.1.2", {questions:[record]});
  a.receive("10.0.0.2", {questions:[{...record, name:"unrelated.local"}]});
  assert.equal(a.answers.length, 2);
  a.receive("10.0.0.2", {questions:[{...record, name:"SOLIOBRIDGE.LOCAL"}]});
  assert.equal(a.answers.length, 3);
  b.receive("10.0.1.3", {type:"response", answers:[{...record, data:"10.0.0.10"}]});
  assert.deepEqual(f.conflicts, []);
  f.update("kitchen", ["10.0.1.10"]);
  f.flush();
  for (const socket of [a, b]) {
    assert.equal(socket.closed, true);
    assert.equal(socket.answers.at(-1)[0].ttl, 0);
  }
  assert.equal(f.sockets.at(-1).answers[0][0].name, "kitchen.local");
});

test("mDNS resolves simultaneous names and conflicts with existing bridges", () => {
  const f = fixture();
  f.update();
  const [a] = f.sockets;
  a.receive("10.0.0.9", {authorities:[{...record, data:"10.0.0.9"}]});
  assert.deepEqual(f.conflicts, []);
  a.receive("10.0.0.11", {authorities:[{...record, data:"10.0.0.11"}]});
  f.flush();
  assert.deepEqual(f.conflicts, ["soliobridge"]);
  assert.equal(f.service.active(), false);
  f.update();
  f.flush();
  f.sockets.at(-1).receive("10.0.1.8", {type:"response", answers:[{...record, data:"10.0.1.8"}]});
  assert.deepEqual(f.conflicts, ["soliobridge", "soliobridge"]);
  assert.equal(f.service.active(), false);
});
