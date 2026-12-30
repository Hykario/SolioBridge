"use strict";
const {Readable} = require("node:stream");
const {spec} = require("node:test/reporters");

// Keep Node's diagnostics, failure details and totals, including skipped tests.
module.exports = async function* (events) {
  const visible = Readable.from(events).filter(({type, data}) =>
    type !== "test:start" && (type !== "test:pass" || data.skip || data.todo)
  );
  yield* visible.pipe(new spec());
};
