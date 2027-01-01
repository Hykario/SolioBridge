"use strict";
const net = require("node:net");

// Shared by the running manager and the read-only recovery export.
module.exports = function gatewaySettings({ board, wired, fixture, persistent = true }) {
  const defaults = {
    mode: wired && persistent ? "standalone" : "setup",
    local: board,
    server: wired ? "mqtt://127.0.0.1:1883" : "mqtt://10.0.2.2:1883",
    topic: "zigbee2mqtt",
    user: "",
    password: "",
    ha: true,
    port: "/dev/ttyS8",
    network: "dhcp",
    address: "10.0.2.15",
    dns: "10.0.2.3",
  };
  function validate(data) {
    const c = {};
    for (const [k, v] of Object.entries(defaults)) {
      if (
        typeof data[k] !== typeof v ||
        (typeof v === "string" && (data[k].length > 256 || /[\x00-\x1f]/.test(data[k])))
      )
        throw Error("Invalid " + k);
      c[k] = data[k];
    }
    if (!["setup", "standalone", "tcp"].includes(c.mode) || !["dhcp", "static"].includes(c.network))
      throw Error("Select a supported mode.");
    if (wired && (c.mode === "tcp" || c.network !== "dhcp"))
      throw Error("Use DHCP and a Zigbee2MQTT mode on the bridge.");
    // Installed bridges always run the saved network. Only a diskless
    // installer probe uses the setup server, regardless of saved mode.
    if (wired) c.mode = defaults.mode;
    if (!/^10\.0\.2\.(15|[2-9][0-9]|1\d\d|2[0-4]\d|25[0-4])$/.test(c.address) || !net.isIPv4(c.dns))
      throw Error("Use 10.0.2.15 or .20–254 and an IPv4 DNS server.");
    if (!/^\/dev\/tty(S\d+|USB\d+|ACM\d+|LAB)$/.test(c.port) && !(fixture && c.port === "/tmp/test-radio"))
      throw Error("Invalid serial path.");
    if (!/^[a-zA-Z0-9_-]+$/.test(c.topic)) throw Error("Use a simple base topic.");
    if (!/^mqtts?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(c.server) || new URL(c.server).port === "0")
      throw Error("Invalid MQTT URL.");
    return c;
  }
  return { defaults, validate };
};
