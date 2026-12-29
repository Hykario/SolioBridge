"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
let id;
// Reproducible across units of the same software build. Exclude all device files.
module.exports = function softwareId() {
  if (id) return id;
  const hash = crypto.createHash("sha256");
  for (const name of fs.readdirSync(__dirname).filter(n => /\.(cjs|js|mjs|html|sh)$/.test(n)).sort()) {
    hash.update(name + "\0").update(fs.readFileSync(path.join(__dirname, name)));
  }
  return id = hash.digest("hex").slice(0, 16);
};
