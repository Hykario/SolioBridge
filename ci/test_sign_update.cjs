"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { signRelease, signPackage } = require("./sign-update.cjs");
const { names } = require("../linux/app-update.cjs");
const { target, verify } = require("../linux/updates.cjs");

test("the signer refuses a missing or changed Matter worker before packaging", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "solio-worker-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const trust = { version: "v1.0.0", publicKey: publicKey.export({ type: "spki", format: "pem" }) };
  const output = path.join(root, "bad.sbu");
  const worker = path.join(root, "dev/work/linux/matter/matter.mjs");
  for (const dir of ["linux/matter", "installer", "dev/work/linux/matter"])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  const paths = require("../installer/firmware.json");
  assert.equal(paths["matter.mjs"], "opt/matter.mjs");
  fs.writeFileSync(path.join(root, "installer/firmware.json"), JSON.stringify({"matter.mjs":paths["matter.mjs"]}));
  for (const name of names) fs.writeFileSync(path.join(root, "linux", name), "// fixture");
  fs.writeFileSync(path.join(root, "linux/matter/SHA256SUMS"), "0".repeat(64) + "  matter.mjs\n");
  const sign = () => signPackage(trust.version, output, privateKey, trust, root);
  assert.throws(sign, /matter\.mjs/);
  fs.writeFileSync(worker, "changed");
  assert.throws(sign, /checksum mismatch/);
  assert.equal(fs.existsSync(output), false);
});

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
