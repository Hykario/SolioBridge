"use strict";

const fs = require("node:fs");
const childProcess = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

const { stripVTControlCharacters } = require("node:util");

// Track the running Zigbee2MQTT client, independently of probes and the local broker process.
function zigbeeConnection(line, previous) {
  const match = /^(?:\[[^\]]+\]\s*)?(?:\w+:\s*)?z2m:\s*(.*)$/.exec(stripVTControlCharacters(line).trim());
  if (!match) return previous;
  const message = match[1];
  if (message === "Connected to MQTT server") return "Connected";
  if (message.startsWith("Connecting to MQTT server at ")) return "Connecting";
  if (/^(Not connected to MQTT server!|Disconnecting from MQTT server|MQTT (disconnect:|error:|failed to connect))/.test(message))
    return "Not connected";
  return previous;
}

const retrySeconds = [3, 10, 30];

function broker(config) {
  return config.local
    ? { server: "mqtt://127.0.0.1:1883" }
    : { server: config.server, user: config.user || undefined, password: config.password || undefined };
}

function probe(mqtt, config) {
  const { server, user, password } = broker(config);
  return new Promise(resolve => {
    const client = mqtt.connect(server, {
      username: user,
      password,
      reconnectPeriod: 0,
      connectTimeout: 5000,
    });
    const timer = setTimeout(() => finish(false), 7500);
    let finished = false;
    function finish(ok) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(ok);
      client.end(true);
    }
    client.once("connect", () => finish(true));
    client.on("error", () => finish(false));
  });
}

function createBroker({ dir, board, persistent, enabled, mqtt, write, monitor, terminate, log }) {
  let child,
    timer,
    ready = false,
    failed = false,
    attempt = 0,
    restarts = 0;

  function resetRetries() {
    clearTimeout(timer);
    timer = undefined;
    attempt = 0;
    failed = false;
  }

  function configure() {
    const bind = board ? "127.0.0.1" : "0.0.0.0";
    let text = "listener 1883 " + bind + "\nallow_anonymous true\nlog_dest stdout\n";
    if (persistent) {
      const store = dir + "mosquitto/";
      fs.mkdirSync(store, { mode: 0o700, recursive: true });
      text +=
        "persistence true\npersistence_location " +
        store +
        "\nautosave_interval 1800\nautosave_on_changes false\n";
    }
    const file = dir + "mosquitto.conf";
    write(file, text);
    return file;
  }

  async function check(proc) {
    for (let i = 0; i < 5 && child === proc; i++) {
      if (await probe(mqtt, { local: true })) {
        if (child === proc) ready = true;
        return;
      }
      await delay(700);
    }
    if (child === proc) log("Broker startup probe failed");
  }

  function start() {
    if (!enabled() || child || timer || failed) return;
    const started = performance.now();
    const proc = childProcess.spawn("/usr/sbin/mosquitto", ["-c", configure()]);
    child = proc;
    monitor(proc, "MQTT");
    proc.once("close", () => {
      if (child !== proc) return;
      child = null;
      ready = false;
      if (performance.now() - started > 300000) attempt = 0;
      if (attempt >= retrySeconds.length) {
        failed = true;
        log("MQTT  Broker restart limit reached. Restart the service to retry.");
        return;
      }
      const seconds = retrySeconds[attempt++];
      log("MQTT  Broker exited. Retrying in " + seconds + "s");
      timer = setTimeout(() => {
        timer = undefined;
        if (!enabled()) return;
        restarts++;
        start();
      }, seconds * 1000);
    });
    check(proc).catch(() => log("Broker probe failed"));
  }

  async function stop() {
    resetRetries();
    // Detach first so an intentional stop cannot schedule a retry.
    const previous = child;
    child = null;
    ready = false;
    await terminate(previous);
  }

  return {
    start,
    stop,
    resetRetries,
    get running() {
      return !!child;
    },
    get active() {
      return !!child || !!timer;
    },
    get ready() {
      return ready;
    },
    get restarts() {
      return restarts;
    },
    get status() {
      if (child) return ready ? "Online" : "Starting";
      if (timer) return "Retrying";
      return failed ? "Failed" : "Off";
    },
    crash() {
      child.kill("SIGKILL");
    },
  };
}

module.exports = { broker, probe, createBroker, zigbeeConnection };
