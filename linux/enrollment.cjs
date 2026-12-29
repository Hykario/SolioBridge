"use strict";

// The manager owns the sessions, button, claim deadline and password checks.
// Only retry read-only lookups. A lost reply to a submission can mean that
// the manager already applied it. Keep both reads inside a dashboard poll.
async function ownerRequest(data) {
  const lookup = data.action === "state" || data.action === "session";
  async function send() {
    const response = await fetch("http://127.0.0.1:8081/_owner", {
      method: "POST",
      headers: { Origin: "http://127.0.0.1:8081", "Content-Type": "application/json" },
      body: JSON.stringify(data), signal: AbortSignal.timeout(lookup ? 2000 : 12000), redirect: "error",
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
    await new Promise(resolve => setTimeout(resolve, 200));
    return send();
  }
}

function ownerPage(template, state, error) {
  if (state === "login") return template;
  const cancel = '<form method="post" action="/bridge-cancel"><button class="cancel">Cancel setup</button></form>';
  let title, content, refresh = false;
  switch (state) {
    case "new":
      title = "Set up SolioBridge";
      content = `<p class="step">Step 1 of 3</p><h1>Welcome to SolioBridge</h1>
        <p>After a factory reset, you’ll need to confirm this browser using the button on your bridge. Then you can choose a new password.</p>
        <form method="post" action="/bridge-begin"><button>Start setup</button></form>`;
      break;
    case "pending":
      title = "Confirm on your bridge";
      refresh = true;
      content = `<p class="step">Step 2 of 3</p><h1>Tap the bridge button</h1>
        <p>While the light flashes blue, press and release the button once. You have 60 seconds from starting setup. This page updates automatically.</p>` + cancel;
      break;
    case "expired":
      title = "Setup expired";
      content = `<h1>Setup expired</h1><p>Your password wasn’t saved. Start again and confirm this browser on the bridge.</p>
        <form method="post" action="/bridge-begin"><button>Start setup</button></form>`;
      break;
    case "create":
      title = "Create your password";
      content = `<p class="step">Step 3 of 3</p><h1>Create your password</h1>
        <p>Use 15–128 characters for SolioBridge and Zigbee2MQTT. You have five minutes to finish setup.</p>
        <form method="post" action="/bridge-enroll">
          <input type="hidden" name="username" value="SolioBridge" autocomplete="username">
          <label for="password">New password</label>
          <input id="password" type="password" name="password" minlength="15" maxlength="128" autocomplete="new-password" required autofocus>
          <label for="confirm">Repeat password</label>
          <input id="confirm" type="password" name="confirm" minlength="15" maxlength="128" autocomplete="new-password" required>
          <p role="alert">${error === "mismatch" ? "The passwords don’t match. Try again." :
            error === "length" ? "Enter 15–128 characters without control characters." : ""}</p>
          <button type="submit">Save and sign in</button>
        </form>` + cancel;
      break;
    case "occupied":
      title = "Setup in progress";
      refresh = true;
      content = `<h1>Another browser is setting up this bridge</h1>
        <p>Leave the button alone. Continue there or wait for that setup request to expire.</p>`;
      break;
    default:
      title = "Please wait";
      refresh = true;
      content = "<h1>One moment</h1><p>Waiting for the password service. This page will retry automatically.</p>";
  }
  return template.replace(/<title>.*?<\/title>/, "<title>" + title + " · SolioBridge</title>" +
    (refresh ? '<meta http-equiv="refresh" content="2;url=/">' : ""))
    .replace(/<!-- owner:start -->[\s\S]*?<!-- owner:end -->/, content);
}
module.exports = { ownerPage, ownerRequest };
