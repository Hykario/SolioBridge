"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {store, protectedBackup, MAX_BODY} = require("../linux/snapshot.cjs");
const {report, chipTemperature} = require("../linux/diagnostics.cjs");
const {create} = require("../linux/owner.cjs");

test("Bridge-MT reports whole chip degrees and rejects missing or malformed samples", () => {
  const paths = [];
  assert.equal(chipTemperature(path => { paths.push(path); return "Temperature 37\n"; }), 37);
  assert.deepEqual(paths, ["/sys/class/sstar/msys/TEMP_R"]);
  assert.equal(chipTemperature(() => "Temperature 0"), 0);
  assert.equal(chipTemperature(() => "Temperature -3\n"), -3);
  for (const invalid of ["", "37000", "Temperature 37000", "Temperature ?", "Temperature 37\nunknown"])
    assert.equal(chipTemperature(() => invalid), null);
  assert.equal(chipTemperature(() => { throw Error("No sensor"); }), null);
  const temperature = (temp, board = true) => report({ logs: [], board, temp }).chipTemperatureC;
  assert.equal(temperature(0), 0);
  assert.equal(temperature(36), 36);
  assert.equal(temperature(null), null);
  assert.equal(temperature("private"), null);
  assert.equal(temperature(34, false), null);
});

const key = () => crypto.generateKeyPairSync("ec", {namedCurve:"prime256v1"})
  .privateKey.export({format:"pem", type:"pkcs8"});
const ieee = "0x0807060504030201";
const cfg = { port:"/dev/ttyS8", mode:"standalone", password:"fixture-only" };
const sensor = {address:"00:00:5E:00:53:55", key:"ba".repeat(16), counter:1122867};
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const current = name => path.join(dir, "z2m", name);
  fs.mkdirSync(path.join(dir, "z2m"));
  const write = (p, data) => fs.writeFileSync(p, data, {mode:0o600});
  const options = {dir, write, yaml:{load:JSON.parse}, validate:s => s};
  write(current("configuration.yaml"), JSON.stringify({
    serial:{adapter:"ember", port:cfg.port}, advanced:{channel:20, pan_id:32,
      ext_pan_id:Array(8).fill(1), network_key:Array(16).fill(2), enable_external_js:false},
  }));
  write(current("coordinator_backup.json"), JSON.stringify({
    metadata:{format:"zigpy/open-coordinator-backup",version:1,internal:{ezspVersion:14}},
    stack_specific:{ezsp:{}}, coordinator_ieee:"0102030405060708",
    channel:20, pan_id:"0020", extended_pan_id:"01".repeat(8), network_key:{key:"02".repeat(16)}, devices:[],
  }));
  write(current("database.db"), [{type:"Coordinator",ieeeAddr:ieee,id:1},
    {type:"EndDevice",ieeeAddr:"0x1122334455667788",id:2}].map(s=>JSON.stringify(s)).join("\n"));
  write(current("state.json"), JSON.stringify({button:{battery:95}}));
  write(path.join(dir,"wireless.json"), "private-bindkey");
  const snapshots = store(options);
  assert.throws(() => snapshots.capture(cfg));
  snapshots.recordCoordinator();
  return {dir, current, options, snapshots};
}

test("Installer recovery JSON imports through the dashboard using the same private release", t => {
  const {capture} = require("../linux/recovery-export.cjs");
  const {defaults, validate} = require("../linux/gateway-settings.cjs")({board:true, wired:true, fixture:false});
  const {dir, options} = fixture(t);
  const pem = key(), box = protectedBackup(pem);
  const space = path.join(dir, "bridgemax"), app = path.join(space, "app");
  assert.equal(capture(dir, pem, options.yaml), null);
  fs.mkdirSync(app, {recursive:true});
  fs.writeFileSync(path.join(space,"volume"), "bridge-mt-v1\n");
  fs.writeFileSync(path.join(space,"wireless.json"), JSON.stringify({wifi:true, bluetooth:true, sensors:[sensor]}));
  const setup = JSON.parse(box.open(capture(dir, pem, options.yaml)));
  assert.deepEqual(setup.settings, defaults);
  assert.equal(setup.zigbee, null);
  const settings = {...defaults,mode:"standalone",password:"secret fixture"};
  fs.writeFileSync(path.join(app,"gateway.json"), JSON.stringify(settings));
  fs.renameSync(path.join(dir,"z2m"),path.join(app,"z2m"));
  fs.renameSync(path.join(dir,"coordinator.ieee"),path.join(app,"coordinator.ieee"));
  const download = JSON.stringify(capture(dir, pem, options.yaml));
  assert.doesNotMatch(download,/secret fixture|battery|network_key/);
  const payload = JSON.parse(box.open(JSON.parse(download)));
  assert.ok(!JSON.stringify(payload).includes(sensor.key));
  const {reseal} = require("../linux/prepare-import.cjs");
  const original = {id:"same device", box};
  const fresh = {id:original.id, box:protectedBackup(key())};
  assert.throws(() => fresh.box.open(JSON.parse(download)));
  assert.throws(() => reseal(original, {...fresh,id:"other device"}, JSON.parse(download)));
  assert.throws(() => reseal(fresh, original, JSON.parse(download)));
  const converted = reseal(original, fresh, JSON.parse(download));
  assert.deepEqual(JSON.parse(fresh.box.open(converted)), payload);
  const dashboard = store({...options,dir:app,validate});
  assert.deepEqual(payload, dashboard.capture(settings));
  assert.deepEqual(dashboard.restore(payload, defaults, true), settings);
  assert.deepEqual(dashboard.capture(settings), payload);
  fs.writeFileSync(path.join(app,"coordinator.ieee"), "wrong");
  assert.throws(() => capture(dir, pem, options.yaml));
  fs.writeFileSync(path.join(app,"gateway.json"), "{}");
  assert.throws(() => capture(dir, pem, options.yaml));
});

test("Encrypted paired network restores four files, even with a damaged live database", t => {
  const {snapshots, current, dir} = fixture(t);
  const payload = snapshots.capture(cfg);
  const box = protectedBackup(key());
  const bytes = Buffer.from(JSON.stringify(payload));
  assert.doesNotMatch(bytes.toString(), /private-bindkey/);
  const download = box.seal(bytes);
  assert.doesNotMatch(JSON.stringify(download), /fixture-only|battery|network_key/);
  assert.throws(() => protectedBackup(key()).open(download));
  const corrupted = Buffer.from(download.encrypted, "base64");
  corrupted[15] ^= 1;
  assert.throws(() => box.open({...download, encrypted:corrupted.toString("base64")}));
  assert.throws(() => box.seal(Buffer.alloc(MAX_BODY+1)));
  fs.writeFileSync(current("database.db"), "damaged");
  snapshots.restore(JSON.parse(box.open(download)), cfg);
  assert.deepEqual(snapshots.capture(cfg), payload);
  assert.match(fs.readFileSync(path.join(dir, "before-restore.json"), "utf8"), /damaged/);
  assert.equal(fs.readFileSync(path.join(dir,"wireless.json"),"utf8"), "private-bindkey");
});
test("Mismatched radio, key, incomplete and unsafe file sets fail before writing", t => {
  const {snapshots, dir, current} = fixture(t);
  for (const edit of [
    p => {p.zigbee["../admin.json"]="unexpected";},
    p => {delete p.zigbee["database.db"];},
    p => {p.zigbee["database.db"]=p.zigbee["database.db"].replace(ieee,"0x0102030405060708");},
    p => {p.zigbee["database.db"]=p.zigbee["database.db"].replace('"id":2','"id":1');},
    p => {p.zigbee["database.db"]=p.zigbee["database.db"].replace(',"id":2','');},
    p => {p.zigbee["database.db"]=p.zigbee["database.db"].replace("0x1122334455667788",ieee);},
    p => {p.zigbee["coordinator_backup.json"]=p.zigbee["coordinator_backup.json"].replace("02".repeat(16),"03".repeat(16));},
    p => {p.zigbee=null;},
  ]) {
    const payload=snapshots.capture(cfg);
    edit(payload);
    assert.throws(() => snapshots.restore(payload,cfg));
    assert.equal(fs.existsSync(path.join(dir,"before-restore.json")),false);
    assert.match(fs.readFileSync(current("database.db"),"utf8"), /EndDevice/);
  }
});
test("A full disk during staging leaves live files untouched and no pending intent", t => {
  const {snapshots, options, current} = fixture(t);
  const payload=snapshots.capture(cfg);
  fs.writeFileSync(current("state.json"),"{}");
  const broken=store({...options,write(p,s) {
    if(p===current("state.json.restore")) throw Error("ENOSPC");
    options.write(p,s);
  }});
  assert.throws(() => broken.restore(payload,cfg), /ENOSPC/);
  assert.equal(broken.pending(),false);
  assert.equal(fs.readFileSync(current("state.json"),"utf8"),"{}");
  assert.equal(snapshots.finish(),undefined);
});
test("A fresh coordinator snapshot rejects an older network on the same adapter", t => {
  const {snapshots, dir, current} = fixture(t);
  const payload = snapshots.capture(cfg);
  const file = current("coordinator_backup.json");
  const live = JSON.parse(fs.readFileSync(file));
  fs.writeFileSync(file, JSON.stringify({...live, channel:11}));
  assert.throws(() => snapshots.restore(payload, cfg, true));
  assert.equal(fs.existsSync(path.join(dir,"before-restore.json")),false);
  const config = JSON.parse(payload.zigbee["configuration.yaml"]);
  delete config.advanced.channel;
  fs.writeFileSync(current("configuration.yaml"), JSON.stringify(config));
  const valid = snapshots.capture(cfg);
  assert.deepEqual(snapshots.restore(valid,cfg,true),cfg);
});
test("An interrupted commit finishes before launch on next boot", t => {
  const {snapshots, options, current} = fixture(t);
  const payload=snapshots.capture(cfg);
  fs.writeFileSync(current("state.json"),"{}");
  const rename = fs.renameSync;
  const mocked = t.mock.method(fs,"renameSync",(src,dst) => {
    if(dst===current("database.db")) throw Error("power cut");
    return rename(src,dst);
  });
  assert.throws(() => snapshots.restore(payload,cfg), /power cut/);
  mocked.mock.restore();
  assert.ok(snapshots.pending());
  const restart=store(options);
  assert.deepEqual(restart.finish(),cfg);
  assert.deepEqual(restart.capture(cfg),payload);
  assert.equal(restart.pending(),false);
});
test("Diagnostics only carry service categories and software identifiers", () => {
  const secret="fixturePw DEV-233 192.0.2.1 wlan.local 2001:db8::1 aa:bb:cc:dd:ee:ff";
  const data=report({logs:["01:02:03  Z2M  failed mqtt://user:"+secret,"01:02:04  "+secret,
    "01:02:05  Radio  Rejected bindkey " + sensor.key],
    build:secret, version:secret, phase:"Running", broker:secret, config:{password:secret},
    radio:{bluetooth:{bthome:{saved:[sensor]}}}});
  assert.doesNotMatch(JSON.stringify(data), /fixturePw|DEV-233|192\.0|wlan|db8|aa:bb|mqtt:|bindkey/);
  assert.ok(!JSON.stringify(data).includes(sensor.key));
  assert.deepEqual(data.recent[2], {time:"01:02:05", source:"Radio", event:"Activity"});
  assert.equal(data.recent[0].event,"Error");
  assert.equal(data.gateway,"Running");
  assert.match(data.software, /^[0-9a-f]{16}$/);
});
test("Installer RAM password works without enrollment and cannot claim a fresh installation", async t => {
  const {dir}=fixture(t);
  const file=path.join(dir,"admin.json");
  // Same version 1 record and test password as installer/src/web/tests.rs.
  fs.writeFileSync(file, JSON.stringify({
    version:1, salt:"cd".repeat(16),
    hash:"9c03b8463fb59865576eb217c76b863bfa9c8255b880142f931cd5cbfaf83338",
  }));
  const make = () => create({file, write:() => assert.fail("Unexpected credential write")});
  const owner=make(), token="a".repeat(64), id="b".repeat(64), scope="eth";
  const login={action:"login", password:"ab".repeat(32), scope, id};
  assert.equal(owner.enrollment(), "");
  assert.equal(await owner.handle({action:"state"}), "login");
  assert.equal(await owner.handle({action:"begin",token}), "denied");
  assert.equal(await owner.handle(login), "ok");
  assert.equal(await owner.handle({action:"logout",token:id,scope}), "ok");
  assert.equal(await owner.handle({action:"session",token:id,scope}), "denied");
  fs.unlinkSync(file);
  const installed=make();
  assert.equal(await installed.handle(login), "denied");
  assert.equal(await installed.handle({action:"begin",token}), "pending");
  assert.equal(await installed.handle({...login,action:"create",token,confirm:login.password}), "denied");
});

test("Password change requires current password and invalidates every interface through reboot", async t => {
  const {dir}=fixture(t);
  const file=path.join(dir,"admin.json");
  let time=0;
  const make = () => create({file, write:fs.writeFileSync, now:()=>time});
  const owner=make(), token="a".repeat(64), id="b".repeat(64), second="c".repeat(64);
  const password="initial test value", next="different test value", scope="soliobridge.local";
  assert.equal(await owner.handle({action:"begin",token}),"pending");
  owner.claim();
  assert.equal(await owner.handle({action:"create",token,password,confirm:password,scope,id}),"ok");
  assert.equal(await owner.handle({action:"login",password,scope:"eth",id:second}),"ok");
  const change={action:"change",scope,token:id,current:password,password:next,confirm:next};
  assert.equal(await owner.handle({...change,current:"incorrect"}),"denied");
  time+=1001;
  assert.equal(await owner.handle({...change,confirm:"wrong"}),"mismatch");
  assert.equal(await owner.handle({...change,password:"short"}),"length");
  assert.equal(await owner.handle(change),"ok");
  for (const [token,name] of [[id,scope],[second,"eth"]])
    assert.equal(await owner.handle({action:"session",scope:name,token}),"denied");
  const reboot=make();
  assert.equal(await reboot.handle({action:"login",password,scope,id}),"denied");
  time+=1001;
  assert.equal(await reboot.handle({action:"login",password:next,scope,id}),"ok");
  time+=43200000;
  assert.equal(await reboot.handle({action:"session",scope,token:id}),"denied");
  assert.ok(!fs.readFileSync(file,"utf8").includes(next));
});
