"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {EventEmitter} = require("node:events");
const {mkdtempSync, writeFileSync, rmSync} = require("node:fs");
const {join} = require("node:path");
const {tmpdir} = require("node:os");
const {decode, advertisements, registry} = require("../linux/bthome.cjs");
const {create, zigbee} = require("../linux/sensors.cjs");

// Published BTHome v2 reference vectors from bthome.io/encryption/ and /format/.
const address = "54:48:E6:8F:80:A5", key = "231d39c1d7cc1ab1aee224cd096db932";
const bytes = hex => Buffer.from(hex, "hex");
const encrypted = bytes("d2fc41e445f3c9962b332211006c7c4519");
const plain = bytes("d2fc4002c40903bf13");
function capture(data, extended = false) {
  const ad = Buffer.concat([bytes("020106"), Buffer.from([data.length + 1, 0x16]), data]);
  const report = Buffer.concat([extended ? bytes("130000") : bytes("0000"), bytes("a5808fe64854"),
    extended ? Buffer.alloc(14) : Buffer.alloc(0), Buffer.from([ad.length]), ad, extended ? Buffer.alloc(0) : bytes("c7")]);
  const pkt = Buffer.concat([Buffer.from([4, 0x3e, report.length + 2, extended ? 0x0d : 2, 1]), report]);
  return "HCI sniffer\n< 01 00 20\n> " + pkt.toString("hex").toUpperCase().match(/../g).join(" ")
    .replace(/(.{59}) /g, "$1 \n  ") + " \n";
}

test("BlueZ raw LE reports extract only complete BTHome v2 service data", () => {
  for (const extended of [false, true]) {
    const text = capture(encrypted, extended);
    assert.deepEqual(advertisements(text), [{address, service:encrypted}]);
    assert.deepEqual(advertisements(text.slice(0, -6)), []);
    assert.deepEqual(advertisements(text.replace("FC", "FB")), []);
    assert.deepEqual(advertisements(text.replace("> ", "< ")), []);
    if (extended) assert.deepEqual(advertisements(text.replace("13 00 00", "33 00 00")), []);
  }
});

test("Plain and authenticated measurements use correct signed values, scale and units", () => {
  assert.deepEqual(decode(address, plain).readings,
    {temperature:{value:25, unit:"°C"}, humidity:{value:50.55, unit:"%"}});
  assert.deepEqual(decode(address, encrypted, key), {counter:1122867,
    readings:{temperature:{value:25.06, unit:"°C"}, humidity:{value:50.55, unit:"%"}}});
  assert.deepEqual(decode(address, bytes("d2fc44000101610238ff0200002101")).readings,
    {battery:{value:97, unit:"%"}, temperature:{value:-2, unit:"°C"}, temperature_2:{value:0, unit:"°C"},
      motion:{value:true, unit:""}});
  assert.throws(() => decode(address, encrypted, "00".repeat(16)));
  assert.throws(() => decode("00:00:00:00:00:00", encrypted, key));
  assert.throws(() => decode(address, plain, key));
  assert.throws(() => decode(address, bytes("d2fc400250")));
  assert.throws(() => decode(address, bytes("d2fc402102")));
});

test("Encrypted selection validates before saving and rejects duplicates and plaintext after reboot", () => {
  let saved;
  const write = data => { saved = JSON.parse(JSON.stringify(data)); };
  const before = registry([], write, () => 1);
  before.observe(advertisements(capture(encrypted)));
  assert.deepEqual(before.status(), {nearby:[{address, encrypted:true}], saved:[]});
  const action = {action:"bthome-save", address, bindkey:key};
  assert.equal(before.action({...action, bindkey:"00".repeat(16)})[0], 400);
  assert.equal(saved, undefined);
  assert.equal(before.action(action)[0], 200);
  assert.equal(saved[0].counter, 1122867);
  assert.ok(!JSON.stringify(before.status()).includes(key));
  const after = registry(saved, write);
  after.observe(advertisements(capture(encrypted)));
  assert.ok(!after.status().saved[0].readings);
  after.observe(advertisements(capture(plain)));
  assert.deepEqual(after.status().saved, [{address, encrypted:true, error:true}]);
  assert.equal(after.action({action:"bthome-remove", address})[0], 200);
  assert.deepEqual(saved, []);
});

test("A corrupt selection or failed durable write cannot release a reading", () => {
  const broken = registry([{address, key}], assert.fail);
  broken.observe(advertisements(capture(encrypted)));
  assert.deepEqual(broken.status(), {nearby:[], saved:[], error:true});
  const full = registry([{address, key, counter:1}], () => { throw Error("Full"); });
  assert.throws(() => full.observe(advertisements(capture(encrypted))), /Full/);
  assert.deepEqual(full.status().saved, [{address, encrypted:true}]);
});

test("Fresh readings reach MQTT once and contain no keys or raw packets", async t => {
  const {service, events, mqtt, radio, tick} = fixture(t);
  const sensors = registry([], () => {}, () => 11);
  sensors.observe(advertisements(capture(encrypted)));
  sensors.action({action:"bthome-save", address, bindkey:key});
  radio.bluetooth.bthome = sensors.status();
  tick();
  mqtt.connected = true;
  mqtt.emit("connect");
  tick();
  tick();
  const broker = events.filter(e => e[0] === "publish");
  assert.deepEqual(broker, [["publish", "soliobridge/bthome/5448E68F80A5", {
    at:11, readings:sensors.status().saved[0].readings,
  }]]);
  assert.ok(!JSON.stringify([events, service.status()]).includes(key));
  assert.equal(service.status().options.length, 2);
  await service.stop();
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "solio-test-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const events = [], children = [];
  let milliseconds = 0;
  const mqtt = Object.assign(new EventEmitter(), {
    connected:false, subscribe:topics => events.push(["subscribe", topics]), unsubscribe() {}, end() {},
    publish:(topic, text) => events.push(["publish", topic, JSON.parse(text)]),
  });
  const createService = (overrides = {}) => create({dir, persistent:true, installed:true, write:writeFileSync,
    mqtt:{connect:() => mqtt}, broker:() => ({server:"mqtt://127.0.0.1:1883"}), now:() => milliseconds,
    launch:() => {
      const child = Object.assign(new EventEmitter(), {connected:true, send:value => events.push(["ipc", value])});
      children.push(child);
      return child;
    }, terminate:async child => { child.connected = false; child.emit("close"); }, ...overrides});
  const service = createService();
  const radio = {lan:true, bluetooth:{enabled:true}};
  const cfg = {topic:"zigbee2mqtt", local:true};
  return {dir, service, createService, events, mqtt, radio, cfg, children,
    tick:() => service.tick(cfg, radio), advance:ms => { milliseconds += ms; }};
}
const device = {ieee_address:"0x0123456789abcdef", friendly_name:"Test switch", supported:true, type:"Router",
  definition:{exposes:[{type:"switch", features:[{property:"state", access:7, value_on:"ON", value_off:"OFF"}]}]}};

test("Matter reports each prerequisite separately and rejects actions while blocked", async t => {
  const {dir, createService, cfg, radio, children} = fixture(t);
  async function check(service, pattern) {
    const {available, reason} = service.status();
    assert.equal(available, false);
    assert.match(reason, pattern);
    assert.deepEqual(await service.action({action:"matter-pair"}), [409, reason]);
    await service.stop();
  }
  await check(createService(), /Waiting for gateway/);
  for (const [options, local, expected] of [
    [{persistent:false}, true, /persistent storage/],
    [{installed:false}, true, /system update/],
    [{}, false, /Run Mosquitto/],
  ]) {
    const service = createService(options);
    service.tick({...cfg, local}, radio);
    await check(service, expected);
  }
  const item = {id:"z-0000000000000001-switch", type:"switch", label:"Kitchen switch"};
  for (const devices of [[item, item], [{...item, type:"humidity"}], [{...item, label:"ü".repeat(17)}]]) {
    writeFileSync(join(dir, "matter.json"), JSON.stringify({serial:"0".repeat(24), devices}));
    const service = createService();
    service.tick(cfg, radio);
    await check(service, /saved Matter settings/);
  }
  assert.equal(children.length, 0);
});

test("Matter pairing requires a ready worker and closes on cancel, timeout, failure or success", async t => {
  const {service, tick, events, children, advance, radio} = fixture(t);
  radio.bluetooth.bthome = {saved:[{address, at:1, readings:{temperature:{value:22}}}]};
  const command = action => service.action({action});
  const ready = code => children.at(-1).emit("message", {ready:true, paired:false, code});
  const code = "12345678901";
  tick();
  assert.equal(children.length, 0);
  assert.equal((await service.action({action:"matter-add", id:service.status().options[0].id}))[0], 200);
  tick();
  assert.equal(events.at(-1)[1].commission, false);
  assert.equal((await command("matter-pair"))[0], 409);
  ready("");
  for (const result of ["cancel", "timeout", "worker-closed", "failure", "paired"]) {
    assert.equal((await command("matter-pair"))[0], 200);
    tick();
    assert.equal(events.at(-1)[1].commission, true);
    ready(code);
    advance(1000);
    assert.equal(service.status().remaining, 299);
    assert.equal(service.status().code, code);
    assert.equal((await command("matter-pair"))[0], 409);
    if (result === "paired") {
      children.at(-1).emit("message", {ready:true, paired:true, code:""});
      assert.equal(service.status().paired, true);
      assert.equal((await command("matter-pair"))[0], 409);
      break;
    }
    if (result === "cancel") assert.equal((await command("matter-cancel"))[0], 200);
    if (result === "worker-closed") {
      ready("");
      assert.equal(service.status().remaining, 0);
      assert.equal(service.status().code, "");
      continue;
    }
    if (result === "timeout") {
      advance(299000);
      assert.equal(service.status().code, "");
      tick();
      await Promise.resolve(); // Let the expired worker finish closing before the next tick.
    }
    if (result === "failure") {
      children.at(-1).emit("close");
      assert.equal(service.status().failed, true);
      assert.equal((await command("matter-retry"))[0], 200);
    }
    assert.equal(service.status().code, "");
    tick();
    assert.equal(events.at(-1)[1].commission, false);
    ready("");
  }
  assert.equal(service.status().remaining, 0);
  assert.equal(service.status().code, "");
  radio.lan = false;
  tick();
  assert.equal(service.status().online, false);
  assert.equal(children.at(-1).connected, false);
  await service.stop();
});

test("Matter MQTT mapping only exposes selected switches and follows the IEEE address across renames", async t => {
  const {service, children, cfg, events, tick, mqtt, radio, advance, createService} = fixture(t);
  tick();
  mqtt.connected = true;
  mqtt.emit("connect");
  const devices = value => mqtt.emit("message", "zigbee2mqtt/bridge/devices", Buffer.from(JSON.stringify(value)));
  devices([device]);
  const id = "z-0123456789abcdef-switch";
  assert.deepEqual(events, [["subscribe", ["zigbee2mqtt/bridge/devices", "zigbee2mqtt/bridge/state"]]]);
  mqtt.emit("message", "zigbee2mqtt/bridge/state", Buffer.from('{"state":"online"}'));
  assert.equal(service.status().options[0].id, id);
  assert.equal((await service.action({action:"matter-add", id:"unknown"}))[0], 400);
  assert.equal((await service.action({action:"matter-add", id}))[0], 200);
  assert.deepEqual(events.at(-1), ["publish", "zigbee2mqtt/Test switch/get", {state:""}]);
  tick();
  assert.equal(children.length, 1);
  children[0].emit("message", {ready:true});
  mqtt.emit("message", "zigbee2mqtt/Test switch", Buffer.from('{"state":"ON"}'));
  assert.deepEqual(events.at(-1), ["ipc", {id, value:true}]);
  mqtt.emit("message", "zigbee2mqtt/bridge/state", Buffer.from('{"state":"offline"}'));
  assert.deepEqual(events.at(-1), ["ipc", {id, value:null}]);
  const offline = events.length;
  mqtt.emit("message", "zigbee2mqtt/Test switch", Buffer.from('{"state":"ON"}'));
  children[0].emit("message", {id, value:false});
  assert.equal(events.length, offline);
  mqtt.emit("message", "zigbee2mqtt/bridge/state", Buffer.from('{"state":"online"}'));
  assert.deepEqual(events.at(-1), ["publish", "zigbee2mqtt/Test switch/get", {state:""}]);
  mqtt.emit("message", "zigbee2mqtt/Test switch", Buffer.from('{"state":"OFF"}'));
  assert.deepEqual(events.at(-1), ["ipc", {id, value:false}]);
  devices([{...device, friendly_name:"Renamed switch"}]);
  children[0].emit("message", {id, value:false});
  children[0].emit("message", {id:"unknown", value:true});
  assert.deepEqual(events.at(-1), ["publish", "zigbee2mqtt/Renamed switch/set", {state:"OFF"}]);
  assert.equal((await service.action({action:"matter-pair"}))[0], 200);
  tick();
  assert.equal(events.at(-1)[1].commission, true);
  advance(300001);
  tick();
  assert.equal(children.at(-1).connected, false);
  await service.stop();
  const reboot = createService();
  radio.wifi = {setup:true};
  reboot.tick(cfg, radio);
  assert.equal(reboot.status().selected[0].id, id);
  assert.equal(children.at(-1).connected, false);
  await reboot.stop();
});

test("Zigbee smart buttons send live gestures once without replaying retained data or accepting commands", async t => {
  const {service, events, mqtt, children, tick, createService, cfg, radio} = fixture(t);
  const action = {type:"enum", name:"action", property:"action", access:1,
    values:["single", "double", "hold", "on", "off", "brightness_move_to_level"]};
  const smart = {...device, friendly_name:"Hall", type:"EndDevice",
    definition:{model:"ZG-101ZL", exposes:[action, {type:"numeric", property:"battery", unit:"%"}]}};
  const id = "z-0123456789abcdef-button";
  for (const invalid of [{property:"mode"}, {access:2}, {values:["1_single", "2_single"]}, {values:null}]) {
    assert.equal(zigbee([{...smart, definition:{exposes:[{...action, ...invalid}]}}]).size, 0);
  }
  tick();
  mqtt.connected = true;
  mqtt.emit("connect");
  const emit = (topic, contents, retain = false) => mqtt.emit("message", "zigbee2mqtt/" + topic,
    Buffer.from(JSON.stringify(contents)), {retain});
  emit("bridge/state", {state:"online"}, true);
  emit("bridge/devices", [smart], true);
  assert.deepEqual(service.status().options, [{id, label:"Hall button"}]);
  assert.equal((await service.action({action:"matter-add", id}))[0], 200);
  tick();
  const ready = () => children.at(-1).emit("message", {ready:true});
  ready();
  assert.deepEqual(events.at(-1), ["ipc", {id, value:true}]);
  const start = events.length;
  emit("Hall", {action:"single"}, true);
  for (const action of ["", "on", "brightness_move_to_level", null]) emit("Hall", {action});
  children[0].emit("message", {id, value:true});
  assert.equal(service.status().selected[0].count, undefined);
  assert.equal(events.length, start);
  const presses = ["single", "single", "double", "hold"];
  for (const action of presses) emit("Hall", {action});
  assert.deepEqual(events.slice(start), presses.map(value => ["ipc", {id, value}]));
  assert.deepEqual(service.status().selected, [{id, type:"button", label:"Hall button", press:"hold", count:4}]);
  emit("bridge/state", {state:"offline"});
  emit("Hall", {action:"single"});
  assert.deepEqual(events.at(-1), ["ipc", {id, value:null}]);
  emit("bridge/state", {state:"online"});
  assert.deepEqual(events.at(-1), ["ipc", {id, value:true}]);
  const online = events.length;
  ready();
  assert.equal(events.length, online);
  assert.equal(service.status().selected[0].count, 4);
  assert.ok(!events.some(([kind]) => kind === "publish"));
  await service.stop();
  const reboot = createService();
  reboot.tick(cfg, radio);
  assert.deepEqual(reboot.status().selected, [{id, type:"button", label:"Hall button"}]);
  await reboot.stop();
});

test("Unsupported or dangerous topic names do not become controllable switches", () => {
  for (const name of ["bridge", "bridge/request", "#", "a+", "a/b", "abc\0"])
    assert.equal(zigbee([{...device, friendly_name:name}]).size, 0);
  assert.equal(zigbee([{...device, disabled:true}]).size, 0);
});

const app = require("node:module").createRequire(join(__dirname, "../dev/work/linux/app/package.json"));
const missing = !require("node:fs").existsSync(join(__dirname, "../dev/work/linux/app/node_modules/mqtt"));
test("MQTT.js sends the same authenticated readings over loopback after reopening the selection",
  {skip:missing && "Prepare the lab app cache", timeout:8000}, async t => {
    const packet = app("mqtt-packet"), net = require("node:net");
    const broker = net.createServer();
    await new Promise(resolve => broker.listen(0, "127.0.0.1", resolve));
    const gateway = create({mqtt:app("mqtt"), installed:false, dir:tmpdir(),
      broker:() => ({server:"mqtt://127.0.0.1:" + broker.address().port})});
    t.after(async () => { await gateway.stop(); broker.close(); });
    const payload = new Promise((resolve, reject) => {
      broker.once("connection", socket => {
        const parser = packet.parser();
        parser.on("packet", data => {
          if (data.cmd === "connect") socket.write(packet.generate({cmd:"connack", returnCode:0}));
          if (data.cmd === "publish") resolve(data);
        });
        parser.on("error", reject);
        socket.on("data", bytes => parser.parse(bytes));
        socket.on("error", reject);
      });
    });
    const sensors = registry([{address, key, counter:1122866}], () => {});
    sensors.observe(advertisements(capture(encrypted, true)));
    const radio = {bluetooth:{enabled:true, bthome:sensors.status()}}, cfg = {local:false};
    gateway.tick(cfg, radio);
    const timer = setInterval(() => gateway.tick(cfg, radio), 50);
    t.after(() => clearInterval(timer));
    const message = await payload;
    assert.equal(message.topic, "soliobridge/bthome/5448E68F80A5");
    const {at, readings} = sensors.status().saved[0];
    assert.deepEqual(JSON.parse(message.payload), {at, readings});
    assert.equal(message.retain, false);
  });
