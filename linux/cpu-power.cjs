"use strict";

// Bridge-MT V1.1 has one shared policy. Only use rates exposed by the signed
// kernel. The device tree includes higher points disabled on this board.
const cpufreq = "/sys/devices/system/cpu/cpufreq/";
const policy = cpufreq + "policy0/";
const samplingRate = cpufreq + "ondemand/sampling_rate";
const profiles = {
  performance: { governor: "performance", min: 200, max: 1500 },
  // Measure load over longer intervals so short bursts carry less weight.
  balanced: { governor: "ondemand", min: 600, max: 1500, sampleUs: 100_000 },
  saving: { governor: "ondemand", min: 200, max: 1000, sampleUs: 200_000 },
};

function service({ read, write, saved, save }) {
  const get = name => read(policy + "scaling_" + name);
  const rates = get("available_frequencies").split(/\s+/).map(khz => Number(khz) / 1000)
    .filter(rate => Number.isInteger(rate) && rate >= 200 && rate <= 1500).sort((a, b) => a - b);
  const governors = get("available_governors").split(/\s+/);
  if (!["performance", "ondemand", "userspace"].every(g => governors.includes(g)) ||
      !Object.values(profiles).every(p => rates.includes(p.min) && rates.includes(p.max))) return;

  function selection(data) {
    const mode = data?.mode;
    if (mode === "manual" && rates.includes(data.mhz)) return { mode, mhz: data.mhz };
    if (typeof mode === "string" && Object.hasOwn(profiles, mode) && data.mhz === undefined) return { mode };
  }
  function target(choice) {
    return choice.mode === "manual"
      ? { governor: "userspace", min: rates[0], max: rates.at(-1), speed: choice.mhz }
      : profiles[choice.mode];
  }
  function snapshot() {
    const governor = get("governor"), min = Number(get("min_freq")) / 1000, max = Number(get("max_freq")) / 1000;
    const speed = governor === "userspace" ? Number(get("setspeed")) / 1000 : undefined;
    const sampleUs = governor === "ondemand" ? Number(read(samplingRate)) : undefined;
    if (!governors.includes(governor) || !rates.includes(min) || !rates.includes(max) || min > max ||
        (governor === "ondemand" && (!Number.isSafeInteger(sampleUs) || sampleUs <= 0)) ||
        (governor === "userspace" && !rates.includes(speed))) throw Error("Invalid CPU policy");
    return { governor, min, max, speed, sampleUs };
  }
  function apply(next) {
    const set = (name, value) => {
      if (get(name) !== String(value)) write(policy + "scaling_" + name, value + "\n");
    };
    // Keep min <= max throughout, including when restoring a narrower range.
    if (next.min * 1000 > Number(get("max_freq"))) set("max_freq", next.max * 1000);
    set("min_freq", next.min * 1000);
    set("max_freq", next.max * 1000);
    set("governor", next.governor);
    // The global governor controls exist only while ondemand is active.
    if (next.sampleUs !== undefined && read(samplingRate) !== String(next.sampleUs))
      write(samplingRate, next.sampleUs + "\n");
    if (next.speed !== undefined) set("setspeed", next.speed * 1000);
    const actual = snapshot();
    if (Object.keys(next).some(key => actual[key] !== next[key])) throw Error("CPU policy mismatch");
  }

  const ranges = Object.fromEntries(Object.entries(profiles).map(([key, p]) => [key, [p.min, p.max]]));
  let choice = selection(saved) ?? { mode: "performance" };
  // The governor used during startup is temporary. Keep the saved choice
  // separate so a retry or a settings edit cannot make it permanent.
  let running = false, failed = false;
  function commit(next, persist) {
    let before;
    try {
      before = snapshot();
      apply(running ? target(next) : profiles.performance);
      if (persist) save(next);
      choice = next;
      failed = false;
      return [200, "CPU settings saved."];
    } catch {
      try {
        if (before) apply(before);
      } catch { failed = true; }
      if (!before || !persist) failed = true;
      return [503, "Could not apply CPU settings."];
    }
  }
  commit(choice, false);
  return {
    status() {
      return { ...choice, running, failed, rates, ranges };
    },
    gatewayRunning(ready) {
      if (running === ready && !failed) return;
      running = ready;
      commit(choice, false);
    },
    change(data) {
      const next = selection(data);
      return next ? commit(next, true) : [400, "Choose a supported CPU mode and frequency."];
    },
  };
}

module.exports = { service };
