"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const asset = name => fs.readFileSync(require("node:path").join(__dirname, name));
let id;
// Reproducible across units of the same software build. Exclude all device files.
module.exports = function softwareId() {
  if (id) return id;
  const hash = crypto.createHash("sha256");
  const sources = fs.readdirSync(__dirname).filter(name =>
    name === "dashboard.json" || /\.(cjs|js|mjs|html|css|sh)$/.test(name));
  for (const name of sources.sort()) {
    hash.update(name + "\0").update(asset(name));
  }
  id = hash.digest("hex").slice(0, 16);
  return id;
};
