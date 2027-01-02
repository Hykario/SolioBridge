"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { target } = require("../linux/updates.cjs");
const { slots } = require("../linux/boot-update.cjs");
const sign = require("../ci/sign-update.cjs");
const app = require("../linux/app-update.cjs");

// The signer, transfer, and boot tests use one in-memory key pair per test process.
const keys = crypto.generateKeyPairSync("ed25519");
const trust = { version: "v1.9.9", publicKey: keys.publicKey.export({ type: "spki", format: "pem" }) };
const bytes = Buffer.from("synthetic archive");
const valid = sign("v1.10.0", bytes, keys.privateKey);
const json = (x) => Buffer.from(JSON.stringify(x));
const parts = ["app", "root", "assets", "system", "runtime", "modules"].map(s => Buffer.from(s));
function signed(overrides = {}) {
  const header = { ...app.platform, tag: valid.tag, z2m: "2.15.0", herdsman: "11.4.3",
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

const base = { tag: trust.version, z2m: "2.14.4", herdsman: "11.3.0" };
function fixture(t, scope = "system") {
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
  const store = slots(root, base, trust, ops, scope);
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

module.exports = { base, binary, bytes, encode, fixture, json, parts, pkg, record, signed, trust, valid };
