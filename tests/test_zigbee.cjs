// node --test tests/test_zigbee.cjs. No UART, broker or bridge required.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createRequire } = require("node:module");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { adopt, protect } = require("../linux/bridge-zigbee.cjs");
const app = createRequire(join(__dirname, "../dev/work/linux/app/node_modules/zigbee2mqtt/package.json"));
const yaml = app("js-yaml");
const defaults = { mode: "setup", port: "/dev/ttyS8", server: "mqtt://127.0.0.1:1883", topic: "zigbee2mqtt", ha: true };
const ieee = "0x0807060504030201";
const fixture = {
  metadata: { format: "zigpy/open-coordinator-backup", version: 1, internal: { ezspVersion: 14 } },
  devices: [], coordinator_ieee: "0102030405060708",
  extended_pan_id: "1112131415161718", pan_id: "1234", channel: 15,
  network_key: { key: "ab".repeat(16) },
};
function files(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), "bridge-zigbee-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "stock");
  fs.mkdirSync(source);
  fs.mkdirSync(join(dir, "z2m"));
  const native = join(dir, "z2m", "configuration.yaml");
  const backup = join(source, "coordinator_backup.json");
  const db = join(source, "nodeDatabase.db");
  const write = (p, s) => fs.writeFileSync(p, s, { mode: 0o600 });
  write(backup, JSON.stringify(fixture));
  write(db, JSON.stringify({ type: "Coordinator", ieeeAddr: ieee }));
  const run = (cfg = { ...defaults }) => adopt({ source, dir, cfg, defaults, write, yaml });
  return { dir, native, backup, db, write, run };
}

test("New settings load in the pinned Zigbee2MQTT without opening onboarding", (t) => {
  const { dir, native, run } = files(t);
  assert.equal(run(), true);
  assert.equal(fs.readFileSync(join(dir, "coordinator.ieee"), "utf8").trim(), ieee);
  const z = yaml.load(fs.readFileSync(native, "utf8"));
  assert.equal(z.onboarding, undefined);
  assert.equal(z.permit_join, undefined);
  assert.equal(z.advanced.enable_external_js, false);
  assert.equal(z.advanced.channel, 15);
  assert.equal(z.advanced.pan_id, 0x1234);
  assert.equal(Buffer.from(z.advanced.network_key).toString("hex"), fixture.network_key.key);
  assert.equal(Buffer.from(z.advanced.ext_pan_id).toString("hex"), fixture.extended_pan_id);
  assert.deepEqual(z.serial, { adapter: "ember", port: "/dev/ttyS8", baudrate: 115200, rtscts: false });
  assert.equal(z.mqtt.server, "mqtt://127.0.0.1:1883");
  assert.equal(z.frontend.host, "127.0.0.1");
  assert.equal(run(), false);
  // Isolate the settings cache. Early Node 22 needs the flag for srvx.
  const flags = process.features.require_module ? [] : ["--experimental-require-module"];
  execFileSync(process.execPath, [...flags, "-e",
    'require(process.argv[1]).onboard().then(ok => { if (!ok) process.exitCode = 1; })',
    app.resolve("./dist/util/onboarding.js")], {
    timeout: 15000,
    env: { ...process.env, ZIGBEE2MQTT_DATA: join(dir, "z2m"), Z2M_ONBOARD_NO_FAILURE_PAGE: "1" },
  });
});

test("Only an unused default setup is eligible", (t) => {
  const { dir, native, write, run } = files(t);
  write(native, yaml.dump({ version: 5, onboarding: true }));
  assert.equal(run(), false, "never replace an existing configuration");
  fs.unlinkSync(native);
  assert.equal(run({ ...defaults, topic: "warehouse" }), false);
  const db = join(dir, "z2m", "database.db");
  write(db, "existing");
  assert.equal(run(), false);
  fs.unlinkSync(db);
  assert.equal(run(), true);
  write(native, yaml.dump({ version: 5, onboarding: true }));
  assert.equal(run(), false, "explicit setup is sticky after adoption");
});

test("Reject nonempty, mismatched and malformed backup pairs before writing", (t) => {
  const { dir, native, backup, db, write, run } = files(t);
  for (const change of [{ devices: [{}] }, { channel: 10 }, { pan_id: "ffff" },
    { coordinator_ieee: "00".repeat(8) }, { network_key: { key: "xx".repeat(16) } }]) {
    write(backup, JSON.stringify({ ...fixture, ...change }));
    assert.throws(() => run());
  }
  write(backup, JSON.stringify(fixture));
  fs.appendFileSync(db, "\n{}");
  assert.throws(() => run());
  assert.equal(fs.existsSync(native), false);
  assert.equal(fs.existsSync(join(dir, "coordinator.ieee")), false);
});

test("Real Ember startup decisions preserve an existing network with simulated EZSP", async () => {
  const { Controller } = app("zigbee-herdsman");
  const { Ezsp } = app("zigbee-herdsman/dist/adapter/ember/ezsp/ezsp.js");
  const { EmberAdapter } = app("zigbee-herdsman/dist/adapter/ember/adapter/emberAdapter.js");
  const { SLStatus } = app("zigbee-herdsman/dist/adapter/ember/enums.js");
  let init = 0, panId = 1234;
  const ezsp = Object.assign(Object.create(Ezsp.prototype), {
    ezspGetEui64: async () => ieee,
    ezspGetNetworkParameters: async () => [0, 1, { panId, extendedPanId: [1] }],
    ezspExportKey: async () => [0, { contents: Buffer.alloc(16) }],
  });
  Ezsp.prototype.ezspNetworkInit = async () => init;
  const adapter = {
    ezsp, emberSetEzspPolicy: async () => 0, emberSetJoinPolicy: async () => 0,
    networkOptions: { panID: panId, extendedPanID: [1], networkKey: Array(16).fill(0) },
    oneWaitress: { startWaitingForEvent: async () => {} }, getStoredBackup: () => undefined,
    formNetwork: () => assert.fail("Must not form a replacement network"),
  };
  const start = () => EmberAdapter.prototype.initTrustCenter.call(adapter);
  protect(ieee, app);
  assert.equal(await start(), "resumed");
  panId++;
  await assert.rejects(start(), /network mismatch/);
  panId--;
  adapter.networkOptions.networkKey[0] = 9;
  await assert.rejects(start(), /network mismatch/);
  init = SLStatus.NOT_JOINED;
  await assert.rejects(start(), /formation disabled/);
  ezsp.ezspGetEui64 = async () => "0x0000000000000000";
  await assert.rejects(start(), /Different MG24/);
  await assert.rejects(Controller.prototype.changeChannel(), /channel mismatch/);
});
