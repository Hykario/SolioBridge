"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { verify, download, check, handle, target, policy, stable, firmwareTag, compare } = require("../linux/updates.cjs");
const sign = require("../ci/sign-update.cjs");
const app = require("../linux/app-update.cjs");
const { base, binary, bytes, encode, json, pkg, record, signed, trust, valid } = require("./update-fixture.cjs");

test("firmware pins a valid version and an Ed25519 key shared with the desktop installer", async () => {
  assert.ok(firmwareTag(policy.version));
  assert.equal(policy.publicKey, fs.readFileSync(path.join(__dirname, "../linux/update-key.pub"), "utf8"));
  assert.ok(Object.isFrozen(policy));
  assert.equal(crypto.createPublicKey(policy.publicKey).asymmetricKeyType, "ed25519");
  const current = [{ ...record, tag_name: policy.version }];
  assert.deepEqual(await check(undefined, () => json(current)), { state: "checked", releases: [] });
  await assert.rejects(check({}, () => assert.fail("no request without a policy")), /Invalid release policy/);
});

test("local beta and RC upgrades advance in numeric order to stable without weakening dependency checks", () => {
  const tags = ["v1.2.0", "v1.2.1-beta.1", "v1.2.1-beta.10", "v1.2.1-rc.2", "v1.2.1-rc.11", "v1.2.1", "v1.3.0-beta.1"];
  for (const [i, tag] of tags.entries()) {
    const candidate = signed({ tag });
    assert.equal(stable(tag), !tag.includes("-"));
    for (const [j, installed] of tags.entries()) {
      assert.equal(Math.sign(compare(tag, installed)), Math.sign(i - j));
      const inspect = () => app.inspect(candidate, "system", { ...base, tag: installed }, trust);
      if (i > j) assert.equal(inspect().tag, tag);
      else assert.throws(inspect);
    }
  }
  for (const tag of ["v0.0.0", "v0.0.0-rc.1", "v01.2.1-beta.1", "v1.2.1-rc", "v1.2.1-beta.0",
    "v1.2.1-rc.01", "v1.2.1-beta.123456789", "v1.2.1-alpha.1", "v1.2.1-rc.1+local", "v1.2.1-rc.1\n"]) {
    assert.throws(() => app.verify(signed({ tag }), trust), tag);
  }
  for (const change of [{ z2m: "2.15.0-rc.1" }, { herdsman: "11.3.1-beta.1" }, { tag: "v1.2.1-rc.1" }])
    assert.throws(() => app.verify(change.tag ? { ...pkg, ...change } : signed(change), trust));
});

test("a beta sees its final release on GitHub but no prerelease even if it is marked stable", async () => {
  const beta = { ...trust, version: valid.tag + "-beta.1" };
  const rc = valid.tag + "-rc.1";
  const rows = [record, { ...record, tag_name: rc,
    assets: [{ ...record.assets[2], id: 11, name: "SolioBridge-" + rc + ".sbu" }] }];
  const result = await check(beta, (url, max, signal, stream) => {
    if (!stream) return json(rows);
    assert.ok(url.endsWith("/assets/10"));
    return [binary];
  });
  assert.deepEqual(result.releases, [pkg]);
  assert.equal(verify(valid, beta).tag, valid.tag);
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

test("upstream Zigbee2MQTT releases are informational until a signed package is available", async () => {
  const latest = { tag_name: "2.15.0", draft: false, prerelease: false };
  const request = release => handle({ action: "check", scope: "z2m" }, (code, body) => [code, body], base, trust,
    url => {
      if (url.endsWith("?per_page=30")) return json([]);
      assert.equal(url, "https://api.github.com/repos/Koenkk/zigbee2mqtt/releases/latest");
      if (!release) throw Error("offline");
      return json(release);
    });
  const empty = { state: "checked", releases: [] };
  assert.deepEqual(await request(latest), [200, { ...empty, upstream: latest.tag_name }]);
  for (const fields of [{ draft: true }, { prerelease: true }, { tag_name: base.z2m },
    { tag_name: "2.15.0-beta.1" }, { tag_name: "untrusted" }])
    assert.deepEqual(await request({ ...latest, ...fields }), [200, empty]);
  assert.deepEqual(await request(null), [200, empty]);
});

test("Zigbee2MQTT checks offer a signed driver change and reject altered metadata", async () => {
  for (const item of [pkg, { ...pkg, herdsman: "9.0.0" }]) {
    const result = await handle({ action: "check", scope: "z2m" }, (code, body) => [code, body], base, trust,
      (url, max, signal, stream) => stream ? [encode(item)] : json([record]));
    if (item === pkg) assert.deepEqual(result, [200, { state: "checked", releases: [pkg] }]);
    else assert.deepEqual(result, [200, { state: "rejected", releases: [] }]);
  }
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
