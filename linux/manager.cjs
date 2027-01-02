// The board's authenticated Ethernet service forwards to these loopback listeners.
"use strict";

const { broker, probe, createBroker, zigbeeConnection } = require("./gateway-broker.cjs");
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
const { defaults, validate } = require("./gateway-settings.cjs")({ board, wired, fixture, persistent });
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
  if (/password|network.key|auth.token|bind[ _-]?key/i.test(s)) s = "[sensitive line hidden]";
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

const localBroker = createBroker({
  dir, board, persistent: wired && persistent, enabled: () => cfg.local,
  mqtt, write, monitor, terminate, log,
});

let child, bridge, serial, peer, timer;
let zigbeeMqtt = "Not connected";
let phase = "Stopped", restarts = 0, attempt = 0;

function configure(edit) {
  if (wired && persistent) {
    const { adopt, editSettings } = require("./bridge-zigbee.cjs");
    if (adopt({ source: "/tmp/bridge-radio", dir, cfg, defaults, write, yaml }))
      log("Z2M  Resuming the existing MG24 network with joining closed");
    const updated = editSettings(yaml.load(read(zfile)), edit);
    if (updated) write(zfile, yaml.dump(updated));
    return;
  }
  // Only the isolated lab and the read-only RAM probe use a template.
  const z = fs.existsSync(zfile) ? yaml.load(read(zfile)) : {};
  z.version = 5;
  z.onboarding = wired;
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
function launch(edit) {
  if (cfg.mode === "tcp") return tcp();
  try {
    if (wired || cfg.mode === "standalone") configure(edit);
  } catch {
    phase = "Configuration error";
    log("Z2M  Configuration error. Check storage and restore the matching Zigbee network backup.");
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
  if (wired && persistent) {
    delete env.Z2M_ONBOARD_FORCE_RUN;
    env.Z2M_ONBOARD_NO_SERVER = "1";
  } else if (cfg.mode === "setup") env.Z2M_ONBOARD_FORCE_RUN = "1";
  const started = performance.now();
  const args = [modules + "zigbee2mqtt/index.js"];
  if (wired && persistent && fs.existsSync(coordinator)) {
    env.BRIDGE_RESUME = "1";
    args.unshift("--require", zigbeeRoot + "/bridge-zigbee.cjs");
  }
  const p = (child = spawn(process.execPath, args, { env }));
  zigbeeMqtt = "Connecting";
  monitor(p, "Z2M", (line) => {
    if (child !== p) return;
    zigbeeMqtt = zigbeeConnection(line, zigbeeMqtt);
    if (line.includes("Onboarding page is available")) {
      phase = "Setup ready";
      zigbeeMqtt = "Not connected";
    }
    if (line.includes("Starting zigbee-herdsman")) phase = "Opening radio";
    if (line.includes("Zigbee2MQTT started!") && phase !== "Running") {
      phase = "Running";
      if (appUpdate) void radio.gatewayRunning(true);
    }
  });
  p.once("close", (code, signal) => {
    if (child !== p) return;
    child = null;
    if (appUpdate) void radio.gatewayRunning(false);
    zigbeeMqtt = "Not connected";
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
  zigbeeMqtt = "Not connected";
  const old = child;
  child = null;
  if (appUpdate && !recovery) await radio.gatewayRunning(false);
  closeTCP();
  await terminate(old);
  if (all) {
    await bridgeMqtt?.stop();
    await sensors?.stop();
    await localBroker.stop();
  }
  phase = "Stopped";
  return !old || old.exitCode === 0;
}
let peak = 0,
  low = Infinity;
const panelDriver = wired ? require("./panel.cjs") : null;
const radio = wired ? require("./radio.cjs") : null;
const sensors = wired && !recovery
  ? require("./sensors.cjs").create({dir, write, mqtt, broker, terminate, persistent}) : null;
// Deliberately absent from performAction() and the web proxy. Only the physical
// hold, release and confirmation sequence calls this function.
async function factoryReset() {
  if (!wired || !persistent || locked() || rebootPending || trial()) throw Error("Gateway busy");
  rebootPending = true;
  try {
    await stop(true);
    transfer?.close();
    write("/run/bridge-control/factory-reset", "1");
  } catch (error) {
    rebootPending = false;
    if (!recovery) {
      localBroker.start();
      launch();
    }
    throw error;
  }
}
const panel = panelDriver?.start({
  gateway: () => panelDriver.indicator(phase, !cfg.local || localBroker.ready),
  factoryReset: persistent ? factoryReset : undefined,
  enrollment: owner?.enrollment,
  claim: owner?.claim,
  log,
  write,
});
function chipTemperature() {
  return wired ? require("./diagnostics.cjs").chipTemperature(read) : null;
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
    apiTokens: api?.list(),
    zigbeeMqtt,
    bridgeMqtt: bridgeMqtt?.view(cfg),
    board,
    persistent,
    hasPassword: !!password,
    fixture,
    phase,
    cpu: cpu.load(),
    temp: chipTemperature(),
    restarts,
    available,
    total: mib(mem, "MemTotal"),
    low,
    peak,
    z2m: mib(z, "VmRSS"),
    manager: mib(read("/proc/self/status"), "VmRSS"),
    uptime: Math.round(os.uptime()),
    version: require(modules + "zigbee2mqtt/package.json").version,
    herdsman: software?.herdsman,
    // Reserved blocks are unavailable to the unprivileged gateway account.
    storage: Math.round(((disk.blocks - disk.bfree + disk.bavail) * disk.bsize) / 1048576),
    free: Math.round((disk.bavail * disk.bsize) / 1048576),
    slot: arg("slot"),
    release: wired ? require("./updates.cjs").policy.version : undefined,
    updateFailed: !!appUpdate && fs.existsSync("/run/update-failed"),
    updateTrial: !!trial(),
    updateSchedule: automatic?.status(),
    build: wired ? read("/etc/bridge-hardware").trim() : arg("build"),
    network: read("/run/netmode").trim(),
    address: os.networkInterfaces().eth0?.find((i) => i.family === "IPv4")?.address,
    dns: read("/etc/resolv.conf").match(/nameserver\s+([^\s]+)/)?.[1],
    brokerRestarts: localBroker.restarts,
    broker: localBroker.status,
    logs,
  };
}
let busy = false, rebootPending = false, automatic;
function locked() { return busy || automatic?.running; }
const zigbeeRoot = !recovery && (appUpdate && fs.existsSync("/run/zigbee/node_modules") ? "/run/zigbee" : __dirname);
const modules = zigbeeRoot && zigbeeRoot + "/node_modules/";
const software = !recovery && appUpdate && {
  tag: require("./updates.cjs").policy.version,
  z2m: require(modules + "zigbee2mqtt/package.json").version,
  herdsman: require(modules + "zigbee-herdsman/package.json").version,
};
const transfer = software ? appUpdate.transfer("/data/app", software) : null;
const bridgeMqtt = !recovery && appUpdate ? require("./bridge-mqtt.cjs").create({
  file: dir + "bridge-mqtt.json", write, status, run, mqtt,
  mac: fs.existsSync("/sys/class/net/eth0/address") ? read("/sys/class/net/eth0/address").trim() : "",
}) : null;
if (recovery) return;
const cpu = require("./cpu-metrics.cjs")(read, wired && persistent);
async function handle(route, data, send) {
  busy = true;
  try { await performAction(route, data, send); }
  finally { busy = false; }
}
function run(route, data, send) {
  if (locked() || rebootPending || trial() || snapshots.pending() || phase === "Stopping")
    return send(409, "Busy");
  if (route !== "/panel" && (transfer.active() || require("./updates.cjs").downloading()))
    return send(409, "Update in progress.");
  if (route === "/firmware/install")
    return automatic.requestFirmware() ? send(202, "Checking for firmware.") : send(409, "Busy");
  return handle(route, data, send);
}
const api = appUpdate && require("./bridge-api.cjs").create({file: dir + "api-tokens.json", write, status, run});
if (appUpdate) {
  automatic = require("./updates.cjs").schedule({
    dir, write, software, transfer, log,
    ready: () => phase === "Running" && (!cfg.local || localBroker.ready) && !snapshots.pending() &&
      !rebootPending && !trial() && radio.status()?.network?.synced === true,
    install: id => stageUpdate(id, requestReboot),
  });
}
if (radio) radio.announce();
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
async function stageUpdate(id, onStaged) {
  let stopped = false;
  try {
    await transfer.finish(id, async () => {
      stopped = true;
      if (!await stopForSnapshot(true)) throw Error("Gateway stopped before backup");
      return "Running";
    }, onStaged);
  } catch (error) {
    if (!stopped) throw error;
    localBroker.start();
    launch();
    throw Object.assign(Error("Could not safely stage the update.", { cause: error }), { code: "ESTAGE" });
  }
}
function requestReboot() {
  const flag = "/run/bridge-control/reboot";
  fs.writeFileSync(flag + ".new", "1");
  fs.renameSync(flag + ".new", flag);
  rebootPending = true;
}
function scheduleReboot(send) {
  rebootPending = true;
  send(200, "Rebooting");
  setTimeout(() => {
    try {
      requestReboot();
    } catch {
      rebootPending = false;
      log("Reboot request failed. Restart the gateway service.");
    }
  }, 750);
}
async function performAction(route, data, send) {
  if (snapshots?.pending() && route !== "/reboot" && route !== "/diagnostics")
    return send(409, "Restore interrupted. Reboot to finish.");
  if (trial() && route !== "/diagnostics") return send(409, "Validating the update.");
  if (route === "/api-tokens" && api) return api.manage(data, send);
  if (route === "/bridge-mqtt" && bridgeMqtt) return bridgeMqtt.configure(cfg, data, send);
  if (route === "/updates" && appUpdate) {
    const releases = require("./updates.cjs");
    if (data?.action === "check") return releases.handle(data, send, software);
    try {
      if (data.action === "download-status") return send(200, releases.downloadStatus(data.id));
      if (releases.downloading()) return send(409, "Download in progress.");
      if (data.action === "schedule") return automatic.configure(data, send);
      if (data.action === "download-package")
        return send(200, releases.startDownload(data.signature, data.scope, transfer));
      if (data.action === "inspect-package") return send(200, appUpdate.inspect(data.package, data.scope, software));
      if (data.action === "begin-package") return send(200, transfer.begin(data.package, data.scope));
      if (data.action === "package-chunk")
        return send(200, transfer.chunk(data.id, data.offset, Buffer.from(data.bytes, "base64")));
      if (data.action !== "install-package") return send(400, "Invalid update request.");
      if (phase !== "Running")
        return send(409, "Wait for gateway startup.");
      await stageUpdate(data.id);
      return scheduleReboot(send);
    } catch (error) {
      if (error.code === "ESTAGE" || error.code === "ENOSPC" || error.message === "Storage full")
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
          root:data.enabled ? "Root login enabled" : "Root login disabled",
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
  if (route === "/broker-crash" && fixture && localBroker.ready) {
    localBroker.crash();
    return send(200, "Fixture broker crash injected");
  }
  if (route === "/crash" && fixture && child) {
    child.kill("SIGKILL");
    return send(200, "Crash injected");
  }
  if (route === "/restart") {
    await stop();
    localBroker.resetRetries();
    localBroker.start();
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
  if (route !== "/test" && bridgeMqtt) {
    const integration = bridgeMqtt.view(cfg);
    if (integration.enabled && next.topic === integration.topic) return send(400, "Use a different base topic.");
    if (integration.enabled && bridgeMqtt.changed(cfg, next))
      return send(409, "Turn off bridge MQTT before changing brokers.");
    if (!cfg.local && (cfg.password !== next.password || cfg.user !== next.user)) await bridgeMqtt.stop();
  }
  if (route === "/restore" && snapshots) {
    snapshots.valid(data);
    const resume = !!child || phase.startsWith("Retry in ");
    const resumeBroker = localBroker.active;
    let restored = false;
    try {
      const fresh = await stopForSnapshot(true);
      cfg = snapshots.restore(data, cfg, fresh);
      restored = true;
    } finally {
      if (!snapshots.pending()) {
        if (restored || resumeBroker) localBroker.start();
        if (!child && (restored || resume)) launch();
      } else {
        phase = "Configuration error";
        log("Restore interrupted. Check storage before reboot.");
      }
    }
    return send(200, "Backup restored. Gateway restarting.");
  }
  if (route === "/test") {
    if (next.local && !localBroker.running) return send(409, "Save with the local broker enabled first.");
    const ok = await probe(mqtt, next);
    return send(
      ok ? 200 : 422,
      ok ? "Broker accepted the connection." : "Connection failed. Check address and credentials.",
    );
  }
  const changed = ["address", "network", "dns"].some((k) => cfg[k] !== next[k]);
  const edit = wired && persistent && route === "/apply"
    ? { previous: cfg, next, broker: broker(next) }
    : undefined;
  await stop(next.local !== cfg.local);
  save(next);
  localBroker.start();
  launch(edit);
  log("Saved " + cfg.mode + " mode" + (persistent ? " to persistent storage" : " for this boot"));
  return send(200, (persistent ? "Settings saved." : "Settings saved until reboot.") +
    (changed && !board ? " Restart the VM for network changes." : ""));
}
cpu.sample();
setInterval(cpu.sample, 1000);
setInterval(() => {
  const current = status();
  const power = current.radio?.cpu;
  if (power && (power.running !== (phase === "Running") || power.failed))
    void radio.gatewayRunning(phase === "Running");
  if (sensors && !busy && !rebootPending && phase !== "Stopping") {
    try { sensors.tick(cfg, current.radio); }
    catch { log("Sensor integration unavailable."); }
  }
  if (automatic && !locked() && !rebootPending && !trial() && !snapshots.pending())
    automatic.tick(current.radio?.network).catch(() => log("Automatic update schedule unavailable."));
  if (bridgeMqtt && !busy && !rebootPending && !trial() && !snapshots.pending() && phase !== "Stopping" &&
      (!automatic.running || phase === "Running")) {
    if (current.bridgeMqtt.discovery && current.bridgeMqtt.connected)
      automatic.pollFirmware().catch(() => log("Firmware check unavailable."));
    try { bridgeMqtt.tick(cfg, current); }
    catch { log("Bridge MQTT unavailable."); }
  }
}, 1500);
log(board
  ? persistent ? "Persistent storage mounted at /data" : "Temporary storage in RAM · Settings last until reboot"
  : "Mounted persistent settings disk · slot " + arg("slot"));
const limits = new Map();
if (appUpdate) limits.set("/updates", appUpdate.MAX_BODY);
if (snapshots) limits.set("/restore", require("./snapshot.cjs").MAX_BODY);
const request = require("./gateway-http.cjs").createHandler({
  host, wired, read: fs.readFileSync, status, radio, owner, api, limits,
  cpuLive: wired && persistent && (() => ({ ...cpu.live(), temp: chipTemperature() })),
  blocked: auth => rebootPending || (!auth && locked()),
  handle,
});
async function startGateway() {
  // The radio supervisor can outlive a manager crash with a low clock selected.
  if (appUpdate) await radio.gatewayRunning(false);
  localBroker.start();
  launch();
  http.createServer(request).listen(8081, board ? "127.0.0.1" : "0.0.0.0");
}
startGateway().catch(() => {
  console.error("Could not start the gateway manager.");
  process.exit(1);
});

if (board && fs.existsSync("/etc/bridge-hardware")) {
  require("./lan-status.cjs")(() => ({
    gateway: phase,
    broker: localBroker.ready ? "Online" : cfg.local ? "Starting" : "External",
  }));
}
