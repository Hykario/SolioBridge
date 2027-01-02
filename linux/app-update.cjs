// The unprivileged manager accepts only a reviewed, signed selection. PID 1
// independently checks the exact stored bytes before unpacking anything.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { policy, target, stable, firmwareTag, compare } = require("./updates.cjs");

const MAX_BODY = 1024 * 1024;
const { board, sdk, kernel } = target;
const platform = Object.freeze({ format: "soliobridge-sbu-2", board, sdk, kernel, appApi: 2 });
const limits = [1, 64, 16, 32, 80, 48];
const digest = data => crypto.createHash("sha256").update(data).digest("hex");
function verify(pkg, trust = policy) {
  const { tag, z2m, herdsman, sections, signature } = pkg;
  const header = { ...platform, tag, z2m, herdsman, sections };
  if (!firmwareTag(tag) ||
      ![z2m, herdsman].every(v => typeof v === "string" && stable("v" + v)) ||
      !Array.isArray(sections) || sections.length !== limits.length ||
      !sections.every((pair, i) => Array.isArray(pair) && pair.length === 2 &&
        Number.isSafeInteger(pair[0]) && pair[0] > 0 && pair[0] <= limits[i] * MAX_BODY &&
        typeof pair[1] === "string" && /^[0-9a-f]{64}$/.test(pair[1])) ||
      typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      JSON.stringify(pkg) !== JSON.stringify({ ...header, signature }) ||
      !crypto.verify(null, Buffer.from(JSON.stringify(header)), trust.publicKey, Buffer.from(signature, "base64")))
    throw Error("Invalid signed package");
  return pkg;
}

function inspect(pkg, scope, current, trust = policy) {
  verify(pkg, trust);
  const delta = compare("v" + pkg.z2m, "v" + current.z2m);
  if (compare("v" + pkg.herdsman, "v" + current.herdsman) < 0) throw Error("Coordinator library downgrade");
  const firmware = compare(pkg.tag, current.tag);
  if (scope === "system" && firmware > 0 && delta >= 0)
    return { current: current.tag, tag: pkg.tag, z2m: pkg.z2m };
  if (scope === "z2m" && delta > 0 && firmware >= 0)
    return { current: current.z2m, tag: pkg.z2m, z2m: pkg.z2m,
      currentHerdsman: current.herdsman, herdsman: pkg.herdsman };
  throw Error("Incompatible package");
}
function syncDirectory(dir) {
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function fileDigest(file, size) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) throw Error("Invalid stored update");
    const buffer = Buffer.alloc(256 * 1024);
    const sum = crypto.createHash("sha256");
    for (let n; (n = fs.readSync(fd, buffer));) sum.update(buffer.subarray(0, n));
    return sum.digest("hex");
  } finally { fs.closeSync(fd); }
}
function checkFile(file, [size, hash]) {
  if (fileDigest(file, size) !== hash) throw Error("Package readback failed");
}
const section = scope => scope === "system" ? 4 : 5;
// Earlier boot stages clean their own inboxes. Only the authenticated
// running system processes the independent service archive.
function inbox(dir, scope, inRam = fs.existsSync("/run/update-supervisor")) {
  const prefix = scope === "z2m" ? ".zigbee-" : inRam ? ".runtime-" : ".update-";
  return index => path.join(dir, prefix + index);
}
function transfer(dir, current, trust = policy, sync = syncDirectory, inRam) {
  const files = { system: inbox(dir, "system", inRam), z2m: inbox(dir, "z2m") };
  let upload;
  function close() {
    if (upload?.fd !== undefined) fs.closeSync(upload.fd);
    upload = undefined;
  }
  function discard() {
    close();
    if (Object.values(files).some(file => fs.existsSync(file("pending")))) return false;
    for (const [scope, file] of Object.entries(files))
      for (const n of [section(scope), "new"]) fs.rmSync(file(n), { force: true });
    return true;
  }
  function begin(pkg, scope) {
    inspect(pkg, scope, current, trust);
    if (!discard()) throw Error("Reboot pending");
    const index = section(scope);
    const expected = pkg.sections[index];
    const space = fs.statfsSync(dir);
    if (space.bavail * space.bsize < expected[0] + 8 * MAX_BODY) throw Error("Storage full");
    upload = { pkg, scope, index, expected, id: crypto.randomUUID(), offset: 0, touched: performance.now() };
    return { id: upload.id };
  }
  function chunk(id, offset, bytes) {
    const u = upload;
    if (!u || u.id !== id || u.offset !== offset || !bytes.length || offset + bytes.length > u.expected[0])
      throw Error("Invalid transfer");
    const file = files[u.scope];
    try {
      u.fd ??= fs.openSync(file(u.index), "wx", 0o600);
      if (fs.writeSync(u.fd, bytes) !== bytes.length) throw Error("Incomplete write");
      u.offset += bytes.length;
      u.touched = performance.now();
      if (u.offset === u.expected[0]) {
        fs.fsyncSync(u.fd);
        fs.closeSync(u.fd);
        delete u.fd;
        checkFile(file(u.index), u.expected);
      }
      return { offset: u.offset };
    } catch (error) { close(); throw error; }
  }
  async function finish(id, stop, onStaged) {
    if (!upload || id !== upload.id || upload.offset !== upload.expected[0]) throw Error("Incomplete transfer");
    const { pkg, scope } = upload;
    const file = files[scope];
    close();
    const phase = await stop();
    fs.writeFileSync(file("new"), JSON.stringify({ pkg, scope, phase }), { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(file("new"), file("pending"));
    try {
      sync(dir);
      onStaged?.();
    } catch (error) {
      fs.unlinkSync(file("pending"));
      sync(dir);
      throw error;
    }
  }
  // Give an interactive upload priority, without letting an abandoned browser
  // session prevent all future scheduled updates.
  const active = () => !!upload && performance.now() - upload.touched < 10 * 60 * 1000;
  return { begin, chunk, finish, close, active, discard };
}

module.exports = { platform, limits, digest, MAX_BODY, verify, inspect, section, fileDigest, inbox, transfer,
  checkFile, syncDirectory };
