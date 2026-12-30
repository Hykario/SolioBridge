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
const record = {
  tag_name: valid.tag, draft: false, prerelease: false,
  assets: [
    { name: target.archive, size: bytes.length, state: "uploaded", id: 8 },
    { name: target.archive.replace(".tar.gz", ".json"), size: json(valid).length, state: "uploaded", id: 9 },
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
      { assets: [...record.assets, record.assets[1]] }].map((fields) => ({ ...record, ...fields })),
    record,
  ];
  const calls = [];
  const result = await check(trust, (url, max, signal, binary) => {
    calls.push(url);
    assert.ok(signal instanceof AbortSignal);
    if (binary) assert.equal(max, json(valid).length);
    return binary ? json(valid) : json(rows);
  });
  assert.deepEqual(result, { state: "checked", releases: [valid] });
  assert.deepEqual(calls, ["https://api.github.com/repos/Hykario/SolioBridge/releases?per_page=30",
    "https://api.github.com/repos/Hykario/SolioBridge/releases/assets/9"]);
  assert.deepEqual(await check(trust, (url, max, signal, binary) =>
    json(binary ? { ...valid, sdk: 198 } : [record])), { state: "rejected", releases: [] });
});

test("an arbitrary client cannot select a URL, key, or install operation", async () => {
  for (const action of ["install", "write", "verify", "fetch"])
    assert.equal(await handle({ action }, (code) => code), 400);
});

test("offline application updates verify, stage, try once and recover without GitHub", t => {
  t.mock.method(global, "fetch", () => assert.fail("unexpected network request"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-app-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "test.sbu");
  const make = tag => {
    const data = sign.packageBytes(tag, keys.privateKey, { ...trust, version: tag });
    const end = data.indexOf(10), header = JSON.parse(data.subarray(0, end));
    const signature = data.toString("ascii", end + 1, end + 89);
    let offset = end + 90;
    const sections = header.sections.map(([length, hash]) => {
      const section = data.subarray(offset, offset += length);
      assert.equal(app.digest(section), hash);
      return section;
    });
    assert.equal(offset, data.length);
    assert.deepEqual(sections[1], fs.readFileSync(path.join(__dirname, "../firmware/root.squashfs")));
    assert.deepEqual(sections[2], fs.readFileSync(path.join(__dirname, "../installer/assets/public.tar.gz")));
    return { ...header, signature, files: JSON.parse(sections[0]) };
  };
  const first = make("v1.10.0"), second = make("v1.11.0");
  assert.ok(json(first).length < app.MAX_PACKAGE);
  assert.deepEqual(Object.keys(first.files), app.names);
  assert.throws(() => app.verify(first, policy.version));
  assert.throws(() => app.verify({ ...first, appApi: 2 }, trust.version, trust));
  assert.throws(() => app.verify(first, first.tag, trust));
  assert.throws(() => sign.signPackage(first.tag, file, crypto.generateKeyPairSync("ed25519").privateKey, trust));
  // Windows cannot open a directory for fsync. Keep file flush and readback.
  const storage = app.store(dir, trust, process.platform === "win32" ? () => {} : undefined);
  let restarts = 0;
  const submit = (pkg, current = trust.version, action = "install-package") =>
    storage.handle({ action, package: pkg }, current, (code, body) => [code, body],
      () => { restarts++; return [200]; });
  assert.deepEqual(submit(first, trust.version, "inspect-package"), [200, {current: trust.version, tag: first.tag}]);
  for (const change of [{tag: "v1.12.0"}, {board: "wrong"}, {kernel: "old"}, {sdk: 123},
    {files: {...first.files, "manager.cjs": "changed"}}, {files: {...first.files, "../extra": "bad"}},
    {signature: "bad"}, {key: trust.publicKey}])
    assert.equal(submit({...first, ...change})[0], 400);
  assert.equal(submit(first, first.tag)[0], 400);
  assert.equal(submit(first, second.tag)[0], 400);
  assert.equal(restarts, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(submit(first)[0], 200);
  assert.equal(restarts, 1);
  const trial = storage.boot();
  assert.equal(trial.pkg.tag, first.tag);
  trial.ready();
  assert.equal(storage.boot().pkg.tag, first.tag);
  assert.equal(submit(second, first.tag)[0], 200);
  assert.equal(storage.boot().pkg.tag, second.tag);
  // Simulate exit before the new manager starts listening.
  const fallback = storage.boot();
  assert.equal(fallback.failed, true);
  assert.equal(fallback.pkg.tag, first.tag);
  assert.equal(submit(second, first.tag)[0], 200);
  fs.writeFileSync(path.join(dir, "app.sbu.pending"), "truncated");
  assert.equal(storage.boot().pkg.tag, first.tag);
  fs.writeFileSync(path.join(dir, "app.sbu"), "truncated");
  assert.deepEqual(storage.boot(), { pkg: undefined, failed: true });
});

test("the gateway loads only signed application paths from memory", {
  skip: !require("node:module").registerHooks && "Requires the bridge's Node.js 24 runtime",
}, () => {
  const hook = app.load({"manager.cjs": "module.exports = require('./diagnostics.cjs')",
    "diagnostics.cjs": "module.exports = 'updated'", "updates.cjs": "throw Error('wrong loader')"});
  try {
    assert.equal(require("../linux/manager.cjs"), "updated");
    assert.equal(require("../linux/updates.cjs").policy.version, policy.version);
  } finally {
    hook.deregister();
    delete require.cache[require.resolve("../linux/manager.cjs")];
    delete require.cache[require.resolve("../linux/diagnostics.cjs")];
  }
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
    if (url.endsWith("/assets/9")) return new Response(null, {status: 302, headers: {location: redirect}});
    assert.equal(url, "https://release-assets.githubusercontent.com/download");
    return new Response(json(valid));
  };
  await assert.rejects(check(trust), /release host/);
  redirect = "https://release-assets.githubusercontent.com/download";
  assert.deepEqual((await check(trust)).releases, [valid]);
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
