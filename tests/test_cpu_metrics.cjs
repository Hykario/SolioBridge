"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const cpuMetrics = require("../linux/cpu-metrics.cjs");

function fixture() {
  let time = 0;
  const files = {
    stat: "cpu  10 0 0 100 0 0 0 0 0 0\ncpu0 0",
    scaling_cur_freq: "200000\n",
    time_in_state: "200000 45\n1000000 5\n",
  };
  const meter = cpuMetrics(path => {
    const text = files[path.split("/").at(-1)];
    if (text === undefined) throw Error("Unavailable");
    return text;
  }, true, () => time);
  const next = (changes, elapsed = 1000) => {
    time += elapsed;
    Object.assign(files, changes);
    meter.sample();
    return meter.live().samples.at(-1);
  };
  meter.sample();
  return { meter, next };
}

test("one interval pairs all-core busy time with a residency-weighted clock independently of the snapshot", () => {
  const { meter, next } = fixture();
  assert.deepEqual(meter.live(), { current: 200, samples: [[0, null, null]] });
  assert.deepEqual(next({
    stat: "cpu  60 0 17 421 10 1 1 0 30 0",
    scaling_cur_freq: "1000000\n",
    time_in_state: "1000000 15\n200000 135\n",
  }), [0, 17.3, 280]);
  assert.equal(meter.live().current, 1000);
  assert.equal(meter.load(), 17);
  assert.deepEqual(next({ stat: "cpu 60 0 17 821 10 1 1 0", time_in_state: "200000 235\n1000000 15" }),
    [0, 0, 200]);
});

test("counter resets, missing states, stalled samples and read failures leave gaps without fabricating data", () => {
  const { next, meter } = fixture();
  assert.deepEqual(next({ stat: "cpu 1 0 0 700 0 0 0 0", time_in_state: "200000 1\n1000000 200" }),
    [0, null, null]);
  assert.deepEqual(next({ stat: "cpu 11 0 0 790 0 0 0 0", time_in_state: "200000 101", scaling_cur_freq: undefined }),
    [0, 10, null]);
  assert.equal(meter.live().current, null);
  assert.deepEqual(next({ stat: "bad", time_in_state: "200000 201" }), [0, null, 200]);
  assert.deepEqual(next({ stat: undefined, time_in_state: undefined }), [0, null, null]);
  assert.deepEqual(next({ stat: "cpu 11 0 0 890 0 0 0 0", time_in_state: "200000 301" }), [0, null, null]);
  assert.deepEqual(next({}), [0, null, null]);
  assert.deepEqual(next({ stat: "cpu 21 0 0 980 0 0 0 0", time_in_state: "200000 401" }, 3500), [0, null, null]);
  assert.deepEqual(next({ stat: "cpu 121 0 0 980 0 0 0 0", time_in_state: "200000 501" }), [0, 100, 200]);
});

test("history is one minute of actual elapsed time and reads never add samples", () => {
  const { next, meter } = fixture();
  for (let i = 0; i < 80; i++) next({});
  const { samples } = meter.live();
  assert.equal(samples.length, 61);
  assert.equal(samples[0][0], 60000);
  assert.deepEqual(meter.live().samples, samples);
  next({}, 1100);
  assert.equal(meter.live().samples[0][0], 59100);
});

test("lab and RAM profiles only sample /proc/stat", () => {
  const paths = [];
  const meter = cpuMetrics(path => { paths.push(path); return ""; }, false);
  meter.sample();
  assert.deepEqual(paths, ["/proc/stat"]);
  assert.deepEqual(meter.live().samples, []);
});
