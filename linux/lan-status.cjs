// Only publish a small read-only boot report on wired IPv4 addresses.
const http = require("node:http");
const os = require("node:os");
const fs = require("node:fs");

module.exports = function start(report) {
  const servers = new Map();
  const build = fs.readFileSync("/etc/bridge-hardware", "utf8").trim();
  function refresh() {
    const active = new Set();
    for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
      if (!/^eth[01]$/.test(name)) continue;
      for (const {address, family} of addresses) {
        if (family !== "IPv4") continue;
        active.add(address);
        if (servers.has(address)) continue;
        const server = http.createServer((req, res) => {
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Content-Security-Policy", "default-src 'none'");
          if (req.method !== "GET") return res.writeHead(405).end();
          if (req.url !== "/" && req.url !== "/health") return res.writeHead(404).end();
          const state = {
            system: "Bridge-MT custom Linux", build, kernel: os.release(),
            uptimeSeconds: Math.floor(os.uptime()), interface: name, address,
            storage: fs.existsSync("/run/bridge-persistent") ? "p8" : "temporary",
            ...report(),
          };
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(state, null, 2) + "\n");
        });
        server.maxConnections = 8;
        server.on("error", () => {
          if (servers.get(address) === server) servers.delete(address);
          server.close();
        });
        servers.set(address, server);
        server.listen(8082, address, () => console.log("Boot status http://" + address + ":8082/"));
      }
    }
    for (const [address, server] of servers) {
      if (!active.has(address)) {
        servers.delete(address);
        server.close();
      }
    }
  }
  refresh();
  setInterval(refresh, 2000).unref();
};
