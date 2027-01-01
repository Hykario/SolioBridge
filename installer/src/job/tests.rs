use super::*;
use crate::backups::archive_path;
use std::{fs, thread};

#[test]
fn cancel_and_write_are_mutually_exclusive() {
    let a = Control::default();
    assert!(a.cancel());
    assert!(a.lock().is_err());
    assert!(!a.locked());
    let b = Control::default();
    b.lock().unwrap();
    assert!(!b.cancel() && !b.verified());
    b.readback();
    assert!(b.verified() && !b.cancel());
}

#[test]
fn invalid_replacement_reprompts_and_cancellation_stays_read_only() {
    let (events, rx) = mpsc::channel();
    let control = Control::default();
    let mut job = Job {
        events,
        port: String::new(),
        control: control.clone(),
        stage: Stage::VerifySource,
    };
    let worker = thread::spawn(move || job.change_archive(&Reporter::default(), "unit"));
    let next_folder = || loop {
        match rx.recv_timeout(Duration::from_secs(5)).unwrap() {
            Event::Progress(Step {
                stage: Stage::VerifySource,
                action: Action::Archive(tx),
                ..
            }) => break tx,
            Event::Progress(Step {
                stage: Stage::VerifySource,
                action: Action::Busy,
                ..
            }) => {}
            _ => panic!("unexpected progress before a valid archive"),
        }
    };
    let invalid = tempfile::tempdir().unwrap();
    next_folder().send(invalid.path().to_owned()).unwrap();
    let retry = next_folder();
    assert!(control.cancel());
    assert!(worker.join().unwrap().is_err());
    assert!(retry.send(invalid.path().to_owned()).is_err());
    assert!(!control.locked());
}

#[test]
fn only_allowlisted_messages_reach_ui() {
    for stage in Stage::ALL {
        assert!(!public_error(&anyhow::anyhow!("sensitive"), stage, false).contains("sensitive"));
        assert!(!public_error(&anyhow::anyhow!("sensitive"), stage, true).contains("sensitive"));
    }
    assert_eq!(
        public_error(&Notice("safe").into(), Stage::Preflight, false),
        "safe"
    );
}

#[test]
fn stock_capture_alone_is_not_a_release() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().join("release");
    fs::create_dir_all(root.join("release"))?;
    fs::write(root.join("first.img"), b"")?;
    assert!(archive_path(d.path()).is_err());
    fs::write(root.join("release/PRIVATE"), b"")?;
    fs::write(root.join("release/PERSISTENT"), b"")?;
    assert_eq!(archive_path(d.path())?, root);
    assert_eq!(archive_path(&root)?, root);
    assert!(Recovery::verify(d.path(), &Reporter::default()).is_err());
    Ok(())
}

#[test]
fn every_job_stage_has_a_distinct_position_in_the_progress_display() {
    for (index, stage) in Stage::ALL.into_iter().enumerate() {
        assert_eq!(stage as usize, index);
    }
    assert_eq!(Stage::ALL.first(), Some(&Stage::Preflight));
    assert_eq!(Stage::ALL.last(), Some(&Stage::Reboot));
}
