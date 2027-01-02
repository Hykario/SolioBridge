"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync, execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const app = require("../linux/app-update.cjs");
const boot = require("../linux/boot-update.cjs");

function installed(t, version) {
  const git = { cwd: path.resolve(__dirname, ".."), env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } };
  const tag = "refs/tags/" + version;
  const ref = spawnSync("git", ["rev-parse", "--verify", "--quiet", tag], git);
  if (ref.error?.code === "ENOENT" || ref.status === 1 || ref.status === 128)
    return t.skip("Requires a Git checkout with the local " + version + " tag");
  assert.equal(ref.status, 0, ref.stderr?.toString());

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "solio-installed-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  // Use the actual installed verifier and slot handling with a disposable trust anchor.
  for (const name of ["updates.cjs", "app-update.cjs", "boot-update.cjs"])
    fs.writeFileSync(path.join(root, name), execFileSync("git", ["show", tag + ":linux/" + name], git));
  fs.writeFileSync(path.join(root, "update-key.pub"), publicKey.export({ type: "spki", format: "pem" }));
  const { policy } = require(path.join(root, "updates.cjs"));
  const installedApp = require(path.join(root, "app-update.cjs"));
  const installedBoot = require(path.join(root, "boot-update.cjs"));
  assert.equal(policy.version, version);
  const base = { tag: policy.version, z2m: "2.14.4", herdsman: "11.3.0" };
  const dir = path.join(root, "bridgemax", "app");
  const db = path.join(dir, "z2m", "database.db");
  fs.mkdirSync(path.dirname(db), { recursive: true });
  fs.writeFileSync(db, "paired");
  const ops = { sync() {}, flush() {}, copy: (a, b) => fs.cpSync(a, b, { recursive: true }) };
  const p6 = () => installedBoot.slots(root, base, policy, ops);

  function release(tag, z2m = base.z2m, herdsman = base.herdsman) {
    const parts = ["app", "root", "assets", "system", "runtime " + tag, "modules " + z2m].map(s => Buffer.from(s));
    const header = { ...app.platform, tag, z2m, herdsman,
      sections: parts.map(b => [b.length, app.digest(b)]) };
    const signature = crypto.sign(null, Buffer.from(JSON.stringify(header)), privateKey).toString("base64");
    return { pkg: { ...header, signature }, image: parts[4], modules: parts[5] };
  }
  async function stage(transfer, { pkg, image, modules }, scope = "system") {
    const { id } = transfer.begin(pkg, scope);
    transfer.chunk(id, 0, scope === "system" ? image : modules);
    await transfer.finish(id, () => "Running");
  }
  return { root, dir, db, ops, release, stage, installedApp, base, policy, p6 };
}

test("the v1.2.1 loader leaves the driver upgrade for the selected signed system", async t => {
  const loader = installed(t, "v1.2.1");
  if (!loader) return;
  const { root, dir, db, ops, release, stage, installedApp, base, policy, p6 } = loader;
  const system = release("v1.2.2-beta.1");
  const pair = release("v1.2.2", "2.15.0", "11.4.3");
  assert.throws(() => installedApp.inspect(pair.pkg, "z2m", base, policy), /Incompatible/);
  await stage(installedApp.transfer(dir, base, policy, ops.flush), system);
  const parent = p6().prepare();
  assert.ok(parent.trial);
  p6().commit();
  const current = boot.versions(parent.state, base);
  const service = () => boot.slots(root, current, policy, ops, "z2m");
  function restart(failed = false) {
    assert.equal(p6().recover(), failed);
    assert.deepEqual(p6().prepare(), { state: parent.state });
    return service().prepare();
  }
  for (const interrupted of [true, false]) {
    await stage(app.transfer(dir, current, policy, ops.flush), pair, "z2m");
    assert.ok(restart().trial);
    fs.writeFileSync(db, "migrated");
    if (interrupted) {
      assert.deepEqual(restart(true), { state: {} });
      assert.equal(fs.readFileSync(db, "utf8"), "paired");
    } else {
      service().commit();
      assert.deepEqual(boot.versions(restart().state, current),
        { tag: system.pkg.tag, z2m: pair.pkg.z2m, herdsman: pair.pkg.herdsman });
      assert.equal(fs.readFileSync(db, "utf8"), "migrated");
    }
  }
});

test("the v1.2.0 loader accepts a signed supervisor and recovers its interrupted upgrades", async t => {
  const loader = installed(t, "v1.2.0");
  if (!loader) return;
  const { root, dir, db, ops, release, stage, installedApp, base, policy, p6 } = loader;
  const stable = release("v1.2.1");
  const beta = release("v1.2.2-beta.1");
  assert.throws(() => installedApp.verify(beta.pkg), /Invalid signed package/);
  await stage(installedApp.transfer(dir, base, policy, ops.flush), stable);
  const parent = p6().prepare();
  assert.equal(parent.trial, true);
  assert.deepEqual(parent.state.system, stable.pkg);
  p6().commit();
  const updates = path.join(root, "soliobridge-updates");
  const active = path.join(updates, "active");
  const original = fs.readFileSync(active);
  const supervisor = boot.versions(parent.state, base);
  const ram = () => boot.slots(root, supervisor, policy, ops, "system", true);
  function reboot(interrupted = false) {
    // The immutable loader recovers the shared journal and cleans its own inbox first.
    assert.equal(p6().recover(), interrupted);
    assert.deepEqual(p6().prepare(), { state: parent.state });
    const result = ram().prepare();
    assert.deepEqual(fs.readFileSync(active), original);
    assert.deepEqual(fs.readFileSync(p6().archive(stable.pkg.sections[4])), stable.image);
    return result;
  }
  async function trial(current, next) {
    await stage(app.transfer(dir, current, policy, ops.flush, true), next);
    assert.ok(fs.existsSync(path.join(dir, ".runtime-pending")));
    const result = reboot();
    assert.equal(result.trial, true);
    assert.deepEqual(result.state.system, next.pkg);
  }

  // Reproduce a power cut between the two data directory renames.
  await trial(supervisor, beta);
  fs.renameSync(path.join(root, "bridgemax"), path.join(updates, "clone"));
  assert.deepEqual(reboot(true), { state: {} });
  assert.equal(fs.readFileSync(db, "utf8"), "paired");

  // A later failure can occur after the trial has changed the live database.
  await trial(supervisor, beta);
  fs.writeFileSync(db, "partial migration");
  assert.deepEqual(reboot(true), { state: {} });
  assert.equal(fs.readFileSync(db, "utf8"), "paired");

  let current = supervisor;
  const final = release("v1.2.2");
  for (const next of [beta, release("v1.2.2-rc.1"), final]) {
    await trial(current, next);
    ram().commit();
    const { state } = reboot();
    current = boot.versions(state, supervisor);
    assert.equal(current.tag, next.pkg.tag);
    assert.equal(fs.readFileSync(db, "utf8"), "paired");
  }

  // The original loader must also leave a standalone Zigbee2MQTT transfer alone.
  const service = release("v1.2.3", "2.15.0", "11.4.3");
  await stage(app.transfer(dir, current, policy, ops.flush, true), service, "z2m");
  assert.ok(fs.existsSync(path.join(dir, ".zigbee-5")));
  const zigbee = () => boot.slots(root, current, policy, ops, "z2m");
  assert.deepEqual(reboot().state.system, final.pkg);
  assert.equal(zigbee().prepare().trial, true);
  fs.writeFileSync(db, "partial migration");
  reboot(true);
  assert.deepEqual(zigbee().prepare().state, {});
  assert.equal(fs.readFileSync(db, "utf8"), "paired");
  await stage(app.transfer(dir, current, policy, ops.flush, true), service, "z2m");
  assert.deepEqual(reboot().state.system, final.pkg);
  const standalone = zigbee().prepare();
  assert.equal(standalone.trial, true);
  assert.deepEqual(standalone.state.zigbee, service.pkg);
  zigbee().commit();
  assert.deepEqual(reboot().state.system, final.pkg);
  assert.deepEqual(boot.versions(zigbee().prepare().state, current),
    { ...current, z2m: service.pkg.z2m, herdsman: service.pkg.herdsman });

  const corrupt = Buffer.from(final.image);
  corrupt[0] ^= 1;
  fs.writeFileSync(ram().archive(final.pkg.sections[4]), corrupt);
  assert.deepEqual(reboot(), { state: {}, failed: true });
  assert.deepEqual(reboot(), { state: {}, failed: true });
  assert.equal(fs.readFileSync(db, "utf8"), "paired");
  await trial(supervisor, service);
  ram().commit();
  assert.deepEqual(reboot(), { state: { system: service.pkg, phase: "Running" } });
  assert.equal(fs.readFileSync(db, "utf8"), "paired");
});
