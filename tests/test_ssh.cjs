"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const {settings, allowed, publicKey} = require("../linux/ssh.cjs");

const key = "ssh-ed25519 " + Buffer.concat([Buffer.from("AAAAC3NzaC1lZDI1NTE5AAAAIA==","base64"),
  crypto.randomBytes(32)]).toString("base64");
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
