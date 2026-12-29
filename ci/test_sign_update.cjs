"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { signRelease } = require("./sign-update.cjs");
const { target, verify } = require("../linux/updates.cjs");

test("the release signer requires the embedded tag and Ed25519 pin before writing", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "solio-sign-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const archive = path.join(folder, target.archive);
  const manifest = archive.replace(".tar.gz", ".json");
  fs.writeFileSync(archive, "fixture");
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const tag = "v1.0.0";
  const policy = { version: tag, publicKey: publicKey.export({ type: "spki", format: "pem" }) };
  assert.throws(() => signRelease(tag, folder, privateKey, {}), /pin/);
  assert.throws(() => signRelease("v1.0.1", folder, privateKey, policy), /tag/);
  assert.throws(() => signRelease(tag, folder, crypto.generateKeyPairSync("ed25519").privateKey, policy), /key/);
  assert.equal(fs.existsSync(manifest), false);
  signRelease(tag, folder, privateKey, policy);
  const envelope = verify(JSON.parse(fs.readFileSync(manifest)), { ...policy, version: "v0.9.9" });
  assert.equal(envelope.tag, tag);
  assert.equal(envelope.sha256, crypto.createHash("sha256").update("fixture").digest("hex"));
  assert.throws(() => signRelease(tag, folder, privateKey, policy), { code: "EEXIST" });
});
