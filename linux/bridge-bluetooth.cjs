// BlueZ 5.85 talks to hci0 through the kernel management socket as root.
// The radio supervisor owns this controller. Do not start bluetoothd alongside it.
"use strict";
const { execFile, spawn } = require("node:child_process");
const { advertisements, registry } = require("./bthome.cjs");
const { existsSync } = require("node:fs");
const { setTimeout: sleep } = require("node:timers/promises");
const { promisify } = require("node:util");
const exec = promisify(execFile);

// btmgmt only prints EIR length and name. Listen to the same scan through
// BlueZ's raw HCI reader. Never write a trace or include it in an exception.
function capture() {
  const child = spawn("/usr/bin/hcidump", ["-i", "hci0", "-R"], {
    stdio:["ignore", "pipe", "ignore"], timeout:12000, killSignal:"SIGKILL",
    env:{LC_ALL:"C", PATH:"/usr/bin:/bin"},
  });
  let dump = "", failed = false;
  child.stdout.setEncoding("ascii");
  child.stdout.on("data", chunk => {
    if (dump.length + chunk.length <= 1024 * 1024) dump += chunk;
    else { failed = true; child.kill(); }
  });
  child.on("error", () => { failed = true; });
  const closed = new Promise(resolve => {
    child.once("close", (_, signal) => resolve(signal));
  });
  return async () => {
    child.kill();
    return await closed === "SIGTERM" && !failed ? advertisements(dump) : null;
  };
}

async function btmgmt(...args) {
  const scan = args[0] === "find";
  const options = ["--index", "0"];
  if (scan) options.push("--timeout", "5");
  try {
    const { stdout } = await exec("/usr/bin/btmgmt", [...options, ...args], {
      timeout: scan ? 7500 : 4000,
      killSignal: "SIGKILL",
      maxBuffer: 512 * 1024,
      env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
    });
    return stdout;
  } catch {
    // execFile errors can include the entire scan, including private names.
    throw Error("Bluetooth command failed or timed out");
  }
}

function devices(output) {
  const lines = output.split(/\r?\n/);
  const seen = new Map();
  for (const [i, line] of lines.entries()) {
    // BlueZ prints a separate AD flags line and then a name or EIR length.
    const match = /^hci0 dev_found: ((?:[0-9a-f]{2}:){5}[0-9a-f]{2}) type LE (?:Public|Random) rssi (-?\d+) flags 0x[0-9a-f]+ *$/i.exec(line);
    if (!match) continue;
    const address = match[1].toUpperCase();
    const rssi = Number(match[2]);
    if (rssi < -127 || rssi > 20) continue; // 127 means unavailable
    const next = lines[i + 1]?.startsWith("AD flags ") ? i + 2 : i + 1;
    const name = lines[next]?.startsWith("name ")
      ? lines[next].slice(5, 85).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim()
      : "";
    const old = seen.get(address);
    seen.set(address, {
      address, name: name || old?.name || "", rssi: Math.max(rssi, old?.rssi ?? -127),
    });
  }
  return [...seen.values()].sort((a, b) => b.rssi - a.rssi).slice(0, 64);
}

const unsafe = ["discoverable", "connectable", "bondable", "advertising"];
const safe = (settings) => !unsafe.some((flag) => settings.has(flag));
function controller(run, present, listen) {
  let busy = false;
  const exclusive = (work) => async (...args) => {
    if (busy) throw Error("Bluetooth busy");
    busy = true;
    try { return await work(...args); }
    finally { busy = false; }
  };
  async function info() {
    const output = await run("info");
    const settings = /^[ \t]*current settings:([^\r\n]*)/m.exec(output);
    if (!settings || !/^hci0:[ \t]+Primary controller/m.test(output))
      throw Error("Bluetooth controller unavailable");
    return new Set(settings[1].trim().split(/\s+/));
  }
  async function isEnabled() {
    return present() && (await info()).has("powered");
  }
  async function disable() {
    if (await isEnabled()) {
      await run("power", "off");
      if (await isEnabled()) throw Error("Bluetooth did not switch off");
    }
    return false;
  }
  async function enable() {
    // USB registration can precede hci0 becoming usable by the kernel.
    let settings;
    const deadline = performance.now() + 3000;
    while (performance.now() < deadline) {
      if (present()) {
        try { settings = await info(); break; }
        catch { /* Wait briefly for the MGMT interface. */ }
      }
      await sleep(250);
    }
    if (!settings) throw Error("Bluetooth controller unavailable");
    if (settings.has("powered") && (!safe(settings) || !settings.has("le"))) {
      await disable();
      settings = await info();
    }
    for (const flag of unsafe) {
      if (settings.has(flag)) await run(flag === "discoverable" ? "discov" : flag, "off");
    }
    if (!settings.has("le")) await run("le", "on");
    // btmgmt can return exit code zero even for an unsuccessful command.
    settings = await info();
    if (!safe(settings) || !settings.has("le"))
      throw Error("Could not configure Bluetooth for scanning only");
    try {
      if (!settings.has("powered")) await run("power", "on");
      settings = await info();
      if (!settings.has("powered") || !safe(settings) || !settings.has("le"))
        throw Error("Bluetooth activation failed");
    } catch (error) {
      await run("power", "off").catch(() => {});
      throw error;
    }
    return true;
  }
  async function scan(observe) {
    if (!present()) throw Error("Bluetooth controller unavailable");
    const settings = await info();
    if (!settings.has("powered") || !safe(settings) || !settings.has("le"))
      throw Error("Enable Bluetooth before scanning");
    let output, packets;
    const finish = observe && listen?.();
    try {
      output = await run("find", "-l");
    } finally {
      // The command timeout ends the client, not necessarily kernel discovery.
      try {
        if (!output || /^Discovery started$/m.test(output)) await run("stop-find", "-l");
      } finally { if (finish) packets = await finish(); }
    }
    if (!/^Discovery started$/m.test(output)) throw Error("BLE scan did not start");
    if (finish) observe(packets);
    return devices(output);
  }
  return { isEnabled, enable: exclusive(enable), disable: exclusive(disable), scan: exclusive(scan) };
}

module.exports = {
  ...controller(btmgmt, () => existsSync("/sys/class/bluetooth/hci0"), capture),
  controller, registry,
};
