"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { service } = require("../linux/cpu-power.cjs");
const samplingRate = "/sys/devices/system/cpu/cpufreq/ondemand/sampling_rate";

function bridge(saved) {
  const state = {
    available_governors: "ondemand userspace powersave performance",
    available_frequencies: "200000 400000 600000 1000000 1200000 1500000 1800000",
    min_freq: 200000, max_freq: 1500000, governor: "userspace", setspeed: 1500000,
  };
  const key = path => {
    if (path === samplingRate) {
      assert.equal(state.governor, "ondemand");
      return "sampleUs";
    }
    return path.split("/scaling_")[1];
  };
  const options = {
    saved,
    read: path => String(state[key(path)]),
    write(path, value) {
      const field = key(path);
      if (field === "setspeed") assert.equal(state.governor, "userspace");
      state[field] = field === "governor" ? value.trim() : Number(value);
      if (field === "governor") {
        if (state.governor === "ondemand") state.sampleUs = 10_000;
        else delete state.sampleUs;
      }
      assert.ok(state.min_freq <= state.max_freq);
    },
    save(choice) { options.saved = choice; },
  };
  const boot = () => service(options);
  function start() {
    const cpu = boot();
    cpu?.gatewayRunning(true);
    return cpu;
  }
  return { state, options, boot, start };
}

test("boot and restart use the full clock until Running without rewriting any saved mode", () => {
  for (const [saved, governor, speed] of [
    [{mode:"manual", mhz:200}, "userspace", 200000],
    [{mode:"saving"}, "ondemand", 1000000],
    [{mode:"balanced"}, "ondemand", 1500000],
    [{mode:"performance"}, "performance", 1500000],
  ]) {
    const { state, options, boot } = bridge(saved);
    state.setspeed = 200000;
    options.save = assert.fail;
    const cpu = boot();
    for (let cycle = 0; cycle < 2; cycle++) {
      cpu.gatewayRunning(false);
      assert.equal(cpu.status().running, false);
      assert.equal(cpu.status().mode, saved.mode);
      assert.equal(cpu.status().mhz, saved.mhz);
      assert.equal(state.governor, "performance");
      assert.equal(state.max_freq, 1500000);
      cpu.gatewayRunning(true);
      assert.equal(cpu.status().running, true);
      assert.equal(state.governor, governor);
      assert.equal(governor === "userspace" ? state.setspeed : state.max_freq, speed);
    }
  }
});

test("edits during startup are saved immediately and take effect only after Running", () => {
  const { state, options, boot } = bridge({mode:"saving"});
  const save = options.save;
  options.save = choice => {
    if (choice.mode === "balanced") throw Error("disk full");
    save(choice);
  };
  const cpu = boot();
  assert.equal(cpu.change({mode:"manual", mhz:200})[0], 200);
  assert.deepEqual(options.saved, {mode:"manual", mhz:200});
  assert.equal(state.governor, "performance");
  assert.equal(cpu.change({mode:"balanced"})[0], 503);
  assert.equal(cpu.status().mode, "manual");
  cpu.gatewayRunning(true);
  assert.equal(state.governor, "userspace");
  assert.equal(state.setspeed, 200000);
});

test("failed handoff retains the startup clock and retries the original preference", () => {
  const { state, options, boot } = bridge({mode:"saving"});
  let blocked = true;
  const write = options.write;
  options.write = (path, value) => {
    if (blocked && path === samplingRate) throw Error("transient failure");
    write(path, value);
  };
  const cpu = boot();
  cpu.gatewayRunning(true);
  assert.equal(cpu.status().failed, true);
  assert.equal(state.governor, "performance");
  assert.equal(state.max_freq, 1500000);
  blocked = false;
  cpu.gatewayRunning(true);
  assert.equal(cpu.status().failed, false);
  assert.equal(state.max_freq, 1000000);
  assert.equal(state.sampleUs, 200000);
});

test("performance default, load-based bounds and fixed speed survive a supervisor restart", () => {
  const { state, options, start } = bridge();
  const cpu = start();
  assert.equal(state.governor, "performance");
  assert.equal(options.saved, undefined);
  assert.deepEqual(cpu.status().rates, [200, 400, 600, 1000, 1200, 1500]);
  for (const [mode, floor, ceiling, interval] of [
    ["balanced", 600000, 1500000, 100_000], ["saving", 200000, 1000000, 200_000],
  ]) {
    assert.equal(cpu.change({mode})[0], 200);
    assert.deepEqual([state.governor, state.min_freq, state.max_freq, state.sampleUs],
      ["ondemand", floor, ceiling, interval]);
    assert.deepEqual(cpu.status().ranges[mode], [floor / 1000, ceiling / 1000]);
    state.sampleUs = 10_000;
    assert.equal(start().status().mode, mode);
    assert.equal(state.sampleUs, interval);
  }
  assert.equal(cpu.change({mode:"manual", mhz:1200})[0], 200);
  assert.deepEqual([state.governor, state.min_freq, state.max_freq, state.setspeed],
    ["userspace", 200000, 1500000, 1200000]);
  state.governor = "performance";
  state.setspeed = 1500000;
  assert.equal(start().status().mhz, 1200);
  assert.equal(state.setspeed, 1200000);
  assert.equal(cpu.change({mode:"performance"})[0], 200);
  assert.equal(state.governor, "performance");
  assert.deepEqual(options.saved, {mode:"performance"});
});

test("restore the previous sampling interval and limits if tuning or saving fails", () => {
  for (const failure of ["write", "readback", "save", "leave"]) {
    const { state, options, start } = bridge({mode:"saving"});
    const write = options.write;
    options.write = (path, value) => {
      if (path === samplingRate && value.trim() === "100000") {
        if (failure === "write") throw Error("sampling unavailable");
        if (failure === "readback") return;
      }
      write(path, value);
    };
    options.save = () => {
      if (["save", "leave"].includes(failure)) throw Error("disk full");
    };
    const cpu = start(), before = {...state};
    assert.equal(cpu.change({mode:failure === "leave" ? "performance" : "balanced"})[0], 503);
    assert.deepEqual(state, before);
    assert.equal(cpu.status().mode, "saving");
    assert.equal(cpu.status().failed, false);
  }
});

test("malformed requests and unsupported frequencies cannot reach sysfs or storage", () => {
  const { options, start } = bridge({mode:"manual", mhz:1800});
  const cpu = start();
  assert.equal(cpu.status().mode, "performance");
  for (const value of [null, {}, {mode:"__proto__"}, {mode:["balanced"]}, {mode:"saving", mhz:200},
    ...[undefined, "600", [600], -1, 0, 300, 600.5, 1800].map(mhz => ({mode:"manual", mhz}))])
    assert.equal(cpu.change(value)[0], 400);
  assert.equal(options.saved.mhz, 1800);
  options.read = () => "";
  assert.equal(start(), undefined);
});

test("roll back the governor, bounds and manual speed on failed writes, readback or persistence", () => {
  for (const failure of ["write", "readback", "disk"]) {
    const { state, options, start } = bridge({mode:"manual", mhz:1200});
    const original = options.write;
    options.write = (path, value) => {
      if (path.endsWith("_governor") && value.trim() === "ondemand") {
        if (failure === "write") throw Error("private marker");
        if (failure === "readback") return;
      }
      original(path, value);
    };
    options.save = () => { throw Error("private marker"); };
    const cpu = start(), before = {...state};
    assert.deepEqual(cpu.change({mode:"saving"}), [503, "Could not apply CPU settings."]);
    assert.deepEqual(state, before);
    assert.equal(cpu.status().mode, "manual");
    assert.equal(cpu.status().failed, false);
  }
});

test("failed startup and failed rollback remain visible until a successful retry", () => {
  const { options, start } = bridge({mode:"balanced"});
  const write = options.write;
  let blocked = true, full = false;
  options.write = (...args) => {
    if (blocked) throw Error();
    write(...args);
  };
  options.save = () => {
    if (full) {
      blocked = true;
      throw Error("Disk full");
    }
  };
  const cpu = start();
  assert.equal(cpu.status().failed, true);
  blocked = false;
  assert.equal(cpu.change({mode:"balanced"})[0], 200);
  assert.equal(cpu.status().failed, false);
  full = true;
  assert.equal(cpu.change({mode:"saving"})[0], 503);
  assert.equal(cpu.status().failed, true);
  blocked = full = false;
  assert.equal(cpu.change({mode:"performance"})[0], 200);
  assert.equal(cpu.status().failed, false);
});
