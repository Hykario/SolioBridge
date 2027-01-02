// Offline tests. The supervisor fixture uses in-memory files and no interfaces.
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { networks, profile, supplicant, wantAP, negotiated } = require("../linux/wifi.cjs");

function row(ssid, level = -60, flags = "[ESS]", frequency = 2412) {
  return ["02:01:02:03:04:05", frequency, level, flags, ssid].join("\t");
}

test("Scan decoding preserves escaped UTF-8 bytes, quotes, backslashes and spaces", () => {
  const output = [
    "bssid / frequency / signal level / flags / ssid",
    row(' Caf\\xc3\\xa9 \\"1\\" \\\\ ', -50, "[WPA2-PSK-CCMP][ESS]"),
    row("literal\\\\x20", -63),
    row("\\xf0\\x9f\\x8c\\x90", -54, "[RSN-SAE-CCMP][ESS]", 5180),
  ].join("\r\n");
  assert.deepEqual(networks(output), [
    { ssid: ' Café "1" \\ ', signal: -50, security: "WPA2" },
    { ssid: "🌐", signal: -54, security: "WPA3" },
    { ssid: "literal\\x20", signal: -63, security: "Open" },
  ]);
});

test("Scan skips hidden, invalid, oversized and control-character SSIDs", () => {
  const output = [
    "", "\\x00", "\\xff", "bad\\nname", "tab\\tname", "\\r", "\\e", "\\x7f",
    "a".repeat(33), "\\xc3\\xa9".repeat(17),
  ].map((s) => row(s));
  output.push(row("missing RSSI", ""), row("bad RSSI", "unknown"),
    row("bad frequency", -20, "[ESS]", 0), row("extra\tcolumn"));
  assert.deepEqual(networks(output.join("\n")), []);
});

test("Group only identical SSID and security, preserving the strongest signal", () => {
  const output = [
    row("Same", -75, "[RSN-PSK-CCMP][ESS]"),
    row("Same", -30, "[WPA2-PSK-CCMP][ESS]", 5180),
    row("Same", -82, "[WPA2-PSK-CCMP][ESS]"),
    row("Same", -72, "[WPA2-SAE-CCMP][ESS]"),
    row("Same", -50),
  ];
  assert.deepEqual(networks(output.join("\n")), [
    { ssid: "Same", signal: -30, security: "WPA2" },
    { ssid: "Same", signal: -50, security: "Open" },
    { ssid: "Same", signal: -72, security: "WPA3" },
  ]);
  const many = Array.from({ length: 95 }, (_, i) => row("AP" + i, -100 + i));
  const result = networks(many.join("\n"));
  assert.equal(result.length, 80);
  assert.equal(result[0].ssid, "AP94");
  assert.equal(result.at(-1).ssid, "AP15");
});

test("Unsupported security is never offered as Open", () => {
  for (const flag of ["WPA-PSK-TKIP", "WPA2-EAP-CCMP", "WEP", "OWE", "PRIVACY", "DPP", "WAPI"]) {
    const [result] = networks(row("Protected", -40, "[" + flag + "][ESS]"));
    assert.equal(result.security, "Unsupported", flag);
    assert.throws(() => profile({ ...result, password: "" }));
  }
});

test("WPA2 derives a per-SSID key and accepts a raw 64-digit PSK", () => {
  const request = { ssid: 'Fixture "#1"\\', security: "WPA2", password: "example fixture only" };
  const saved = profile(request);
  assert.match(saved.key, /^[a-f0-9]{64}$/);
  assert.equal(saved.key, profile(request).key);
  assert.notEqual(saved.key, profile({ ...request, ssid: "Other" }).key);
  assert.equal(profile({ ...request, password: "AC".repeat(32) }).key, "AC".repeat(32));
  const text = supplicant(saved);
  assert.ok(!JSON.stringify(saved).includes(request.password));
  assert.ok(!text.includes(request.password));
  assert.ok(!text.includes(request.ssid));
  assert.ok(text.includes("\nssid=" + Buffer.from(request.ssid).toString("hex") + "\n"));
  assert.ok(text.includes("\nkey_mgmt=WPA-PSK\nproto=RSN\npsk=" + saved.key + "\n"));
});

test("Open and SAE configurations have distinct authentication requirements", () => {
  const saved = profile({ ssid: "Guest", security: "Open", password: "" });
  assert.deepEqual(saved, { ssid: "Guest", security: "Open" });
  assert.match(supplicant(saved), /^key_mgmt=NONE$/m);
  assert.doesNotMatch(supplicant(saved), /psk=|sae_password=/);
  const sae = profile({ ssid: "Guest", security: "WPA3", password: "temporary test value" });
  assert.match(supplicant(sae), /^key_mgmt=SAE\nieee80211w=2\nsae_password=/m);
  assert.doesNotMatch(supplicant(sae), /key_mgmt=NONE|WPA-PSK/);
  assert.match(supplicant(null), /^update_config=0$/m);
  assert.doesNotMatch(supplicant(null), /network=\{/);
});

test("Transition-mode scans offer explicit WPA3 and WPA2 without an SAE downgrade", () => {
  for (const flags of ["[WPA2-PSK+SAE-CCMP][ESS]", "[RSN-SAE+PSK-CCMP][ESS]",
    "[WPA2-PSK-CCMP][RSN-SAE-CCMP][ESS]"]) {
    const choices = networks(row("Fixture", -50, flags));
    assert.deepEqual(choices.map(n => n.security), ["WPA3", "WPA2"]);
    const password = 'é# "sample" \\ pass';
    const text = supplicant(profile({ ...choices[0], password }));
    assert.match(text, /^sae_pwe=2$/m);
    assert.match(text, /^key_mgmt=SAE\nieee80211w=2$/m);
    assert.ok(text.includes("sae_password=" + Buffer.from(password).toString("hex") + "\n"));
    assert.doesNotMatch(text, /WPA-PSK|sample/);
  }
  assert.equal(negotiated("key_mgmt=SAE\nwpa_state=COMPLETED"), "WPA3");
  assert.equal(negotiated("key_mgmt=WPA2-PSK\nwpa_state=COMPLETED"), "WPA2");
  assert.equal(negotiated("key_mgmt=NONE"), "Open");
  assert.equal(negotiated("unknown"), "");
});

test("Validate UTF-8 byte lengths and reject malformed or multiline settings", () => {
  const valid = { ssid: "é".repeat(16), security: "WPA2", password: "é".repeat(4) };
  assert.doesNotThrow(() => supplicant(profile(valid)));
  assert.doesNotThrow(() => profile({ ...valid, password: "a".repeat(63) }));
  for (const ssid of [null, "", 42, "a\nb", "\0", "x\r", "é".repeat(17)]) {
    assert.throws(() => profile({ ...valid, ssid }));
    assert.throws(() => supplicant({ ssid, security: "Open" }));
  }
  for (const password of [null, 8, "", "1234567", "1234567\n", "a\rnetwork={", "é".repeat(32)]) {
    for (const security of ["WPA2", "WPA3"]) {
      assert.throws(() => profile({ ...valid, password, security }));
      assert.throws(() => supplicant({ ssid: valid.ssid, key: password, security }));
    }
  }
  for (const security of ["Open", "Unsupported", "WEP", "wpa2", null])
    assert.throws(() => profile({ ...valid, security }));
});

test("Setup AP waits for station reconnect and never competes with a working uplink", () => {
  for (const [saved, wait] of [[null, 8000], [{ ssid: "Saved" }, 35000]]) {
    assert.equal(wantAP(true, false, false, wait - 1, saved), false);
    assert.equal(wantAP(true, false, false, wait, saved), true);
    for (const enabled of [false, true])
      for (const wired of [false, true])
        for (const connected of [false, true])
          assert.equal(wantAP(enabled, wired, connected, 90000, saved), enabled && !wired && !connected);
  }
});

test("Supervisor publishes saved Wi-Fi and BTHome identities without credentials or counters", async () => {
  const script = readFileSync(require.resolve("../linux/radio.cjs"), "utf8");
  for (const security of ["WPA2", "WPA3"]) {
    const password = "test only private marker";
    const network = profile({ ssid: "Example", security, password });
    const sensor = { address: "00:00:5E:00:53:55", key: "ba".repeat(16), counter: 1122867 };
    const files = new Map([
      ["/run/bridge-persistent", ""],
      ["/etc/bridge-web/eth0", "00:00:5e:00:53:ae\n"],
      ["/run/private/p8/bridgemax/wireless.json", JSON.stringify({ wifi: true, bluetooth: false, network, sensors: [sensor] })],
    ]);
    const policy = "/sys/devices/system/cpu/cpufreq/policy0/scaling_";
    for (const [name, value] of Object.entries({
      available_frequencies:"200000 600000 1000000 1500000", available_governors:"performance userspace ondemand",
      governor:"userspace", min_freq:"200000", max_freq:"1500000", setspeed:"1500000", cur_freq:"1500000",
    })) files.set(policy + name, value);
    const fs = {
      existsSync: (p) => files.has(p),
      readFileSync: (p) => files.get(p) || "",
      writeFileSync: (p, value) => files.set(p, value),
      renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
      mkdirSync() {}, chownSync() {}, chmodSync() {}, rmSync() {},
      openSync() {}, fsyncSync() {}, closeSync() {},
    };
    const module = {};
    const control = require("../linux/ssh.cjs").control(Buffer.alloc(32));
    let accept, changes = 0;
    const stubs = {
      "node:fs": fs,
      "node:net": { createServer(handler) { accept = handler; return {listen() {}}; } },
      "node:os": {networkInterfaces:() => ({})},
      "node:child_process": { execFile: assert.fail, spawn: assert.fail },
      "./ssh.cjs": {control:() => control, service:() => ({
        status:() => ({enabled:false, root:false}), change() { changes++; return [200, "OK"]; },
      })},
      "./wifi.cjs": require("../linux/wifi.cjs"),
      "./bridge-bluetooth.cjs": require("../linux/bridge-bluetooth.cjs"),
      "./network.cjs": require("../linux/network.cjs"),
      "./cpu-power.cjs": require("../linux/cpu-power.cjs"),
      "node:perf_hooks": require("node:perf_hooks"),
      "./ipv4.cjs": require("../linux/ipv4.cjs"),
    };
    const load = (name) => {
      if (Object.hasOwn(stubs, name)) return stubs[name];
      assert.ok(["node:util", "node:timers/promises", "node:crypto", "node:path"].includes(name));
      return require(name);
    };
    load.main = module;
    await runInNewContext(script, {
      module, require: load, Buffer, setInterval() {}, process: { umask() {}, exit: assert.fail },
    });
    const state = module.exports.status();
    assert.equal(state.ssh.root, false);
    // The local gateway socket cannot be used to grant SSH access directly.
    const submit = data => new Promise(resolve => {
      const peer = new (require("node:events").EventEmitter)();
      peer.setEncoding = peer.setTimeout = () => {};
      peer.end = response => resolve(JSON.parse(response)[0]);
      accept(peer);
      peer.emit("data", JSON.stringify(data) + "\n");
    });
    assert.equal(state.cpu.mode, "performance");
    assert.equal(await submit({action:"cpu", mode:"manual", mhz:300}), 400);
    assert.equal(await submit({action:"cpu", mode:"saving"}), 200);
    assert.equal(module.exports.status().cpu.mode, "saving");
    assert.equal(module.exports.status().cpu.running, false);
    assert.equal(files.get(policy + "governor").trim(), "performance");
    assert.equal(files.get(policy + "max_freq").trim(), "1500000");
    assert.equal((await module.exports.request({action:"gateway-running", running:true}))[0], 400);
    assert.equal(await submit({action:"gateway-running", running:"yes"}), 400);
    assert.equal(await submit({action:"gateway-running", running:true}), 200);
    assert.equal(module.exports.status().cpu.running, true);
    assert.equal(files.get(policy + "min_freq").trim(), "200000");
    assert.equal(files.get(policy + "max_freq").trim(), "1000000");
    assert.equal(files.get("/sys/devices/system/cpu/cpufreq/ondemand/sampling_rate").trim(), "200000");
    const preferences = JSON.parse(files.get("/run/private/p8/bridgemax/wireless.json"));
    assert.deepEqual(preferences.cpu, {mode:"saving"});
    assert.equal(await submit({action:"gateway-running", running:false}), 200);
    assert.equal(files.get(policy + "max_freq").trim(), "1500000");
    assert.equal(module.exports.status().cpu.mode, "saving");
    assert.deepEqual(preferences.network, network);
    const request = {action:"ssh", operation:"root", enabled:true, revision:"one"};
    assert.equal(await submit(request), 403);
    assert.equal(await submit({...control.approve(request), operation:"add"}), 403);
    assert.equal(changes, 0);
    assert.equal(await submit(control.approve(request)), 200);
    assert.equal(changes, 1);
    assert.equal(state.wifi.saved, network.ssid);
    assert.equal(state.wifi.apName, "SolioBridge-Setup-53AE");
    for (const published of [files.get("/run/bridge-wireless.json"), JSON.stringify(state)]) {
      assert.deepEqual(JSON.parse(published).bluetooth.bthome.saved, [{ address: sensor.address, encrypted: true }]);
      for (const secret of [password, network.key, sensor.key]) assert.ok(!published.includes(secret));
      assert.doesNotMatch(published, /"(password|key|psk|sae_password|bindkey|counter)":/);
    }
  }
});
