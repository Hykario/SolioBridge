"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { create } = require("../linux/bridge-mqtt.cjs");

const cfg = {local:false, server:"mqtts://private:8883", user:"private", password:"private", topic:"mesh"};
const enabled = {enabled:true, discovery:false, control:false, maintenance:false};
const full = {enabled:true, discovery:true, control:true, maintenance:false};
const off = {enabled:false, discovery:false, control:false, maintenance:false};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-bridge-mqtt-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const calls = [], clients = [], published = [];
  let time = 0;
  const panel = {led:true, key:true, voice:true, speaker:true, feedback:true, light:true, volume:70, enrollment:"private"};
  const updateSchedule = {system:{enabled:false, time:"03:00", running:false}};
  const status = () => ({panel, updateSchedule, phase:"Running", temp:33, release:"v1.2.2-beta.6", config:cfg, logs:["private"],
    apiTokens:["private"], radio:{wifi:{ssid:"private"}}, sensors:{code:"private"}});
  const mqtt = {connect(server, opts) {
    const client = Object.assign(new EventEmitter(), {
      server, opts, topics:[],
      open() { client.connected = true; client.emit("connect"); },
      subscribe(topics, done) { client.topics = topics; done(null, []); },
      publish(topic, text, options, done) { published.push({topic,text,options}); done?.(); },
      message(topic, data, retain = false) { client.emit("message", topic, Buffer.from(data), {retain}); },
      end(force) {client.connected = false; client.force = force;},
    });
    clients.push(client);
    return client;
  }};
  const file = path.join(dir, "config.json");
  const build = () => create({mqtt, mac:"02:11:22:33:44:55", file, write:fs.writeFileSync, status, now:() => time,
    run(route, payload, send) {
      calls.push({route, payload});
      if (route === "/panel") panel[payload.action] = payload.volume ?? payload.enabled;
      send(200);
    }});
  const service = build(), topic = service.view(cfg).topic;
  const tick = (elapsed = 0) => { time += elapsed; service.tick(cfg,status()); };
  const configure = data => service.configure(cfg,data,(code,message) => ({code,message}));
  return {file, configure, tick, build, service, topic, published, clients, calls, panel, updateSchedule};
}

test("MQTT is opt-in and saved for the selected broker only", async t => {
  const {service, configure, tick, topic, clients, published, file, build} = fixture(t);
  tick();
  assert.equal(clients.length, 0);
  for (const bad of [null, {}, {...off,discovery:true}, {...off,control:true},
    {...off,maintenance:true}, {...enabled,maintenance:1}, {...enabled,control:1}, {...enabled,topic:"bad"}])
    assert.equal((await configure(bad)).code, 400);
  assert.equal((await configure(enabled)).code, 200);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /private/);
  const restarted = build();
  assert.equal(restarted.view(cfg).topic, topic);
  assert.ok(restarted.view(cfg).enabled);
  assert.equal(restarted.view({...cfg,local:true}).enabled, false);
  assert.equal(service.changed(cfg,{...cfg,server:"mqtt://elsewhere"}),true);
  tick();
  const c = clients[0];
  assert.equal(c.server, cfg.server);
  assert.equal(c.opts.password,cfg.password);
  assert.deepEqual(c.opts.will,{topic:topic + "/availability",payload:"offline",qos:1,retain:true});
  c.open();
  assert.deepEqual(c.topics, []);
  assert.deepEqual(published.map(item => item.topic), [topic + "/state", topic + "/availability"]);
  assert.doesNotMatch(JSON.stringify(published), /private|apiTokens|zigbee2mqtt\/|mesh\//);
  tick(29999);
  assert.equal(published.length, 2);
  tick(1);
  assert.equal(published.length, 3);
  await service.stop();
  assert.equal(published.at(-1).text, "offline");
  assert.equal(c.force, false);
});

test("Home Assistant announces a single bridge on connect, birth and reconnect, with optional panel controls", async t => {
  const {configure, topic, tick, clients, published, calls} = fixture(t);
  const config = "homeassistant/device/" + topic + "/config";
  await configure({...enabled,discovery:true});
  tick();
  const c = clients[0];
  c.open();
  assert.deepEqual(c.topics, ["homeassistant/status"]);
  assert.equal(published[0].topic, config);
  assert.doesNotMatch(published[0].text, /command_topic|private/);
  c.message(topic + "/set/light","OFF");
  assert.equal(calls.length, 0);
  c.message("homeassistant/status","online");
  c.open();
  assert.equal(published.filter(item => item.topic === config).length, 3);
  await configure(full);
  assert.ok(published.findLast(item => item.topic === config).text);
  tick();
  clients[1].open();
  const payload = JSON.parse(published.findLast(item => item.topic === config).text);
  assert.deepEqual(payload.device.identifiers, [topic]);
  assert.equal(payload.origin.name,"SolioBridge");
  assert.equal(payload.components.volume.state_topic,topic + "/state");
  assert.deepEqual(payload.availability, [{topic:topic + "/availability"}]);
  assert.equal(payload.components.volume.platform, "number");
  assert.equal(payload.components.light.platform, "switch");
  assert.equal(payload.components.feedback.command_topic, topic + "/set/feedback");
  const ids = Object.values(payload.components).map(entry => entry.unique_id);
  assert.equal(new Set(ids).size, 11);
  assert.ok(published.every(item => item.options.retain));
  await configure(off);
  assert.deepEqual(published.slice(-3).map(item => [item.topic,item.text]),
    [[config,""],[topic + "/state",""],[topic + "/availability",""]]);
});

test("commands ignore retained, malformed, unknown and stale messages and report panel changes", async t => {
  const {configure, tick, clients, calls, topic, published, service} = fixture(t);
  await configure(full);
  tick();
  const c = clients[0];
  c.open();
  const send = (name, value, retained) => c.message(topic + "/set/" + name, value, retained);
  send("light","OFF",true);
  send("feedback","1");
  send("volume","-2");
  send("volume","101");
  send("volume","1.5");
  send("volume","70");
  send("restart","ON");
  c.message("mesh/lamp/set","ON");
  assert.equal(calls.length,0);
  send("volume","42.0");
  send("light","OFF");
  send("feedback","OFF");
  await new Promise(resolve => { setImmediate(resolve); });
  assert.deepEqual(calls.map(c => c.route),["/panel","/panel","/panel"]);
  assert.deepEqual(JSON.parse(published.at(-1).text).panel,{volume:42,light:false,feedback:false});
  c.emit("error",Error("private"));
  assert.equal(service.view(cfg).failed,true);
  c.connected = false;
  assert.match((await configure(off)).message, /offline/);
  c.connected = true;
  send("light","ON");
  assert.equal(calls.length,3);
});

test("renaming updates retained state and discovery in place, keeping hardware and entity IDs", async t => {
  const {service, configure, tick, topic, clients, published, build, calls} = fixture(t);
  const config = "homeassistant/device/" + topic + "/config";
  const announced = () => JSON.parse(published.findLast(entry => entry.topic === config).text);
  const state = base => JSON.parse(published.findLast(entry => entry.topic === base + "/state").text);
  const moved = "K\u00fcche 1";
  await configure(full);
  tick();
  clients[0].open();
  const original = announced();
  assert.equal(original.device.name, topic);
  assert.equal((await configure({friendlyName:moved, updateEntityIds:false})).code, 200);
  assert.equal(clients[0].connected, false);
  assert.deepEqual(published.filter(entry => !entry.text).map(entry => entry.topic),
    [topic + "/state", topic + "/availability"]);
  tick();
  const c = clients[1];
  assert.equal(c.opts.clientId, topic);
  assert.equal(c.opts.will.topic, moved + "/availability");
  c.open();
  const updated = announced();
  assert.deepEqual(updated.device.identifiers, original.device.identifiers);
  for (const [key, entity] of Object.entries(updated.components))
    assert.equal(entity.unique_id, original.components[key].unique_id);
  assert.equal(updated.components.volume.state_topic, moved + "/state");
  assert.equal(updated.availability[0].topic, moved + "/availability");
  assert.equal(updated.components.light.command_topic, moved + "/set/light");
  assert.ok(c.topics.includes(moved + "/set/volume"));
  assert.equal(state(moved).name, moved);
  assert.equal(updated.device.name, moved);
  assert.equal(updated.components.light.default_entity_id, "switch.kuche_1_light");
  c.message(topic + "/set/light","OFF");
  assert.equal(calls.length, 0);
  c.message(moved + "/set/light","OFF");
  assert.equal(calls.length, 1);
  await configure(off);
  assert.equal(build().view(cfg).topic, moved);
  assert.equal(service.view(cfg).topic, moved);
});

test("updating entity IDs explicitly removes discovery before announcing new defaults", async t => {
  const {configure, topic, tick, clients, published, build} = fixture(t);
  const rename = {friendlyName:"Front hall", updateEntityIds:true};
  assert.equal((await configure(rename)).code, 400);
  await configure(full);
  tick();
  clients[0].open();
  const config = published[0].topic;
  const before = JSON.parse(published[0].text);
  const start = performance.now();
  const result = configure(rename);
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal(published.findLast(e => e.topic === config).text, "");
  assert.equal(published.findLast(e => e.topic === config).options.qos, 1);
  assert.equal((await result).code, 200);
  assert.ok(performance.now() - start >= 1900);
  tick();
  clients[1].open();
  const after = JSON.parse(published.findLast(e => e.topic === config).text);
  assert.deepEqual(after.device.identifiers, [topic]);
  assert.equal(after.components.volume.default_entity_id,"number.front_hall_volume");
  assert.equal(after.components.volume.unique_id,before.components.volume.unique_id);
  assert.equal(after.device.name,rename.friendlyName);
  assert.equal(build().view(cfg).topic,rename.friendlyName);
  assert.equal(published.filter(e => e.topic === config && !e.text).length,1);
});

test("friendly names validate before changes and preserve settings on disconnect and write failure", async t => {
  const {service, configure, tick, clients, published, build, file} = fixture(t);
  const rename = friendlyName => configure({friendlyName, updateEntityIds:false});
  for (const invalid of ["", " ", " padded", "x\n", "\u0000", "x".repeat(65), false, {}, "homeassistant",
    cfg.topic, "bad/topic", "#", "+", 1])
    assert.equal((await rename(invalid)).code, 400);
  for (const invalid of [{name:"Hall", topic:"hall"}, {friendlyName:"Hall"}, {friendlyName:"Hall",updateEntityIds:1},
    {friendlyName:"Hall",updateEntityIds:false,control:true}])
    assert.equal((await configure(invalid)).code, 400);
  assert.equal(fs.existsSync(file), false);
  await rename("entry");
  tick();
  assert.equal(clients.length, 0);
  await configure(enabled);
  tick();
  const c = clients[0];
  c.open();
  assert.equal(service.view(cfg).connected, true);
  c.connected = false;
  c.emit("close");
  assert.equal(service.view(cfg).connected, false);
  assert.equal(service.view(cfg).failed, true);
  assert.equal((await rename("Bedroom")).code, 409);
  assert.equal(build().view(cfg).topic,"entry");
  c.open();
  assert.equal(service.view(cfg).failed, false);
  assert.equal(JSON.parse(published.at(-2).text).name,"entry");
  assert.ok(!published.some(entry => entry.topic.startsWith("homeassistant/")));
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  await assert.rejects(rename("Bedroom"));
  assert.equal(service.view(cfg).topic, "entry");
  assert.ok(c.connected);
});

test("discovery monitors firmware without granting MQTT restart or install access", async t => {
  const {configure, topic, tick, clients, calls, published, updateSchedule} = fixture(t);
  const config = "homeassistant/device/" + topic + "/config";
  const components = () => JSON.parse(published.findLast(e => e.topic === config).text).components;
  const state = () => JSON.parse(published.findLast(e => e.topic === topic + "/state").text);
  const command = key => topic + "/set/" + key;
  await configure(full);
  tick();
  clients[0].open();
  const monitor = components().install_firmware;
  assert.equal(monitor.platform, "update");
  assert.equal(monitor.device_class, "firmware");
  assert.equal(monitor.command_topic, undefined);
  assert.equal(components().restart, undefined);
  assert.equal(state().firmware.installed_version, state().system.versions.bridge);
  assert.equal(state().firmware.latest_version, undefined);
  updateSchedule.system.offer = {version:"v1.3.0", url:"https://example.test/release"};
  tick();
  assert.equal(state().firmware.latest_version,"v1.3.0");
  assert.equal(state().firmware.release_url,updateSchedule.system.offer.url);
  clients[0].message(command("restart"),"PRESS");
  clients[0].message(command("install_firmware"),"INSTALL");
  assert.equal(calls.length, 0);
  await configure({...full,maintenance:true});
  tick();
  const c = clients[1];
  c.open();
  const items = components();
  assert.equal(items.install_firmware.unique_id,monitor.unique_id);
  for (const [key, route] of [["restart","/reboot"],["restart_z2m","/restart"],["install_firmware","/firmware/install"]]) {
    const item = items[key];
    assert.equal(item.command_topic,command(key));
    assert.ok(c.topics.includes(command(key)));
    const payload = item.payload_install || item.payload_press;
    assert.equal(payload, key === "install_firmware" ? "INSTALL" : "PRESS");
    const count = calls.length;
    c.message(command(key),payload,true);
    c.emit("message",command(key),Buffer.from(payload),{dup:true});
    for (const invalid of ["ON","1","",payload.toLowerCase(),payload + " "]) c.message(command(key),invalid);
    assert.equal(calls.length, count);
    c.message(command(key),payload);
    assert.deepEqual(calls.at(-1),{route,payload:{}});
    assert.equal(calls.length,count + 1);
    assert.equal(published.at(-1).options.retain,false);
  }
  updateSchedule.system.running = true;
  updateSchedule.system.request = "downloading";
  tick();
  assert.equal(state().firmware.in_progress,true);
  assert.equal(state().updates.system.request,"downloading");
  await configure(full);
  assert.deepEqual(components().restart,{platform:"button"});
  assert.equal(components().install_firmware.command_topic,undefined);
  tick();
  clients[2].open();
  assert.equal(components().restart,undefined);
  assert.ok(!clients[2].topics.includes(command("restart")));
  c.message(command("restart"),"PRESS");
  assert.equal(calls.length,3);
});
