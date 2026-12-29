// One read-only export or one upload to tmpfs per run. No path or command
// comes from the network. The host supplies a fresh secret over local UART.
const fs = require("node:fs");
const tls = require("node:tls");
const { pipeline } = require("node:stream");
const [ip, port, mode] = process.argv.slice(2);
const key = Buffer.from(fs.readFileSync(0, "ascii").trim(), "hex");
if (key.length !== 32 || !["backup", "data", "p6", "json", "stage"].includes(mode) ||
    fs.readFileSync("/sys/class/block/mmcblk0/size", "ascii").trim() !== "983040")
  throw Error("Bad backup parameters");
const server = tls.createServer({
  minVersion: "TLSv1.2", maxVersion: "TLSv1.2",
  ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
  pskCallback: (_, identity) => identity === "bridge-backup" ? key : null,
  handshakeTimeout: 5000,
}, (client) => {
  server.close();
  client.setTimeout(30000, () => client.destroy());
  const done = err => { process.exitCode = err ? 1 : 0; };
  if (mode === "stage") {
    pipeline(client, fs.createWriteStream("/run/original", { flags: "wx", mode: 0o600 }), done);
  } else {
    const source = { backup: "/dev/mmcblk0", data: "/dev/mmcblk0p8", p6: "/dev/mmcblk0p6",
      json: "/run/soliobridge-backup.json" }[mode];
    pipeline(fs.createReadStream(source, { highWaterMark: 262144 }), client, done);
  }
});
server.maxConnections = 1;
server.listen(Number(port), ip, () => console.log("ready"));
setTimeout(() => process.exit(1), 300000).unref();
