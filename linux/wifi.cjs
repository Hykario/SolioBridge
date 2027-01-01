"use strict";

const { pbkdf2Sync } = require("node:crypto");
const work = "/run/wireless";
const control = work + "/control";

function decodeSSID(raw) {
  // wpa_cli escapes non-ASCII octets as \xNN.
  const bytes = raw.replace(/\\(x[0-9a-f]{2}|[\\"nret])/gi, (_, v) =>
    v.length === 3
      ? String.fromCharCode(parseInt(v.slice(1), 16))
      : { n: "\n", t: "\t", r: "\r", e: "\x1b" }[v] || v,
  );
  return Buffer.from(bytes, "latin1").toString("utf8");
}
const validSSID = s =>
  typeof s === "string" && s.length > 0 && Buffer.byteLength(s) <= 32 && !/[\x00-\x1f\x7f\ufffd]/.test(s);
function networks(output) {
  const found = new Map();
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split("\t");
    const [, freq, level, flags, raw] = fields;
    if (fields.length !== 5 || !raw || !Number(freq) || !/^-?\d+$/.test(level)) continue;
    const ssid = decodeSSID(raw);
    if (!validSSID(ssid)) continue;
    // Transition-mode APs advertise two distinct choices. Never silently
    // replace an explicit SAE selection with a WPA2 association.
    const choices = [];
    if (/(?:WPA2|RSN)-[^\]]*\bSAE\b/.test(flags)) choices.push("WPA3");
    if (/(?:WPA2|RSN)-[^\]]*\bPSK\b/.test(flags)) choices.push("WPA2");
    if (!choices.length)
      choices.push(/WPA|RSN|WEP|OWE|EAP|PRIVACY|DPP|WAPI|SAE/.test(flags) ? "Unsupported" : "Open");
    const signal = Number(level);
    for (const security of choices) {
      const id = security + "/" + ssid;
      if (!found.has(id) || found.get(id).signal < signal) found.set(id, { ssid, signal, security });
    }
  }
  return [...found.values()].sort((a, b) => b.signal - a.signal).slice(0, 80);
}
function profile({ ssid, security, password }) {
  if (!validSSID(ssid) || typeof password !== "string" || /[\x00-\x1f\x7f]/.test(password))
    throw Error("Invalid network details");
  if (security === "Open" && !password) return { ssid, security };
  if (security === "WPA2" && /^[\da-f]{64}$/i.test(password)) return { ssid, security, key: password };
  if (Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 63) throw Error("Invalid password");
  if (security === "WPA2")
    return { ssid, security, key: pbkdf2Sync(password, ssid, 4096, 32, "sha1").toString("hex") };
  if (security === "WPA3") return { ssid, security, key: password };
  throw Error("Unsupported network");
}
function supplicant(network) {
  const header =
    "ctrl_interface=" +
    control +
    "\nupdate_config=0\np2p_disabled=1\n" +
    (network?.security === "WPA3" ? "sae_pwe=2\n" : "");
  if (!network) return header;
  const { ssid, security, key } = network;
  if (!validSSID(ssid)) throw Error("Invalid SSID");
  let auth;
  if (security === "WPA2" && typeof key === "string" && /^[a-f0-9]{64}$/i.test(key))
    auth = "key_mgmt=WPA-PSK\nproto=RSN\npsk=" + key;
  else if (
    security === "WPA3" &&
    typeof key === "string" &&
    !/[\x00-\x1f\x7f]/.test(key) &&
    Buffer.byteLength(key) >= 8 &&
    Buffer.byteLength(key) <= 63
  )
    auth = "key_mgmt=SAE\nieee80211w=2\nsae_password=" + Buffer.from(key).toString("hex") + "\nproto=RSN";
  else if (security === "Open") auth = "key_mgmt=NONE";
  else throw Error("Invalid saved credentials");
  return header + "network={\nssid=" + Buffer.from(ssid).toString("hex") + "\nscan_ssid=1\n" + auth + "\n}\n";
}
function wantAP(enabled, lan, connected, elapsed, saved) {
  return enabled && !lan && !connected && elapsed >= (saved ? 35000 : 8000);
}
function negotiated(info) {
  const value = /^key_mgmt=([^\r\n]+)$/m.exec(info)?.[1];
  if (/^(?:FT-)?SAE(?:-EXT-KEY)?$/.test(value)) return "WPA3";
  if (/^(?:WPA2-PSK|WPA-PSK|FT-PSK)(?:-SHA256)?$/.test(value)) return "WPA2";
  return value === "NONE" ? "Open" : "";
}

module.exports = { work, control, profile, supplicant, networks, negotiated, wantAP };
