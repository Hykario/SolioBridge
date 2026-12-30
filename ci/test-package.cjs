// Cross-language fixture. The disposable private key never leaves this process.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { policy } = require("../linux/updates.cjs");
const { packageBytes } = require("./sign-update.cjs");
const root = path.resolve(process.env.SOLIO_TEST_PACKAGE);
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pin = publicKey.export({ type: "spki", format: "pem" });
fs.mkdirSync(root, { recursive: false });
const source = path.resolve(__dirname, "..");
const names = Object.keys(require("../installer/firmware.json"));
const files = ["installer/firmware.json", "docs/assets/icon.png", "firmware/SHA256SUMS",
  "firmware/root.squashfs", "installer/assets/SHA256SUMS", "installer/assets/public.tar.gz",
  "linux/radio-pack.json", "linux/matter/SHA256SUMS", "dev/work/linux/matter/matter.mjs",
  ...names.filter(n => !["soliobridge.png", "matter.mjs"].includes(n)).map(n => "linux/" + n)];
for (const name of files) {
  const dest = path.join(root, name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(source, name), dest);
}
fs.writeFileSync(path.join(root, "linux/update-key.pub"), pin);
fs.writeFileSync(path.join(root, "update-key.pub"), pin);
fs.writeFileSync(path.join(root, "version"), policy.version);
fs.writeFileSync(path.join(root, "test.sbu"), packageBytes(policy.version, privateKey,
  { version: policy.version, publicKey: pin }, root));
