"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");

test("quiet reporter keeps totals, skips, errors and exit status", () => {
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  for (const fail of [false, true]) {
    const result = spawnSync(process.execPath, [
      "--test-reporter=./quiet.cjs", "-e", `
        const test = require("node:test");
        test("hidden success", () => {});
        test.skip("visible skip", () => {});
        if (${fail}) test("visible failure", () => { throw Error("example error"); });
      `
    ], {cwd: __dirname, encoding: "utf8", env});
    assert.equal(result.status, Number(fail), result.stderr);
    assert.doesNotMatch(result.stdout, /hidden success/);
    assert.match(result.stdout, /visible skip/);
    assert.match(result.stdout, /pass 1/);
    assert.match(result.stdout, /skipped 1/);
    if (fail) {
      assert.match(result.stdout, /visible failure/);
      assert.match(result.stdout, /example error/);
    }
  }
});
