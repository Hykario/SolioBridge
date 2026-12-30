"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { verify, download, check, handle, target, policy } = require("../linux/updates.cjs");
const sign = require("../ci/sign-update.cjs");
const app = require("../linux/app-update.cjs");

const keys = crypto.generateKeyPairSync("ed25519");
const trust = { version: "v1.9.9", publicKey: keys.publicKey.export({ type: "spki", format: "pem" }) };
const bytes = Buffer.from("synthetic archive");
const valid = sign("v1.10.0", bytes, keys.privateKey);
const json = (x) => Buffer.from(JSON.stringify(x));
const parts = ["app", "root", "assets", "system", "runtime", "modules"].map(s => Buffer.from(s));
function signed(overrides = {}) {
  const header = { ...app.platform, tag: valid.tag, z2m: "2.15.0", herdsman: "11.3.0",
    sections: parts.map(b => [b.length, app.digest(b)]), ...overrides };
  const signature = crypto.sign(null, json(header), keys.privateKey).toString("base64");
  return { ...header, signature };
}
const pkg = signed();
function encode({ signature, ...header }) {
  return Buffer.concat([json(header), Buffer.from("\n" + signature + "\n"), ...parts]);
}
const binary = encode(pkg);
const record = {
  tag_name: valid.tag, draft: false, prerelease: false,
  assets: [
    { name: target.archive, size: bytes.length, state: "uploaded", id: 8 },
    { name: target.archive.replace(".tar.gz", ".json"), size: json(valid).length, state: "uploaded", id: 9 },
    { name: "SolioBridge-" + valid.tag + ".sbu", size: binary.length, state: "uploaded", id: 10 },
  ],
};

test("firmware pins a stable release and an Ed25519 key shared with the desktop installer", async () => {
  assert.equal(policy.publicKey, fs.readFileSync(path.join(__dirname, "../linux/update-key.pub"), "utf8"));
  assert.ok(Object.isFrozen(policy));
  assert.equal(crypto.createPublicKey(policy.publicKey).asymmetricKeyType, "ed25519");
  const current = [{ ...record, tag_name: policy.version }];
  assert.deepEqual(await check(undefined, () => json(current)), { state: "checked", releases: [] });
  await assert.rejects(check({}, () => assert.fail("no request without a policy")), /Invalid release policy/);
});

test("stable release discovery uses only the fixed GitHub API and compatible, newer, signed metadata", async () => {
  const rows = [
    ...[{ draft: true }, { prerelease: true }, { tag_name: "v1.10.0-rc.2" }, { tag_name: "v1.9.9" },
      { tag_name: "v01.2.3" }, { tag_name: "v1.10.0/" }, { assets: [] },
      { assets: [...record.assets, record.assets[2]] }].map((fields) => ({ ...record, ...fields })),
    record,
  ];
  const calls = [];
  const result = await check(trust, (url, max, signal, stream) => {
    calls.push(url);
    assert.ok(signal instanceof AbortSignal);
    if (stream) assert.equal(max, binary.length);
    return stream ? [binary] : json(rows);
  });
  assert.deepEqual(result, { state: "checked", releases: [pkg] });
  assert.deepEqual(calls, ["https://api.github.com/repos/Hykario/SolioBridge/releases?per_page=30",
    "https://api.github.com/repos/Hykario/SolioBridge/releases/assets/10"]);
  assert.deepEqual(await check(trust, (url, max, signal, binary) =>
    binary ? [encode({ ...pkg, sdk: 198 })] : json([record])), { state: "rejected", releases: [] });
});

test("an arbitrary client cannot select a URL, key, or install operation", async () => {
  for (const action of ["install", "write", "verify", "fetch"])
    assert.equal(await handle({ action }, (code) => code), 400);
});

test("GitHub limits pause checks across sessions until the server's reset time", async (t) => {
  let now = 0, calls = 0;
  t.mock.method(performance, "now", () => now);
  const date = "Tue, 29 Dec 2026 02:35:22 GMT";
  const replies = [
    new Response("private response", { status: 403 }),
    new Response(null, { status: 403, headers: {
      date, "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.parse(date) / 1000 + 1577),
    } }),
    new Response(null, { status: 429, headers: { "retry-after": "15" } }),
    new Response(null, { status: 429, headers: { "retry-after": "invalid" } }),
    new Response("[]"),
  ];
  t.mock.method(global, "fetch", async () => replies[calls++]);
  const request = () => handle({ action: "check" }, (code, body) => [code, body]);
  assert.deepEqual(await request(), [503, "Release check unavailable."]);
  assert.deepEqual(await request(), [429, { retryAfter: 1577 }]);
  now += 1576999;
  assert.deepEqual(await request(), [429, { retryAfter: 1 }]);
  assert.equal(calls, 2);
  now += 1;
  assert.deepEqual(await request(), [429, { retryAfter: 15 }]);
  now += 15000;
  assert.deepEqual(await request(), [429, { retryAfter: 60 }]);
  now += 60000;
  assert.deepEqual(await request(), [200, { state: "checked", releases: [] }]);
  assert.equal(calls, 5);
});

test("the public asset request rejects unsafe redirects and bounds streamed metadata", async (t) => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  let redirect = "https://example.invalid/";
  global.fetch = async (url, options) => {
    url = String(url);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.Authorization, undefined);
    if (url.endsWith("?per_page=30")) return new Response(json([record]));
    if (url.endsWith("/assets/10")) return new Response(null, {status: 302, headers: {location: redirect}});
    assert.equal(url, "https://release-assets.githubusercontent.com/download");
    return new Response(binary);
  };
  await assert.rejects(check(trust), /release host/);
  redirect = "https://release-assets.githubusercontent.com/download";
  assert.deepEqual((await check(trust)).releases, [pkg]);
  global.fetch = async () => new Response(Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(check(trust), /too large/);
});

test("signed metadata binds release, board, kernel, digest, size and format", () => {
  for (const change of [{ tag: "v1.11.0" }, { sdk: 198 }, { board: "v2" }, { kernel: "other" },
    { arbitrary: "field" }, { format: 2 }, { size: 0 }, { size: valid.size + 1 },
    { sha256: "0".repeat(64) }, { signature: Buffer.alloc(64).toString("base64") }])
    assert.throws(() => verify({ ...valid, ...change }, trust));
  assert.throws(() => verify(valid, { ...trust, version: valid.tag }));
  assert.throws(() => verify(sign(valid.tag, bytes, crypto.generateKeyPairSync("ed25519").privateKey), trust));
});

test("the PC writes verified bytes once and rejects changed or truncated packages before writing", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-update-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const out = path.join(dir, target.archive);
  const get = (body) => (url, max, signal, binary) => {
    if (!binary) return json(record);
    assert.ok(url.endsWith("/assets/8"));
    return body;
  };
  for (const bad of [bytes.subarray(1), Buffer.alloc(bytes.length)]) {
    await assert.rejects(download(valid, out, trust, get(bad)));
    assert.equal(fs.existsSync(out), false);
  }
  await download(valid, out, trust, get(bytes));
  assert.deepEqual(fs.readFileSync(out), bytes);
  await assert.rejects(download(valid, out, trust, get(bytes)), { code: "EEXIST" });
});

const { slots, healthy, versions } = require("../linux/boot-update.cjs");
const base = { tag: trust.version, z2m: "2.14.4", herdsman: "11.3.0" };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "solio-boot-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = path.join(root, "bridgemax");
  const dir = path.join(live, "app");
  fs.mkdirSync(path.join(dir, "z2m"), { recursive: true });
  const files = ["wireless.json", "ssh.host", "app/admin.json", "app/gateway.json",
    "app/z2m/database.db", "app/z2m/coordinator_backup.json", "app/mosquitto.db"];
  const file = name => path.join(live, name);
  for (const name of files) fs.writeFileSync(file(name), name);
  const ops = { sync() {}, flush() {}, copy: (a, b) => fs.cpSync(a, b, { recursive: true }) };
  const store = slots(root, base, trust, ops);
  const transfer = app.transfer(dir, base, trust, () => {});
  async function stage(scope = "system") {
    const { id } = transfer.begin(pkg, scope);
    const data = parts[scope === "system" ? 4 : 5];
    transfer.chunk(id, 0, data.subarray(0, 3));
    transfer.chunk(id, 3, data.subarray(3));
    await transfer.finish(id, () => "Running");
  }
  return { root, files, file, ops, store, transfer, stage };
}

test("only newer signed system or compatible standalone Zigbee releases qualify", () => {
  assert.equal(app.inspect(pkg, "system", base, trust).tag, valid.tag);
  assert.equal(app.inspect(pkg, "z2m", base, trust).tag, pkg.z2m);
  for (const item of [{ ...pkg, z2m: "2.16.0" }, signed({ kernel: "other" }),
    signed({ appApi: 1 }), signed({ z2m: "2.14.3" }), signed({ tag: base.tag })])
    assert.throws(() => app.inspect(item, "system", base, trust));
  for (const item of [signed({ z2m: base.z2m }), signed({ herdsman: "12.0.0" })])
    assert.throws(() => app.inspect(item, "z2m", base, trust));
  assert.throws(() => app.verify(pkg, policy));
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
    version:pkg.z2m, release:pkg.tag };
  assert.ok(healthy(status, result.state, base));
  assert.ok(!healthy({ ...status, phase:"Setup ready" }, { ...result.state, phase:"Setup ready" }, base));
  for (const change of [{ phase:"Setup ready" }, { broker:"Starting" }, { version:base.z2m },
    { persistent:false }, { release:base.tag }]) assert.ok(!healthy({ ...status, ...change }, result.state, base));
  assert.ok(store.recover());
  assert.equal(store.recover(), false);
  for (const name of files) assert.equal(fs.readFileSync(file(name), "utf8"), name);
  assert.deepEqual(store.prepare(), { state: {} });
});

test("successful boots commit migrated data, isolated Z2M leaves the system release alone", async t => {
  for (const scope of ["system", "z2m"]) {
    const { store, file, stage } = fixture(t);
    await stage(scope);
    assert.ok(store.prepare().trial);
    fs.writeFileSync(file("app/z2m/database.db"), "updated");
    store.commit();
    assert.equal(store.recover(), false);
    const current = versions(store.prepare().state, base);
    assert.equal(current.tag, scope === "system" ? pkg.tag : base.tag);
    assert.equal(current.z2m, pkg.z2m);
    assert.equal(fs.readFileSync(file("app/z2m/database.db"), "utf8"), "updated");
    assert.equal(fs.readFileSync(file("ssh.host"), "utf8"), "ssh.host");
  }
});

test("the same v1.2.0 base can skip releases, roll back to a dashboard update and retry", async t => {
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

test("paired routers, end devices and names survive both installs and a failed trial", async t => {
  const { store, stage, file } = fixture(t);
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
  const { transfer, store } = fixture(t);
  const releases = require("../linux/updates.cjs");
  await check(trust, (url, max, signal, stream) => stream ? [binary] : json([record]));
  assert.throws(() => releases.startDownload("unknown", "system", transfer));
  const { id } = releases.startDownload(pkg.signature, "z2m", transfer, url => {
    assert.ok(url.endsWith("/assets/10"));
    return [binary.subarray(0, -3), binary.subarray(-3)];
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(releases.downloadStatus(id), { id, running:false, length:parts[5].length, offset:parts[5].length });
  await transfer.finish(id, () => "Running");
  assert.equal(store.prepare().state.zigbee.tag, pkg.tag);
  store.recover();
  const system = releases.startDownload(pkg.signature, "system", transfer, () => [binary]);
  await new Promise(resolve => setImmediate(resolve));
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
  const { store, stage, file } = fixture(t);
  await stage("z2m");
  assert.ok(store.prepare().trial);
  store.commit();
  await stage("system");
  assert.ok(store.prepare().trial);
  fs.writeFileSync(file("app/admin.json"), "changed");
  assert.ok(store.recover());
  assert.equal(fs.readFileSync(file("app/admin.json"), "utf8"), "app/admin.json");
  assert.deepEqual(versions(store.prepare().state, base), { ...base, z2m: pkg.z2m });
});
