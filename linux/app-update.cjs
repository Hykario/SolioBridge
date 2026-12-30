// Only the unprivileged gateway uses this loader. Keep it, the signing
// policy, the HTTPS proxy and hardware services on the read-only root.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { policy, target, stable, compare } = require("./updates.cjs");

const MAX_PACKAGE = 1024 * 1024;
const MAX_BODY = MAX_PACKAGE + 128; // Allow for the JSON action wrapper.
const names = Object.freeze([
  "index.html", "language.js", "network-ui.js", "sensors.js", "ssh.js", "updates.js",
  "manager.cjs", "bridge-zigbee.cjs", "diagnostics.cjs", "gateway-settings.cjs", "sensors.cjs",
]);
const { board, sdk, kernel } = target;
const platform = Object.freeze({ format: "soliobridge-sbu-1", board, sdk, kernel, appApi: 1 });
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

function verify(pkg, current, trust = policy) {
  const { tag, sections, files, signature } = pkg;
  const header = { ...platform, tag, sections };
  const limits = [MAX_PACKAGE, 64 << 20, 16 << 20, 32 << 20];
  if (!stable(tag) || !stable(current) || compare(tag, current) <= 0 ||
      !Array.isArray(sections) || sections.length !== limits.length ||
      !sections.every((pair, i) => Array.isArray(pair) && pair.length === 2 &&
        Number.isSafeInteger(pair[0]) && pair[0] > 0 && pair[0] <= limits[i] &&
        typeof pair[1] === "string" && /^[0-9a-f]{64}$/.test(pair[1])) ||
      !files || Object.keys(files).length !== names.length ||
      !names.every(name => Object.hasOwn(files, name) && typeof files[name] === "string" && files[name].length) ||
      typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      Buffer.byteLength(JSON.stringify(pkg)) > MAX_PACKAGE ||
      JSON.stringify(pkg) !== JSON.stringify({ ...header, signature, files }) ||
      !crypto.verify(null, Buffer.from(JSON.stringify(header)), trust.publicKey, Buffer.from(signature, "base64")))
    throw Error("Incompatible or invalid application package");
  const bytes = Buffer.from(JSON.stringify(files));
  if (bytes.length !== sections[0][0] || digest(bytes) !== sections[0][1]) throw Error("Application mismatch");
  return pkg;
}

function syncDirectory(dir) {
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function store(dir, trust = policy, sync = syncDirectory) {
  const active = path.join(dir, "app.sbu");
  const pending = active + ".pending", trial = active + ".trial";
  function read(file, current) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_PACKAGE) throw Error("Invalid package file");
      return verify(JSON.parse(fs.readFileSync(fd)), current, trust);
    } finally { fs.closeSync(fd); }
  }
  function stage(pkg, current) {
    const bytes = JSON.stringify(pkg);
    const space = fs.statfsSync(dir);
    if (space.bavail * space.bsize < Buffer.byteLength(bytes) + 4 * MAX_PACKAGE)
      throw Error("Insufficient application storage");
    const tmp = pending + ".new";
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600, flush: true });
    try {
      if (JSON.stringify(read(tmp, current)) !== bytes) throw Error("Package readback failed");
      fs.renameSync(tmp, pending);
      sync(dir);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      fs.rmSync(pending, { force: true });
      throw error;
    }
  }
  function boot() {
    let pkg, failed = fs.existsSync(trial);
    if (failed) fs.rmSync(trial, { force: true });
    if (fs.existsSync(active)) {
      try { pkg = read(active, trust.version); }
      catch { failed = true; }
    }
    if (fs.existsSync(pending)) {
      // Try a candidate only once. If startup exits before ready(), the
      // supervisor's next launch will use the previously verified package.
      fs.renameSync(pending, trial);
      sync(dir);
      try {
        const candidate = read(trial, pkg?.tag ?? trust.version);
        return {
          pkg: candidate,
          ready() {
            if (JSON.stringify(read(trial, pkg?.tag ?? trust.version)) !== JSON.stringify(candidate))
              throw Error("Trial package changed");
            fs.renameSync(trial, active);
            sync(dir);
          },
        };
      } catch {
        failed = true;
        fs.rmSync(trial, { force: true });
      }
    }
    return { pkg, failed };
  }
  function handle(data, current, send, reboot) {
    let pkg;
    try { pkg = verify(data.package, current, trust); }
    catch { return send(400, "Invalid application package."); }
    if (data.action === "inspect-package") return send(200, { current, tag: pkg.tag });
    if (data.action !== "install-package") return send(400, "Invalid update request.");
    try { stage(pkg, current); }
    catch { return send(507, "Could not save the application package."); }
    return reboot();
  }
  return { boot, handle };
}

// Serve the verified bytes from memory, never resolve dependencies from p8.
// The same /opt paths keep Node's module resolution on the immutable root.
function load(files) {
  const sources = new Map(names.filter(name => name.endsWith(".cjs"))
    .map(name => [pathToFileURL(path.join(__dirname, name)).href, files[name]]));
  return require("node:module").registerHooks({
    load(url, context, next) {
      if (!sources.has(url)) return next(url, context);
      return { format: "commonjs", source: sources.get(url), shortCircuit: true };
    },
  });
}

const updates = store("/data/app");
let running = {};
function status() {
  return { appRelease: running.pkg?.tag ?? policy.version, appUpdateFailed: !!running.failed };
}
module.exports = { names, platform, digest, MAX_PACKAGE, MAX_BODY, verify, store, load, status,
  handle: (data, send, reboot) => updates.handle(data, status().appRelease, send, reboot),
  asset: name => running.pkg?.files[name] ?? fs.readFileSync(path.join(__dirname, name)),
  ready() {
    if (!running.ready) return;
    try { running.ready(); }
    catch { running.failed = true; }
    delete running.ready;
  },
};

if (require.main === module) {
  if (process.getuid() === 0 || !fs.existsSync("/run/bridge-persistent")) throw Error("Expected installed gateway");
  try {
    running = updates.boot();
    if (running.pkg) load(running.pkg.files);
  } catch { running = { failed: true }; }
  require("./manager.cjs");
}
