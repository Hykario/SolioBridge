"use strict";

const policy = "/sys/devices/system/cpu/cpufreq/policy0/";
const counter = value => Number.isSafeInteger(value) && value >= 0;

function activity(text) {
  // The aggregate line already counts guest time in user and nice.
  const [name, ...ticks] = text.split("\n", 1)[0].trim().split(/\s+/, 9);
  const values = ticks.map(Number);
  if (name !== "cpu" || values.length !== 8 || !values.every(counter)) return null;
  return values;
}

function load(before, after) {
  if (!before || !after) return null;
  const delta = after.map((v, i) => v - before[i]);
  const total = delta.reduce((a, b) => a + b, 0);
  if (!total || !delta.every(counter)) return null;
  return Math.round(1000 * (total - delta[3] - delta[4]) / total) / 10;
}

function residency(text) {
  const states = new Map();
  for (const line of text.trim().split("\n")) {
    const [khz, ticks, extra] = line.trim().split(/\s+/).map(Number);
    if (!counter(khz) || !khz || !counter(ticks) || extra !== undefined || states.has(khz)) return null;
    states.set(khz, ticks);
  }
  return states;
}

function average(before, after) {
  if (!before || !after || before.size !== after.size) return null;
  let total = 0, weighted = 0;
  for (const [khz, ticks] of after) {
    const delta = ticks - before.get(khz);
    if (!counter(delta)) return null;
    total += delta;
    weighted += khz * delta;
  }
  return total ? Math.round(weighted / total / 1000) : null;
}

// Sample independently of dashboard traffic. All viewers share one minute in RAM.
module.exports = function cpuMetrics(read, installed, now = () => performance.now()) {
  const history = [];
  let previous, busy = null, current = null;
  function readText(path) {
    try { return read(path); } catch { return ""; }
  }
  function sample() {
    const time = Math.round(now());
    const khz = installed && Number(readText(policy + "scaling_cur_freq"));
    current = counter(khz) && khz > 0 ? khz / 1000 : null;
    const cpu = activity(readText("/proc/stat"));
    const states = installed && residency(readText(policy + "stats/time_in_state"));
    const continuous = previous && time - previous.time <= 2000;
    busy = continuous ? load(previous.cpu, cpu) : null;
    if (installed) {
      const mhz = continuous ? average(previous.states, states) : null;
      history.push([time, busy, mhz]);
      while (time - history[0][0] > 60000 || history.length > 61) history.shift();
    }
    previous = { time, cpu, states };
  }
  return {
    sample,
    load: () => busy === null ? null : Math.round(busy),
    live: () => ({
      current,
      samples: history.map(([time, load, mhz]) => [previous.time - time, load, mhz]),
    }),
  };
};
