// The verifier runs from read-only p6 or a system authenticated by p6.
// Never execute an update from writable storage.
"use strict";
const { setTimeout: delay } = require("node:timers/promises");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync: run } = require("node:child_process");
const { policy, firmwareTag, compare } = require("./updates.cjs");
const { inspect, verify, section, fileDigest, checkFile, syncDirectory, digest, inbox } = require("./app-update.cjs");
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
function slots(root, base, trust = policy, ops = {
  copy: (from, to) => run("cp", ["-a", from, to]), sync: () => run("sync"), flush: syncDirectory,
}, scope = "system", inRam) {
  const live = path.join(root, "bridgemax");
  const incoming = inbox(path.join(live, "app"), scope, inRam);
  const dir = path.join(root, "soliobridge-updates");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  const stat = regular(dir, true);
  if (process.platform !== "win32" && (stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700))
    throw Error("Invalid update directory");
  const at = name => path.join(dir, name);
  // Each supervisor owns its archives. The first boot step must be able to
  // restore an interrupted data switch before binding the app directory.
  if (!firmwareTag(base.tag)) throw Error("Invalid loader version");
  const service = scope === "z2m";
  const component = service ? "zigbee" : "system";
  const index = section(scope);
  const owner = service ? "zigbee" : base.tag;
  const active = at("active-" + owner), trial = at("trial"), previous = at("previous"), clone = at("clone");
  const prefix = owner + "-";
  const archive = pair => at(prefix + pair[1] + ".bin");
  const damaged = at("damaged-" + owner);
  function quarantine() {
    fs.renameSync(active, damaged);
    ops.flush(dir);
  }
  function validate(state) {
    if (!state[component] || (service ? state.system || state.firmware !== base.tag : state.zigbee))
      throw Error("Wrong update component");
    const pkg = state[component];
    inspect(pkg, scope, base, trust);
    const pair = pkg.sections[index];
    checkFile(archive(pair), pair);
  }
  function clean(state) {
    const keep = state[component] && archive(state[component].sections[index]);
    for (const name of fs.readdirSync(dir))
      if (name.startsWith(prefix) && /^[0-9a-f]{64}\.bin$/.test(name.slice(prefix.length)) &&
          keep !== at(name)) remove(at(name));
  }
  function readActive() {
    if (regular(active).size > 4096) throw Error("Invalid active record");
    return read(active);
  }
  // Keep the previous service through a full-system trial. Its old loader
  // may only know the built-in versions, so check both pins here as well.
  function checkReplacement() {
    if (!fs.existsSync(active)) return;
    checkBundledVersions(readActive());
  }
  function checkBundledVersions({ zigbee, firmware, system }) {
    if (!firmwareTag(firmware) || system) throw Error("Invalid service record");
    verify(zigbee, trust);
    for (const name of ["z2m", "herdsman"])
      if (compare("v" + base[name], "v" + zigbee[name]) < 0) throw Error("Zigbee downgrade");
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
    let current = {};
    if (fs.existsSync(active)) {
      try {
        current = readActive();
        if (service && current.firmware !== base.tag) checkBundledVersions(current);
        else validate(current);
      } catch {
        // A broken archive must not block access to the dashboard. Discard
        // the queued upgrade too, since its source version no longer exists.
        quarantine();
        for (const i of [index, "new", "pending"]) remove(incoming(i));
        clean({});
        return { state: {}, failed: true };
      }
      if (service && current.firmware !== base.tag) {
        // The replacement system has committed. Retire the old overlay.
        fs.unlinkSync(active);
        ops.flush(dir);
        current = {};
      }
    }
    clean(current);
    if (!fs.existsSync(incoming("pending"))) {
      for (const i of [index, "new"]) remove(incoming(i));
      return fs.existsSync(damaged) ? { state: current, failed: true } : { state: current };
    }
    try {
      if (regular(incoming("pending")).size > 4096) throw Error("Invalid request");
      const { pkg, scope: requested, phase } = read(incoming("pending"));
      if (requested !== scope) throw Error("Wrong update inbox");
      inspect(pkg, scope, versions(current, base), trust);
      if (phase !== "Running")
        throw Error("Invalid startup expectation");
      fs.unlinkSync(incoming("pending"));
      const pair = pkg.sections[index];
      checkFile(incoming(index), pair);
      if (fs.existsSync(archive(pair))) fs.unlinkSync(incoming(index));
      else fs.renameSync(incoming(index), archive(pair));
      const state = service ? { zigbee: pkg, firmware: base.tag, phase } : { system: pkg, phase };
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
      for (const i of [index, "pending"]) remove(incoming(i));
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
    remove(damaged);
    remove(previous);
    clean(state);
  }
  return { prepare, recover, commit, quarantine, archive, checkReplacement, candidate: () => read(trial) };
}

function healthy(status, state, base) {
  const expected = versions(state, base);
  return status.persistent && status.release === expected.tag && status.version === expected.z2m &&
    status.herdsman === expected.herdsman &&
    state.phase === "Running" && status.phase === "Running" &&
    (!status.config.local || status.broker === "Online");
}

function checkModules(dest, pkg) {
  const modules = path.join(dest, "node_modules");
  const service = path.join(modules, "zigbee2mqtt");
  const meta = read(path.join(service, "package.json"));
  const driver = path.join(modules, "zigbee-herdsman/package.json");
  const child = require("node:module").createRequire(path.resolve(service, "index.js"));
  if (meta.version !== pkg.z2m || meta.dependencies?.["zigbee-herdsman"] !== pkg.herdsman ||
      child.resolve("zigbee-herdsman/package.json") !== path.resolve(driver) || read(driver).version !== pkg.herdsman)
    throw Error("Unexpected Zigbee dependency");
  regular(path.join(dest, "bridge-zigbee.cjs"));
}

module.exports = { slots, versions, healthy, inventory, checkModules };

function mountRelease(state, store, inRam = false) {
  if (!state.system && !state.zigbee) return;
  const root = inRam ? "/run/system" : "/run/release";
  if (state.system) {
    const pair = state.system.sections[4];
    // zram0 holds the signed supervisor on a numeric-only p6. Never reset
    // or write to a device already in use.
    const id = inRam ? fs.readFileSync("/sys/class/zram-control/hot_add", "ascii").trim() : "0";
    if (inRam && !/^[1-9][0-9]*$/.test(id)) throw Error("No free RAM disk");
    const device = "/dev/zram" + id;
    const size = "/sys/block/zram" + id + "/disksize";
    if (pair[0] % 4096 || !fs.statSync(device).isBlockDevice() ||
        fs.readFileSync(size, "utf8").trim() !== "0")
      throw Error("RAM disk unavailable");
    fs.writeFileSync(size, pair[0] + "\n");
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
    if (!inRam) run("mount", ["-o", "bind", "/", "/mnt"]);
  }
  if (state.zigbee) {
    const dest = "/run/zigbee";
    fs.mkdirSync(dest);
    run("mount", ["-t", "tmpfs", "-o", "size=80m,nodev,nosuid,mode=755", "tmpfs", dest]);
    run("tar", ["-xzf", store.archive(state.zigbee.sections[5]), "-C", dest]);
    run("mount", ["-o", "remount,ro,nodev,nosuid", "tmpfs", dest]);
    checkModules(dest, state.zigbee);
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
    await delay(3000);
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
  const mark = file => fs.writeFileSync("/run/update-" + file, "1");
  const step = process.argv[2];
  const inRam = step === "handoff";
  if (inRam) {
    // A capable p6 has already processed the inbox. Otherwise the first
    // signed system takes over on subsequent boots. Let p6 finish its own
    // trial first, even if an upload follows immediately after commit.
    if (typeof require("/mnt/opt/updates.cjs").firmwareTag === "function") return;
    mark("supervisor");
    if (fs.existsSync("/run/update-trial")) return;
  }
  const service = step === "service" || step === "watch-service";
  const store = slots("/run/private/p8", base, policy, undefined, service ? "z2m" : "system");
  switch (step) {
    case "recover":
      if (store.recover()) mark("failed");
      break;
    case "service":
    case "handoff":
    case "prepare": {
      if (service && fs.existsSync("/run/update-trial")) {
        store.checkReplacement();
        break;
      }
      // p6 binds the original directory before entering a signed system.
      // Drop that reference before swapping data, while no services run.
      const rebind = inRam || (service && fs.existsSync(inbox("/data/app", "z2m")("pending")));
      if (rebind) run("umount", ["/data/app"]);
      const result = store.prepare();
      if (result.failed) mark("failed");
      if (result.trial) {
        mark("trial");
        if (inRam) mark("watch");
        if (service) mark("service-watch");
      }
      if (rebind) {
        run("mount", ["-o", "bind", "/run/private/p8/bridgemax/app", "/data/app"]);
        if (!fs.readFileSync("/proc/self/mountinfo", "utf8").includes(" 259:0 /bridgemax/app /data/app rw,"))
          throw Error("Missing application data");
      }
      try {
        mountRelease(result.state, store, inRam);
      } catch (error) {
        // A partial bind or readback failure needs a clean boot. Trials
        // roll back through the journal. Retire a failed committed slot.
        if (!result.trial) {
          store.quarantine();
          mark("reboot");
        }
        throw error;
      }
      break;
    }
    case "watch-service":
    case "watch":
      watch(store, base).catch(() => { process.exitCode = 1; });
      break;
    default: throw Error("Unknown boot step");
  }
}
