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
const { defaults } = require("../linux/gateway-settings.cjs")({ board: true, wired: true });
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
  const database = join(dir, "z2m", "database.db");
  const backup = join(source, "coordinator_backup.json");
  const db = join(source, "nodeDatabase.db");
  const write = (p, s) => fs.writeFileSync(p, s, { mode: 0o600 });
  write(backup, JSON.stringify(fixture));
  write(db, JSON.stringify({ type: "Coordinator", ieeeAddr: ieee }));
  const run = (cfg = { ...defaults }) => adopt({ source, dir, cfg, defaults, write, yaml });
  return { dir, native, database, backup, db, write, run };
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

test("Herdsman loads paired SONOFF devices even when the backup lists no link keys", (t) => {
  const { database, db, write, run } = files(t);
  const rows = [
    { id: 1, type: "Coordinator", ieeeAddr: ieee, nwkAddr: 0 },
    { id: 2, type: "EndDevice", ieeeAddr: "0x0000000000000012", nwkAddr: 12, modelId: "SNZB-02P" },
    { id: 3, type: "EndDevice", ieeeAddr: "0x0000000000000013", nwkAddr: 13, modelId: "TS004F" },
  ];
  write(db, rows.map(row => JSON.stringify({ ...row, endpoints: {}, interviewCompleted: true })).join("\n"));
  assert.equal(run(), true);
  const { Database } = app("zigbee-herdsman/dist/controller/database.js");
  const { Device } = app("zigbee-herdsman/dist/controller/model/device.js");
  const devices = Array.from(Database.open(database).getEntriesIterator(["EndDevice"]),
    row => Device.fromDatabaseEntry(row));
  assert.deepEqual(devices.map(d => [d.ieeeAddr, d.modelID]), rows.slice(1).map(r => [r.ieeeAddr, r.modelId]));
});

test("Adoption copies every stock database byte for byte, regardless of exported link keys", (t) => {
  const rows = [
    { id: 1, type: "Coordinator", ieeeAddr: ieee },
    { id: 2, type: "EndDevice", ieeeAddr: "0x0000000000000012" },
    { id: 3, type: "Group", groupID: 1, members: [] },
    { id: 4, type: "Unknown", meta: { data: "x".repeat(65536) } },
  ];
  const mixed = Buffer.from(rows.map(row => JSON.stringify(row)).join("\r\n") + "\r\n");
  for (const contents of [Buffer.alloc(0), mixed, Buffer.from([0xff, 0x00, 0x80])]) {
    for (const devices of [[], [{ ieee_address: "0000000000000012" }]]) {
      const { dir, native, database, backup, db, write, run } = files(t);
      write(backup, JSON.stringify({ ...fixture, devices }));
      write(db, contents);
      assert.equal(run(), true);
      assert.deepEqual(fs.readFileSync(database), contents);
      assert.equal(fs.readFileSync(join(dir, "coordinator.ieee"), "utf8").trim(), ieee);
      assert.equal(yaml.load(fs.readFileSync(native, "utf8")).onboarding, undefined);
    }
  }
});

test("Only an unused default installation is eligible for adoption", (t) => {
  const { native, database, write, run } = files(t);
  write(native, yaml.dump({ version: 5 }));
  assert.equal(run(), false, "never replace an existing configuration");
  fs.unlinkSync(native);
  assert.equal(run({ ...defaults, topic: "warehouse" }), false);
  write(database, "existing");
  assert.equal(run(), false);
  assert.equal(fs.readFileSync(database, "utf8"), "existing");
  fs.unlinkSync(database);
  assert.equal(run(), true);
  fs.unlinkSync(database);
  fs.unlinkSync(native);
  assert.equal(run(), false, "the coordinator guard prevents a second adoption");
});

test("Only a blank onboarding template can give way to the factory network", t => {
  const { native, database, db, write, run } = files(t);
  const blank = {
    version: 5, onboarding: true,
    serial: { adapter: "ember", port: defaults.port, baudrate: 115200, rtscts: false },
    homeassistant: { enabled: defaults.ha },
    mqtt: { base_topic: defaults.topic, server: defaults.server },
    frontend: { enabled: true, host: "127.0.0.1", port: 8080, base_url: "/" },
    advanced: { network_key: "GENERATE", pan_id: "GENERATE", ext_pan_id: "GENERATE",
      enable_external_js: false, log_output: ["console"] },
  };
  for (const extra of [{ devices: {} }, { advanced: { ...blank.advanced, pan_id: 1234 } },
    { mqtt: { ...blank.mqtt, user: "private" } }]) {
    const customized = yaml.dump({ ...blank, ...extra });
    write(native, customized);
    assert.equal(run(), false);
    assert.equal(fs.readFileSync(native, "utf8"), customized);
  }
  write(native, yaml.dump(blank));
  assert.equal(run(), true);
  assert.deepEqual(fs.readFileSync(database), fs.readFileSync(db));
  const saved = yaml.load(fs.readFileSync(native, "utf8"));
  assert.equal(saved.onboarding, undefined);
  assert.equal(saved.advanced.pan_id, 0x1234);
});

test("Reject malformed coordinator backups and missing databases before writing", (t) => {
  const { dir, backup, db, write, run } = files(t);
  for (const change of [{ metadata: { ...fixture.metadata, version: 2 } }, { devices: {} },
    { channel: 10 }, { pan_id: "ffff" }, { pan_id: "0000" }, { pan_id: "12zz" },
    { coordinator_ieee: "0123" }, { extended_pan_id: "xyz" }, { network_key: { key: "xx".repeat(16) } }]) {
    write(backup, JSON.stringify({ ...fixture, ...change }));
    assert.throws(() => run(), /Unsupported coordinator backup/);
  }
  write(backup, "{");
  assert.throws(() => run(), SyntaxError);
  write(backup, JSON.stringify(fixture));
  fs.unlinkSync(db);
  assert.throws(() => run(), { code: "ENOENT" });
  assert.deepEqual(fs.readdirSync(join(dir, "z2m")), []);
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
