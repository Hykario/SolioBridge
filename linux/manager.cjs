// The board's authenticated Ethernet service forwards to these loopback listeners.
const fs = require("node:fs"),
  http = require("node:http"),
  net = require("node:net"),
  os = require("node:os");
const { spawn } = require("node:child_process"),
  { once } = require("node:events");
const { createInterface } = require("node:readline");
const mqtt = require("mqtt"),
  yaml = require("js-yaml");
const read = (p) => fs.readFileSync(p, "utf8");
const cmd = read("/proc/cmdline"),
  arg = (k) =>
    cmd
      .split(/\s/)
      .find((x) => x.startsWith("lab." + k + "="))
      ?.split("=")[1];
const board = fs.existsSync("/etc/bridge-board");
const wired = board && fs.existsSync("/etc/bridge-web");
const persistent = wired
  ? fs.existsSync("/run/bridge-persistent")
  : !board || read("/proc/mounts").includes(" /data ext4 rw,");
const appUpdate = wired && persistent ? require("./app-update.cjs") : null;
const trial = () => appUpdate && fs.existsSync("/run/update-trial");
const fixture = !board && arg("fixture") === "1",
  host = "127.0.0.1:" + (board ? "8081" : arg("port"));
const dir = "/data/app/",
  file = dir + "gateway.json",
  zfile = dir + "z2m/configuration.yaml",
  coordinator = dir + "coordinator.ieee";
const { defaults, validate } = require("./gateway-settings.cjs")({ board, wired, fixture });
let cfg = { ...defaults }, owner, snapshots, recovery = false;
try {
  if (wired && persistent) {
    snapshots = require("./snapshot.cjs").store({ dir, write, yaml, validate });
    snapshots.finish();
  }
  if (fs.existsSync(file)) cfg = validate(JSON.parse(read(file)));
  if (wired) owner = require("./owner.cjs").create({ file: dir + "admin.json", write });
} catch (error) {
  if (!wired || !persistent) throw error;
  // Corrupt settings must never reopen enrollment. Keep only the physical
  // controls running so that the owner can still request an explicit reset.
  recovery = true;
  console.error("Invalid saved settings. Restore from backup or use the physical reset.");
}
function write(path, data) {
  if (fs.existsSync(path) && read(path) === data) return;
  fs.writeFileSync(path + ".new", data, { mode: 0o600, flush: true });
  fs.renameSync(path + ".new", path);
  const fd = fs.openSync(require("node:path").dirname(path), "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function save(c) {
  if (!wired) write(dir + "network", [c.network, c.address, c.dns].join(" ") + "\n");
  write(file, JSON.stringify(c));
  cfg = c;
}
const logs = [];
function log(s) {
  s = String(s)
    .replace(/\x1b\[[\d;]*m/g, "")
    .replace(/mqtts?:\/\/[^/\s]*@/gi, "mqtt://***@");
  if (cfg.password) s = s.replaceAll(cfg.password, "***");
  if (/password|network.key|auth.token/i.test(s)) s = "[sensitive line hidden]";
  logs.push((radio?.timestamp() ?? new Date().toISOString().slice(11, 19)) + "  " + s.slice(0, 400));
  if (logs.length > 120) logs.shift();
}
function monitor(proc, source, parse = () => {}) {
  for (const input of [proc.stdout, proc.stderr])
    createInterface({ input }).on("line", (line) => {
      log(source + "  " + line);
      parse(line);
    });
  proc.on("error", (e) => log(e.message));
}
function broker(c) {
  return c.local
    ? { server: "mqtt://127.0.0.1:1883" }
    : { server: c.server, user: c.user || undefined, password: c.password || undefined };
}
function test(c) {
  const b = broker(c);
  return new Promise((resolve) => {
    const client = mqtt.connect(b.server, {
      username: b.user,
      password: b.password,
      reconnectPeriod: 0,
      connectTimeout: 5000,
    });
    const timer = setTimeout(() => finish(false), 7500);
    function finish(ok) {
      clearTimeout(timer);
      resolve(ok);
      client.end(true);
    }
    client.once("connect", () => finish(true));
    client.on("error", () => finish(false));
  });
}
let child,
  mosq,
  bridge,
  serial,
  peer,
  timer,
  phase = "Stopped",
  restarts = 0,
  attempt = 0,
  brokerReady = false;
let brokerTimer,
  brokerAttempt = 0,
  brokerRestarts = 0,
  brokerFailed = false;
function resetBrokerRetries() {
  clearTimeout(brokerTimer);
  brokerTimer = undefined;
  brokerAttempt = 0;
  brokerFailed = false;
}
function startBroker() {
  if (!cfg.local || mosq || brokerTimer || brokerFailed) return;
  const started = performance.now();
  const bind = board ? "127.0.0.1" : "0.0.0.0";
  let config = "listener 1883 " + bind + "\nallow_anonymous true\nlog_dest stdout\n";
  if (wired && persistent) {
    const store = dir + "mosquitto/";
    fs.mkdirSync(store, { mode: 0o700, recursive: true });
    config += "persistence true\npersistence_location " + store +
      "\nautosave_interval 1800\nautosave_on_changes false\n";
  }
  write(dir + "mosquitto.conf", config);
  const p = (mosq = spawn("/usr/sbin/mosquitto", ["-c", dir + "mosquitto.conf"]));
  monitor(p, "MQTT");
  p.once("close", () => {
    if (mosq === p) {
      mosq = null;
      brokerReady = false;
      if (performance.now() - started > 300000) brokerAttempt = 0;
      if (brokerAttempt >= 3) {
        brokerFailed = true;
        log("MQTT  Broker restart limit reached. Restart the service to retry.");
        return;
      }
      const delay = [3, 10, 30][brokerAttempt++];
      log("MQTT  Broker exited. Retrying in " + delay + "s");
      brokerTimer = setTimeout(() => {
        brokerTimer = undefined;
        if (!cfg.local) return;
        brokerRestarts++;
        startBroker();
      }, delay * 1000);
    }
  });
  async function ready() {
    for (let i = 0; i < 5 && mosq === p; i++) {
      if (await test(cfg)) {
        if (mosq === p) brokerReady = true;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    if (mosq === p) log("Broker startup probe failed");
  }
  ready().catch(() => log("Broker probe failed"));
}
function adoptCoordinator() {
  if (!wired || !persistent) return;
  const { adopt } = require("./bridge-zigbee.cjs");
  if (!adopt({ source: "/run/bridge-radio", dir, cfg, defaults, write, yaml })) return;
  save({ ...cfg, mode: "standalone" });
  log("Z2M  Resuming the existing MG24 network with joining closed");
}
function configure(requested, edit) {
  const exists = fs.existsSync(zfile);
  if (wired && exists && !requested) return;
  const z = exists ? yaml.load(read(zfile)) : { version: 5 };
  if (wired && exists && cfg.mode === "setup") {
    const updated = require("./bridge-zigbee.cjs").editSetup(z, edit);
    if (updated) write(zfile, yaml.dump(updated));
    return;
  }
  z.version = 5;
  // A missing data file always needs confirmation before touching the radio.
  z.onboarding = wired && (cfg.mode === "setup" || !requested);
  z.serial = { ...z.serial, adapter: "ember", baudrate: 115200, rtscts: false, port: cfg.port };
  z.mqtt = { ...z.mqtt, user: undefined, password: undefined, ...broker(cfg), base_topic: cfg.topic };
  z.homeassistant = { ...z.homeassistant, enabled: cfg.ha };
  z.frontend = { ...z.frontend, enabled: true, port: 8080, ...(board && {host: "127.0.0.1"}) };
  z.advanced = {
    network_key: "GENERATE",
    pan_id: "GENERATE",
    ext_pan_id: "GENERATE",
    ...z.advanced,
    ...(wired && { enable_external_js: false }),
    log_output: ["console"],
  };
  write(zfile, yaml.dump(z));
}

function tcp() {
  const { SerialPortStream } = require("@serialport/stream");
  const binding = require("@serialport/bindings-cpp").autoDetect();
  phase = "Opening radio";
  const port = (serial = new SerialPortStream({
    binding,
    path: cfg.port,
    baudRate: 115200,
    rtscts: false,
    xon: false,
    xoff: false,
  }));
  function failed(e) {
    if (serial !== port) return;
    log(e?.message || "Serial port closed");
    closeTCP();
    phase = "Radio unavailable";
  }
  port.on("error", failed);
  port.on("close", () => failed());
  port.once("open", () => {
    if (serial !== port) return port.close();
    const server = (bridge = net.createServer((socket) => {
      if (peer) return socket.destroy();
      peer = socket;
      phase = "Client attached";
      socket.setNoDelay();
      socket.on("error", (e) => log(e.message));
      socket.pipe(port, { end: false });
      port.pipe(socket);
      socket.on("close", () => {
        port.unpipe(socket);
        socket.unpipe(port);
        if (peer === socket) {
          peer = null;
          phase = "Listening";
        }
      });
    }));
    server.on("error", failed);
    server.listen(6638, board ? "127.0.0.1" : "0.0.0.0", () => {
      phase = "Listening";
      log("Single-client coordinator socket ready");
    });
  });
}
function closeTCP() {
  const port = serial;
  serial = null;
  bridge?.close();
  bridge = null;
  peer?.destroy();
  peer = null;
  if (port?.isOpen) port.close();
}
function launch(requested = false, edit) {
  if (cfg.mode === "tcp") return tcp();
  try {
    if (wired || cfg.mode === "standalone") configure(requested, edit);
  } catch (e) {
    phase = "Configuration error";
    log("Cannot update native settings");
    return;
  }
  phase = "Starting";
  const env = { ...process.env };
  if (board) env.Z2M_ONBOARD_URL = "http://127.0.0.1:8080";
  if (wired) Object.assign(env, {
    ZIGBEE2MQTT_CONFIG_FRONTEND_ENABLED: "true",
    ZIGBEE2MQTT_CONFIG_FRONTEND_HOST: "127.0.0.1",
    ZIGBEE2MQTT_CONFIG_FRONTEND_PORT: "8080",
    ZIGBEE2MQTT_CONFIG_FRONTEND_BASE_URL: "/",
  });
  if (wired) delete env.Z2M_ONBOARD_FORCE_RUN;
  else if (cfg.mode === "setup") env.Z2M_ONBOARD_FORCE_RUN = "1";
  const started = performance.now();
  const args = [modules + "zigbee2mqtt/index.js"];
  if (wired && persistent && fs.existsSync(coordinator)) {
    env.BRIDGE_RESUME = "1";
    args.unshift("--require", "./bridge-zigbee.cjs");
  }
  const p = (child = spawn(process.execPath, args, { env }));
  monitor(p, "Z2M", (line) => {
    if (child !== p) return;
    if (line.includes("Onboarding page is available")) phase = "Setup ready";
    if (line.includes("Starting zigbee-herdsman")) phase = "Opening radio";
    if (line.includes("Zigbee2MQTT started!")) phase = "Running";
  });
  p.once("close", (code, signal) => {
    if (child !== p) return;
    child = null;
    log("Zigbee2MQTT exited " + (signal || code));
    if (performance.now() - started > 300000) attempt = 0;
    if (attempt >= 3) {
      phase = "Restart limit";
      log("Automatic retries paused after three failures");
      return;
    }
    const wait = [3, 10, 30][attempt++];
    phase = "Retry in " + wait + "s";
    timer = setTimeout(() => {
      restarts++;
      launch();
    }, wait * 1000);
  });
}
async function terminate(p) {
  if (!p || p.exitCode !== null || p.signalCode) return;
  const done = once(p, "close");
  p.kill("SIGTERM");
  const force = setTimeout(() => p.kill("SIGKILL"), 8000);
  try {
    await done;
  } finally {
    clearTimeout(force);
  }
}
async function stop(all = false) {
  clearTimeout(timer);
  attempt = 0;
  phase = "Stopping";
  const old = child;
  child = null;
  closeTCP();
  await terminate(old);
  if (all) {
    await sensors?.stop();
    resetBrokerRetries();
    const b = mosq;
    mosq = null;
    brokerReady = false;
    await terminate(b);
  }
  phase = "Stopped";
  return !old || old.exitCode === 0;
}
let peak = 0,
  low = Infinity,
  cpu = null,
  previous;
const panelDriver = wired ? require("./panel.cjs") : null;
const radio = wired ? require("./radio.cjs") : null;
const sensors = wired && !recovery
  ? require("./sensors.cjs").create({dir, write, mqtt, broker, terminate, persistent}) : null;
// Deliberately absent from handle() and the web proxy. Only the physical
// hold, release and confirmation sequence calls this function.
async function factoryReset() {
  if (!wired || !persistent || busy || rebootPending || trial()) throw Error("Gateway busy");
  rebootPending = true;
  try {
    await stop(true);
    transfer?.close();
    write("/run/bridge-control/factory-reset", "1");
  } catch (error) {
    rebootPending = false;
    if (!recovery) {
      startBroker();
      launch();
    }
    throw error;
  }
}
const panel = panelDriver?.start({
  gateway: () => panelDriver.indicator(phase, !cfg.local || brokerReady),
  factoryReset: persistent ? factoryReset : undefined,
  enrollment: owner?.enrollment,
  claim: owner?.claim,
  log,
  write,
});
function meter() {
  const [user, nice, sys, idle, wait, irq, soft, steal] = read("/proc/stat")
    .split("\n")[0]
    .trim()
    .split(/\s+/)
    .slice(1)
    .map(Number);
  const total = user + nice + sys + idle + wait + irq + soft + steal;
  if (previous && total > previous.total)
    cpu = Math.round(100 * (1 - (idle + wait - previous.idle) / (total - previous.total)));
  previous = { total, idle: idle + wait };
}
function status() {
  const mem = read("/proc/meminfo"),
    mib = (s, key) => Math.round(Number(s.match(new RegExp(key + ":\\s+(\\d+)"))?.[1] || 0) / 1024);
  let z = "";
  try {
    if (child) z = read("/proc/" + child.pid + "/status");
  } catch {}
  const available = mib(mem, "MemAvailable"),
    disk = fs.statfsSync(dir);
  low = Math.min(low, available);
  peak = Math.max(peak, mib(z, "VmHWM"));
  const { password, ...config } = cfg;
  return {
    config,
    panel: panel?.status(),
    radio: radio?.status(),
    sensors: sensors?.status(),
    board,
    persistent,
    hasPassword: !!password,
    fixture,
    phase,
    cpu,
    temp: wired ? require("./diagnostics.cjs").chipTemperature(read) : null,
    restarts,
    available,
    total: mib(mem, "MemTotal"),
    low,
    peak,
    z2m: mib(z, "VmRSS"),
    manager: mib(read("/proc/self/status"), "VmRSS"),
    uptime: Math.round(os.uptime()),
    version: require(modules + "zigbee2mqtt/package.json").version,
    // Reserved blocks are unavailable to the unprivileged gateway account.
    storage: Math.round(((disk.blocks - disk.bfree + disk.bavail) * disk.bsize) / 1048576),
    free: Math.round((disk.bavail * disk.bsize) / 1048576),
    slot: arg("slot"),
    release: wired ? require("./updates.cjs").policy.version : undefined,
    updateFailed: !!appUpdate && fs.existsSync("/run/update-failed"),
    updateTrial: !!trial(),
    build: wired ? read("/etc/bridge-hardware").trim() : arg("build"),
    network: read("/run/netmode").trim(),
    address: os.networkInterfaces().eth0?.find((i) => i.family === "IPv4")?.address,
    dns: read("/etc/resolv.conf").match(/nameserver\s+([^\s]+)/)?.[1],
    brokerRestarts,
    broker: mosq
      ? brokerReady
        ? "Online"
        : "Starting"
      : brokerTimer
        ? "Retrying"
        : brokerFailed
          ? "Failed"
          : "Off",
    logs,
  };
}
let busy = false, rebootPending = false, transfer;
if (recovery) return;
const modules = appUpdate && fs.existsSync("/run/zigbee/node_modules") ? "/run/zigbee/node_modules/" : __dirname + "/node_modules/";
const software = appUpdate && {
  tag: require("./updates.cjs").policy.version,
  z2m: require(modules + "zigbee2mqtt/package.json").version,
  herdsman: require(modules + "zigbee-herdsman/package.json").version,
};
transfer = appUpdate?.transfer("/data/app", software);
if (radio) radio.announce();
const asset = name => fs.readFileSync(name);
const page = asset("index.html");
const icon = !wired && fs.readFileSync("soliobridge.png");
async function stopForSnapshot(all) {
  const running = phase === "Running";
  const before = snapshots.revision();
  if (!await stop(all)) throw Error("Incomplete Zigbee2MQTT shutdown");
  if (running) {
    if (snapshots.revision() === before) throw Error("Missing fresh coordinator backup");
    snapshots.recordCoordinator();
  }
  return running;
}
function scheduleReboot(send) {
  rebootPending = true;
  send(200, "Rebooting");
  setTimeout(() => {
    try {
      fs.writeFileSync("/run/bridge-control/reboot", "1");
    } catch {
      rebootPending = false;
      log("Reboot request failed. Restart the gateway service.");
    }
  }, 750);
}
async function handle(route, data, send) {
  if (snapshots?.pending() && route !== "/reboot" && route !== "/diagnostics")
    return send(409, "Restore interrupted. Reboot to finish.");
  if (trial() && route !== "/diagnostics") return send(409, "Validating the update.");
  if (route === "/updates" && appUpdate) {
    const releases = require("./updates.cjs");
    if (data?.action === "check") return releases.handle(data, send, software);
    let stopped = false;
    try {
      if (data.action === "download-status") return send(200, releases.downloadStatus(data.id));
      if (releases.downloading()) return send(409, "Download in progress.");
      if (data.action === "download-package")
        return send(200, releases.startDownload(data.signature, data.scope, transfer));
      if (data.action === "inspect-package") return send(200, appUpdate.inspect(data.package, data.scope, software));
      if (data.action === "begin-package") return send(200, transfer.begin(data.package, data.scope));
      if (data.action === "package-chunk")
        return send(200, transfer.chunk(data.id, data.offset, Buffer.from(data.bytes, "base64")));
      if (data.action !== "install-package") return send(400, "Invalid update request.");
      if (!["Running", "Setup ready", "Listening", "Client attached"].includes(phase))
        return send(409, "Wait for gateway startup.");
      await transfer.finish(data.id, async () => {
        const previous = phase;
        stopped = true;
        await stopForSnapshot(true);
        return previous;
      });
      return scheduleReboot(send);
    } catch (error) {
      if (stopped) { startBroker(); launch(); }
      if (stopped || error.code === "ENOSPC" || error.message === "Storage full")
        return send(507, "Could not safely stage the update.");
      return send(400, "Invalid update package.");
    }
  }
  if (route === "/diagnostics" && wired) return send(200, require("./diagnostics.cjs").report(status()));
  if (route === "/radio" && radio) {
    try {
      if (typeof data.action === "string" && data.action.startsWith("matter-")) {
        const [code, result] = await sensors.action(data);
        return send(code, result);
      }
      const [code, result] = await radio.request(data);
      if (code === 200 && data.action === "ssh") {
        // Only fixed operation labels, never credentials, names or key data.
        log("SSH  " + ({enable:"Enabled", disable:"Disabled", add:"Public key added",
          remove:"Public key removed", password:"Login secret set", clear:"Login secret removed"}[data.operation]));
        if (result === "Last sign-in method removed. SSH disabled.") log("SSH  Disabled");
      }
      return send(code, result);
    } catch { return send(503, "Radio service unavailable."); }
  }
  if (route === "/panel" && panel) return panel.handle(data, send);
  if (wired && !persistent && ["/backup", "/restore"].includes(route))
    return send(403, "Backup and restore require persistent storage.");
  if (route === "/backup") {
    if (!snapshots) return send(200, { format: "soliobridge-2", settings: cfg, zigbee: null });
    const resume = !!child || phase.startsWith("Retry in ");
    try {
      if (resume) await stopForSnapshot(false);
      return send(200, snapshots.capture(cfg));
    }
    catch { return send(409, "Check the coordinator and Zigbee2MQTT files before backing up."); }
    finally { if (resume) launch(); }
  }
  if (route === "/reboot") {
    if (!wired || !persistent) return send(403, "Persistent Ethernet profile required.");
    transfer?.close();
    await stop(true);
    return scheduleReboot(send);
  }
  if (route === "/shutdown") {
    await stop(true);
    send(200, "Powering off");
    setTimeout(() => process.exit(0), 450);
    return;
  }
  if (route === "/broker-crash" && fixture && mosq && brokerReady) {
    mosq.kill("SIGKILL");
    return send(200, "Fixture broker crash injected");
  }
  if (route === "/crash" && fixture && child) {
    child.kill("SIGKILL");
    return send(200, "Crash injected");
  }
  if (route === "/restart") {
    await stop();
    resetBrokerRetries();
    startBroker();
    launch();
    return send(200, "Service restarted");
  }
  if (route === "/stop") {
    await stop();
    return send(200, "Stopped until next boot");
  }
  if (route === "/restore" && (data.format !== "soliobridge-2" || (!snapshots && data.zigbee !== null)))
    return send(400, "Unknown backup format");
  if (!["/test", "/apply", "/restore"].includes(route)) return send(404, "Unknown operation");
  const options = route === "/restore" ? data.settings : data;
  if (route !== "/restore" && options.password === null) options.password = cfg.password;
  const next = validate(options);
  if (route === "/restore" && snapshots) {
    snapshots.valid(data);
    const resume = !!child || phase.startsWith("Retry in ");
    const resumeBroker = !!mosq || !!brokerTimer;
    let restored = false;
    try {
      const fresh = await stopForSnapshot(true);
      cfg = snapshots.restore(data, cfg, fresh);
      restored = true;
    } finally {
      if (!snapshots.pending()) {
        if (restored || resumeBroker) startBroker();
        if (!child && (restored || resume)) launch(restored && !data.zigbee);
      } else {
        phase = "Configuration error";
        log("Restore interrupted. Check storage before reboot.");
      }
    }
    return send(200, "Backup restored. Gateway restarting.");
  }
  if (route === "/test") {
    if (next.local && !mosq) return send(409, "Save with the local broker enabled first.");
    const ok = await test(next);
    return send(
      ok ? 200 : 422,
      ok ? "Broker accepted the connection." : "Connection failed. Check address and credentials.",
    );
  }
  const changed = ["address", "network", "dns"].some((k) => cfg[k] !== next[k]);
  const edit = wired && persistent && route === "/apply" && next.mode === "setup"
    ? { previous: cfg, next, broker: broker(next), reopenSetup: data.reopenSetup === true }
    : undefined;
  await stop(next.local !== cfg.local);
  save(next);
  startBroker();
  launch(true, edit);
  log("Saved " + cfg.mode + " mode" + (persistent ? " to persistent storage" : " for this boot"));
  return send(200, (persistent ? "Settings saved." : "Settings saved until reboot.") +
    (changed && !board ? " Restart the VM for network changes." : ""));
}
meter();
setInterval(() => {
  meter();
  const current = status();
  if (sensors && !busy && !rebootPending) {
    try { sensors.tick(cfg, current.radio); }
    catch { log("Sensor integration unavailable."); }
  }
}, 1500);
log(board
  ? persistent ? "Persistent storage mounted at /data" : "Temporary storage in RAM · Settings last until reboot"
  : "Mounted persistent settings disk · slot " + arg("slot"));
try {
  adoptCoordinator();
} catch {
  log("Z2M  Automatic setup unavailable. Check the original empty coordinator backup and p8 storage.");
}
startBroker();
launch();
http
  .createServer(async (req, res) => {
    const send = (code, message) => {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(message));
    };
    if (req.headers.host !== host) return send(403, "Use loopback");
    if (icon && req.url === "/soliobridge.png") {
      if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return res.writeHead(200, {
        "Content-Type": "image/png", "Content-Length": icon.length,
        "Cache-Control": "max-age=86400", "Cross-Origin-Resource-Policy": "same-origin",
      }).end(icon);
    }
    if (req.method === "GET" && ["/language.js", "/network-ui.js", "/sensors.js", "/updates.js", "/ssh.js"].includes(req.url)) {
      const name = req.url.slice(1);
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end((wired || name === "language.js") && fs.existsSync(name) ? asset(name) : "");
    }
    if (req.method === "GET" && req.url === "/inter.woff2") {
      res.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "max-age=86400" });
      return res.end(fs.readFileSync("inter.woff2"));
    }
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
      });
      return res.end(page);
    }
    if (req.method === "GET" && req.url === "/status") {
      const report = status();
      return send(200, report);
    }
    if (req.method === "GET" && req.url === "/setup-status" && radio) {
      const r = radio.status();
      if (!r?.wifi?.setup || r.lan) return send(503, "Setup unavailable.");
      return send(200, {radio: {wifi: r.wifi, lan: false}});
    }
    if (
      req.method !== "POST" ||
      req.headers.origin !== "http://" + host ||
      req.headers["content-type"] !== "application/json"
    )
      return send(403, "Invalid request");
    const auth = req.url === "/_owner" && owner;
    if ((!auth && busy) || rebootPending) return send(409, "Another operation is in progress");
    let body = "";
    try {
      req.setEncoding("utf8");
      for await (const part of req) {
        body += part;
        if (body.length > (req.url === "/updates" && appUpdate ? appUpdate.MAX_BODY :
            req.url === "/restore" && snapshots ? require("./snapshot.cjs").MAX_BODY : 8192))
          return send(413, "Request too large");
      }
      if (auth && !rebootPending) return send(200, await owner.handle(JSON.parse(body)));
      if (busy || rebootPending) return send(409, "Another operation is in progress");
      busy = true;
      try {
        await handle(req.url, JSON.parse(body), send);
      } finally {
        busy = false;
      }
    } catch (e) {
      send(
        400,
        e.message.startsWith("Use ") || e.message.startsWith("Invalid ")
          ? e.message
          : "Check the settings and disk space.",
      );
    }
  })
  .listen(8081, board ? "127.0.0.1" : "0.0.0.0");

if (board && fs.existsSync("/etc/bridge-hardware")) {
  require("./lan-status.cjs")(() => ({
    gateway: phase,
    broker: brokerReady ? "Online" : cfg.local ? "Starting" : "External",
  }));
}
