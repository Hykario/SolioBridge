//! Installer checks for the two password-protected web apps. Permanent
//! enrollment is left to the owner. Only a verified RAM boot can be claimed.
mod http;
#[cfg(test)]
mod tests;

use crate::activity::Reporter;
use anyhow::Result;
use http::{Bridge, Client, Request};
use openssl::{rand::rand_bytes, sha::sha256};
use serde_json::Value;
use std::{
    fmt,
    net::Ipv4Addr,
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};

/// Only static messages cross the boundary to the desktop UI. Never include a
/// response, HTTP header, host address, password, or transport error here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Error(&'static str);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Error {}

type Check<T> = Result<T, Error>;
const UNAVAILABLE: Error =
    Error("The bridge service is unavailable. Check Ethernet and the bridge lease.");
const INVALID: Error =
    Error("The bridge returned an invalid response. Check the firmware version.");
const BUSY: Error = Error(
    "Another browser has started setup. Leave the button alone and close setup in that browser.",
);
const STORAGE: Error =
    Error("Unexpected bridge storage mode. Check the boot state before continuing.");
const OWNER: &str = "__Host-owner=";
const SESSION: &str = "__Host-bridge=";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Prompt {
    Ready,
    Tap(u64),
    Expired,
    Checking,
}

pub fn fingerprint(access: &Path) -> Result<String> {
    let bytes = sha256(&http::certificate(access)?);
    Ok(bytes
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":"))
}

const WAIT_HEALTH: &str = "Waiting for a wired health report";
const WAIT_GATEWAY: &str = "Waiting for the gateway to start";
const WAIT_MQTT: &str = "Waiting for the MQTT broker";
const WAIT_BOTH: &str = "Waiting for the gateway and MQTT broker";

fn pending_service(report: &Value) -> Option<&'static str> {
    let installed = report["storage"] == "p8";
    let gateway_ready =
        report["gateway"] == "Setup ready" || (installed && report["gateway"] == "Running");
    let broker_ready =
        report["broker"] == "Online" || (installed && report["broker"] == "External");
    match (gateway_ready, broker_ready) {
        (false, false) => Some(WAIT_BOTH),
        (false, true) => Some(WAIT_GATEWAY),
        (true, false) => Some(WAIT_MQTT),
        (true, true) => None,
    }
}

pub fn health(ip: Ipv4Addr, build: &str, activity: &Reporter) -> Result<Value> {
    let bridge = Bridge::plain(ip);
    let deadline = Instant::now() + Duration::from_secs(150);
    let mut waiting = WAIT_HEALTH;
    activity.retrying(waiting, deadline);
    loop {
        let next = match bridge.get(8082, "/health", 200, "").and_then(|r| r.json()) {
            Ok(report) => {
                if report["system"] != "Bridge-MT custom Linux"
                    || report["build"] != build
                    || report["interface"] != "eth0"
                    || report["address"] != ip.to_string()
                {
                    return Err(Error(
                        "The wired address or firmware build does not match the bridge.",
                    )
                    .into());
                }
                let Some(service) = pending_service(&report) else {
                    activity.done(if report["broker"] == "Online" {
                        "Gateway ready and MQTT broker online"
                    } else {
                        "Gateway ready with external MQTT configured"
                    });
                    return Ok(report);
                };
                service
            }
            Err(UNAVAILABLE) => WAIT_HEALTH,
            Err(e) => return Err(e.into()),
        };
        if next != waiting {
            activity.retrying(next, deadline);
            waiting = next;
        }
        if Instant::now() >= deadline {
            return Err(
                Error("Timed out waiting for the wired gateway and the MQTT broker.").into(),
            );
        }
        sleep(Duration::from_secs(2));
    }
}

fn storage(client: &impl Client, expected: &str) -> Check<()> {
    let report = client.get(8082, "/health", 200, "")?.json()?;
    if report["storage"] != expected {
        return Err(STORAGE);
    }
    Ok(())
}

fn startup(client: &impl Client, expected: &str, activity: &Reporter) -> Check<()> {
    // Report the unavailable service rather than each successful request
    // repeated on the way to it. This keeps the wait timer stable.
    let probe = |waiting: &mut &'static str| {
        storage(client, expected)?;
        *waiting = "Waiting for the HTTPS redirect";
        client.get(80, "/", 308, "")?;
        *waiting = "Waiting for dashboard HTTPS";
        client.get(443, "/status", 401, "")?;
        *waiting = "Waiting for Zigbee2MQTT HTTPS";
        client.get(8080, "/data", 401, "")?;
        for port in [443, 8080] {
            *waiting = if port == 443 {
                "Waiting for the dashboard setup page"
            } else {
                "Waiting for the Zigbee2MQTT setup page"
            };
            let page = client.get(port, "/", 200, "")?.body;
            if page.contains("One moment") {
                *waiting = "Waiting for the password service";
                return Err(UNAVAILABLE);
            }
            if page.contains("Another browser is setting up") {
                return Err(BUSY);
            }
            if !page.contains(r#"action="/bridge-begin""#) {
                return Err(Error(
                    "Expected a new bridge. Keep setup closed in other browsers.",
                ));
            }
        }
        Ok(())
    };
    // The health listener can start before both HTTPS listeners are ready.
    // Only read-only startup probes may be retried after a network error.
    let deadline = Instant::now() + Duration::from_secs(40);
    let mut previous = None;
    activity.doing("Checking storage and both HTTPS services");
    loop {
        let mut waiting = "Waiting for storage status";
        match probe(&mut waiting) {
            Err(UNAVAILABLE) if Instant::now() < deadline => {
                if previous != Some(waiting) {
                    activity.retrying(waiting, deadline);
                    previous = Some(waiting);
                }
                sleep(Duration::from_secs(1));
            }
            Ok(()) => {
                activity.done(if expected == "temporary" {
                    "RAM storage and both HTTPS sign-in checks passed"
                } else {
                    "Persistent storage and both HTTPS sign-in checks passed"
                });
                return Ok(());
            }
            Err(e) => return Err(e),
        }
    }
}

pub fn verify_installed(ip: Ipv4Addr, access: &Path, activity: &Reporter) -> Result<()> {
    Ok(startup(&Bridge::pinned(ip, access)?, "p8", activity)?)
}

pub fn verify_trial(
    ip: Ipv4Addr,
    access: &Path,
    notify: &mut dyn FnMut(Prompt) -> Result<()>,
    activity: &Reporter,
) -> Result<()> {
    trial(&Bridge::pinned(ip, access)?, notify, activity)
}

fn trial(
    client: &impl Client,
    notify: &mut dyn FnMut(Prompt) -> Result<()>,
    activity: &Reporter,
) -> Result<()> {
    startup(client, "temporary", activity)?;
    let mut prompt = Prompt::Ready;
    let ticket = loop {
        // The UI blocks here. Do not start the 60 second window during a long
        // unattended build, and recheck RAM each time the user returns.
        activity.waiting(if prompt == Prompt::Ready {
            "Waiting for you to start the button check"
        } else {
            "Waiting for you to retry the button check"
        });
        notify(prompt)?;
        activity.doing("Rechecking RAM storage and requesting approval");
        storage(client, "temporary")?;
        let response = client.request(Request::form("/bridge-begin", "", ""), 303)?;
        let ticket = response.cookie(OWNER).ok_or(BUSY)?;
        activity.waiting("Waiting for a tap on the bridge");
        if wait_for_tap(client, &ticket, notify)? {
            activity.done("Bridge confirmed the button tap");
            break ticket;
        }
        prompt = Prompt::Expired;
    };

    activity.doing("Starting a temporary dashboard session in RAM");
    storage(client, "temporary")?;
    let mut key = [0; 32];
    rand_bytes(&mut key).map_err(|_| Error("Could not generate the temporary password."))?;
    // Hex is safe in a form body. This password lives only in the RAM trial.
    let password = hex::encode(key);
    let body = format!("password={password}&confirm={password}");
    let enrolled = client.request(Request::form("/bridge-enroll", &ticket, &body), 303)?;
    let session = enrolled
        .cookie(SESSION)
        .ok_or(Error("The RAM trial did not accept the approved session."))?;
    let result = check_apps(client, &session, activity);
    // Revoke the temporary session even when a check fails.
    activity.doing("Signing out of the temporary session");
    client.get(443, "/bridge-logout", 303, &session)?;
    result?;
    client.get(443, "/status", 401, &session)?;
    client.get(8080, "/data", 401, &session)?;
    activity.done("Both web apps rejected the signed-out session");
    Ok(())
}

/// False only for a server-confirmed expiration of this exact ticket.
fn wait_for_tap(
    client: &impl Client,
    ticket: &str,
    notify: &mut dyn FnMut(Prompt) -> Result<()>,
) -> Result<bool> {
    let mut signal = |prompt| {
        if let Err(e) = notify(prompt) {
            // Cancel our own ticket on an explicit cancellation in the UI.
            let _ = client.request(Request::form("/bridge-cancel", ticket, ""), 303);
            return Err(e);
        }
        Ok(())
    };
    let start = Instant::now();
    loop {
        let elapsed = start.elapsed().as_secs();
        if elapsed >= 65 {
            return Err(
                Error("No confirmation from the bridge. Check the Ethernet connection.").into(),
            );
        }
        signal(Prompt::Tap(60u64.saturating_sub(elapsed)))?;
        let page = client.get(443, "/", 200, ticket)?.body;
        if page.contains("Another browser is setting up") {
            return Err(BUSY.into());
        }
        if page.contains("Setup expired") && page.contains(r#"action="/bridge-begin""#) {
            return Ok(false);
        }
        // The create page also contains a Cancel form.
        if page.contains(r#"action="/bridge-enroll""#) {
            signal(Prompt::Checking)?;
            return Ok(true);
        }
        if !page.contains(r#"action="/bridge-cancel""#) && !page.contains("One moment") {
            return Err(Error("The bridge left setup during the RAM check. Close other browser sessions and restart the trial.").into());
        }
        sleep(Duration::from_secs(1));
    }
}

fn check_apps(client: &impl Client, session: &str, activity: &Reporter) -> Check<()> {
    activity.doing("Checking the dashboard and gateway in RAM");
    if !client
        .get(443, "/", 200, session)?
        .body
        .contains(r#"data-tab="network""#)
    {
        return Err(Error("The SolioBridge dashboard did not load."));
    }
    let state = client.get(443, "/status", 200, session)?.json()?;
    let mut config = state["config"].clone();
    if state["persistent"] != false
        || state["phase"] != "Setup ready"
        || state["broker"] != "Online"
        || config["mode"] != "setup"
        || config["local"] != true
    {
        return Err(Error("The RAM gateway or local broker is not ready."));
    }
    activity.done("Dashboard and gateway ready in RAM");
    activity.doing("Testing the local MQTT connection");
    config["password"] = Value::String(String::new());
    if client
        .request(Request::json("/test", session, &config.to_string()), 200)?
        .json()?
        != "Broker accepted the connection."
    {
        return Err(Error("The local MQTT connection test failed."));
    }
    activity.done("Local MQTT broker accepted the connection");
    // Only inspect onboarding data. Never submit the form or start pairing.
    activity.doing("Checking Zigbee2MQTT settings");
    let form = client.get(8080, "/data", 200, session)?.json()?;
    let settings = &form["settings"];
    let serial = &settings["serial"];
    let frontend = &settings["frontend"];
    if form["page"] != "form"
        || serial["adapter"] != "ember"
        || serial["port"] != "/dev/ttyS8"
        || serial["baudrate"] != 115200
        || serial["rtscts"] != false
        || settings["mqtt"]["server"] != "mqtt://127.0.0.1:1883"
        || frontend["enabled"] != true
        || frontend["host"] != "127.0.0.1"
        || frontend["port"] != 8080
    {
        return Err(Error("Unexpected Zigbee2MQTT settings in the RAM trial."));
    }
    activity.done("Verified Zigbee2MQTT radio, broker and web settings");
    Ok(())
}
