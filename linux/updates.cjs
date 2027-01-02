// Dashboard releases use signed SBU headers. The host can independently
// authenticate the corresponding source archive with the same pinned key.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const repo = "Hykario/SolioBridge";
const api = "https://api.github.com/repos/" + repo + "/releases";
const archive = "SolioBridge-BridgeMT-V1.1.tar.gz";
const manifest = "SolioBridge-BridgeMT-V1.1.json";
const target = { format: 1, board: "Bridge-MT V1.1", sdk: 197, kernel: "6.1.111-rt42", archive };
// Set these together in a reviewed build. No trust on first use and no key
// supplied by GitHub, the dashboard, the update file or writable storage.
const policy = Object.freeze({
  version: "v1.2.2-beta.12",
  publicKey: fs.readFileSync(require("node:path").join(__dirname, "update-key.pub"), "ascii"),
});
// Local system packages may be prereleases. GitHub offers and both dependency
// versions must remain numeric. Compare the sequence numerically (rc.10 > rc.2).
const version = /^v(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-(beta|rc)\.([1-9]\d{0,7}))?$/;
const firmwareTag = tag => typeof tag === "string" && version.test(tag) && !/^v0\.0\.0(?:-|$)/.test(tag);
const stable = tag => typeof tag === "string" && version.test(tag) && !tag.includes("-");
const digest = (data) => crypto.createHash("sha256").update(data).digest("hex");

function compare(a, b) {
  const left = version.exec(a), right = version.exec(b);
  if (!left || !right) throw Error("Invalid version");
  for (let i = 1; i <= 3; i++) if (left[i] !== right[i]) return Number(left[i]) - Number(right[i]);
  if (left[4] === right[4]) return left[4] ? Number(left[5]) - Number(right[5]) : 0;
  if (!left[4] || !right[4]) return left[4] ? -1 : 1;
  return left[4] === "beta" ? -1 : 1;
}

function asset(row, name) {
  const items = row.assets.filter((a) => a?.name === name);
  const item = items[0];
  if (items.length !== 1 || item.state !== "uploaded" || !Number.isSafeInteger(item.id) ||
      item.id <= 0 || !Number.isSafeInteger(item.size) || item.size <= 0) return null;
  return item;
}

function candidates(rows) {
  if (!Array.isArray(rows)) throw Error("Invalid release list");
  return rows.filter((r) =>
    r?.draft === false && r.prerelease === false && stable(r.tag_name) &&
    Array.isArray(r.assets) && asset(r, archive)?.size <= 128 * 1024 * 1024 &&
    asset(r, manifest)?.size <= 4096
  ).sort((a, b) => compare(b.tag_name, a.tag_name));
}

// Sign the exact UTF-8 bytes of JSON.stringify({ ...target, tag, size, sha256 }).
// Reject extra fields and non-canonical representations at the trust boundary.
function verify(envelope, trust) {
  const { tag, size, sha256, signature } = envelope;
  const payload = JSON.stringify({ ...target, tag, size, sha256 });
  if (!stable(tag) || !(firmwareTag(trust.version) || trust.version === "v0.0.0") || compare(tag, trust.version) <= 0 ||
      !Number.isSafeInteger(size) || size <= 0 || size > 128 * 1024 * 1024 ||
      typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) ||
      typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      JSON.stringify(envelope) !== JSON.stringify({ ...target, tag, size, sha256, signature }))
    throw Error("Incompatible update");
  const key = crypto.createPublicKey(trust.publicKey);
  if (key.asymmetricKeyType !== "ed25519" ||
      !crypto.verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64")))
    throw Error("Invalid signature");
  return envelope;
}

class GitHubLimit extends Error {
  constructor(seconds) {
    super("GitHub request limit reached");
    this.seconds = seconds;
  }
}

function retryDelay({ status, headers }) {
  const exhausted = headers.get("x-ratelimit-remaining") === "0";
  const retry = Number(headers.get("retry-after"));
  if (status !== 429 && !(status === 403 && (exhausted || retry > 0))) return 0;
  // Use GitHub's clock for the reset interval, even if the bridge just booted.
  const now = Date.parse(headers.get("date")) || Date.now();
  const reset = exhausted ? Number(headers.get("x-ratelimit-reset")) - now / 1000 : 0;
  const valid = n => Number.isSafeInteger(n) && n > 0 && n <= 86400 ? n : 0;
  return Math.max(valid(retry), valid(Math.ceil(reset))) || 60;
}

async function request(url, limit, signal, binary = false, stream = false) {
  const headers = {
    "User-Agent": "SolioBridge",
    Accept: binary ? "application/octet-stream" : "application/vnd.github+json",
  };
  const options = { signal, redirect: "manual", headers };
  let response = await fetch(url, options);
  if (binary && response.status === 302) {
    await response.body?.cancel();
    const next = new URL(response.headers.get("location"));
    if (next.origin !== "https://release-assets.githubusercontent.com" || next.username || next.password)
      throw Error("Unexpected release host");
    response = await fetch(next, options);
  }
  if (response.status !== 200 || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    const delay = retryDelay(response);
    if (delay) throw new GitHubLimit(delay);
    throw Error("Release unavailable");
  }
  if (stream) return response.body;
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    if ((length += part.length) > limit) throw Error("Release too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

// A manual check replaces only the offers on the panel that requested it.
const systemOffers = new Map(), zigbeeOffers = new Map();
async function check(trust = policy, get = request, includeCurrent = false,
  selections = includeCurrent ? zigbeeOffers : systemOffers) {
  if (!trust.publicKey || !firmwareTag(trust.version) ||
      crypto.createPublicKey(trust.publicKey).asymmetricKeyType !== "ed25519")
    throw Error("Invalid release policy");
  const signal = AbortSignal.timeout(18000);
  const rows = JSON.parse(await get(api + "?per_page=30", 1024 * 1024, signal));
  const filename = row => "SolioBridge-" + row.tag_name + ".sbu";
  const choices = rows.filter(row => row?.draft === false && row.prerelease === false &&
    stable(row.tag_name) && (compare(row.tag_name, trust.version) > 0 || (includeCurrent && row.tag_name === trust.version)) &&
    Array.isArray(row.assets) && asset(row, filename(row))?.size <= 242 * 1048576)
    .sort((a, b) => compare(b.tag_name, a.tag_name)).slice(0, 5);
  const releases = [];
  selections.clear();
  let rejected = false;
  for (const row of choices) {
    const file = asset(row, filename(row));
    const url = api + "/assets/" + file.id;
    const stream = await get(url, file.size, signal, true, true);
    let prefix = Buffer.alloc(0);
    for await (const part of stream) {
      prefix = Buffer.concat([prefix, part.subarray(0, 2048 - prefix.length)]);
      if (prefix.length === 2048) break;
    }
    try {
      const end = prefix.indexOf(10);
      if (end < 1 || prefix[end + 89] !== 10) throw Error();
      const pkg = require("./app-update.cjs").verify({
        ...JSON.parse(prefix.subarray(0, end)), signature: prefix.toString("ascii", end + 1, end + 89),
      }, trust);
      if (pkg.tag !== row.tag_name || end + 90 + pkg.sections.reduce((n, p) => n + p[0], 0) !== file.size)
        throw Error();
      selections.set(pkg.signature, { url, size: file.size, pkg });
      releases.push(pkg);
    } catch { rejected = true; }
  }
  return { state: rejected ? "rejected" : "checked", releases };
}

// Stream directly to the same bounded writer as local uploads. A client can
// select a recently verified offer, never a URL, asset ID or arbitrary path.
let progress;
function startDownload(signature, scope, transfer, get = request) {
  const offer = (scope === "z2m" ? zigbeeOffers : systemOffers).get(signature);
  if (!offer || progress?.running) throw Error("Unknown or busy release");
  const { id } = transfer.begin(offer.pkg, scope);
  progress = { id, running: true, offset: 0 };
  streamSection(offer, scope, transfer, progress, get).catch(() => {
    transfer.close();
    progress.failed = true;
  }).finally(() => { progress.running = false; });
  return { id };
}
async function streamSection({ url, size, pkg }, scope, transfer, job, get) {
  const index = require("./app-update.cjs").section(scope);
  const length = pkg.sections[index][0];
  job.length = length;
  const start = size - pkg.sections.slice(index).reduce((n, pair) => n + pair[0], 0);
  const stream = await get(url, size, AbortSignal.timeout(300000), true, true);
  let position = 0;
  for await (const part of stream) {
    const skip = Math.max(0, start - position);
    position += part.length;
    if (position > size) throw Error("Release too large");
    if (skip < part.length && job.offset < length) {
      const take = Math.min(part.length - skip, length - job.offset);
      job.offset = transfer.chunk(job.id, job.offset, part.subarray(skip, skip + take)).offset;
    }
  }
  if (position !== size || job.offset !== length) throw Error("Incomplete download");
}
function downloadStatus(id) {
  if (!progress || id !== progress.id) throw Error("Unknown download");
  return { ...progress };
}

// All dashboard sessions share the bridge's unauthenticated GitHub quota.
let retryAt = 0;
async function available(includeCurrent, trust, get, selections) {
  const remaining = Math.ceil((retryAt - performance.now()) / 1000);
  if (remaining > 0) throw new GitHubLimit(remaining);
  retryAt = 0;
  try {
    return await check(trust, get, includeCurrent, selections);
  } catch (error) {
    if (error instanceof GitHubLimit) retryAt = performance.now() + error.seconds * 1000;
    throw error;
  }
}
function compatible(releases, scope, software, trust = policy) {
  const choices = releases.filter(pkg => {
    try {
      require("./app-update.cjs").inspect(pkg, scope, software, trust);
      return true;
    } catch { return false; }
  });
  // Firmware releases are newest first, but the bundled service can vary independently.
  if (scope === "z2m") {
    choices.sort((a, b) => compare("v" + b.z2m, "v" + a.z2m));
    return choices.filter((pkg, i) => !i || pkg.z2m !== choices[i - 1].z2m);
  }
  return choices;
}
// Upstream release metadata is informational only. Never use its assets,
// URLs or version as an install offer or as input to a scheduled update.
async function upstreamVersion(current, get) {
  try {
    const url = "https://api.github.com/repos/Koenkk/zigbee2mqtt/releases/latest";
    const release = JSON.parse(await get(url, 256 * 1024, AbortSignal.timeout(3000)));
    const tag = release.tag_name;
    if (release.draft === false && release.prerelease === false && typeof tag === "string" &&
        stable("v" + tag) && compare("v" + tag, "v" + current) > 0) return tag;
  } catch (error) {
    if (error instanceof GitHubLimit) retryAt = performance.now() + error.seconds * 1000;
  }
}
async function handle(data, send, software, trust = policy, get = request) {
  if (data?.action !== "check") return send(400, "Invalid update request.");
  try {
    const zigbee = data.scope === "z2m";
    const result = await available(zigbee, trust, get);
    const packages = result.releases;
    if (software) result.releases = compatible(packages, data.scope, software, trust);
    if (zigbee && software && result.state === "checked" && !result.releases.length) {
      const upstream = await upstreamVersion(software.z2m, get);
      if (upstream) result.upstream = upstream;
    }
    return send(200, result);
  } catch (error) {
    if (error instanceof GitHubLimit) return send(429, { retryAfter: error.seconds });
    return send(503, "Release check unavailable.");
  }
}

// Independent schedules share one transfer, shutdown and reboot path.
function schedule({ dir, write, software, transfer, ready, install, log, trust = policy, get = request }) {
  const valid = value => typeof value?.enabled === "boolean" && typeof value.time === "string" &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time);
  const componentVersion = (scope, build) => scope === "system" ? build.tag : build.z2m;
  function validLast(scope, last) {
    if (last === undefined) return true;
    if (typeof last?.date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(last.date)) return false;
    if (last.result === "installing")
      return typeof last.tag === "string" && stable(scope === "system" ? last.tag : "v" + last.tag);
    return ["current", "failed", "skipped", "updated", "rollback"].includes(last.result);
  }
  function load(scope, name) {
    const file = require("node:path").join(dir, name);
    const plan = { scope, file, settings: { enabled: false, time: "03:00" }, running: false };
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      const { last } = saved;
      if (!valid(saved) || !validLast(scope, last)) throw Error();
      plan.settings = { enabled: saved.enabled, time: saved.time };
      if (last) plan.settings.last = { date: last.date, result: last.result };
      // The original and trial data both record the intended component version.
      // A standalone Zigbee2MQTT update leaves the system tag unchanged.
      if (last?.result === "installing") {
        const updated = last.tag === componentVersion(scope, software);
        plan.settings.last.result = updated ? "updated" : "rollback";
        if (!updated) plan.settings.enabled = false;
        plan.settle = true;
      }
    } catch (error) {
      if (error.code !== "ENOENT") log("Automatic updates disabled. Check the saved " + scope + " schedule.");
    }
    return plan;
  }
  const plans = [load("system", "update-schedule.json"), load("z2m", "z2m-update-schedule.json")];
  const system = plans.find(plan => plan.scope === "system");
  const running = () => plans.some(plan => plan.running);
  const view = plan => ({ ...plan.settings, running: plan.running, ...(plan.request && {request:plan.request}),
    ...(plan.offer && {offer:plan.offer}) });

  // Discovery checks never claim a schedule, open a transfer or change the dashboard's offers.
  let nextCheck = 0, checking = false, revision = 0;
  function remember(pkg, now) {
    system.offer = pkg ? {version:pkg.tag, url:"https://github.com/" + repo + "/releases/tag/" + pkg.tag}
      : {version:software.tag};
    nextCheck = now + 6 * 3600000;
    revision++;
  }
  async function pollFirmware(now = performance.now()) {
    if (checking || running() || now < nextCheck || !ready() || progress?.running || transfer.active()) return;
    checking = true;
    const before = revision;
    try {
      const {state, releases} = await available(false, trust, get, new Map());
      const pkg = compatible(releases, "system", software, trust)[0];
      if (!pkg && state === "rejected") throw Error("Rejected release");
      if (before === revision) remember(pkg, now);
    } catch (error) {
      // Keep the last verified version on transient failures and respect GitHub backoff.
      if (before === revision) nextCheck = now + Math.max(900000, error instanceof GitHubLimit ? error.seconds * 1000 : 0);
    } finally { checking = false; }
  }
  const status = () => Object.fromEntries(plans.map(plan => [plan.scope, view(plan)]));
  function save(plan, next) {
    write(plan.file, JSON.stringify(next));
    plan.settings = next;
    plan.settle = false;
  }
  function configure(data, send) {
    if (running()) return send(409, "Update in progress.");
    const plan = plans.find(plan => plan.scope === data?.scope);
    if (!plan || !valid(data)) return send(400, "Invalid update schedule.");
    try { save(plan, { ...plan.settings, enabled: data.enabled, time: data.time }); }
    catch { return send(507, "Could not save update schedule."); }
    return send(200, view(plan));
  }
  async function tick(network, now) {
    if (running()) return;
    // The manager only ticks outside a trial. Persist outcomes after commit or rollback.
    for (const plan of plans) {
      if (!plan.settle) continue;
      plan.settle = false;
      save(plan, plan.settings);
    }
    if (!plans.some(plan => plan.settings.enabled) || network?.synced !== true || !network.zone) return;
    const { date, time } = require("./network.cjs").clock(network.zone, now);
    const due = plans.filter(({ settings, attempted }) => settings.enabled && time.slice(0, 5) === settings.time &&
      date !== attempted && (!settings.last || date > settings.last.date));
    if (!due.length) return;
    const record = (plan, result, tag) => save(plan, { ...plan.settings,
      last: tag ? { date, result, tag } : { date, result } });
    // Claim each due schedule before any request, even across a reboot or a repeated DST hour.
    for (const plan of due) {
      plan.attempted = date;
      plan.running = true;
    }
    return execute(due, record, false);
  }

  // A one-shot request shares the signed update path and lock, but never changes a daily schedule.
  function requestFirmware() {
    if (running() || !ready() || progress?.running || transfer.active()) return false;
    system.running = true;
    const report = (_, result) => { system.request = result; };
    execute([system], report, true).catch(() => {
      system.request = "failed";
      log("Firmware update failed.");
    });
    return true;
  }

  async function execute(due, record, manual) {
    let job;
    try {
      const skip = !ready() || progress?.running || transfer.active();
      for (const plan of due) record(plan, skip ? "skipped" : manual ? "checking" : "failed");
      if (skip) return;
      const selections = new Map();
      const { state, releases } = await available(due.some(p => p.scope === "z2m"), trust, get, selections);
      // The full system includes Zigbee2MQTT. Stage only one release in a shared minute.
      for (const plan of due) {
        const { scope } = plan;
        const pkg = compatible(releases, scope, software, trust)[0];
        if (scope === "system" && (pkg || state !== "rejected")) remember(pkg, performance.now());
        if (!pkg) {
          if (state === "rejected") throw Error("Rejected release");
          record(plan, "current");
          plan.running = false;
          continue;
        }
        for (const other of due) {
          if (other !== plan && other.running) {
            record(other, "skipped");
            other.running = false;
          }
        }
        if (!ready()) return record(plan, "skipped");
        if (manual) record(plan, "downloading");
        job = { ...transfer.begin(pkg, scope), offset: 0 };
        await streamSection(selections.get(pkg.signature), scope, transfer, job, get);
        if (!ready()) return record(plan, "skipped");
        record(plan, "installing", componentVersion(scope, pkg));
        await install(job.id);
        return;
      }
    } catch {
      log("Update failed. Check connectivity, gateway status and storage.");
      for (const plan of due)
        if (manual || plan.settings.last?.result === "installing") record(plan, "failed");
    } finally {
      for (const plan of due) plan.running = false;
      if (job) transfer.discard();
    }
  }
  return { status, configure, tick, requestFirmware, pollFirmware, get running() { return running(); } };
}

async function download(envelope, output, trust = policy, get = request) {
  const signed = verify(envelope, trust);
  const signal = AbortSignal.timeout(180000);
  const [row] = candidates([JSON.parse(await get(api + "/tags/" + signed.tag, 256 * 1024, signal))]);
  if (!row || row.tag_name !== signed.tag || asset(row, archive).size !== signed.size)
    throw Error("Release mismatch");
  const bytes = await get(api + "/assets/" + asset(row, archive).id, signed.size, signal, true);
  if (bytes.length !== signed.size || digest(bytes) !== signed.sha256) throw Error("Archive mismatch");
  // Only the PC runs this function. Do not write unverified or partial downloads.
  fs.writeFileSync(output, bytes, { flag: "wx", mode: 0o600, flush: true });
}

if (require.main === module) {
  const [, , command, approval, output] = process.argv;
  if (command !== "download" || !approval || !output || process.argv.length !== 5) {
    console.error("Usage: node linux/updates.cjs download approval.json NEW.tar.gz");
    process.exitCode = 2;
  } else {
    Promise.resolve().then(() => {
      const info = fs.lstatSync(approval);
      if (!info.isFile() || info.size > 4096) throw Error();
      return download(JSON.parse(fs.readFileSync(approval)), output);
    }).then(() => console.log("Verified source package. Prepare the upgrade using this bridge's archive."))
      .catch(() => {
        console.error("Update download refused. Check the trusted build, approval, connection and output path.");
        process.exitCode = 1;
      });
  }
}

module.exports = { startDownload, downloadStatus, downloading: () => !!progress?.running, handle, check, schedule,
  verify, download, target, policy, stable, firmwareTag, compare };
