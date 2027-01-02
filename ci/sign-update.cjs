// Offline release workstation only. Sign reviewed, key-free application or system updates.
"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const { Script } = require("node:vm");
const { wrap } = require("node:module");
const { policy, target, verify, firmwareTag, stable } = require("../linux/updates.cjs");
const app = require("../linux/app-update.cjs");
const dashboard = require("../linux/dashboard.json");

// Only the signer needs to divide the installer manifest into package sections.
const applicationFiles = Object.freeze([
  "index.html", ...dashboard.shared, ...dashboard.network, ...dashboard.managed,
  "manager.cjs", "bridge-zigbee.cjs", "diagnostics.cjs", "gateway-settings.cjs",
  "gateway-http.cjs", "gateway-broker.cjs", "cpu-metrics.cjs", "sensors.cjs",
  "bridge-api.cjs", "api-tokens.cjs", "bridge-state.cjs", "bridge-mqtt.cjs", "bridge-discovery.cjs",
]);

function checkKey(key, trust) {
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519" ||
      !crypto.createPublicKey(key).equals(crypto.createPublicKey(trust.publicKey)))
    throw Error("The release key does not match the pinned Ed25519 public key");
}

const read = file => {
  if (!fs.lstatSync(file).isFile()) throw Error("Invalid package input");
  return fs.readFileSync(file);
};
function checked(file, manifest = path.join(path.dirname(file), "SHA256SUMS")) {
  const bytes = read(file);
  const sum = read(manifest).toString().trimEnd();
  if (sum !== app.digest(bytes) + "  " + path.basename(file)) throw Error("Package input checksum mismatch");
  return bytes;
}

function packageBytes(tag, key, trust = policy, root = path.resolve(__dirname, "..")) {
  checkKey(key, trust);
  if (!firmwareTag(tag) || tag !== trust.version) throw Error("Wrong firmware version");
  const source = name => {
    if (name === "matter.mjs") return checked(path.join(root, "dev/work/linux/matter/matter.mjs"),
      path.join(root, "linux/matter/SHA256SUMS"));
    if (name === "soliobridge.png") return read(path.join(root, "docs/assets/icon.png"));
    return read(path.join(root, "linux", name));
  };
  const files = Object.fromEntries(applicationFiles.map(name => {
    const text = source(name).toString("utf8");
    if (name.endsWith(".cjs")) new Script(wrap(text), { filename: name });
    if (name.endsWith(".js")) new Script(text, { filename: name });
    return [name, text];
  }));
  const paths = JSON.parse(read(path.join(root, "installer/firmware.json")));
  const systemNames = [...Object.keys(paths).filter(name => !Object.hasOwn(files, name)), "radio-pack.json"];
  const system = Object.fromEntries(systemNames.map(name => [name, source(name).toString("base64")]));
  const embedded = Buffer.from(system["updates.cjs"], "base64").toString("utf8");
  if (!embedded.split("\n").some(line => line.trim() === 'version: "' + tag + '",') ||
      Buffer.from(system["update-key.pub"], "base64").toString("ascii") !== trust.publicKey)
    throw Error("Firmware policy does not match the signing inputs");
  const sections = [
    Buffer.from(JSON.stringify(files)), checked(path.join(root, "firmware/root.squashfs")),
    checked(path.join(root, "installer/assets/public.tar.gz")), Buffer.from(JSON.stringify(system)),
  ];
  // Both installers and the RAM boot archives use the same reviewed source bytes.
  const inputs = { ...system };
  delete inputs["radio-pack.json"];
  for (const [name, text] of Object.entries(files)) inputs[name] = Buffer.from(text).toString("base64");
  const windows = process.platform === "win32";
  const script = read(path.join(__dirname, "runtime.py")).toString();
  const result = require("node:child_process").spawnSync(windows ? "wsl.exe" : "python3",
    [...(windows ? ["--exec", "python3"] : []), "-B", "-c", script],
    { input: JSON.stringify(inputs), cwd: root, maxBuffer: 128 << 20, windowsHide: true });
  if (result.status !== 0) throw Error("Runtime packaging failed: " + (result.stderr || result.error));
  const newline = result.stdout.indexOf(10);
  const [z2m, herdsman, length] = JSON.parse(result.stdout.subarray(0, newline));
  sections.push(result.stdout.subarray(newline + 1, newline + 1 + length),
    result.stdout.subarray(newline + 1 + length));
  const header = { ...app.platform, tag, z2m, herdsman, sections: sections.map(bytes => [bytes.length, app.digest(bytes)]) };
  const manifest = JSON.stringify(header);
  const signature = crypto.sign(null, Buffer.from(manifest), key).toString("base64");
  app.verify({ ...header, signature }, trust);
  return Buffer.concat([Buffer.from(manifest + "\n" + signature + "\n"), ...sections]);
}

function signPackage(tag, output, key, trust = policy, root) {
  const bytes = packageBytes(tag, key, trust, root);
  fs.writeFileSync(output, bytes, { flag: "wx", flush: true });
  if (!read(output).equals(bytes)) throw Error("Package readback failed");
}

function signDevelopment(tag, output, key, trust = policy, root) {
  if (!firmwareTag(tag) || stable(tag)) throw Error("Local firmware requires a numbered beta or RC");
  signPackage(tag, output, key, trust, root);
}

function sign(tag, bytes, key, publicKey = crypto.createPublicKey(key).export({ type: "spki", format: "pem" })) {
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const payload = { ...target, tag, size: bytes.length, sha256 };
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(payload)), key).toString("base64");
  // The verifier requires an older installed version even on the signing host.
  return verify({ ...payload, signature }, { version: "v0.0.0", publicKey });
}

function signRelease(tag, folder, key, trust = policy) {
  if (!trust?.publicKey || !stable(tag) || tag !== trust.version) throw Error("Wrong release tag or missing pin");
  checkKey(key, trust);
  const file = path.join(folder, target.archive);
  const info = fs.lstatSync(file);
  if (!info.isFile() || !info.size || info.size > 128 * 1024 * 1024) throw Error("Invalid archive");
  const signed = sign(tag, fs.readFileSync(file), key, trust.publicKey);
  fs.writeFileSync(path.join(folder, target.archive.replace(".tar.gz", ".json")),
    JSON.stringify(signed) + "\n", { flag: "wx" });
}

if (require.main === module) {
  const local = process.argv[2] === "package";
  const [tag, folder, key, ...extra] = process.argv.slice(local ? 3 : 2);
  if (!tag || !folder || !key || extra.length) {
    console.error("Usage: node ci/sign-update.cjs vMAJOR.MINOR.PATCH FOLDER PRIVATE_KEY.pem|-");
    console.error("       node ci/sign-update.cjs package vMAJOR.MINOR.PATCH-rc.N NEW.sbu PRIVATE_KEY.pem|-");
    process.exitCode = 2;
  } else {
    try {
      const pem = fs.readFileSync(key === "-" ? 0 : key);
      let privateKey;
      try { privateKey = crypto.createPrivateKey(pem); } finally { pem.fill(0); }
      if (local) signDevelopment(tag, folder, privateKey);
      else {
        signRelease(tag, folder, privateKey);
        signPackage(tag, path.join(folder, "SolioBridge-" + tag + ".sbu"), privateKey);
      }
    } catch {
      console.error("Signing failed. Check the pinned version and Ed25519 key, archive and output path.");
      process.exitCode = 1;
    }
  }
}
module.exports = sign;
module.exports.applicationFiles = applicationFiles;
module.exports.signRelease = signRelease;
module.exports.signPackage = signPackage;
module.exports.signDevelopment = signDevelopment;
module.exports.packageBytes = packageBytes;
