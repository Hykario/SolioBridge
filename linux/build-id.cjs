"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const asset = name => fs.readFileSync(require("node:path").join(__dirname, name));
let id;
// Reproducible across units of the same software build. Exclude all device files.
module.exports = function softwareId() {
  if (id) return id;
  const hash = crypto.createHash("sha256");
  for (const name of fs.readdirSync(__dirname).filter(n => /\.(cjs|js|mjs|html|sh)$/.test(n)).sort()) {
    hash.update(name + "\0").update(asset(name));
  }
  return id = hash.digest("hex").slice(0, 16);
};
