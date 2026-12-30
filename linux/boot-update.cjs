// Installed p6 is the immutable boot and recovery supervisor. Nothing from
// writable storage runs in place. Only signed release archives reach tmpfs.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync: run } = require("node:child_process");
const { policy, compare } = require("./updates.cjs");
const { verify, inspect, section, fileDigest, checkFile, syncDirectory, digest } = require("./app-update.cjs");
const MiB = 1024 * 1024;
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const remove = file => fs.rmSync(file, { recursive: true, force: true });
function regular(file, directory = false) {
  const stat = fs.lstatSync(file);
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
    throw Error("Unexpected storage entry");
  return stat;
}
function inventory(root) {
  const entries = [];
  let size = 0;
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      const folder = stat.isDirectory();
      if (!folder) regular(file);
      size += stat.size + 4096;
      entries.push([path.relative(root, file), stat.mode, stat.uid, stat.gid,
        folder ? null : fileDigest(file, stat.size)]);
      if (folder) walk(file);
    }
  }
  walk(root);
  return { size, signature: digest(JSON.stringify(entries)) };
}
function versions(state, base) {
  const modules = state.zigbee || state.system;
  return { tag: state.system?.tag ?? base.tag, z2m: modules?.z2m ?? base.z2m,
    herdsman: modules?.herdsman ?? base.herdsman };
}
function archives(state) {
  const parts = [];
  if (state.system) parts.push(state.system.sections[4]);
  if (state.zigbee) parts.push(state.zigbee.sections[5]);
  return parts;
}
function slots(root, base, trust = policy, ops = {
  copy: (from, to) => run("cp", ["-a", from, to]), sync: () => run("sync"), flush: syncDirectory,
}) {
  const live = path.join(root, "bridgemax");
  const dir = path.join(root, "soliobridge-updates");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  const stat = regular(dir, true);
  if (process.platform !== "win32" && (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700))
    throw Error("Invalid update directory");
  const at = name => path.join(dir, name);
  const incoming = i => path.join(live, "app", ".update-" + i);
  const active = at("active"), trial = at("trial"), previous = at("previous"), clone = at("clone");
  const archive = pair => at(pair[1] + ".bin");
  const saved = () => fs.existsSync(active) ? read(active) : {};
  function validate(state) {
    if (state.system) inspect(state.system, "system", base, trust);
    if (state.zigbee) inspect(state.zigbee, "z2m", versions({system: state.system}, base), trust);
    for (const pair of archives(state)) checkFile(archive(pair), pair);
  }
  function clean(state) {
    const keep = new Set(archives(state).map(archive));
    for (const name of fs.readdirSync(dir))
      if (/^[0-9a-f]{64}\.bin$/.test(name) && !keep.has(at(name))) remove(at(name));
  }
  function recover() {
    // If power failed between the two renames, the original is still here.
    const failed = fs.existsSync(trial);
    if (failed && fs.existsSync(previous)) {
      if (fs.existsSync(live)) fs.renameSync(live, at("discard"));
      fs.renameSync(previous, live);
      ops.sync();
    }
    if (failed) {
      fs.unlinkSync(trial);
      ops.flush(dir);
    }
    for (const item of [previous, clone, at("discard"), at("new")]) remove(item);
    return failed;
  }
  function prepare() {
    let current = saved();
    // A newer personalized p6 can supersede an installed RAM release. Keep
    // the existing data and avoid applying an older runtime over the new base.
    if (current.system && compare(verify(current.system, trust).tag, base.tag) <= 0) {
      current = current.zigbee ? { zigbee: current.zigbee } : {};
    }
    if (current.zigbee && compare("v" + verify(current.zigbee, trust).z2m,
        "v" + (current.system || base).z2m) <= 0) delete current.zigbee;
    validate(current);
    clean(current);
    if (!fs.existsSync(incoming("pending"))) {
      for (const i of [4, 5, "new"]) remove(incoming(i));
      return { state: current };
    }
    try {
      if (regular(incoming("pending")).size > 4096) throw Error("Invalid request");
      const { pkg, scope, phase } = read(incoming("pending"));
      inspect(pkg, scope, versions(current, base), trust);
      if (!["Running", "Setup ready", "Listening", "Client attached"].includes(phase))
        throw Error("Invalid startup expectation");
      fs.unlinkSync(incoming("pending"));
      const i = section(scope);
      const pair = pkg.sections[i];
      checkFile(incoming(i), pair);
      if (fs.existsSync(archive(pair))) fs.unlinkSync(incoming(i));
      else fs.renameSync(incoming(i), archive(pair));
      const state = scope === "system" ? { system: pkg, phase } : { ...current, zigbee: pkg, phase };
      validate(state);
      const before = inventory(live);
      const space = fs.statfsSync(root);
      if (space.bavail * space.bsize < before.size + 8 * MiB) throw Error("Insufficient rollback space");
      ops.copy(live, clone);
      if (inventory(clone).signature !== before.signature) throw Error("Data copy mismatch");
      fs.writeFileSync(at("new"), JSON.stringify(state), { flag: "wx", flush: true, mode: 0o600 });
      ops.sync();
      fs.renameSync(at("new"), trial);
      ops.flush(dir);
      fs.renameSync(live, previous);
      ops.sync();
      fs.renameSync(clone, live);
      ops.sync();
      return { state, trial: true };
    } catch {
      recover();
      for (const i of [4, 5, "pending"]) remove(incoming(i));
      clean(current);
      return { state: current, failed: true };
    }
  }
  function commit() {
    const state = read(trial);
    validate(state);
    ops.sync();
    fs.renameSync(trial, active);
    ops.flush(dir);
    remove(previous);
    clean(state);
  }
  return { prepare, recover, commit, archive, candidate: () => read(trial) };
}

function healthy(status, state, base) {
  const expected = versions(state, base);
  const tcp = phase => ["Listening", "Client attached"].includes(phase);
  return status.persistent && status.release === expected.tag && status.version === expected.z2m &&
    (status.phase === state.phase || (tcp(status.phase) && tcp(state.phase))) &&
    (!status.config.local || status.broker === "Online");
}

module.exports = { slots, versions, healthy, inventory };

function mountRelease(state, store) {
  if (!state.system && !state.zigbee) return;
  const root = "/run/release";
  const checkModules = (dest, pkg) => {
    for (const [name, version] of [["zigbee2mqtt", pkg.z2m], ["zigbee-herdsman", pkg.herdsman]])
      if (read(dest + "/node_modules/" + name + "/package.json").version !== version)
        throw Error("Unexpected Zigbee dependency");
  };
  if (state.system) {
    const pair = state.system.sections[4];
    const device = "/dev/zram0";
    if (pair[0] % 4096 || !fs.statSync(device).isBlockDevice() ||
        fs.readFileSync("/sys/block/zram0/disksize", "utf8").trim() !== "0")
      throw Error("RAM disk unavailable");
    fs.writeFileSync("/sys/block/zram0/disksize", pair[0] + "\n");
    run("dd", ["if=" + store.archive(pair), "of=" + device, "bs=64k"]);
    const hash = run("sha256sum", [device], {encoding:"utf8"}).split(" ")[0];
    if (hash !== pair[1]) throw Error("RAM image readback failed");
    fs.mkdirSync(root);
    run("mount", ["-t", "squashfs", "-o", "ro,nodev,nosuid", device, root]);
    checkModules(root + "/opt", state.system);
    if (!fs.readFileSync(root + "/opt/updates.cjs", "utf8").includes('version: "' + state.system.tag + '",') ||
        fs.readFileSync(root + "/opt/update-key.pub", "ascii") !== policy.publicKey)
      throw Error("Inconsistent system policy");
    // The original root stays accessible read-only, without any nested mounts.
    run("mount", ["-o", "bind", "/", "/mnt"]);
  }
  if (state.zigbee) {
    const dest = "/run/zigbee";
    fs.mkdirSync(dest);
    run("mount", ["-t", "tmpfs", "-o", "size=80m,nodev,nosuid,mode=755", "tmpfs", dest]);
    run("tar", ["-xzf", store.archive(state.zigbee.sections[5]), "-C", dest]);
    checkModules(dest, state.zigbee);
    run("mount", ["-o", "remount,ro,nodev,nosuid", "tmpfs", dest]);
  }
  if (state.system) {
    for (const name of ["usr", "opt", "etc", "lib", "sbin", "bin"])
      run("mount", ["-o", "bind", root + "/" + name, "/" + name]);
  }
}

async function watch(store, base) {
  const state = store.candidate();
  let passes = 0;
  for (let n = 0; n < 60; n++) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    try {
      const response = await fetch("http://127.0.0.1:8081/status", { signal: AbortSignal.timeout(1500) });
      const status = await response.json();
      const heartbeat = fs.lstatSync("/run/bridge-control/https-ready");
      if (!healthy(status, state, base) || !heartbeat.isFile() || Math.abs(Date.now() - heartbeat.mtimeMs) > 5000)
        throw Error("Waiting for services");
      if (++passes < 4) continue;
    } catch { passes = 0; continue; }
    store.commit();
    fs.unlinkSync("/run/update-trial");
    return;
  }
  throw Error("Trial boot timed out");
}

if (require.main === module) {
  if (process.getuid() !== 0 || !fs.readFileSync("/proc/self/mountinfo", "utf8")
    .includes(" 259:0 / /run/private/p8 rw,")) throw Error("Expected installed data volume");
  const base = { tag: policy.version, z2m: require("./node_modules/zigbee2mqtt/package.json").version,
    herdsman: require("./node_modules/zigbee-herdsman/package.json").version };
  const store = slots("/run/private/p8", base);
  const mark = file => fs.writeFileSync("/run/update-" + file, "1");
  switch (process.argv[2]) {
    case "recover":
      if (store.recover()) mark("failed");
      break;
    case "prepare": {
      const result = store.prepare();
      if (result.failed) mark("failed");
      if (result.trial) mark("trial");
      mountRelease(result.state, store);
      break;
    }
    case "watch":
      watch(store, base).catch(() => { process.exitCode = 1; });
      break;
    default: throw Error("Unknown boot step");
  }
}
