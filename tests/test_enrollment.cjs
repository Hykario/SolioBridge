// Isolated post-reset enrollment. Run separately from test_ethernet_proxy.cjs
// because both use the same mock loopback ports. Requires OpenSSL and Chromium
// from either npm Playwright or the project's Python Playwright installation.
"use strict";
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { create } = require("../linux/owner.cjs");
const { ownerRequest } = require("../linux/enrollment.cjs");
const { start } = require("../linux/ethernet.cjs");

function playwright() {
  try { return require("playwright"); } catch (e) {
    if (e.code !== "MODULE_NOT_FOUND") throw e;
    const pkg = execFileSync(process.env.PYTHON || "python", ["-c",
      "import pathlib, playwright; print(pathlib.Path(playwright.__file__).parent / 'driver/package')"],
      { encoding: "utf8" }).trim();
    return require(pkg);
  }
}

const address = "127.0.0.4";
const dashboard = "https://" + address;
const tlsPort = 18443; // Keep browser origin 443 without needing privileged ports.
const frontend = "https://" + address + ":8080";
const login = fs.readFileSync(path.join(__dirname, "../linux/login.html"), "utf8");
assert.ok(login.includes("<title>Sign in · SolioBridge</title>"));
const icon = fs.readFileSync(path.join(__dirname, "../docs/assets/icon.png"));
const old = crypto.randomBytes(16).toString("hex");
const chosen = crypto.randomBytes(16).toString("hex");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-enroll-"));
const file = path.join(dir, "admin.json");
const listeners = [], upstreams = [];
let cert, key, browser, owner, now = 1000, writes = 0;
const unavailable = new Map();

async function close(servers) {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  })));
}

// Keep the real ownerRequest HTTP boundary. Only replace gateway services.
async function listen(port, title) {
  const server = http.createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    if (port === 8081 && req.url === "/_owner") {
      assert.equal(req.method, "POST");
      assert.equal(req.headers.origin, "http://127.0.0.1:8081");
      assert.equal(req.headers["content-type"], "application/json");
      let payload = "";
      for await (const chunk of req) payload += chunk;
      res.setHeader("Content-Type", "application/json");
      const request = JSON.parse(payload);
      if (unavailable.get(request.action)) {
        unavailable.set(request.action, unavailable.get(request.action) - 1);
        return res.writeHead(503).end();
      }
      return res.end(JSON.stringify(await owner.handle(request)));
    }
    assert.equal(req.method, "GET");
    res.setHeader("Content-Type", "text/html");
    res.end('<link rel="icon" href="/soliobridge.png"><h1>' + title + "</h1>");
  });
  upstreams.push(server);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
}

async function restart() {
  await close(listeners);
  owner = create({
    now: () => now, file,
    write(name, data) {
      assert.equal(name, file);
      fs.writeFileSync(name, data, { mode: 0o600 });
      writes++;
    },
  });
  await start({
    key, cert, login, icon, owner: ownerRequest,
    interfaces: () => ({ eth0: [{ address, family: "IPv4", netmask: "255.0.0.0" }] }),
    bind(server, port, ip) {
      assert.equal(ip, address);
      listeners.push(server);
      server.listen(port === 443 ? tlsPort : port === 80 ? 0 : port, address);
    },
    drop() {},
  });
}

// Send fixed test forms without following redirects or browser length limits.
async function post(route, cookie = "", form = {}, origin = dashboard) {
  const req = https.request({
    host: address, port: tlsPort, path: route, ca: cert, agent: false, method: "POST",
    headers: { host: address, origin, cookie, "content-type": "application/x-www-form-urlencoded" },
  });
  const response = once(req, "response");
  req.end(new URLSearchParams(form).toString());
  const [res] = await response;
  let html = "";
  for await (const chunk of res) html += chunk;
  const cookies = res.headers["set-cookie"] || [];
  assert.ok(!cookies.some(line => line.startsWith("__Host-bridge=")), "Unexpected signed-in session");
  assert.ok(!html.includes(chosen) && !html.includes(old), "Password reflected in response");
  return { status: res.statusCode, html, ticket: cookies.find(c => /^__Host-owner=[a-f0-9]/.test(c))?.split(";")[0] };
}

async function competingRequests() {
  const createForm = { password: chosen, confirm: chosen };
  assert.equal((await post("/bridge-login", "", { password: old })).status, 401);
  assert.equal((await post("/bridge-begin", "", {}, frontend)).status, 403);
  assert.equal((await post("/_owner")).status, 401);
  assert.equal(owner.claim(), false);
  const attempts = await Promise.all([post("/bridge-begin"), post("/bridge-begin")]);
  const winners = attempts.filter(r => r.ticket);
  assert.equal(winners.length, 1);
  const first = winners[0].ticket;
  assert.equal(owner.enrollment(), "pending");
  await post("/bridge-enroll", first, createForm);
  assert.equal(writes, 0);
  const press = now;
  now += 60000;
  assert.equal(owner.claim(), false);
  const { ticket } = await post("/bridge-begin");
  assert.ok(ticket && ticket !== first);
  assert.equal(owner.claim(press), false, "A tap started before the current request");
  await post("/bridge-cancel", first);
  assert.equal(owner.claim(), true);
  assert.equal(owner.claim(), false);
  await post("/bridge-enroll", first, createForm);
  await post("/bridge-enroll", "", createForm);
  now += 300000;
  await post("/bridge-enroll", ticket, createForm);
  assert.equal(writes, 0);
  const cancelled = await post("/bridge-begin");
  await post("/bridge-cancel", cancelled.ticket);
  assert.equal(owner.enrollment(), "new");
  // Advance the clock during the asynchronous password derivation, with a
  // second submission in flight. Neither attempt may publish a credential.
  const expiring = await post("/bridge-begin");
  assert.equal(owner.claim(), true);
  const data = { ...createForm, action: "create", token: expiring.ticket.split("=")[1], scope: address, id: "c".repeat(64) };
  const writing = owner.handle(data);
  assert.equal(await owner.handle(data), "busy");
  now += 300000;
  assert.equal(await writing, "denied");
  assert.equal(writes, 0);
  const interrupted = await post("/bridge-begin");
  assert.equal(owner.claim(), true);
  await restart();
  await post("/bridge-enroll", interrupted.ticket, createForm);
  assert.equal(owner.enrollment(), "new");
  assert.equal(fs.existsSync(file), false);
  console.log("Exclusive claim, stale tap, cancellation, timeouts and abandoned approval passed.");
}

async function browserFlow() {
  const pin = crypto.createHash("sha256").update(new crypto.X509Certificate(cert).publicKey
    .export({ type: "spki", format: "der" })).digest("base64");
  browser = await playwright().chromium.launch({
    args: ["--ignore-certificate-errors-spki-list=" + pin, "--no-proxy-server",
      "--host-resolver-rules=MAP " + address + ":443 " + address + ":" + tlsPort],
  });
  async function isolatedContext(width) {
    const ctx = await browser.newContext({ viewport: { width, height: 720 }, serviceWorkers: "block" });
    ctx.setDefaultTimeout(7500);
    await ctx.route("**/*", route => [dashboard, frontend].includes(new URL(route.request().url()).origin)
      ? route.continue() : route.abort());
    return ctx;
  }
  const context = await isolatedContext(320);
  const page = await context.newPage();
  const heading = async text => {
    await page.getByRole("heading", { name: text, exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.locator(".actions button").evaluateAll(buttons => buttons.every(button =>
      button.offsetWidth === button.closest(".actions").clientWidth && button.offsetHeight === 44)));
  };
  const cookie = async name => (await context.cookies(dashboard)).find(c => c.name === "__Host-" + name);
  async function checkLogo() {
    assert.equal(await page.locator('link[rel="icon"]').getAttribute("href"), "/soliobridge.png");
    const logo = page.locator('img[src="/soliobridge.png"]');
    await logo.waitFor({state: "visible"});
    assert.deepEqual(await logo.evaluate(async image => {
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }), [192, 192]);
  }
  await page.goto(dashboard);
  await heading("Welcome to SolioBridge");
  await checkLogo();
  await page.getByRole("button", { name: "Deutsch" }).click();
  await heading("Willkommen bei SolioBridge");
  await page.reload();
  await heading("Willkommen bei SolioBridge");
  await page.getByRole("button", { name: "English" }).click();
  await heading("Welcome to SolioBridge");
  await page.getByRole("button", { name: "Start setup" }).click();
  await heading("Tap the bridge button");
  await page.getByText(/60 seconds/).waitFor();
  now += 60000;
  await page.reload();
  await heading("Setup expired");
  await page.getByRole("button", { name: "Start setup" }).click();
  await heading("Tap the bridge button");
  assert.equal(await page.locator("input[type=password]").count(), 0);
  const ticket = await cookie("owner");
  assert.ok(ticket?.secure && ticket.httpOnly && ticket.sameSite === "Strict" && ticket.path === "/");
  assert.ok(!(await cookie("bridge")));
  const other = await (await isolatedContext(1280)).newPage();
  await other.goto(frontend);
  await other.getByRole("heading", { name: "Setup in progress" }).waitFor();
  await other.getByText(/Don’t press the button/).waitFor();
  assert.equal(await other.locator("input,button:not([formaction])").count(), 0);
  await other.close();
  assert.equal(owner.claim(), true); // Simulated physical tap. The page must refresh itself.
  await heading("Create your password");
  await page.getByRole("button", { name: "Deutsch" }).click();
  await heading("Passwort festlegen");
  await page.getByText(/Schritt 3 von 3 · In 5 Minuten abschließen/).waitFor();
  await page.getByLabel("Neues Passwort (15–128 Zeichen)").waitFor();
  await page.getByRole("button", { name: "Speichern und anmelden" }).waitFor();
  await page.getByRole("button", { name: "English" }).click();
  await heading("Create your password");
  const proof = ticket.name + "=" + ticket.value;
  for (const password of ["x".repeat(14), "x".repeat(129), chosen + "\n"]) {
    const reply = await post("/bridge-enroll", proof, { password, confirm: password });
    assert.match(reply.html, /15–128 characters without control characters/);
  }
  async function fillPasswords(confirm) {
    await page.fill("#password", chosen);
    await page.fill("#confirm", confirm);
  }
  await fillPasswords(old);
  await page.getByRole("button", { name: "Save and sign in" }).click();
  await page.getByRole("alert").filter({ hasText: /match/ }).waitFor();
  assert.ok(!(await page.locator("#password").inputValue()));
  assert.equal(writes, 0);
  await fillPasswords(chosen);
  await page.press("#confirm", "Enter");
  await heading("Dashboard");
  const session = await cookie("bridge");
  assert.ok(session?.secure && session.httpOnly && session.sameSite === "Strict");
  assert.ok(!(await cookie("owner")));
  assert.equal(writes, 1);
  const saved = fs.readFileSync(file, "utf8");
  assert.deepEqual(Object.keys(JSON.parse(saved)).sort(), ["hash", "salt", "version"]);
  assert.ok(!saved.includes(chosen) && !saved.includes(ticket.value));
  // One dropped lookup is retried. A persistent outage must block access to
  // both reads and writes without prompting a fresh login for a valid session.
  const status = () => page.evaluate(async () => (await fetch("/status")).status);
  unavailable.set("session", 1);
  assert.equal(await status(), 200);
  unavailable.set("session", 4);
  assert.equal(await status(), 503);
  assert.equal(await page.evaluate(async () => (await fetch("/radio", {
    method:"POST", headers:{"Content-Type":"application/json"}, body:'{"action":"scan"}',
  })).status), 503);
  assert.equal(unavailable.get("session"), 0);
  assert.equal(await status(), 200);
  assert.equal((await cookie("bridge")).value, session.value);
  await page.goto(frontend);
  await heading("Zigbee2MQTT");
  await restart();
  unavailable.set("state", 2);
  await page.goto(frontend);
  await heading("One moment");
  await heading("Sign in to Zigbee2MQTT");
  await checkLogo();
  await post("/bridge-enroll", proof, { password: old, confirm: old });
  unavailable.set("login", 1);
  assert.match((await post("/bridge-login", "", { password: chosen })).html, /One moment/);
  assert.equal((await post("/bridge-login", "", { password: old })).status, 401);
  now += 1001;
  await page.fill("#password", chosen);
  await page.click("button[type=submit]");
  await heading("Zigbee2MQTT");
  await page.goto(dashboard);
  await heading("Dashboard");
  const second = await (await isolatedContext(1280)).newPage();
  await second.emulateMedia({ colorScheme: "dark" });
  await second.goto(frontend);
  assert.equal(await second.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
  const { width, height } = await second.locator(".actions button").boundingBox();
  assert.deepEqual([width, height], [176, 44]);
  await second.fill("#password", chosen);
  await second.click("button[type=submit]");
  await second.getByRole("heading", { name: "Zigbee2MQTT", exact: true }).waitFor();
  const change = current => page.evaluate(async data => {
    const r = await fetch("/password", {method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify(data)});
    return r.status;
  }, {current,password:old,confirm:old});
  assert.equal(await change("incorrect"), 400);
  now += 1001;
  assert.equal(await change(chosen), 200);
  await second.reload();
  await second.getByRole("heading", { name: "Sign in to Zigbee2MQTT" }).waitFor();
  await second.close();
  await page.reload();
  await heading("Sign in to SolioBridge");
  await restart();
  assert.equal((await post("/bridge-login", "", {password:chosen})).status,401);
  now += 1001;
  await page.fill("#password", old);
  await page.click("button[type=submit]");
  await heading("Dashboard");
  await page.goto(dashboard + "/bridge-logout");
  await heading("Sign in to SolioBridge");
  assert.equal(writes, 2);
  console.log("Mobile browser, password validation, single enrollment, restart and shared login passed.");
}

async function test() {
  try {
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-days", "1", "-subj", "/CN=fixture", "-addext", "subjectAltName=IP:" + address,
      "-keyout", "key.pem", "-out", "cert.pem",
    ], { cwd: dir, stdio: "pipe" });
    key = fs.readFileSync(path.join(dir, "key.pem"));
    cert = fs.readFileSync(path.join(dir, "cert.pem"));
    await listen(8081, "Dashboard");
    await listen(8080, "Zigbee2MQTT");
    await restart();
    await competingRequests();
    await browserFlow();
  } finally {
    await browser?.close();
    await close([...listeners, ...upstreams]);
    for (const name of ["key.pem", "cert.pem", "admin.json"]) fs.rmSync(path.join(dir, name), { force: true });
    fs.rmdirSync(dir);
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
