// Offline release workstation only. Sign a reviewed, key-free source archive.
"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const { policy, target, verify } = require("../linux/updates.cjs");

function sign(tag, bytes, key, publicKey = crypto.createPublicKey(key).export({ type: "spki", format: "pem" })) {
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const payload = { ...target, tag, size: bytes.length, sha256 };
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(payload)), key).toString("base64");
  // The verifier requires an older installed version even on the signing host.
  return verify({ ...payload, signature }, { version: "v0.0.0", publicKey });
}

function signRelease(tag, folder, key, trust = policy) {
  if (!trust?.publicKey || tag !== trust.version) throw Error("Wrong release tag or missing pin");
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519" ||
      !crypto.createPublicKey(key).equals(crypto.createPublicKey(trust.publicKey)))
    throw Error("The release key does not match the pinned Ed25519 public key");
  const file = path.join(folder, target.archive);
  const info = fs.lstatSync(file);
  if (!info.isFile() || !info.size || info.size > 128 * 1024 * 1024) throw Error("Invalid archive");
  const signed = sign(tag, fs.readFileSync(file), key, trust.publicKey);
  fs.writeFileSync(path.join(folder, target.archive.replace(".tar.gz", ".json")),
    JSON.stringify(signed) + "\n", { flag: "wx" });
}

if (require.main === module) {
  const [, , tag, folder, key] = process.argv;
  if (!tag || !folder || !key || process.argv.length !== 5) {
    console.error("Usage: node ci/sign-update.cjs vMAJOR.MINOR.PATCH FOLDER PRIVATE_KEY.pem|-");
    process.exitCode = 2;
  } else {
    try {
      const pem = fs.readFileSync(key === "-" ? 0 : key);
      let privateKey;
      try { privateKey = crypto.createPrivateKey(pem); } finally { pem.fill(0); }
      signRelease(tag, folder, privateKey);
    } catch {
      console.error("Signing failed. Check the pinned version and Ed25519 key, archive and output path.");
      process.exitCode = 1;
    }
  }
}
module.exports = sign;
module.exports.signRelease = signRelease;
