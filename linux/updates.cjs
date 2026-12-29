// The dashboard can approve an update for a trusted host. It cannot replace its
// mounted p6 or send this unit's private archive to a distribution service.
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
  version: "v1.0.1",
  publicKey: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAWkbeVGhcCGW8setm68pUFXQUh1Lmk5nqKdiv2H8Tl+g=
-----END PUBLIC KEY-----
`,
});
const stable = (tag) => typeof tag === "string" && /^v(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(tag);
const digest = (data) => crypto.createHash("sha256").update(data).digest("hex");

function compare(a, b) {
  const left = a.slice(1).split("."), right = b.slice(1).split(".");
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return Number(left[i]) - Number(right[i]);
  return 0;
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
  if (!stable(tag) || !stable(trust.version) || compare(tag, trust.version) <= 0 ||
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

async function request(url, limit, signal, binary = false) {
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
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    if ((length += part.length) > limit) throw Error("Release too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function check(trust = policy, get = request) {
  if (!trust.publicKey || !stable(trust.version) ||
      crypto.createPublicKey(trust.publicKey).asymmetricKeyType !== "ed25519")
    throw Error("Invalid release policy");
  const signal = AbortSignal.timeout(18000);
  const rows = candidates(JSON.parse(await get(api + "?per_page=30", 1024 * 1024, signal)));
  const releases = [];
  let rejected = false;
  for (const row of rows.filter((r) => compare(r.tag_name, trust.version) > 0).slice(0, 5)) {
    const file = asset(row, manifest);
    const bytes = await get(api + "/assets/" + file.id, file.size, signal, true);
    try {
      const signed = verify(JSON.parse(bytes), trust);
      if (bytes.length !== file.size || signed.tag !== row.tag_name ||
          signed.size !== asset(row, archive).size) throw Error("Release mismatch");
      releases.push(signed);
    } catch { rejected = true; }
  }
  return { state: rejected ? "rejected" : "checked", releases };
}

// All dashboard sessions share the bridge's unauthenticated GitHub quota.
let retryAt = 0;
async function handle(data, send) {
  if (data?.action !== "check") return send(400, "Invalid update request.");
  const remaining = Math.ceil((retryAt - performance.now()) / 1000);
  if (remaining > 0) return send(429, { retryAfter: remaining });
  retryAt = 0;
  try { return send(200, await check()); }
  catch (error) {
    if (error instanceof GitHubLimit) {
      retryAt = performance.now() + error.seconds * 1000;
      return send(429, { retryAfter: error.seconds });
    }
    return send(503, "Release check unavailable.");
  }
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

module.exports = { handle, check, verify, download, target, policy };
