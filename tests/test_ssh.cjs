"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const {settings, allowed, publicKey, control} = require("../linux/ssh.cjs");

const key = "ssh-ed25519 " + Buffer.concat([Buffer.from("AAAAC3NzaC1lZDI1NTE5AAAAIA==","base64"),
  crypto.randomBytes(32)]).toString("base64");
// Public fixture from ssh-keygen -t ecdsa -b 384, fingerprint from ssh-keygen -lf.
const p384 = "ecdsa-sha2-nistp384 AAAAE2VjZHNhLXNoYTItbmlzdHAzODQAAAAIbmlzdHAzODQAAABhBKpkj5OMeOjBN332f8k8" +
  "G44MW+eas/gsqpaoQJfxYdE1SwHTXabrxFSZ2KXPncbMF6hEomET7t6bfV+O2z1ZKSycCdfwoNp3rvC9ZaDFiVqzz0UrxEapl0+ZZQQeheZm2A==";
const p384Fingerprint = "SHA256:c2csiZ1bM8yzSWk4/JIVS4NIjEE0mkl+LtttcDFN4BQ";
const hash = "$6$example$" + "A".repeat(86);
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solio-ssh-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir,"ssh.json");
  let store, live, readonly = false;
  function load() {
    store = settings({file, passwordHash:() => hash, apply:c => {live = c;},
      replace(name,value) {
        if (readonly) throw Error("full");
        fs.writeFileSync(name,value);
      }});
  }
  load();
  const status = () => store.status();
  return {file,load,status,live:() => live, lock:() => {readonly = true;},
    change:(operation, fields = {}) => store.change({operation, revision:status().revision, ...fields})[0]};
}
test("SSH defaults off, persists both methods and never returns credentials in status", t => {
  const {change,status,live,file,load} = fixture(t);
  assert.equal(live().enabled,false);
  assert.equal(change("enable"),400);
  assert.equal(fs.existsSync(file),false);
  const old = status().revision;
  const password = "only a synthetic test";
  assert.equal(change("password",{password}),200);
  assert.equal(change("enable",{revision:old}),409);
  assert.equal(change("add",{name:"desk", key:key+" user@desktop"}),200);
  assert.equal(live().enabled,false);
  assert.equal(change("enable"),200);
  load();
  assert.equal(live().enabled,true);
  assert.equal(status().password,true);
  assert.equal(status().keys[0].fingerprint,publicKey(key).fingerprint);
  for (const secret of [key,hash,password]) assert.ok(!JSON.stringify(status()).includes(secret));
  assert.ok(!fs.readFileSync(file,"utf8").includes(password));
  assert.equal(change("disable"),200);
  load();
  assert.equal(live().enabled,false);
  assert.equal(change("enable"),200);
  assert.equal(change("clear"),200);
  assert.equal(status().password,false);
  assert.equal(live().enabled,true);
  assert.equal(change("remove",status().keys[0]),200);
  load();
  assert.equal(live().enabled,false);
  assert.equal(change("enable"),400);
});
test("root login is opt-in and shares the SSH methods across restarts", t => {
  const {change,live,status,load,file,lock} = fixture(t);
  assert.equal(status().root, false);
  fs.writeFileSync(file, JSON.stringify({enabled:true, hash, keys:[]}));
  load();
  assert.equal(status().root, false);
  for (const enabled of [0, 1, "true", null, undefined])
    assert.equal(change("root", {enabled}), 400);
  assert.equal(change("add", {name:"desk", key}), 200);
  const revision = status().revision;
  assert.equal(change("root", {enabled:true}), 200);
  assert.equal(change("root", {enabled:false, revision}), 409);
  load();
  assert.equal(status().root, true);
  assert.equal(live().hash, hash);
  assert.equal(live().keys[0].key, key);
  assert.equal(change("root", {enabled:false}), 200);
  assert.equal(status().enabled, true);
  assert.equal(status().root, false);
  lock();
  assert.throws(() => change("root", {enabled:true}));
  assert.equal(live().root, false);
  fs.writeFileSync(file, JSON.stringify({enabled:true, root:"false", hash, keys:[]}));
  assert.throws(load);
});
test("root preference cannot open a port and removing the last credential clears it", t => {
  const {change,status,load} = fixture(t);
  assert.equal(change("root", {enabled:true}), 200);
  assert.equal(status().enabled, false);
  assert.equal(change("enable"), 400);
  assert.equal(change("password", {password:"test fixture password"}), 200);
  assert.equal(change("enable"), 200);
  assert.equal(status().root, true);
  assert.equal(change("clear"), 200);
  load();
  assert.equal(status().root, false);
  assert.equal(status().enabled, false);
});
test("only the approved SSH settings change for this boot and revision is accepted", () => {
  const boot = control(crypto.randomBytes(32));
  assert.throws(() => control(Buffer.alloc(0)));
  const request = {action:"ssh", operation:"root", enabled:false, revision:"current"};
  const approved = JSON.parse(JSON.stringify(boot.approve(request)));
  assert.equal(boot.valid(approved), true);
  for (const changed of [request, {...approved, enabled:true}, {...approved, operation:"enable"},
      {...approved, revision:"other"}, {...approved, approval:"invalid"}])
    assert.equal(boot.valid(changed), false);
  assert.equal(control(crypto.randomBytes(32)).valid(approved), false);
});
test("P-384 and Ed25519 keys work together, persist and can be revoked independently", t => {
  const {change,live,status,load} = fixture(t);
  assert.equal(change("add",{name:"desktop",key}),200);
  assert.equal(change("add",{name:"laptop",key:p384 + " account@laptop\r\n"}),200);
  assert.equal(change("add",{name:"duplicate",key:p384}),400);
  assert.equal(change("enable"),200);
  load();
  assert.deepEqual(live().keys.map(record => record.key), [key,p384]);
  assert.deepEqual(status().keys[1], {name:"laptop",fingerprint:p384Fingerprint});
  assert.equal(change("remove",status().keys[0]),200);
  load();
  assert.equal(live().enabled,true);
  assert.equal(change("remove",{fingerprint:p384Fingerprint}),200);
  assert.equal(live().enabled,false);
});
test("P-384 rejects invalid points, mismatched key types, malformed fields and extra data", () => {
  const [type,encoded] = p384.split(" ");
  const raw = Buffer.from(encoded,"base64");
  const line = bytes => type + " " + bytes.toString("base64");
  const wrongCurve = Buffer.from(raw);
  wrongCurve.write("nistp256",raw.lastIndexOf("nistp384"));
  const wrongLength = Buffer.from(raw);
  wrongLength.writeUInt32BE(0xffffffff,raw.length - 101);
  for (const invalid of [p384.replace(type,"ssh-ed25519"), p384.replace(type,"ecdsa-sha2-nistp256"),
    type + " " + key.split(" ")[1], p384.slice(0,-2), p384 + "\n" + key, "restrict " + p384,
    line(raw.subarray(0,-1)), line(Buffer.concat([raw,Buffer.from([1])])),
    line(wrongCurve), line(wrongLength), line(Buffer.from(raw).fill(0,raw.length - 96))])
    assert.equal(publicKey(invalid),undefined);
});
test("reject private keys, options, extra lines, duplicates and invalid passwords", t => {
  const {change} = fixture(t);
  for (const value of ["-----BEGIN OPENSSH PRIVATE KEY-----", "restrict "+key, key+"\n"+key,
    "ssh-rsa "+key.split(" ")[1],key.slice(0,-2),key+" test\0more"])
    assert.equal(change("add",{name:"laptop",key:value}),400);
  assert.equal(change("add",{name:" ",key}),400);
  assert.equal(change("add",{name:"laptop",key}),200);
  assert.equal(change("add",{name:"other",key:key+" comment"}),400);
  for (const password of ["", "short", "a".repeat(129), "a".repeat(20)+"\n", false, undefined])
    assert.equal(change("password",{password}),400);
});
test("failed persistence rolls back the live policy and corrupt storage never enables SSH", t => {
  const {change,lock,live,load,file} = fixture(t);
  change("add",{name:"laptop",key});
  lock();
  assert.throws(() => change("enable"));
  assert.equal(live().enabled,false);
  for (const bad of [{enabled:true,keys:[],hash:null},{enabled:true,keys:[],hash:"plaintext"},
    {enabled:true,hash:null,keys:[{name:"a",key:key+"\n"+key}]}]) {
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.throws(load);
    assert.equal(live().enabled,false);
  }
});
test("only local IPv4 peers outside setup Wi-Fi can start a session", () => {
  const accept = peer => allowed(peer,"10.0.2.15","255.255.255.0");
  assert.ok(accept("10.0.2.2"));
  for (const peer of ["127.0.0.1","10.0.3.2","::1","not an address"]) assert.ok(!accept(peer));
  assert.ok(!allowed("192.168.4.2","192.168.1.1","255.255.0.0"));
  assert.ok(!allowed("192.168.1.1","192.168.4.1","255.255.0.0"));
  assert.ok(!allowed("10.0.3.2","10.0.2.15","0.0.0.0"));
});
