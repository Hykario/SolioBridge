//! Installer checks for the two password-protected web apps. Only the temporary
//! boot has an installer password. Permanent enrollment is left to the owner.
mod http;
#[cfg(test)]
mod tests;

use crate::activity::Reporter;
use anyhow::Result;
use http::{Bridge, Client, Request};
use openssl::{pkcs5::scrypt, rand::rand_bytes, sha::sha256};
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
const STORAGE: Error =
    Error("Unexpected bridge storage mode. Check the boot state before continuing.");
const SESSION: &str = "__Host-bridge=";

/// Fresh for each personalized RAM boot. Only the salted record crosses
/// the UART. The password itself is submitted over pinned HTTPS.
pub struct TrialPassword {
    password: [u8; 32],
    salt: [u8; 16],
}

impl TrialPassword {
    pub fn generate() -> Result<Self> {
        let mut password = [0; 32];
        let mut salt = [0; 16];
        rand_bytes(&mut password)?;
        rand_bytes(&mut salt)?;
        Ok(Self { password, salt })
    }

    pub fn record(&self) -> Result<String> {
        // Match the version 1 admin.json format and scrypt parameters in linux/owner.cjs.
        let mut hash = [0; 32];
        scrypt(
            hex::encode(self.password).as_bytes(),
            &self.salt,
            32768,
            8,
            3,
            48 * 1024 * 1024,
            &mut hash,
        )?;
        Ok(serde_json::json!({
            "version": 1,
            "salt": hex::encode(self.salt),
            "hash": hex::encode(hash),
        })
        .to_string())
    }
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
    let gateway_ready = report["gateway"] == if installed { "Running" } else { "Setup ready" };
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
    if expected == "p8" && pending_service(&report).is_some() {
        return Err(UNAVAILABLE);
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
                "Waiting for the dashboard sign-in page"
            } else {
                "Waiting for the Zigbee2MQTT sign-in page"
            };
            let page = client.get(port, "/", 200, "")?.body;
            if page.contains("One moment") {
                *waiting = "Waiting for the password service";
                return Err(UNAVAILABLE);
            }
            let login = page.contains(r#"action="/bridge-login""#);
            let setup = page.contains(r#"action="/bridge-begin""#);
            if expected == "temporary" {
                if !login || setup {
                    return Err(Error(
                        "The RAM trial did not start with the temporary password.",
                    ));
                }
            } else if !setup || login {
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
    password: &TrialPassword,
    activity: &Reporter,
) -> Result<()> {
    Ok(trial(&Bridge::pinned(ip, access)?, password, activity)?)
}

fn trial(client: &impl Client, password: &TrialPassword, activity: &Reporter) -> Check<()> {
    startup(client, "temporary", activity)?;
    activity.doing("Signing in to the RAM trial");
    storage(client, "temporary")?;
    let body = format!("password={}", hex::encode(password.password));
    let login = client.request(Request::form("/bridge-login", "", &body), 303)?;
    let session = login.cookie(SESSION).ok_or(Error(
        "The RAM trial did not accept the temporary password.",
    ))?;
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
