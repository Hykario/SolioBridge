const { test } = require("node:test");
const assert = require("node:assert/strict");
const { controller, keyEvents, indicator, panelAddress, addressAudio } = require("../linux/panel.cjs");

test("Corrupt settings keep physical reset available without starting enrollment or services", async () => {
  const { readFileSync } = require("node:fs");
  const { runInNewContext } = require("node:vm");
  const script = readFileSync(require.resolve("../linux/manager.cjs"), "utf8");
  for (const broken of ["admin", "gateway"]) {
    let panel, warning, written;
    const marker = "/run/bridge-control/factory-reset";
    const fs = {
      existsSync: (path) => ["/etc/bridge-board", "/etc/bridge-web", "/run/bridge-persistent",
        "/data/app/" + broken + ".json"].includes(path),
      readFileSync: (path) => path === "/proc/cmdline" ? "" : "{",
      writeFileSync: (path, data, options) => {
        assert.equal(path, marker + ".new");
        assert.equal(options.mode, 0o600);
        assert.equal(data, "1");
        written = path;
      },
      renameSync: (from, to) => { assert.equal(written, from); written = to; },
      openSync() {}, fsyncSync() {}, closeSync() {},
    };
    const load = (name) => {
      if (name === "node:fs") return fs;
      if (name === "./gateway-broker.cjs") return require("../linux/gateway-broker.cjs");
      if (name === "./gateway-settings.cjs") return require("../linux/gateway-settings.cjs");
      if (name === "./snapshot.cjs") return { store: () => ({ finish() {} }) };
      if (name === "./panel.cjs") return { start(opts) { panel = opts; } };
      if (name === "./owner.cjs") {
        const source = readFileSync(require.resolve("../linux/owner.cjs"), "utf8");
        const module = {};
        runInNewContext(source, { require:load, module });
        return module.exports;
      }
      if (["node:path", "node:crypto", "node:util"].includes(name)) return require(name);
      return {};
    };
    runInNewContext("(function(){\n" + script + "\n})()", {
      require:load, clearTimeout, console:{error: (message) => { warning = message; }},
    });
    assert.match(warning, /physical reset/);
    assert.equal(panel.enrollment, undefined);
    assert.equal(written, undefined);
    await panel.factoryReset();
    assert.equal(written, marker);
  }
});

test("A complete active-low click is required, including after opening the device", () => {
  const presses = [];
  const onEvent = keyEvents((ms) => presses.push(ms));
  function send(time, value, code = 108, type = 1) {
    const buf = Buffer.alloc(24);
    buf.writeBigInt64LE(BigInt(Math.floor(time / 1000)), 0);
    buf.writeBigInt64LE(BigInt(time % 1000) * 1000n, 8);
    buf.writeUInt16LE(type, 16);
    buf.writeUInt16LE(code, 18);
    buf.writeInt32LE(value, 20);
    onEvent(buf);
  }
  send(0, 1);
  send(10, 0, 42);
  send(80, 1);
  send(90, 0, 108, 0);
  send(120, 1);
  send(121, 0);
  send(129, 1);
  assert.deepEqual(presses, []);
  send(900, 0);
  send(1030, 1);
  send(1050, 1);
  send(1330, 0);
  send(1400, 2);
  send(1440, 0);
  send(3330, 1);
  assert.deepEqual(presses, [130, 2000]);
});

test("Green requires a running gateway and its broker", () => {
  assert.equal(indicator("Running", true), "green");
  assert.equal(indicator("Running", false), "red");
  for (const phase of ["Starting", "Setup ready", "Opening radio"])
    assert.equal(indicator(phase, true), "amber");
  for (const phase of ["Stopped", "Configuration error", "Restart limit", "Retry in 30s"])
    assert.equal(indicator(phase, true), "red");
});

const { setImmediate: settle } = require("node:timers/promises");
function fixture(options = {}, hardware = {}) {
  let time = 0, resets = 0;
  const sounds = [], saved = [];
  const panel = controller({
    gateway: () => "green", log() {}, write: (_, data) => saved.push(JSON.parse(data)),
    factoryReset: async () => { resets++; }, ...options,
  }, {
    settings: { light: true, feedback: true },
    now: () => time, led: true, key: true, speaker: true, voice: true,
    setColor() {}, playSound: async (name) => { sounds.push(name); }, ...hardware,
  });
  function key(value, stamp = time, type = 1, code = 108) {
    const b = Buffer.alloc(24);
    b.writeBigInt64LE(BigInt(Math.floor(stamp / 1000)), 0);
    b.writeBigInt64LE(BigInt(stamp % 1000) * 1000n, 8);
    b.writeUInt16LE(type, 16);
    b.writeUInt16LE(code, 18);
    b.writeInt32LE(value, 20);
    panel.event(b);
  }
  function advance(ms) {
    while (ms > 0) {
      const step = Math.min(75, ms);
      ms -= step;
      time += step;
      panel.tick();
    }
  }
  function press(ms) { key(0); advance(ms); key(1); }
  const action = (action, enabled) => panel.handle({ action, enabled }, code => code);
  panel.tick();
  return { ...panel, advance, key, press, action, saved, sounds, resets: () => resets,
    time: () => time, lost: () => key(0, time, 0, 3) };
}

test("A tap speaks the IP only when enabled. RGB cycling requires a dashboard test", async () => {
  const p = fixture();
  p.key(1); // initial release
  p.advance(600);
  p.press(100);
  assert.equal(p.status().color, "green");
  assert.equal(p.status().testing, false);
  assert.deepEqual(p.sounds, ["address"]);
  await settle();
  assert.equal(await p.action("feedback", false), 200);
  p.advance(2000);
  p.press(140);
  assert.deepEqual(p.sounds, ["address"]);
  assert.equal(await p.action("cycle"), 200);
  for (const [ms, color] of [[0, "red"], [1320, "green"], [1320, "blue"], [1320, "green"]]) {
    p.advance(ms);
    assert.equal(p.status().color, color);
  }
  assert.equal(p.status().testing, false);
});

test("The announcement follows live Ethernet, Wi-Fi and setup leases in order", () => {
  const interfaces = {}, files = {};
  const read = path => {
    if (!Object.hasOwn(files, path)) throw Error("missing");
    return files[path];
  };
  for (const [dev, address] of [["eth0", "10.0.0.5"], ["wlan0", "10.0.0.7"], ["setup0", "192.168.4.1"]]) {
    interfaces[dev] = [{family: "IPv6", address: "::1"}, {family: "IPv4", address}];
    files["/run/lease-" + dev] = address + "\n";
    files["/sys/class/net/" + dev + "/carrier"] = "1\n";
  }
  assert.equal(panelAddress(interfaces, read), "10.0.0.5");
  files["/sys/class/net/eth0/carrier"] = "0";
  assert.equal(panelAddress(interfaces, read), "10.0.0.7");
  files["/run/lease-wlan0"] = "10.0.0.8";
  assert.equal(panelAddress(interfaces, read), "192.168.4.1");
  delete files["/run/lease-setup0"];
  assert.equal(panelAddress(interfaces, read), undefined);
  interfaces.wlan0[1].address = "10.0.0.8";
  assert.equal(panelAddress(interfaces, read), "10.0.0.8");
});

test("IP speech streams only PCM in digit order with pauses around each dot", () => {
  const names = [];
  function read(path) {
    names.push(path.match(/^\/usr\/lib\/bridge\/voice\/(\w+)\.wav$/)[1]);
    return Buffer.concat([Buffer.alloc(44, 255), Buffer.alloc(4, names.length)]);
  }
  const pcm = addressAudio("192.0.2.105", read);
  assert.deepEqual(names, ["address", "1", "9", "2", "dot", "0", "dot", "2", "dot", "1", "0", "5"]);
  assert.equal(pcm.length, names.length * 4 + 6 * 19200);
  assert.deepEqual(pcm.filter(Boolean), Buffer.concat(names.map((_, i) => Buffer.alloc(4, i+1))));
  for (const value of [undefined, "::1", "999.1.1.1", "../test"]) {
    names.length = 0;
    addressAudio(value, read);
    assert.deepEqual(names, ["offline"]);
  }
});

test("Only a short tap speaks. Mute or pending approval interrupts a reading", async () => {
  for (const interrupt of ["mute", "pending"]) {
    let mode = "", playing;
    const calls = [];
    const p = fixture({enrollment: () => mode}, {
      settings: {volume: 50},
      playSound(name, signal, volume) {
        calls.push([name, volume]);
        if (name === "address") {
          playing = signal;
          return new Promise(resolve => { signal.addEventListener("abort", resolve, { once: true }); });
        }
      },
    });
    p.advance(600);
    p.press(1000);
    p.advance(200);
    assert.deepEqual(calls, []);
    p.press(120);
    p.advance(200);
    p.press(120);
    assert.deepEqual(calls, [["address", 50]]);
    if (interrupt === "mute") await p.handle({action:"volume", volume:0}, code => code);
    else mode = "pending";
    p.advance(400);
    await settle();
    assert.equal(playing.aborted, true);
    p.press(100);
    await settle();
    assert.deepEqual(calls.map(c => c[0]), interrupt === "mute" ? ["address"] : ["address", "pending"]);
  }
});

test("A hold toggles the light only between two and five seconds", () => {
  const p = fixture();
  p.advance(600);
  p.press(1999);
  p.advance(200);
  p.press(2000);
  assert.equal(p.status().color, "off");
  p.advance(200);
  p.press(4999);
  assert.equal(p.status().light, true);
  p.advance(200);
  p.press(5000);
  assert.deepEqual(p.saved.map(x => x.light), [false, true]);
  assert.equal(p.status().reset, "idle");
  assert.equal(p.resets(), 0);
});

test("Hold, release, distinct short press resets once. Panel requests cannot confirm", async () => {
  const p = fixture();
  p.advance(600);
  assert.equal(await p.action("cycle"), 200);
  p.key(0);
  p.advance(5000);
  assert.deepEqual([p.status().reset, p.status().color, p.status().testing], ["holding", "amber", false]);
  assert.deepEqual(p.sounds, ["holding"]);
  await settle();
  p.advance(5000);
  assert.equal(p.status().reset, "release");
  assert.equal(p.status().color, "red");
  p.advance(250);
  assert.equal(p.status().color, "off");
  p.key(0); // repeated key-down and auto-repeat cannot confirm
  p.key(2);
  p.key(1);
  assert.equal(p.status().reset, "confirm");
  await settle();
  assert.deepEqual(p.sounds, ["holding", "release"]);
  for (const action of ["light", "feedback", "cycle", "beep", "reset"])
    assert.equal(await p.action(action, true), 409);
  p.advance(110);
  p.press(50); // bounce
  assert.equal(p.resets(), 0);
  assert.equal(p.status().reset, "confirm");
  p.advance(340);
  p.press(100);
  p.advance(500);
  p.press(100);
  await settle();
  assert.equal(p.status().reset, "resetting");
  assert.equal(p.resets(), 1);
  assert.equal(p.sounds.at(-1), "resetting");
});

test("Releasing early or missing the 15 second window cancels reset", async () => {
  for (const mode of ["early", "expired", "late-release", "long", "lost", "disconnect"]) {
    const p = fixture();
    p.advance(600);
    p.press(mode === "early" ? 9999 : 10100);
    if (mode === "expired") p.advance(15000);
    if (mode === "late-release") { p.advance(14950); p.press(100); }
    if (mode === "long") { p.advance(500); p.press(1000); }
    if (mode === "lost") p.lost();
    if (mode === "disconnect") p.disconnect();
    await settle();
    assert.equal(p.status().reset, "idle", mode);
    assert.equal(p.resets(), 0);
    assert.equal(p.sounds.at(-1), "cancelled");
    assert.equal(p.saved.length, 0);
  }
});

test("A stuck key, boot press, stale timestamps or missing callback cannot reset", async () => {
  for (const mode of ["held-at-boot", "stuck", "clock", "unavailable"]) {
    const p = fixture(mode === "unavailable" ? {factoryReset: undefined} : {});
    if (mode !== "held-at-boot") p.advance(600);
    p.key(0);
    p.advance(mode === "stuck" ? 26000 : 11000);
    p.key(1, p.time() + (mode === "clock" ? 2000 : 0));
    p.advance(500);
    p.press(140);
    await settle();
    assert.equal(p.status().reset, "idle", mode);
    assert.equal(p.resets(), 0);
    assert.equal(p.saved.length, 0);
  }
});

test("Reset warning overrides muted tap and disabled light, failed reset returns to idle", async () => {
  const p = fixture({factoryReset: async () => { throw Error("busy"); }},
    {settings: { light: false, feedback: false }});
  p.advance(600);
  assert.equal(p.status().color, "off");
  p.key(0);
  p.advance(5000);
  assert.equal(p.status().color, "amber");
  p.advance(5100);
  p.key(1);
  p.advance(1000);
  p.press(120);
  await settle();
  assert.equal(p.sounds.at(-1), "failed");
  assert.equal(p.status().reset, "idle");
  p.advance(1400);
  assert.equal(p.status().color, "off");
});

test("Only a new tap during pending enrollment can approve a browser", async () => {
  let mode = "new", count = 0, pressedAt;
  const p = fixture({
    enrollment: () => mode,
    claim: (start) => { count++; pressedAt = start; mode = ""; return true; },
  });
  p.advance(600);
  assert.equal(p.status().color, "blue");
  p.key(0);
  mode = "pending";
  p.advance(100);
  p.key(1);
  p.advance(400);
  await settle();
  assert.equal(count, 0);
  assert.equal(await p.action("cycle"), 409);
  assert.equal(p.status().enrollment, "pending");
  assert.deepEqual(p.sounds, ["new", "pending"]);
  const before = p.time();
  p.press(150);
  await settle();
  assert.equal(pressedAt, before);
  assert.equal(count, 1);
  assert.equal(p.sounds.at(-1), "claimed");
  p.advance(2000);
  assert.equal(p.status().color, "green");
});

test("A reset confirmation cannot also approve a pending browser", async () => {
  let claims = 0;
  const p = fixture({enrollment: () => "pending", claim() { claims++; return true; }});
  p.advance(600);
  p.press(10000);
  p.advance(500);
  p.press(100);
  await settle();
  assert.equal(p.resets(), 1);
  assert.equal(claims, 0);
});

test("Stored volume limits apply to prompts and feedback. Muting preserves visual cues", async () => {
  const values = [], playSound = async (name, _, volume) => { values.push([name, volume]); };
  const p = fixture({}, {playSound});
  for (let volume = 1; volume <= 100; volume++) {
    assert.equal(await p.handle({action:"volume",volume}, code=>code),200);
    p.advance(1600);
    assert.equal(await p.action("beep"),200);
    assert.deepEqual(values.at(-1),["play",volume]);
  }
  for (const volume of [-1, 0.1, 101, "70", null, true, undefined])
    assert.equal(await p.handle({action:"volume",volume},code=>code),400);
  assert.equal(await p.action("muted",true),400);
  assert.equal(await p.handle({action:"volume",volume:0},code=>code),200);
  p.advance(1600);
  assert.equal(await p.action("beep"),409);
  assert.deepEqual(p.saved.at(-1), {light:true, feedback:true, volume:0});
  const reboot = fixture({enrollment:()=>"pending"}, {settings:p.saved.at(-1),playSound});
  assert.equal(reboot.status().volume,0);
  assert.equal(reboot.status().color,"blue");
  reboot.advance(600);
  reboot.key(0);
  reboot.advance(10500);
  assert.equal(reboot.status().reset,"release");
  await settle();
  assert.equal(values.length,100);
});
