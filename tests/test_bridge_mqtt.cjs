"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { create } = require("../linux/bridge-mqtt.cjs");

const cfg = {local:false, server:"mqtts://private:8883", user:"private", password:"private", topic:"mesh"};
const enabled = {enabled:true, discovery:false, control:false};
const full = {enabled:true, discovery:true, control:true};
const off = {enabled:false, discovery:false, control:false};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-bridge-mqtt-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const calls = [], clients = [], published = [];
  let time = 0;
  const panel = {led:true, key:true, voice:true, speaker:true, feedback:true, light:true, volume:70, enrollment:"private"};
  const status = () => ({panel, phase:"Running", temp:33, release:"v1.2.2-beta.6", config:cfg, logs:["private"],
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
      panel[payload.action] = payload.volume ?? payload.enabled;
      send(200);
    }});
  const service = build(), topic = service.view(cfg).topic;
  const tick = (elapsed = 0) => { time += elapsed; service.tick(cfg,status()); };
  const configure = data => service.configure(cfg,data,(code,message) => ({code,message}));
  return {file, configure, tick, build, service, topic, published, clients, calls, panel};
}

test("MQTT is opt-in and saved for the selected broker only", async t => {
  const {service, configure, tick, topic, clients, published, file, build} = fixture(t);
  tick();
  assert.equal(clients.length, 0);
  for (const bad of [null, {}, {...off,discovery:true}, {...off,control:true},
    {...enabled,control:1}, {...enabled,topic:"bad"}])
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
  assert.equal(published.findLast(item => item.topic === config).text, "");
  tick();
  clients[1].open();
  const payload = JSON.parse(published.findLast(item => item.topic === config).text);
  assert.deepEqual(payload.device.identifiers, [topic]);
  assert.equal(payload.origin.name,"SolioBridge");
  assert.equal(payload.state_topic,topic + "/state");
  assert.deepEqual(payload.availability, [{topic:topic + "/availability"}]);
  assert.equal(payload.components.volume.platform, "number");
  assert.equal(payload.components.light.platform, "switch");
  assert.equal(payload.components.feedback.command_topic, topic + "/set/feedback");
  const ids = Object.values(payload.components).map(entry => entry.unique_id);
  assert.equal(new Set(ids).size, 10);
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
  const name = "K\u00fcche";
  await configure(full);
  tick();
  clients[0].open();
  const original = announced();
  assert.equal(original.device.name, "SolioBridge " + topic.slice(-6));
  assert.equal((await configure({name, topic})).code, 200);
  assert.equal(announced().device.name, name);
  assert.equal(state(topic).name, name);
  assert.equal(clients[0].connected, true);
  assert.equal(build().view(cfg).name, name);
  const moved = "kitchen_1";
  assert.equal((await configure({name, topic:moved})).code, 200);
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
  assert.equal(updated.state_topic, moved + "/state");
  assert.equal(updated.availability[0].topic, moved + "/availability");
  assert.equal(updated.components.light.command_topic, moved + "/set/light");
  assert.ok(c.topics.includes(moved + "/set/volume"));
  assert.equal(state(moved).name, name);
  c.message(topic + "/set/light","OFF");
  assert.equal(calls.length, 0);
  c.message(moved + "/set/light","OFF");
  assert.equal(calls.length, 1);
  await configure(off);
  assert.equal(build().view(cfg).topic, moved);
  assert.equal(service.view(cfg).name, name);
});

test("identity validation, disconnected moves, and reconnects preserve saved settings", async t => {
  const {service, configure, tick, topic, clients, published, build, file} = fixture(t);
  const name = "Entrance";
  for (const invalid of ["", " ", " padded", "x\n", "\u0000", "x".repeat(49), false, {}])
    assert.equal((await configure({name:invalid,topic})).code, 400);
  for (const invalid of ["", "x".repeat(65), "homeassistant", cfg.topic, "bad/topic", "#", "+", "a b", 1])
    assert.equal((await configure({name,topic:invalid})).code, 400);
  assert.equal((await configure({name,topic,enabled:true})).code, 400);
  assert.equal(fs.existsSync(file), false);
  await configure({name,topic:"entry"});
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
  assert.equal((await configure({name,topic})).code, 409);
  assert.equal(build().view(cfg).topic,"entry");
  await configure({name:"New",topic:"entry"});
  c.open();
  assert.equal(service.view(cfg).failed, false);
  assert.equal(JSON.parse(published.at(-2).text).name,"New");
  assert.ok(!published.some(entry => entry.topic.startsWith("homeassistant/")));
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  await assert.rejects(configure({name,topic}));
  assert.equal(service.view(cfg).name, "New");
  assert.ok(c.connected);
});
