"use strict";
// Run in the private recovery chroot. Only the encrypted dashboard envelope
// leaves RAM. Never follow links out of the application data directory.
const fs = require("node:fs");
const { join } = require("node:path");
const { store, protectedBackup } = require("./snapshot.cjs");
const { defaults, validate } = require("./gateway-settings.cjs")({board:true, wired:true, fixture:false});

function capture(root, pem, yaml) {
  const stat = file => fs.lstatSync(file, {throwIfNoEntry:false});
  const read = file => {
    const info = stat(file);
    if (!info?.isFile() || info.nlink !== 1 || info.size > 8192) throw Error("Invalid settings");
    return fs.readFileSync(file, "utf8");
  };
  const space = join(root, "bridgemax");
  if (!stat(space)) return null;
  const dir = join(space, "app");
  if (!stat(space).isDirectory() || read(join(space, "volume")).trim() !== "bridge-mt-v1" ||
      stat(join(space, "reset-pending")) || !stat(dir)?.isDirectory() ||
      stat(join(dir, "restore-pending.json"))) throw Error("Incomplete application data");
  const z2m = stat(join(dir, "z2m"));
  if (z2m && !z2m.isDirectory()) throw Error("Invalid Zigbee directory");
  const file = join(dir, "gateway.json");
  const settings = stat(file) ? validate(JSON.parse(read(file))) : defaults;
  const snapshots = store({dir, yaml, validate});
  const bytes = Buffer.from(JSON.stringify(snapshots.capture(settings)));
  const box = protectedBackup(pem);
  const envelope = box.seal(bytes);
  if (!box.open(envelope).equals(bytes)) throw Error("Backup verification failed");
  return envelope;
}

if (require.main === module) {
  const fromApp = require("node:module").createRequire("/opt/manager.cjs");
  const backup = capture("/run/p8", fs.readFileSync("/etc/bridge-web/key.pem"), fromApp("js-yaml"));
  if (backup) fs.writeFileSync("/run/soliobridge-backup.json", JSON.stringify(backup), {flag:"wx",mode:0o600});
  console.log(backup ? "BACKUP_SAVED" : "NO_SOLIO_DATA");
}
module.exports = { capture };
