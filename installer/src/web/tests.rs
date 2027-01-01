use super::*;
use crate::{activity::Kind, job::Event};
use http::Reply;
use serde_json::json;
use std::{cell::RefCell, collections::VecDeque, sync::mpsc};

#[test]
fn service_wait_matches_the_missing_readiness_check() {
    for (mode, gateway, broker, wait) in [
        ("temporary", "Starting", "Starting", Some(WAIT_BOTH)),
        ("temporary", "Setup ready", "Starting", Some(WAIT_MQTT)),
        ("temporary", "Starting", "Online", Some(WAIT_GATEWAY)),
        ("temporary", "Setup ready", "Online", None),
        ("temporary", "Running", "Online", Some(WAIT_GATEWAY)),
        ("temporary", "Setup ready", "External", Some(WAIT_MQTT)),
        ("p8", "Running", "External", None),
        ("p8", "Running", "Online", None),
        ("p8", "Setup ready", "External", Some(WAIT_GATEWAY)),
        ("p8", "Setup ready", "Online", Some(WAIT_GATEWAY)),
        ("p8", "Opening radio", "Online", Some(WAIT_GATEWAY)),
        ("p8", "Running", "Starting", Some(WAIT_MQTT)),
    ] {
        let report = json!({"storage": mode, "gateway": gateway, "broker": broker});
        assert_eq!(pending_service(&report), wait);
    }
}

struct Script(RefCell<VecDeque<(u16, &'static str, Reply)>>);

fn session() -> String {
    format!("{SESSION}{}", "a".repeat(64))
}

fn password() -> TrialPassword {
    TrialPassword {
        password: [0xab; 32],
        salt: [0xcd; 16],
    }
}

#[test]
fn trial_record_matches_node_scrypt_and_excludes_plaintext() {
    // Fixture checked by the actual owner.cjs login in tests/test_system.cjs.
    let record: Value = serde_json::from_str(&password().record().unwrap()).unwrap();
    assert_eq!(
        record,
        json!({
            "version": 1, "salt": "cd".repeat(16),
            "hash": "9c03b8463fb59865576eb217c76b863bfa9c8255b880142f931cd5cbfaf83338"
        })
    );
    let a = TrialPassword::generate().unwrap();
    let b = TrialPassword::generate().unwrap();
    assert!(a.password != b.password && a.salt != b.salt);
}

impl Script {
    fn new() -> Self {
        Self(RefCell::new(VecDeque::new()))
    }

    fn reply(&self, port: u16, path: &'static str, status: u16, body: &str) {
        let cookies = match path {
            "/bridge-login" if status == 303 => vec![session()],
            _ => Vec::new(),
        };
        let reply = Reply {
            status,
            body: body.to_owned(),
            cookies,
            location: None,
        };
        self.0.borrow_mut().push_back((port, path, reply));
    }

    fn storage(&self, mode: &str) {
        let gateway = if mode == "p8" {
            "Running"
        } else {
            "Setup ready"
        };
        let report = json!({"storage":mode, "gateway":gateway, "broker":"Online"});
        self.reply(8082, "/health", 200, &report.to_string());
    }

    fn boot(&self, mode: &str) {
        self.storage(mode);
        self.reply(80, "/", 308, "");
        self.reply(443, "/status", 401, "");
        self.reply(8080, "/data", 401, "");
        let page = if mode == "temporary" {
            r#"<form action="/bridge-login">"#
        } else {
            r#"<form action="/bridge-begin">"#
        };
        for port in [443, 8080] {
            self.reply(port, "/", 200, page);
        }
    }

    fn login(&self) {
        self.storage("temporary");
        self.reply(443, "/bridge-login", 303, "");
        self.reply(443, "/", 200, r#"<button data-tab="network">"#);
    }

    fn done(&self) {
        assert!(
            self.0.borrow().is_empty(),
            "Expected an additional HTTP request"
        );
    }
}

impl Client for Script {
    fn send(&self, req: Request<'_>) -> Check<Reply> {
        let (port, path, reply) = self
            .0
            .borrow_mut()
            .pop_front()
            .expect("Unexpected HTTP request");
        assert_eq!((req.port, req.path), (port, path));
        match path {
            "/bridge-login" => {
                assert!(req.cookie.is_empty());
                let (kind, body) = req.post.expect("Expected POST");
                assert_eq!(kind, "application/x-www-form-urlencoded");
                assert_eq!(body, format!("password={}", "ab".repeat(32)));
            }
            "/test" => {
                assert_eq!(req.cookie, session());
                let (kind, body) = req.post.expect("Expected POST");
                assert_eq!(kind, "application/json");
                assert_eq!(serde_json::from_str::<Value>(body).unwrap()["password"], "");
            }
            "/bridge-logout" => {
                assert!(req.post.is_none());
                assert_eq!(req.cookie, session());
            }
            _ => assert!(req.post.is_none()),
        }
        Ok(reply)
    }
}

#[test]
fn automatic_trial_signs_in_once_checks_apps_and_revokes_session() {
    let c = Script::new();
    c.boot("temporary");
    c.login();
    c.reply(
        443,
        "/status",
        200,
        &json!({
            "persistent": false, "phase":"Setup ready", "broker":"Online",
            "config":{"mode":"setup","local":true}
        })
        .to_string(),
    );
    c.reply(443, "/test", 200, r#""Broker accepted the connection.""#);
    c.reply(
        8080,
        "/data",
        200,
        &json!({"page":"form", "settings": {
            "serial":{"adapter":"ember","port":"/dev/ttyS8","baudrate":115200,"rtscts":false},
            "mqtt":{"server":"mqtt://127.0.0.1:1883"},
            "frontend":{"enabled":true, "host":"127.0.0.1", "port":8080}
        }})
        .to_string(),
    );
    c.reply(443, "/bridge-logout", 303, "");
    c.reply(443, "/status", 401, "");
    c.reply(8080, "/data", 401, "");
    trial(&c, &password(), &Reporter::default()).unwrap();
    c.done();
}

#[test]
fn trial_rejects_enrollment_and_install_rejects_temporary_login() {
    for mode in ["temporary", "p8"] {
        let c = Script::new();
        c.boot(mode);
        let mut replies = c.0.borrow_mut();
        replies.back_mut().unwrap().2.body = if mode == "temporary" {
            r#"<form action="/bridge-begin">"#
        } else {
            r#"<form action="/bridge-login">"#
        }
        .into();
        drop(replies);
        assert!(startup(&c, mode, &Reporter::default()).is_err());
        c.done();
    }
}

#[test]
fn failed_gateway_check_logs_out_without_exposing_response() {
    let c = Script::new();
    c.boot("temporary");
    c.login();
    c.reply(443, "/status", 200, "private");
    c.reply(443, "/bridge-logout", 303, "");
    let (tx, rx) = mpsc::channel();
    let err = trial(&c, &password(), &Reporter::new(tx)).unwrap_err();
    assert_eq!(err, INVALID);
    let completed: Vec<_> = rx
        .try_iter()
        .filter_map(|event| match event {
            Event::Detail(update) if update.kind == Kind::Done => Some(update.label),
            _ => None,
        })
        .collect();
    assert_eq!(
        completed,
        ["RAM storage and both HTTPS sign-in checks passed"]
    );
    c.done();
}

#[test]
fn installed_probe_rechecks_the_running_gateway() {
    let c = Script::new();
    c.reply(
        8082,
        "/health",
        200,
        r#"{"storage":"p8","gateway":"Setup ready","broker":"Online"}"#,
    );
    assert_eq!(storage(&c, "p8"), Err(UNAVAILABLE));
    c.done();
}

#[test]
fn never_send_a_password_to_persistent_storage() {
    let c = Script::new();
    c.boot("p8");
    startup(&c, "p8", &Reporter::default()).unwrap();
    c.storage("p8");
    assert_eq!(trial(&c, &password(), &Reporter::default()), Err(STORAGE));
    c.boot("temporary");
    c.storage("p8");
    assert_eq!(trial(&c, &password(), &Reporter::default()), Err(STORAGE));
    c.done();
}

#[test]
fn no_retry_after_a_failed_login() {
    let c = Script::new();
    c.boot("temporary");
    c.storage("temporary");
    c.reply(443, "/bridge-login", 503, "");
    assert_eq!(
        trial(&c, &password(), &Reporter::default()),
        Err(UNAVAILABLE)
    );
    c.done();
}
