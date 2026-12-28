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
        ("p8", "Setup ready", "External", None),
        ("p8", "Opening radio", "Online", Some(WAIT_GATEWAY)),
        ("p8", "Running", "Starting", Some(WAIT_MQTT)),
    ] {
        let report = json!({"storage": mode, "gateway": gateway, "broker": broker});
        assert_eq!(pending_service(&report), wait);
    }
}

struct Script(RefCell<VecDeque<(u16, &'static str, Reply)>>);

fn token(name: &str) -> String {
    format!("{name}{}", "a".repeat(64))
}

impl Script {
    fn new() -> Self {
        Self(RefCell::new(VecDeque::new()))
    }

    fn reply(&self, port: u16, path: &'static str, status: u16, body: &str) {
        let cookies = match path {
            "/bridge-begin" => vec![token(OWNER)],
            "/bridge-enroll" => vec![format!("{OWNER}; Max-Age=0"), token(SESSION)],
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
        self.reply(8082, "/health", 200, &json!({"storage":mode}).to_string());
    }

    fn boot(&self, mode: &str) {
        self.storage(mode);
        self.reply(80, "/", 308, "");
        self.reply(443, "/status", 401, "");
        self.reply(8080, "/data", 401, "");
        for port in [443, 8080] {
            self.reply(port, "/", 200, r#"<form action="/bridge-begin">"#);
        }
    }

    fn begin(&self) {
        self.storage("temporary");
        self.reply(443, "/bridge-begin", 303, "");
    }

    fn approval(&self) {
        self.reply(
            443,
            "/",
            200,
            r#"<form action="/bridge-enroll"><form action="/bridge-cancel">"#,
        );
        self.storage("temporary");
        self.reply(443, "/bridge-enroll", 303, "");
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
            "/bridge-begin" => {
                assert!(req.cookie.is_empty());
                assert_eq!(req.post, Some(("application/x-www-form-urlencoded", "")));
            }
            "/bridge-enroll" => {
                assert_eq!(req.cookie, token(OWNER));
                let (kind, body) = req.post.expect("Expected POST");
                assert_eq!(kind, "application/x-www-form-urlencoded");
                let (pw, confirm) = body.split_once("&confirm=").unwrap();
                assert!(confirm.len() >= 15 && pw.strip_prefix("password=") == Some(confirm));
            }
            "/bridge-cancel" => {
                assert_eq!(req.cookie, token(OWNER));
                assert!(req.post.is_some());
            }
            "/test" => {
                assert_eq!(req.cookie, token(SESSION));
                let (kind, body) = req.post.expect("Expected POST");
                assert_eq!(kind, "application/json");
                assert_eq!(serde_json::from_str::<Value>(body).unwrap()["password"], "");
            }
            "/bridge-logout" => {
                assert!(req.post.is_none());
                assert_eq!(req.cookie, token(SESSION));
            }
            _ => assert!(req.post.is_none()),
        }
        Ok(reply)
    }
}

#[test]
fn expired_ticket_gets_a_new_user_confirmed_window_in_the_same_trial() {
    let c = Script::new();
    c.boot("temporary");
    c.begin();
    c.reply(
        443,
        "/",
        200,
        r#"<h1>Setup expired</h1><form action="/bridge-begin">"#,
    );
    c.begin();
    c.reply(443, "/", 200, r#"<form action="/bridge-cancel">"#);
    c.approval();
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
    let mut prompts = Vec::new();
    trial(
        &c,
        &mut |p| {
            prompts.push(p);
            Ok(())
        },
        &Reporter::default(),
    )
    .unwrap();
    c.done();
    assert!(matches!(
        prompts.as_slice(),
        [
            Prompt::Ready,
            Prompt::Tap(60),
            Prompt::Expired,
            Prompt::Tap(60),
            Prompt::Tap(0..=59),
            Prompt::Checking
        ]
    ));
}

#[test]
fn occupied_or_changed_claim_does_not_retry_or_enroll() {
    for (page, busy) in [
        ("Another browser is setting up this bridge", true),
        (r#"<form action="/bridge-begin">"#, false),
        ("private content", false),
    ] {
        let c = Script::new();
        c.boot("temporary");
        c.begin();
        c.reply(443, "/", 200, page);
        let err = trial(&c, &mut |_| Ok(()), &Reporter::default()).unwrap_err();
        assert_eq!(err.downcast_ref::<Error>() == Some(&BUSY), busy);
        assert!(!err.to_string().contains("private content"));
        c.done();
    }
}

#[test]
fn cancellation_only_releases_our_own_pending_ticket() {
    let c = Script::new();
    c.boot("temporary");
    c.begin();
    c.reply(443, "/bridge-cancel", 303, "");
    let err = trial(
        &c,
        &mut |p| {
            anyhow::ensure!(p == Prompt::Ready, "cancelled");
            Ok(())
        },
        &Reporter::default(),
    )
    .unwrap_err();
    assert_eq!(err.to_string(), "cancelled");
    c.done();
}

#[test]
fn failed_gateway_check_logs_out_without_exposing_response() {
    let c = Script::new();
    c.boot("temporary");
    c.begin();
    c.approval();
    c.reply(443, "/status", 200, "private");
    c.reply(443, "/bridge-logout", 303, "");
    let (tx, rx) = mpsc::channel();
    let err = trial(&c, &mut |_| Ok(()), &Reporter::new(tx)).unwrap_err();
    assert_eq!(err.downcast_ref::<Error>(), Some(&INVALID));
    let completed: Vec<_> = rx
        .try_iter()
        .filter_map(|event| match event {
            Event::Detail(update) if update.kind == Kind::Done => Some(update.label),
            _ => None,
        })
        .collect();
    assert_eq!(
        completed,
        [
            "RAM storage and both HTTPS sign-in checks passed",
            "Bridge confirmed the button tap"
        ]
    );
    c.done();
}

#[test]
fn never_claim_persistent_storage_even_after_waiting() {
    let c = Script::new();
    c.boot("p8");
    startup(&c, "p8", &Reporter::default()).unwrap();
    c.storage("p8");
    let err = trial(
        &c,
        &mut |_| panic!("Unexpected approval prompt"),
        &Reporter::default(),
    )
    .unwrap_err();
    assert_eq!(err.downcast_ref::<Error>(), Some(&STORAGE));
    c.boot("temporary");
    c.storage("p8");
    let err = trial(&c, &mut |_| Ok(()), &Reporter::default()).unwrap_err();
    assert_eq!(err.downcast_ref::<Error>(), Some(&STORAGE));
    c.done();
}

#[test]
fn no_mutation_retry_after_a_failed_post() {
    let c = Script::new();
    c.boot("temporary");
    c.storage("temporary");
    c.reply(443, "/bridge-begin", 503, "");
    let err = trial(&c, &mut |_| Ok(()), &Reporter::default()).unwrap_err();
    assert_eq!(err.downcast_ref::<Error>(), Some(&UNAVAILABLE));
    c.done();
}
