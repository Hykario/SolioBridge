"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { setImmediate: settle } = require("node:timers/promises");
const app = require("../linux/app-update.cjs");
const { check, handle, schedule } = require("../linux/updates.cjs");
const { versions } = require("../linux/boot-update.cjs");
const { base, binary, encode, fixture, json, parts, pkg, record, signed, trust } = require("./update-fixture.cjs");

const berlin = { zone: "Europe/Berlin", synced: true };
const due = new Date("2026-10-25T00:30:07Z");
function scheduled(t, scope) {
  const disk = fixture(t, scope);
  const logs = [];
  const options = {
    dir: disk.file("app"), write: fs.writeFileSync, transfer: disk.transfer, software: base, trust,
    ready: () => true, log: line => logs.push(line),
    get: (url, max, signal, stream) => stream ? [binary] : json([record]),
    install: id => disk.transfer.finish(id, () => "Running"),
  };
  const load = (overrides = {}) => schedule({ ...options, ...overrides });
  const set = (service, data = {}) => service.configure({ scope: "system", enabled: true, time: "02:30", ...data },
    (code, body) => ({ code, body }));
  return { ...disk, scheduleFile: disk.file("app/update-schedule.json"),
    zigbeeFile: disk.file("app/z2m-update-schedule.json"), logs, load, set };
}

test("automatic updates require a valid opt-in, save atomically and fail closed on damaged settings", async t => {
  const { load, set, scheduleFile: file, zigbeeFile, logs } = scheduled(t);
  const service = load();
  const initial = { enabled: false, time: "03:00", running: false };
  assert.deepEqual(service.status(), { system: initial, z2m: initial });
  await service.tick(berlin, new Date("2026-10-25T02:00:00Z"));
  assert.ok(!fs.existsSync(file) && !fs.existsSync(zigbeeFile));
  for (const scope of [undefined, null, "other", "SYSTEM", "constructor", "__proto__", ["z2m"], 0])
    assert.equal(set(service, { scope }).code, 400);
  for (const time of [undefined, "24:00", "12:60", "2:30", "02:30:00", "02:30\n", null, 0, ["02:30"]])
    assert.equal(set(service, { time }).code, 400);
  for (const enabled of [undefined, "true", 1, null]) assert.equal(set(service, { enabled }).code, 400);
  const full = load({ write() { throw Error("full"); } });
  assert.equal(set(full).code, 507);
  assert.deepEqual(full.status(), { system: initial, z2m: initial });
  const saved = set(service, { url: "untrusted", scope: "z2m", last: {}, time: "00:00" });
  assert.deepEqual(saved, { code: 200, body: { enabled: true, time: "00:00", running: false } });
  assert.deepEqual(load().status(), { system: initial, z2m: saved.body });
  assert.ok(!fs.existsSync(file));
  assert.deepEqual(JSON.parse(fs.readFileSync(zigbeeFile)), { enabled: true, time: "00:00" });
  assert.equal(set(service, { enabled: false, time: "23:59" }).code, 200);
  assert.deepEqual(load().status(), { system: { ...initial, time: "23:59" }, z2m: saved.body });
  for (const raw of ["{", '{"enabled":true,"time":"24:00"}', '{"enabled":true,"time":"02:30","last":null}']) {
    fs.writeFileSync(file, raw);
    assert.deepEqual(load().status(), { system: initial, z2m: saved.body });
  }
  fs.writeFileSync(file, json({ enabled: true, time: "01:15" }));
  fs.writeFileSync(zigbeeFile, json({ enabled: true, time: "02:30",
    last: { date: "2026-10-25", result: "installing", tag: pkg.tag } }));
  assert.deepEqual(load().status(), { system: { enabled: true, time: "01:15", running: false }, z2m: initial });
  assert.equal(logs.length, 4);
});

test("the synchronized bridge clock drives one daily check across DST, reboot and overlapping polls", async t => {
  const { load, set } = scheduled(t);
  let calls = 0;
  const get = () => { calls++; return json([]); };
  const service = load({ get });
  set(service);
  await service.tick(undefined, due);
  await service.tick({ ...berlin, synced: false }, due);
  await service.tick({ ...berlin, zone: "UTC" }, due);
  await service.tick(berlin, new Date("2026-03-29T00:59:59Z"));
  await service.tick(berlin, new Date("2026-03-29T01:00:00Z"));
  assert.equal(calls, 0);
  const first = service.tick(berlin, due);
  assert.equal(service.status().system.running, true);
  assert.equal(service.status().z2m.running, false);
  assert.equal(set(service).code, 409);
  assert.equal(set(service, { scope: "z2m" }).code, 409);
  await Promise.all([first, service.tick(berlin, due)]);
  assert.deepEqual(service.status().system.last, { date: "2026-10-25", result: "current" });
  const reboot = load({ get });
  await reboot.tick(berlin, new Date("2026-10-25T01:30:55Z"));
  await reboot.tick(berlin, new Date("2026-10-26T01:31:00Z"));
  assert.equal(calls, 1);
  await reboot.tick(berlin, new Date("2026-10-27T01:30:00Z"));
  assert.equal(calls, 2);
});

function releasesFor(builds) {
  const rows = builds.map((item, index) => ({ ...record, tag_name: item.tag,
    assets: [{ ...record.assets[2], id: index + 10, name: "SolioBridge-" + item.tag + ".sbu",
      size: encode(item).length }] }));
  return (url, max, signal, stream) => {
    if (!stream) return json(rows);
    const body = encode(builds[Number(url.split("/").pop()) - 10]);
    return [body.subarray(0, -9), body.subarray(-9)];
  };
}

for (const scope of ["system", "z2m"]) {
  test("scheduled " + scope + " chooses the newest compatible component and suspends only itself on rollback", async t => {
    const system = scope === "system";
    const other = system ? "z2m" : "system";
    const builds = [pkg, signed({ tag: "v1.15.0", z2m: "2.10.0" }), signed({ tag: "v1.11.0", z2m: "2.14.9" }),
      signed({ tag: "v1.13.0", z2m: "2.30.0", herdsman: "11.2.0" }), signed({ tag: "v1.14.0", z2m: base.z2m })];
    const expected = system ? builds[4] : pkg;
    for (const rollback of [true, false]) {
      const { load, set, store, scheduleFile, zigbeeFile } = scheduled(t, scope);
      const file = system ? scheduleFile : zigbeeFile;
      const service = load({ get: releasesFor(builds) });
      set(service, { scope });
      const untouched = set(service, { scope: other, time: "07:15" }).body;
      await service.tick(berlin, due);
      assert.deepEqual(service.status()[scope].last,
        { date: "2026-10-25", result: "installing", tag: system ? expected.tag : expected.z2m });
      const { state, trial } = store.prepare();
      assert.ok(trial);
      assert.deepEqual(state[system ? "system" : "zigbee"], expected);
      assert.equal(state[system ? "zigbee" : "system"], undefined);
      if (rollback) assert.ok(store.recover());
      else store.commit();
      const reboot = load({ software: rollback ? base : versions(state, base) });
      await reboot.tick(berlin, due);
      assert.deepEqual(reboot.status()[scope], { enabled: !rollback, time: "02:30", running: false,
        last: { date: "2026-10-25", result: rollback ? "rollback" : "updated" } });
      assert.deepEqual(JSON.parse(fs.readFileSync(file)).last, reboot.status()[scope].last);
      assert.deepEqual(reboot.status()[other], untouched);
      if (rollback) {
        await reboot.tick(berlin, new Date("2026-10-26T01:30:00Z"));
        assert.deepEqual(store.prepare(), { state: {} });
        assert.ok(set(reboot, { scope }).body.enabled);
      }
    }
  });
}

test("separate local times allow two independent checks on the same day", async t => {
  const { load, set, store } = scheduled(t, "z2m");
  const first = load({ get: () => json([]) });
  set(first, { scope: "z2m", time: "02:31" });
  set(first);
  await first.tick(berlin, due);
  assert.equal(first.status().system.last.result, "current");
  assert.equal(first.status().z2m.last, undefined);
  const second = load();
  await second.tick(berlin, new Date("2026-10-25T00:31:00Z"));
  assert.equal(second.status().system.last.result, "current");
  assert.equal(second.status().z2m.last.result, "installing");
  assert.deepEqual(store.prepare().state.zigbee, pkg);
});

test("coincident schedules share discovery, prefer one system install and otherwise allow a standalone update", async t => {
  for (const selected of ["system", "z2m", "none"]) {
    const { load, set, store } = scheduled(t, selected === "z2m" ? "z2m" : "system");
    const moduleOnly = signed({ tag: base.tag });
    const builds = selected === "none" ? [signed({ tag: base.tag, z2m: base.z2m })]
      : selected === "system" ? [moduleOnly, signed({ z2m: base.z2m })] : [moduleOnly];
    const lookup = releasesFor(builds);
    let queries = 0, downloads = 0;
    const service = load({ get: (...args) => {
      if (args[3]) downloads++;
      else queries++;
      return lookup(...args);
    } });
    set(service, { scope: "z2m" });
    set(service);
    await service.tick(berlin, due);
    const { system, z2m } = service.status();
    assert.equal(system.last.result, selected === "system" ? "installing" : "current");
    assert.equal(z2m.last.result, selected === "system" ? "skipped" : selected === "z2m" ? "installing" : "current");
    assert.equal(queries, 1);
    assert.equal(downloads, builds.length + Number(selected !== "none"));
    const { state, trial } = store.prepare();
    assert.equal(!!trial, selected !== "none");
    assert.deepEqual(state.system, selected === "system" ? builds[1] : undefined);
    assert.deepEqual(state.zigbee, selected === "z2m" ? moduleOnly : undefined);
    if (trial) store.commit();
    const reboot = load({ software: versions(state, base), get: () => { queries++; return json([]); } });
    await reboot.tick(berlin, new Date("2026-10-25T01:30:55Z"));
    assert.equal(queries, 1);
  }
});

test("a scheduled check leaves an interactive upload intact and rechecks gateway readiness before shutdown", async t => {
  const { transfer, set, load, store } = scheduled(t, "z2m");
  const { id } = transfer.begin(pkg, "z2m");
  const service = load();
  set(service);
  set(service, { scope: "z2m" });
  await service.tick(berlin, due);
  assert.equal(service.status().system.last.result, "skipped");
  assert.equal(service.status().z2m.last.result, "skipped");
  transfer.chunk(id, 0, parts[5]);
  await transfer.finish(id, () => "Running");
  assert.equal(store.prepare().state.zigbee.tag, pkg.tag);
  for (const failAt of [1, 2, 3]) {
    const disk = scheduled(t);
    let checks = 0;
    const job = disk.load({ ready: () => ++checks !== failAt });
    disk.set(job);
    await job.tick(berlin, due);
    assert.equal(job.status().system.last.result, "skipped");
    assert.ok(!disk.transfer.active());
    assert.ok(!fs.existsSync(disk.file("app/.update-4")));
    assert.deepEqual(disk.store.prepare(), { state: {} });
  }
});

test("a corrupt scheduled Zigbee2MQTT download leaves the manual system offer available", async t => {
  const { set, load, store, transfer, file } = scheduled(t);
  const manual = signed({ tag: "v1.12.0" });
  await check(trust, releasesFor([manual]));
  const corrupt = Buffer.from(binary);
  corrupt[corrupt.length - 1] ^= 1;
  const service = load({ get: (url, max, signal, stream) => stream ? [corrupt] : json([record]) });
  set(service, { scope: "z2m" });
  await service.tick(berlin, due);
  assert.equal(service.status().z2m.last.result, "failed");
  assert.equal(service.status().system.last, undefined);
  assert.ok(!fs.existsSync(file("app/.zigbee-5")));
  assert.deepEqual(store.prepare(), { state: {} });
  const releases = require("../linux/updates.cjs");
  const { id } = releases.startDownload(manual.signature, "system", transfer, () => [encode(manual)]);
  await settle();
  await transfer.finish(id, () => "Running");
  assert.deepEqual(store.prepare().state.system, manual);
});

test("abandoned browser transfers expire after ten idle minutes, measured from the latest chunk", async t => {
  const { transfer, set, load, store } = scheduled(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const { id } = transfer.begin(pkg, "z2m");
  now = 590000;
  transfer.chunk(id, 0, parts[5].subarray(0, 1));
  now += 599999;
  assert.ok(transfer.active());
  now++;
  assert.ok(!transfer.active());
  const service = load();
  set(service);
  await service.tick(berlin, due);
  assert.equal(store.prepare().state.system.tag, pkg.tag);
});

test("firmware discovery only reports compatible signed releases, throttles checks and preserves good data", async t => {
  const {load, transfer, scheduleFile} = scheduled(t);
  let requests = 0, offline = false;
  const get = releasesFor([pkg, signed({tag:"v1.13.0", herdsman:"1.0.0"})]);
  const service = load({get(...args) {
    requests++;
    if (offline) throw Error("offline");
    return get(...args);
  }});
  await Promise.all([service.pollFirmware(0), service.pollFirmware(1)]);
  assert.equal(requests,3);
  assert.equal(service.status().system.offer.version,pkg.tag);
  assert.ok(service.status().system.offer.url.endsWith("/releases/tag/" + pkg.tag));
  assert.equal(service.running,false);
  assert.ok(!fs.existsSync(scheduleFile) && !transfer.active());
  offline = true;
  await service.pollFirmware(21599999);
  assert.equal(requests,3);
  await service.pollFirmware(21600000);
  await service.pollFirmware(21600001);
  assert.equal(requests,4);
  assert.equal(service.status().system.offer.version,pkg.tag);
  const current = load({get:() => json([])});
  await current.pollFirmware();
  assert.deepEqual(current.status().system.offer,{version:base.tag});
  const bad = load({get:releasesFor([{...pkg, signature:"A".repeat(86) + "=="}])});
  await bad.pollFirmware();
  assert.equal(bad.status().system.offer,undefined);
});

test("on-demand firmware uses the signed system transfer without altering either automatic schedule", async t => {
  const {load,store,set,scheduleFile,zigbeeFile} = scheduled(t);
  const service = load();
  set(service,{scope:"z2m"});
  const before = fs.readFileSync(zigbeeFile,"utf8");
  assert.equal(service.requestFirmware(),true);
  assert.equal(service.status().system.request,"checking");
  assert.equal(service.running,true);
  assert.equal(service.requestFirmware(),false);
  assert.equal(set(service).code,409);
  await settle();
  assert.equal(service.status().system.request,"installing");
  assert.equal(service.running,false);
  assert.equal(store.prepare().state.system.tag,pkg.tag);
  assert.equal(fs.readFileSync(zigbeeFile,"utf8"),before);
  assert.ok(!fs.existsSync(scheduleFile));
});

test("requests never stage during uploads, unavailable service, failed release checks or no update", async t => {
  const {load,transfer,store} = scheduled(t);
  assert.equal(load({ready:() => false}).requestFirmware(),false);
  transfer.begin(pkg,"system");
  assert.equal(load().requestFirmware(),false);
  transfer.discard();
  for (const [result,get] of [["current",() => json([])],["failed",() => { throw Error("offline"); }],
    ["failed",releasesFor([{...pkg, signature:"A".repeat(86) + "=="}])]]) {
    const service = load({get});
    assert.ok(service.requestFirmware());
    await settle();
    assert.equal(service.status().system.request,result);
    assert.ok(!service.running && !transfer.active() && !store.prepare().trial);
  }
});

test("automatic checks respect a GitHub rate limit from a manual session", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(global, "fetch", async () => new Response(null, { status: 429, headers: { "retry-after": "120" } }));
  assert.equal(await handle({ action: "check" }, code => code), 429);
  const { load, set } = scheduled(t);
  let calls = 0;
  const service = load({ get: () => { calls++; return json([]); } });
  set(service);
  await service.tick(berlin, due);
  assert.equal(calls, 0);
  assert.equal(service.status().system.last.result, "failed");
  now = 86400000;
  await service.tick(berlin, new Date("2026-10-26T01:30:00Z"));
  assert.equal(calls, 1);
  assert.equal(service.status().system.last.result, "current");
});

test("no unattended restart on storage, network, signature, readback or coordinator failures", async t => {
  for (const problem of ["write", "offline", "signature", "truncated", "corrupt", "shutdown"]) {
    const { set, load, store, logs, transfer, file } = scheduled(t);
    let requests = 0, stops = 0;
    set(load());
    const job = load({
      write: problem === "write" ? () => { throw Error("full"); } : fs.writeFileSync,
      get: (url, max, signal, stream) => {
        requests++;
        if (problem === "offline") throw Error("private response");
        if (!stream) return json([record]);
        if (problem === "signature") return [encode({ ...pkg, signature: "x".repeat(88) })];
        if (requests === 2) return [binary];
        if (problem === "truncated") return [binary.subarray(0, -1)];
        const data = Buffer.from(binary);
        if (problem === "corrupt") data[data.length - parts[5].length - 1] ^= 1;
        return [data];
      },
      install: id => transfer.finish(id, () => { stops++; throw Error("Missing fresh coordinator backup"); }),
    });
    await job.tick(berlin, due);
    assert.equal(stops, problem === "shutdown" ? 1 : 0, problem);
    if (problem === "write") assert.equal(requests, 0);
    else assert.equal(load().status().system.last.result, "failed", problem);
    assert.equal(job.running, false);
    assert.equal(transfer.active(), false);
    assert.ok(!fs.existsSync(file("app/.update-4")));
    assert.deepEqual(store.prepare(), { state: {} });
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0], /private response/);
  }
});

test("the installed manager schedules without a browser, serializes writes and recovers if reboot signaling fails", async t => {
  const { runInNewContext } = require("node:vm");
  const { EventEmitter } = require("node:events");
  const { PassThrough } = require("node:stream");
  const source = fs.readFileSync(require.resolve("../linux/manager.cjs"), "utf8");
  for (const scope of ["system", "z2m"]) for (const failReboot of [false, true]) {
    const { file, transfer, store } = fixture(t, scope);
    const flags = new Set(["/etc/bridge-board", "/etc/bridge-web", "/run/bridge-persistent"]);
    const zigbeeRoot = scope === "z2m" ? "/run/zigbee" : "/opt";
    if (scope === "z2m") flags.add("/run/zigbee/node_modules");
    flags.add("/data/app/coordinator.ieee");
    const reboot = "/run/bridge-control/reboot";
    let tick, handle, child, revision = 0, backups = 0, starts = 0;
    const gatewayStates = [];
    const power = { running:true };
    const modules = {
      "node:fs": {
        existsSync: name => flags.has(name), statfsSync: () => fs.statfsSync(file("app")),
        readFileSync: () => "", writeFileSync(name) { flags.add(name); },
        renameSync(from, to) {
          if (failReboot && to === reboot) throw Error("Read-only control directory");
          flags.delete(from); flags.add(to);
        },
      },
      "node:http": { createServer(fn) { handle = fn; return { listen() {} }; } },
      "node:child_process": { spawn(_file, args, { env }) {
        assert.equal(power.running, false, "start at the full clock after a manager restart");
        assert.equal(env.BRIDGE_RESUME, "1");
        assert.deepEqual([...args], ["--require", zigbeeRoot + "/bridge-zigbee.cjs",
          zigbeeRoot + "/node_modules/zigbee2mqtt/index.js"]);
        starts++;
        const proc = child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null,
          kill() { revision++; proc.exitCode = 0; proc.emit("close", 0); },
        });
        return proc;
      } },
      "./cpu-metrics.cjs": require("../linux/cpu-metrics.cjs"),
      "./gateway-http.cjs": require("../linux/gateway-http.cjs"),
      "./bridge-api.cjs": require("../linux/bridge-api.cjs"),
      "./bridge-mqtt.cjs": require("../linux/bridge-mqtt.cjs"),
      "./gateway-broker.cjs": require("../linux/gateway-broker.cjs"),
      "./app-update.cjs": { ...app, transfer: () => transfer,
        inspect: (pkg, scope, software) => app.inspect(pkg, scope, software, trust) },
      "./updates.cjs": { policy: trust, downloading: () => false, schedule: options => schedule({
        ...options, dir: file("app"), write: fs.writeFileSync, trust,
        get: (url, max, signal, stream) => stream ? [binary] : json([record]),
      }) },
      "./radio.cjs": {
        timestamp: () => "02:30:07", announce() {}, status: () => ({ network: berlin, cpu:power }),
        async gatewayRunning(running) {
          gatewayStates.push(running);
          if (!starts) await Promise.resolve();
          power.running = running;
        },
      },
      "./gateway-settings.cjs": () => ({ defaults: { local: false, mode: "standalone" } }),
      "./snapshot.cjs": { store: () => ({ finish() {}, pending: () => false,
        revision: () => revision, recordCoordinator() { backups++; } }) },
      "./sensors.cjs": { create: () => ({ tick() {}, stop() {}, status() {} }) },
      "./bridge-zigbee.cjs": { adopt() {}, editSettings() {} },
      "./panel.cjs": { start() {} }, "./owner.cjs": { create() {} },
      "./diagnostics.cjs": { chipTemperature() {} }, mqtt: {}, "js-yaml": { load() {} },
      [zigbeeRoot + "/node_modules/zigbee2mqtt/package.json"]: { version: base.z2m },
      [zigbeeRoot + "/node_modules/zigbee-herdsman/package.json"]: { version: base.herdsman },
    };
    runInNewContext("(function(){\n" + source + "\n})()", {
      require: name => modules[name] ?? require(name), __dirname: "/opt",
      process: { env: {}, execPath: "node" }, performance, setTimeout, clearTimeout,
      setInterval(fn) { tick = fn; },
    });
    await settle();
    const request = async data => {
      let code, body;
      await handle({ url: data ? "/updates" : "/status", method: data ? "POST" : "GET",
        headers: { host: "127.0.0.1:8081", origin: "http://127.0.0.1:8081", "content-type": "application/json" },
        setEncoding() {}, async *[Symbol.asyncIterator]() { yield JSON.stringify(data); } },
      { writeHead(n) { code = n; }, end(text) { body = JSON.parse(text); } });
      return { code, body };
    };
    assert.equal((await request()).body.zigbeeMqtt, "Connecting");
    child.stdout.write("Starting zigbee-herdsman (11.4.3)\n");
    child.stdout.write("[2027-01-02 12:00:00] info: \tz2m: Connected to MQTT server\n");
    assert.deepEqual(gatewayStates, [false]);
    child.stdout.write("Zigbee2MQTT started!\n" + JSON.stringify({ bindkey: "ba".repeat(16) }) + "\n");
    const status = (await request()).body;
    assert.equal(status.phase, "Running");
    assert.deepEqual(gatewayStates, [false, true]);
    // The supervisor can restart independently while the gateway stays up.
    power.running = false;
    tick();
    assert.deepEqual(gatewayStates, [false, true, true]);
    assert.equal(status.zigbeeMqtt, "Connected");
    child.stdout.write("error: z2m: Not connected to MQTT server!\n");
    assert.equal((await request()).body.zigbeeMqtt, "Not connected");
    child.stdout.write("info: z2m: Connected to MQTT server\n");
    assert.equal((await request()).body.zigbeeMqtt, "Connected");
    assert.equal(status.herdsman, base.herdsman);
    assert.equal(status.logs.at(-1), "02:30:07  [sensitive line hidden]");
    assert.equal(status.updateSchedule.system.enabled, false);
    assert.equal(status.updateSchedule.z2m.enabled, false);
    const preview = { action: "inspect-package", scope: "z2m", package: signed({ herdsman: "11.4.3" }) };
    assert.deepEqual(await request(preview), { code: 200, body: {
      current: base.z2m, tag: pkg.z2m, z2m: pkg.z2m, currentHerdsman: base.herdsman, herdsman: pkg.herdsman,
    } });
    assert.equal((await request({ ...preview, scope: "system" })).code, 200);
    assert.equal((await request({ ...preview, package: { ...preview.package, z2m: "9.0.0" } })).code, 400);
    const action = { action: "schedule", enabled: true, time: "02:30" };
    assert.equal((await request(action)).code, 400);
    action.scope = scope;
    assert.deepEqual(await request(action), { code: 200, body: { enabled: true, time: "02:30", running: false } });
    flags.add("/run/update-trial");
    tick();
    assert.equal((await request(action)).code, 409);
    assert.ok(!(await request()).body.updateSchedule[scope].last);
    flags.delete("/run/update-trial");
    const clock = t.mock.method(require("../linux/network.cjs"), "clock", () => ({ date: "2026-10-25", time: "02:30:07" }));
    tick();
    assert.equal((await request(action)).code, 409);
    await settle();
    clock.mock.restore();
    assert.equal(backups, 1);
    assert.equal(gatewayStates.at(-1), false);
    assert.equal(flags.has(reboot), !failReboot);
    assert.equal(starts, failReboot ? 2 : 1);
    const schedules = (await request()).body.updateSchedule;
    assert.equal(schedules[scope].last.result, failReboot ? "failed" : "installing");
    assert.equal(schedules[scope === "system" ? "z2m" : "system"].last, undefined);
    assert.equal(fs.existsSync(app.inbox(file("app"), scope)(app.section(scope))), !failReboot);
    assert.equal(!!store.prepare().trial, !failReboot);
  }
});
