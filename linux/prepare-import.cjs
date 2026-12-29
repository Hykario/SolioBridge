"use strict";
// Local, offline conversion for a fresh installation on the same bridge.
// Neither the old HTTPS key nor any plaintext is copied to the new archive.
const fs = require("node:fs");
const path = require("node:path");
const {createPrivateKey, X509Certificate} = require("node:crypto");
const {protectedBackup, format, MAX_BODY} = require("./snapshot.cjs");

function read(file, limit = 8192) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw Error("Invalid input");
  return fs.readFileSync(file, "utf8");
}

function release(folder) {
  const access = name => read(path.join(folder, "access", name));
  const identity = read(path.join(folder, "release", "PERSISTENT")).trim();
  const macs = ["eth0","wlan0"].map(name => access(name).trim().toLowerCase());
  if (!/^[a-f0-9]{64}$/.test(identity) || macs[0] === macs[1] ||
      !macs.every(mac => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)))
    throw Error("Missing device identity");
  const pem = access("key.pem");
  if (!new X509Certificate(access("cert.pem")).checkPrivateKey(createPrivateKey(pem)))
    throw Error("Certificate mismatch");
  return {id:[identity,...macs].join("/"), box:protectedBackup(pem)};
}

function prepare(source, target) {
  const old = release(path.dirname(path.dirname(path.resolve(source))));
  const next = release(path.resolve(target));
  return reseal(old, next, JSON.parse(read(source, 2 * MAX_BODY)));
}

function reseal(old, next, envelope) {
  if (old.id !== next.id) throw Error("Bridge identity mismatch");
  const bytes = old.box.open(envelope);
  try {
    const data = JSON.parse(bytes);
    if (data.format !== format || !data.settings || !Object.hasOwn(data,"zigbee"))
      throw Error("Invalid backup");
    const result = next.box.seal(bytes);
    if (!next.box.open(result).equals(bytes)) throw Error("Verification failed");
    return result;
  } finally { bytes.fill(0); }
}

if (require.main === module) {
  const [source, target, output] = process.argv.slice(2);
  if (process.argv.length !== 5 || !output.endsWith(".json")) {
    console.error("Usage: node linux/prepare-import.cjs OLD_JSON NEW_RELEASE OUTPUT.json");
    process.exitCode = 2;
  } else {
    try {
      const body = JSON.stringify(prepare(source, target));
      fs.writeFileSync(output, body, {flag:"wx",mode:0o600,flush:true});
      if (read(output, 2 * MAX_BODY) !== body) throw Error("Readback failed");
      console.log("Prepared and verified the encrypted import file.");
    } catch {
      console.error("Check the original JSON location, both releases, bridge identity and unused output path.");
      process.exitCode = 1;
    }
  }
}
module.exports = { prepare, reseal };
