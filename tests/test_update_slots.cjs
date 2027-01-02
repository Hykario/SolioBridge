"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { setImmediate: settle } = require("node:timers/promises");
const app = require("../linux/app-update.cjs");
const path = require("node:path");
const { check, policy } = require("../linux/updates.cjs");
const { slots, healthy, versions, checkModules } = require("../linux/boot-update.cjs");
const { base, binary, fixture, json, parts, pkg, record, signed, trust, valid } = require("./update-fixture.cjs");

test("only newer signed system or compatible standalone Zigbee releases qualify", () => {
  assert.equal(app.inspect(pkg, "system", base, trust).tag, valid.tag);
  assert.equal(app.inspect(pkg, "z2m", base, trust).tag, pkg.z2m);
  for (const item of [{ ...pkg, z2m: "2.16.0" }, signed({ kernel: "other" }),
    signed({ appApi: 1 }), signed({ z2m: "2.14.3" }), signed({ tag: base.tag })])
    assert.throws(() => app.inspect(item, "system", base, trust));
  assert.equal(app.inspect(signed({ tag: base.tag }), "z2m", base, trust).herdsman, "11.4.3");
  assert.equal(app.inspect(signed({ herdsman: base.herdsman }), "z2m", base, trust).tag, pkg.z2m);
  for (const item of [signed({ z2m: base.z2m }), signed({ tag: "v1.9.8" }), { ...pkg, herdsman: "12.0.0" }])
    assert.throws(() => app.inspect(item, "z2m", base, trust));
  for (const scope of ["system", "z2m"])
    assert.throws(() => app.inspect(signed({ herdsman: "11.2.9" }), scope, base, trust), /downgrade/);
  assert.throws(() => app.verify(pkg, policy));
});

test("the mounted service must use the exact signed driver and include its startup guard", t => {
  const { root } = fixture(t);
  const put = (name, value) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, json(value));
  };
  const service = "node_modules/zigbee2mqtt/package.json";
  const driver = "node_modules/zigbee-herdsman/package.json";
  const meta = { version: pkg.z2m, dependencies: { "zigbee-herdsman": pkg.herdsman } };
  put(service, meta);
  put(driver, { version: pkg.herdsman });
  assert.throws(() => checkModules(root, pkg));
  put("bridge-zigbee.cjs", {});
  checkModules(root, pkg);
  put(driver, { version: base.herdsman });
  assert.throws(() => checkModules(root, pkg), /dependency/);
  put(driver, { version: pkg.herdsman });
  put(service, { ...meta, dependencies: { "zigbee-herdsman": base.herdsman } });
  assert.throws(() => checkModules(root, pkg), /dependency/);
});

test("incomplete or modified transfers never initiate an update", async t => {
  const { transfer, store, file, stage } = fixture(t);
  const { id } = transfer.begin(pkg, "system");
  assert.throws(() => transfer.chunk(id, 1, parts[4]));
  transfer.chunk(id, 0, parts[4].subarray(0, 2));
  await assert.rejects(transfer.finish(id, () => assert.fail()));
  assert.throws(() => transfer.chunk(id, 2, Buffer.alloc(parts[4].length - 2)));
  assert.deepEqual(store.prepare(), { state: {} });
  await stage();
  fs.writeFileSync(file("app/.update-4"), "tampered");
  assert.equal(store.prepare().failed, true);
  assert.equal(store.recover(), false);
});

test("failed startup restores the complete pre-migration data tree and previous version", async t => {
  const { store, stage, files, file } = fixture(t);
  await stage();
  const result = store.prepare();
  assert.ok(result.trial);
  for (const name of files) {
    assert.equal(fs.readFileSync(file(name), "utf8"), name);
    fs.writeFileSync(file(name), "migrated");
  }
  const status = { persistent:true, phase:"Running", config:{local:true}, broker:"Online",
    version:pkg.z2m, herdsman:pkg.herdsman, release:pkg.tag };
  assert.ok(healthy(status, result.state, base));
  assert.ok(!healthy({ ...status, phase:"Setup ready" }, { ...result.state, phase:"Setup ready" }, base));
  for (const change of [{ phase:"Setup ready" }, { broker:"Starting" }, { version:base.z2m },
    { persistent:false }, { release:base.tag }, { herdsman:base.herdsman }])
    assert.ok(!healthy({ ...status, ...change }, result.state, base));
  assert.ok(store.recover());
  assert.equal(store.recover(), false);
  for (const name of files) assert.equal(fs.readFileSync(file(name), "utf8"), name);
  assert.deepEqual(store.prepare(), { state: {} });
});

test("successful boots commit migrated data, isolated Z2M leaves the system release alone", async t => {
  for (const scope of ["system", "z2m"]) {
    const { store, file, stage } = fixture(t, scope);
    await stage(scope);
    assert.ok(store.prepare().trial);
    fs.writeFileSync(file("app/z2m/database.db"), "updated");
    store.commit();
    assert.equal(store.recover(), false);
    const current = versions(store.prepare().state, base);
    assert.equal(current.tag, scope === "system" ? pkg.tag : base.tag);
    assert.equal(current.z2m, pkg.z2m);
    assert.equal(current.herdsman, pkg.herdsman);
    assert.equal(fs.readFileSync(file("app/z2m/database.db"), "utf8"), "updated");
    assert.equal(fs.readFileSync(file("ssh.host"), "utf8"), "ssh.host");
  }
});

test("a damaged committed update returns to the built-in dashboard and can be installed again", async t => {
  for (const kind of ["record", "system", "z2m", "missing firmware"]) {
    const scope = kind === "z2m" || kind === "missing firmware" ? "z2m" : "system";
    const { root, store, files, file, stage } = fixture(t, scope);
    await stage(scope);
    assert.ok(store.prepare().trial);
    store.commit();
    const record = path.join(root, "soliobridge-updates", "active-" + base.tag);
    if (kind === "missing firmware")
      fs.writeFileSync(path.join(root, "soliobridge-updates", "active-zigbee"), json({ zigbee: pkg }));
    else fs.writeFileSync(kind === "record" ? record : store.archive(pkg.sections[app.section(scope)]), "{");
    // Do not process a pending package against a different source version.
    await stage(scope);
    assert.deepEqual(store.prepare(), { state: {}, failed: true });
    assert.equal(fs.existsSync(app.inbox(file("app"), scope)("pending")), false);
    assert.equal(store.recover(), false);
    assert.deepEqual(store.prepare(), { state: {}, failed: true });
    for (const name of files) assert.equal(fs.readFileSync(file(name), "utf8"), name);
    await stage(scope);
    assert.ok(store.prepare().trial);
    store.commit();
    const result = store.prepare();
    assert.ok(!result.failed);
    assert.equal(versions(result.state, base).z2m, pkg.z2m);
  }
});

test("one loader can skip releases, roll back to a dashboard update and retry", async t => {
  const { root, file, ops } = fixture(t);
  const installed = { ...base, tag: "v1.2.0" };
  const boot = () => slots(root, installed, trust, ops);
  const current = () => versions(boot().prepare().state, installed);
  async function update(tag) {
    const data = Buffer.from("runtime " + tag);
    const sections = pkg.sections.slice();
    sections[4] = [data.length, app.digest(data)];
    const transfer = app.transfer(file("app"), current(), trust, () => {});
    const { id } = transfer.begin(signed({ tag, sections }), "system");
    transfer.chunk(id, 0, data);
    await transfer.finish(id, () => "Running");
    const trial = boot().prepare();
    assert.ok(trial.trial);
    assert.equal(trial.state.system.tag, tag);
  }
  await update("v1.3.0");
  fs.writeFileSync(file("app/z2m/database.db"), "paired after first upgrade");
  boot().commit();
  await update("v1.6.0");
  fs.writeFileSync(file("app/z2m/database.db"), "failed migration");
  assert.ok(boot().recover());
  assert.equal(current().tag, "v1.3.0");
  assert.equal(fs.readFileSync(file("app/z2m/database.db"), "utf8"), "paired after first upgrade");
  await update("v1.6.0");
  boot().commit();
  assert.equal(current().tag, "v1.6.0");
  assert.equal(fs.readFileSync(file("app/z2m/database.db"), "utf8"), "paired after first upgrade");
});

test("a personalized beta base keeps paired data and separates firmware from previous loaders", async t => {
  const { root, file, ops } = fixture(t);
  const dir = path.join(root, "soliobridge-updates");
  const old = signed({ tag:"v1.2.2" });
  const original = JSON.stringify({ system:old, phase:"Running" });
  const oldImage = path.join(dir, old.sections[4][1] + ".bin");
  fs.writeFileSync(path.join(dir, "active"), original);
  fs.writeFileSync(oldImage, parts[4]);
  const loader = { ...base, tag:"v1.2.1-beta.1" };
  const boot = () => slots(root, loader, trust, ops);
  const current = () => versions(boot().prepare().state, loader);
  assert.deepEqual(current(), loader);
  const db = file("app/z2m/database.db");
  const initial = fs.readFileSync(db);
  async function stage(tag) {
    const upload = app.transfer(file("app"), current(), trust, () => {});
    const { id } = upload.begin(signed({tag}), "system");
    upload.chunk(id, 0, parts[4]);
    await upload.finish(id, () => "Running");
    assert.equal(boot().prepare().trial, true);
  }
  await stage("v1.2.1-rc.1");
  fs.writeFileSync(db, "trial");
  assert.ok(boot().recover());
  assert.deepEqual(current(), loader);
  assert.deepEqual(fs.readFileSync(db), initial);
  await stage("v1.2.1-rc.1");
  boot().commit();
  assert.equal(current().tag, "v1.2.1-rc.1");
  await stage("v1.2.1");
  boot().commit();
  assert.equal(current().tag, "v1.2.1");
  assert.deepEqual(fs.readFileSync(db), initial);
  assert.deepEqual(fs.readFileSync(oldImage), parts[4]);
  assert.equal(fs.readFileSync(path.join(dir, "active"), "utf8"), original);
  const next = { ...loader, tag:"v1.3.0-beta.1" };
  assert.deepEqual(slots(root, next, trust, ops).prepare().state, {});
  assert.equal(current().tag, "v1.2.1");
});

test("paired routers, end devices and names survive both installs and a failed trial", async t => {
  const { root, ops, stage, file } = fixture(t);
  const records = ["Coordinator", "Router", "EndDevice"].map((type, i) => ({
    id: i + 1, type, ieeeAddr: "0x000000000000000" + (i + 1),
  }));
  const network = {
    "database.db": records.map(record => JSON.stringify(record)).join("\n"),
    "configuration.yaml": "devices:\n  '0x0000000000000003':\n    friendly_name: Door\n",
    "coordinator_backup.json": JSON.stringify({ devices: records.slice(1).map(record => ({
      ieee_address: record.ieeeAddr.slice(2),
    })) }),
  };
  const write = data => {
    for (const [name, text] of Object.entries(data)) fs.writeFileSync(file("app/z2m/" + name), text);
  };
  const check = () => {
    for (const [name, text] of Object.entries(network))
      assert.equal(fs.readFileSync(file("app/z2m/" + name), "utf8"), text);
  };
  write(network);
  for (const scope of ["z2m", "system"]) {
    const store = slots(root, base, trust, ops, scope);
    await stage(scope);
    assert.ok(store.prepare().trial);
    check();
    write({ "database.db": "", "configuration.yaml": "", "coordinator_backup.json": "{}" });
    assert.ok(store.recover());
    check();
    await stage(scope);
    assert.ok(store.prepare().trial);
    store.commit();
    assert.equal(store.recover(), false);
    check();
  }
});

test("a failed data copy aborts before changing the live database", async t => {
  const { ops, stage, store, file } = fixture(t);
  await stage();
  ops.copy = () => { throw Error("full"); };
  assert.equal(store.prepare().failed, true);
  assert.equal(fs.readFileSync(file("app/z2m/database.db"), "utf8"), "app/z2m/database.db");
  assert.equal(store.recover(), false);
});

test("online installation streams only the reviewed component to persistent storage", async t => {
  const { root, ops, transfer, store } = fixture(t);
  const releases = require("../linux/updates.cjs");
  const discover = (url, max, signal, stream) => stream ? [binary] : json([record]);
  await check(trust, discover, true);
  // Checking firmware while a service release is on screen must not revoke it.
  await check(trust, () => json([]));
  assert.throws(() => releases.startDownload("unknown", "system", transfer));
  const { id } = releases.startDownload(pkg.signature, "z2m", transfer, url => {
    assert.ok(url.endsWith("/assets/10"));
    return [binary.subarray(0, -3), binary.subarray(-3)];
  });
  await settle();
  assert.deepEqual(releases.downloadStatus(id), { id, running:false, length:parts[5].length, offset:parts[5].length });
  await transfer.finish(id, () => "Running");
  assert.equal(slots(root, base, trust, ops, "z2m").prepare().state.zigbee.tag, pkg.tag);
  store.recover();
  await check(trust, discover);
  await check(trust, () => json([]), true);
  const system = releases.startDownload(pkg.signature, "system", transfer, () => [binary]);
  await settle();
  assert.equal(releases.downloadStatus(system.id).offset, parts[4].length);
  await transfer.finish(system.id, () => "Running");
  assert.equal(store.prepare().state.system.tag, pkg.tag);
});

test("power loss between data directory renames recovers the original on the next boot", async t => {
  const { root, store, files, file, stage } = fixture(t);
  await stage();
  assert.ok(store.prepare().trial);
  // Recreate the on-disk state after saving the original but before activating the clone.
  fs.renameSync(path.join(root, "bridgemax"), path.join(root, "soliobridge-updates", "clone"));
  assert.equal(store.recover(), true);
  assert.equal(store.recover(), false);
  for (const name of files) assert.equal(fs.readFileSync(file(name), "utf8"), name);
  assert.deepEqual(store.prepare(), { state: {} });
});

test("a failed system trial returns to a previously committed independent Zigbee update", async t => {
  const { root, ops, store, stage, file } = fixture(t);
  const service = slots(root, base, trust, ops, "z2m");
  await stage("z2m");
  assert.ok(service.prepare().trial);
  service.commit();
  assert.throws(() => service.checkReplacement(), /downgrade/);
  await stage("system");
  assert.ok(store.prepare().trial);
  fs.writeFileSync(file("app/admin.json"), "changed");
  assert.ok(store.recover());
  assert.equal(fs.readFileSync(file("app/admin.json"), "utf8"), "app/admin.json");
  assert.deepEqual(versions(service.prepare().state, base), { ...base, z2m: pkg.z2m, herdsman: pkg.herdsman });
  await stage("system");
  assert.ok(store.prepare().trial);
  const replacement = slots(root, pkg, trust, ops, "z2m");
  replacement.checkReplacement();
  store.commit();
  assert.deepEqual(replacement.prepare(), { state: {} });
  assert.equal(fs.existsSync(service.archive(pkg.sections[5])), false);
});
