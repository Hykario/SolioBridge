// The privileged init scripts grant only the three LED channels, one input
// device and ALSA playback. No client-supplied path or mixer argument.
const fs = require("node:fs");
const { isIPv4 } = require("node:net");
const { networkInterfaces } = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const play = promisify(execFile);
const colors = {
  off: [0, 0, 0], green: [0, 12000, 0], amber: [18000, 7200, 0],
  red: [18000, 0, 0], blue: [0, 0, 22000],
};

function indicator(phase, broker) {
  if (phase === "Running" && broker) return "green";
  if (["Starting", "Setup ready", "Opening radio", "Stopping"].includes(phase)) return "amber";
  return "red";
}

function keyEvents(pressed, { begin, bounce, lost } = {}) {
  let down;
  return (buf) => {
    // ARM64 input_event. Stock USER_KEY is active low and emits a release
    // when the device is first opened. Never treat that as a button press.
    const type = buf.readUInt16LE(16), code = buf.readUInt16LE(18);
    if (type === 0 && code === 3) { // SYN_DROPPED. Discard incomplete gestures.
      down = undefined;
      lost?.();
      return;
    }
    if (type !== 1 || code !== 108) return;
    const value = buf.readInt32LE(20);
    const ms = Number(buf.readBigInt64LE(0)) * 1000 + Number(buf.readBigInt64LE(8)) / 1000;
    if (value === 0 && down === undefined) {
      down = ms;
      begin?.(ms);
    }
    if (value !== 1 || down === undefined) return;
    const elapsed = ms - down;
    down = undefined;
    if (elapsed >= 20) pressed(elapsed, ms);
    else bounce?.();
  };
}

const file = "/data/app/panel.json";
const validVolume = value => Number.isInteger(value) && value >= 0 && value <= 100;
function preferences(saved) {
  return {
    light: saved?.light !== false,
    feedback: saved?.feedback !== false,
    volume: validVolume(saved?.volume) ? saved.volume : 100,
  };
}
const prompts = ["new", "pending", "claimed", "holding", "release", "cancelled", "resetting", "failed",
  "address", "offline", "dot", ..."0123456789"];
const recording = name => "/usr/lib/bridge/voice/" + name + ".wav";

// Use a live dashboard address. A stale DHCP lease can survive a cable pull.
function panelAddress(interfaces, read) {
  for (const dev of ["eth0", "wlan0", "setup0"]) {
    try {
      const address = read("/run/lease-" + dev).trim();
      if (isIPv4(address) && address !== "0.0.0.0" &&
          interfaces[dev]?.some(i => i.family === "IPv4" && !i.internal && i.address === address) &&
          read("/sys/class/net/" + dev + "/carrier").trim() === "1") return address;
    } catch { /* No current lease or link. Try the next dashboard interface. */ }
  }
}

// panel-voice.py emits canonical 44-byte WAV headers followed by stereo PCM16.
// One continuous stream avoids reopening the DAC between digits.
function addressAudio(address, read) {
  const pcm = word => read(recording(word)).subarray(44);
  if (!isIPv4(address)) return pcm("offline");
  const pause = Buffer.alloc(48000 * 4 * 0.1);
  const parts = [pcm("address")];
  for (const digit of address) {
    if (digit === ".") parts.push(pause, pcm("dot"), pause);
    else parts.push(pcm(digit));
  }
  return Buffer.concat(parts);
}

async function playSound(name, signal, volume) {
  const input = name === "address" && addressAudio(
    panelAddress(networkInterfaces(), path => fs.readFileSync(path, "utf8")), fs.readFileSync);
  const job = play("/opt/bridge-speaker.sh", [name, String(volume)],
    { timeout: input ? 15000 : 7000, signal });
  if (input) {
    // Muting or a higher priority prompt may close the pipe during playback.
    job.child.stdin.on("error", () => job.child.kill());
    job.child.stdin.end(input);
  }
  await job;
}

// Keep timers and physical input in one state machine. HTTP requests never
// enter the input path. Only a fresh press after a release can confirm reset.
function controller({ gateway, log, write, factoryReset, enrollment, claim }, hardware) {
  const { speaker, voice, now, setColor, playSound } = hardware;
  let { key, led, settings } = hardware;
  settings = preferences(settings);
  let presses = 0, color, active, held, released, mode = "";
  let reset = "idle", since = 0, cue, cueEnd = 0, nextPrompt = 0;
  let lastTone = -Infinity, sequence = -Infinity, lastRelease = -Infinity;
  const opened = now();
  const busy = () => !!held || reset !== "idle" || mode === "pending";
  const blink = (time, period, color) => Math.floor(time / period) % 2 ? "off" : color;
  const testing = () => now() - sequence < 3900;

  function display(t) {
    if (reset === "holding") return "amber";
    if (reset === "release") return blink(t - since, 250, "red");
    if (reset === "confirm") return blink(t - since, 500, "red");
    if (reset === "resetting") return "red";
    if (t < cueEnd) return blink(t - cueEnd + 1200, 300, cue);
    if (mode === "pending") return blink(t, 350, "blue");
    if (t - sequence < 3900) return ["red", "green", "blue"][Math.floor((t - sequence) / 1300)];
    if (!settings.light) return "off";
    return mode === "new" ? "blue" : gateway();
  }
  function show() {
    if (!led) return;
    const next = display(now());
    if (next === color) return;
    try {
      setColor(colors[next]);
      color = next;
    } catch {
      led = false;
      log("Panel  LED unavailable");
    }
  }
  function sound(name) {
    if (!speaker || settings.volume === 0 ||
        (name === "play" && (active || now() - lastTone < 1500)) ||
        (name === "address" && (!voice || (active && active.name !== "new")))) return false;
    lastTone = now();
    // Supersede stale instructions instead of queuing them behind a test.
    const old = active, job = new AbortController();
    job.name = name;
    old?.abort();
    active = job;
    job.done = (async () => {
      try {
        if (old) await old.done;
        if (job.signal.aborted) return false;
        await playSound(voice ? name : "play", job.signal, settings.volume);
        return true;
      } catch {
        if (!job.signal.aborted) log("Panel  Speaker playback failed");
        return false;
      } finally {
        if (active === job) active = undefined;
      }
    })();
    return job.done;
  }
  function save(changes) {
    const updated = { ...settings, ...changes };
    write(file, JSON.stringify(updated));
    settings = updated;
    show();
  }
  function transition(next) {
    reset = next;
    since = now();
    show();
  }
  function notify(name, color) {
    cue = color;
    cueEnd = now() + 1200;
    nextPrompt = cueEnd + 500;
    show();
    void sound(name);
  }
  function cancel() {
    if (held) held.ignore = true;
    if (reset === "idle" || reset === "resetting") return;
    transition("idle");
    notify("cancelled", "amber");
    log("Panel  Reset cancelled");
  }
  async function confirm() {
    transition("resetting");
    log("Panel  Reset confirmed by physical button");
    await sound("resetting");
    try {
      if (await factoryReset() === false) throw Error();
    } catch {
      transition("idle");
      notify("failed", "red");
      log("Panel  Reset failed");
    }
  }

  function tick() {
    const t = now();
    if (reset === "confirm") {
      if (t - since >= 15000 || (held && !held.ignore && t - held.at >= 1000)) cancel();
    } else if (held && !held.ignore && factoryReset && reset !== "resetting") {
      const age = t - held.at;
      if (age >= 25000) cancel(); // A jammed key must return to idle first.
      else if (age >= 10000 && reset === "holding") {
        transition("release");
        void sound("release");
      } else if (age >= 5000 && reset === "idle" && (led || (speaker && settings.volume > 0))) {
        transition("holding");
        void sound("holding");
      }
    }
    if (reset === "idle" && !held && enrollment && t >= nextPrompt) {
      nextPrompt = t + 250;
      const current = enrollment();
      if (mode !== current) {
        mode = current;
        if (mode === "pending" || mode === "new") {
          sequence = -Infinity;
          void sound(mode);
        }
      }
    }
    show();
  }
  function begin(stamp) {
    const t = now();
    sequence = -Infinity;
    held = {
      at: t, pending: mode === "pending" && enrollment?.() === "pending",
      ignore: t - opened < 500 || t - lastRelease < 100 || reset === "resetting" ||
        (reset === "confirm" && (t - since < 300 || stamp - released < 300)),
    };
    show();
  }
  function end(duration, stamp) {
    const press = held;
    held = undefined;
    lastRelease = now();
    if (!press || press.ignore) return;
    if (duration < 40) {
      if (reset !== "confirm") cancel();
      return;
    }
    presses++;
    // evdev timestamps may jump if wall time is corrected. Require an
    // independent monotonic hold and a live second tap, even on backlog.
    const elapsed = now() - press.at;
    if (Math.abs(elapsed - duration) > 400) return cancel();
    if (reset === "confirm") {
      if (duration < 1000 && now() - since < 15000 && stamp - released < 15000)
        void confirm();
      else cancel();
      return;
    }
    if (duration >= 5000 || reset !== "idle") {
      if (duration >= 10000 && duration < 25000 && elapsed >= 9850 &&
          (reset === "release" || reset === "holding")) {
        if (reset === "holding") void sound("release");
        released = stamp;
        transition("confirm");
      } else cancel();
      return;
    }
    if (duration >= 2000) {
      if (!led) return;
      try {
        save({ light: !settings.light });
        log("Panel  Button held. Status light " + (settings.light ? "on" : "off"));
      } catch { log("Panel  Could not save light setting"); }
      return;
    }
    log("Panel  Button pressed");
    if (duration >= 1000) return;
    const pending = enrollment?.() === "pending";
    if (press.pending || mode === "pending" || pending) {
      if (press.pending && pending && claim?.(press.at)) {
        mode = "";
        notify("claimed", "green");
      }
      return;
    }
    if (settings.feedback) void sound("address");
  }
  const event = keyEvents(end, {
    begin,
    bounce() { held = undefined; if (reset !== "confirm") cancel(); },
    lost() { held = undefined; cancel(); },
  });
  return {
    event, tick,
    disconnect() { key = false; held = undefined; cancel(); },
    status: () => ({ ...settings, led, color, testing: testing(), speaker, key, presses,
      voice, reset, enrollment: mode }),
    async handle(data, send) {
      if (busy() || testing() || now() < cueEnd)
        return send(409, "Wait for the current button action or light test to finish.");
      if (data?.action === "cycle" && led) {
        sequence = now();
        show();
        return led ? send(200, "Testing red, green and blue.") : send(409, "LED test unavailable.");
      }
      if (data?.action === "beep" && speaker)
        return await sound("play") ? send(200, "Test tone played.") : send(409, "Check the speaker or try again shortly.");
      if (data?.action === "volume" && validVolume(data.volume)) {
        save({ volume: data.volume });
        if (settings.volume === 0) active?.abort();
        return send(200, "Panel preference saved.");
      }
      if (["light", "feedback"].includes(data?.action) && typeof data.enabled === "boolean") {
        save({ [data.action]: data.enabled });
        return send(200, "Panel preference saved.");
      }
      return send(400, "Unavailable panel action.");
    },
  };
}

function start(options) {
  const { log } = options;
  const speaker = fs.existsSync("/run/bridge-speaker");
  let settings = preferences(), fd;
  if (fs.existsSync(file)) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      settings = preferences(saved);
    } catch { log("Panel  Could not read preferences"); }
  }
  try {
    const path = fs.readFileSync("/run/bridge-panel-key", "utf8").trim();
    if (!/^\/dev\/input\/event[0-9]+$/.test(path)) throw Error();
    fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  } catch { log("Panel  Button unavailable"); }
  const panel = controller(options, {
    key: fd !== undefined, settings, speaker,
    voice: speaker && prompts.every(p => fs.existsSync(recording(p))),
    led: fs.existsSync("/run/bridge-panel-led"),
    now: () => performance.now(),
    setColor(rgb) {
      [6, 8, 7].forEach((chip, i) => {
        fs.writeFileSync("/sys/class/pwm/pwmchip" + chip + "/pwm0/duty_cycle", String(rgb[i]));
      });
    },
    playSound,
  });
  const buf = Buffer.alloc(24);
  setInterval(() => {
    if (fd !== undefined) {
      try {
        for (let i = 0; i < 32; i++) {
          if (fs.readSync(fd, buf, 0, 24) !== 24) throw Error();
          panel.event(buf);
        }
      } catch (e) {
        if (e.code !== "EAGAIN" && e.code !== "EINTR") {
          fs.closeSync(fd);
          fd = undefined;
          panel.disconnect();
          log("Panel  Button disconnected");
        }
      }
    }
    panel.tick();
  }, 75);
  return { status: panel.status, handle: panel.handle };
}
module.exports = { start, controller, indicator, keyEvents, preferences, panelAddress, addressAudio };
