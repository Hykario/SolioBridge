"use strict";
const { setTimeout: delay } = require("node:timers/promises");

// The manager owns the sessions, button, claim deadline and password checks.
// Only retry read-only lookups. A lost reply to a submission can mean that
// the manager already applied it. Keep both reads inside a dashboard poll.
async function ownerRequest(data) {
  const lookup = data.action === "state" || data.action === "session";
  // At 200 MHz one password check can exceed 12 seconds. Changing a
  // password verifies the old one and derives the new one in sequence.
  const timeout = lookup ? 2000 : data.action === "change" ? 90000 :
    ["login", "create"].includes(data.action) ? 45000 : 12000;
  async function send() {
    const response = await fetch("http://127.0.0.1:8081/_owner", {
      method: "POST",
      headers: { Origin: "http://127.0.0.1:8081", "Content-Type": "application/json" },
      body: JSON.stringify(data), signal: AbortSignal.timeout(timeout), redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("Password service unavailable");
    }
    return response.json();
  }
  try { return await send(); }
  catch (error) {
    if (!lookup) throw error;
    await delay(200);
    return send();
  }
}

function ownerPage(template, state, error) {
  if (state === "login") return template;
  const cancel = '<form method="post" action="/bridge-cancel"><button>Cancel</button></form>';
  const begin = '<form class="actions" method="post" action="/bridge-begin"><button class="primary">Start setup</button></form>';
  let title, content, refresh = false;
  switch (state) {
    case "new":
      title = "Set up SolioBridge";
      content = `<p class="step">Step 1 of 3</p><h1>Welcome to SolioBridge</h1>
        <p>Keep the bridge within reach.</p>` + begin;
      break;
    case "pending":
      title = "Confirm on your bridge";
      refresh = true;
      content = `<p class="step">Step 2 of 3</p><h1>Tap the bridge button</h1>
        <p>Tap once while the light flashes blue (60 seconds).</p>
        <div class="actions">${cancel}</div>`;
      break;
    case "expired":
      title = "Setup expired";
      content = "<h1>Setup expired</h1><p>Password not saved.</p>" + begin;
      break;
    case "create":
      title = "Create your password";
      content = `<p class="step">Step 3 of 3 · Finish within 5 minutes</p><h1>Create your password</h1>
        <p>For the dashboard and Zigbee2MQTT.</p>
        <form id="create" method="post" action="/bridge-enroll">
          <input type="hidden" name="username" value="SolioBridge" autocomplete="username">
          <label for="password">New password (15–128 characters)</label>
          <input id="password" type="password" name="password" minlength="15" maxlength="128" autocomplete="new-password" required autofocus>
          <label for="confirm">Repeat password</label>
          <input id="confirm" type="password" name="confirm" minlength="15" maxlength="128" autocomplete="new-password" required>
          <p role="alert">${error === "mismatch" ? "The passwords don’t match. Try again." :
            error === "length" ? "Enter 15–128 characters without control characters." : ""}</p>
        </form>
        <div class="actions">${cancel}<button type="submit" form="create" class="primary">Save and sign in</button></div>`;
      break;
    case "occupied":
      title = "Setup in progress";
      refresh = true;
      content = `<h1>Setup in progress</h1>
        <p>Continue in the other browser. Don’t press the button.</p>`;
      break;
    default:
      title = "Please wait";
      refresh = true;
      content = "<h1>One moment</h1>";
  }
  return template.replace(/<title>.*?<\/title>/, "<title>" + title + " · SolioBridge</title>" +
    (refresh ? '<meta http-equiv="refresh" content="2;url=/">' : ""))
    .replace(/<!-- owner:start -->[\s\S]*?<!-- owner:end -->/, content);
}
module.exports = { ownerPage, ownerRequest };
