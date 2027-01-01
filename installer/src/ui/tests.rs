use super::progress::backup_progress;
use super::theme::{INK, TRACK};
use super::*;

#[test]
fn copy_path_uses_the_run_from_the_worker_without_opening_a_window() {
    let ctx = Context::default();
    let mut app = App::new(&ctx, false);
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().join("dev/local-backups").join("install-test ü");
    let expected = temp
        .path()
        .join("dev")
        .join("local-backups")
        .join("install-test ü");
    let (tx, rx) = mpsc::channel();
    app.events = Some(rx);
    tx.send(Event::Folder(folder)).unwrap();
    tx.send(Event::End(Err("Test complete".into()))).unwrap();
    app.poll(&ctx);
    let mut frame = |events| {
        ctx.run(
            RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(510., 570.))),
                events,
                ..Default::default()
            },
            |ctx| {
                CentralPanel::default().show(ctx, |ui| app.finished(ui));
            },
        )
    };
    let first = frame(Vec::new());
    let pos = first
        .shapes
        .iter()
        .find_map(|s| match &s.shape {
            Shape::Text(t) if t.galley.text() == "Copy path" => {
                Some(t.visual_bounding_rect().center())
            }
            _ => None,
        })
        .expect("Copy path link");
    let click = |pressed| egui::Event::PointerButton {
        pos,
        button: PointerButton::Primary,
        pressed,
        modifiers: Modifiers::NONE,
    };
    frame(vec![egui::Event::PointerMoved(pos), click(true)]);
    let output = frame(vec![click(false)]);
    assert!(output.platform_output.commands.iter().any(|cmd| {
        matches!(cmd, OutputCommand::CopyText(value) if value == expected.to_str().unwrap())
    }));
}

#[test]
fn power_prompt_clears_on_detection_and_last_wait_survives_failure() {
    let ctx = Context::default();
    let mut app = App::new(&ctx, false);
    let (tx, rx) = mpsc::channel();
    app.events = Some(rx);
    let report = crate::activity::Reporter::new(tx.clone());
    let step = |action| {
        Event::Progress(Step {
            stage: Stage::Connect,
            title: "Connect USB-C power".into(),
            message: "Plug the bridge in".into(),
            action,
        })
    };
    tx.send(step(Action::Power)).unwrap();
    report.waiting("Waiting for the bridge to start");
    app.poll(&ctx);
    assert!(matches!(app.step.as_ref().unwrap().action, Action::Power));
    report.doing("Checking the bootloader settings");
    app.poll(&ctx);
    assert!(matches!(app.step.as_ref().unwrap().action, Action::Busy));
    assert_eq!(app.step.as_ref().unwrap().title, "Bridge detected");
    report.done("Read-only system boot verified");
    tx.send(Event::Progress(Step {
        stage: Stage::Rehearse,
        title: "Testing in RAM".into(),
        message: "Automatic checks".into(),
        action: Action::Busy,
    }))
    .unwrap();
    report.doing("Signing in to the RAM trial");
    app.poll(&ctx);
    assert!(matches!(app.step.as_ref().unwrap().action, Action::Busy));
    tx.send(Event::End(Err("Connection lost".into()))).unwrap();
    app.poll(&ctx);
    assert_eq!(
        app.activity.current.unwrap().label,
        "Signing in to the RAM trial"
    );
    assert_eq!(app.activity.completed.len(), 1);
    assert_eq!(app.activity.end, Some(app.activity.time()));
}

#[test]
fn backup_percentage_stays_above_the_track_at_minimum_width() {
    let ctx = Context::default();
    let _app = App::new(&ctx, false);
    for n in [0, 1, 21, 99, 100] {
        let input = RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(510., 175.))),
            ..Default::default()
        };
        let frame = ctx.run(input, |ctx| {
            CentralPanel::default().show(ctx, |ui| {
                backup_progress(ui, n, "480 of 480 MiB received over Ethernet.");
            });
        });
        let mut label = None;
        let mut track = None;
        for item in frame.shapes {
            match item.shape {
                Shape::Text(t) if t.galley.text() == format!("{n}%") => {
                    assert!(label.is_none());
                    assert!(item.clip_rect.contains_rect(t.visual_bounding_rect()));
                    assert_eq!(t.galley.job.sections[0].format.color, INK);
                    label = Some(t.visual_bounding_rect());
                }
                Shape::Rect(r) if r.fill == TRACK => track = Some(r.rect),
                _ => {}
            }
        }
        assert!(label.expect("percentage").bottom() < track.expect("track").top());
    }
}

#[test]
fn adapter_scan_preserves_a_valid_choice_and_clears_a_missing_one() {
    let ctx = Context::default();
    let mut app = App::new(&ctx, false);
    app.consent = true;
    app.package = Some(Selection::example());
    let scan = |app: &mut App, ports: &[&str]| {
        let (tx, rx) = mpsc::channel();
        app.scan = Some(rx);
        assert!(app.selection().is_none());
        tx.send(ports.iter().map(|s| s.to_string()).collect())
            .unwrap();
        app.poll(&ctx);
    };
    scan(&mut app, &["COM1", "COM2"]);
    assert!(app.selection().is_none());
    scan(&mut app, &["COM2"]);
    assert_eq!(app.port, "COM2");
    assert!(app.selection().is_some());
    scan(&mut app, &["COM1", "COM2"]);
    assert_eq!(app.port, "COM2");
    assert!(app.selection().is_some());
    scan(&mut app, &[]);
    assert!(app.port.is_empty());
    assert!(app.selection().is_none());
}

#[test]
fn setup_fits_one_page_at_supported_window_sizes() {
    let ctx = Context::default();
    let mut app = App::new(&ctx, false);
    app.port = "COM1".into();
    app.ports.push(app.port.clone());
    assert!(app.selection().is_none());
    app.consent = true;
    assert!(app.selection().is_none());
    app.package = Some(Selection::example());
    assert!(app.selection().is_some());
    for restore in [false, true] {
        app.restore = restore;
        if restore {
            app.package = None;
            assert!(app.selection().is_none());
            app.archive = Some(PathBuf::from(
                r"C:\Users\Example\Documents\SolioBridge\backups_2026-12-28_20-21-19_SONOFF-V1.2.0",
            ));
            assert!(app.selection().is_some());
        }
        for size in [vec2(830., 570.), vec2(830., 640.), vec2(960., 660.)] {
            for scale in [1., 1.25, 1.5] {
                let mut input = RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, size)),
                    ..Default::default()
                };
                input
                    .viewports
                    .get_mut(&ViewportId::ROOT)
                    .unwrap()
                    .native_pixels_per_point = Some(scale);
                let _ = ctx.run(input, |ctx| {
                    app.sidebar(ctx);
                    CentralPanel::default()
                        .frame(Frame::new().inner_margin(PAGE_MARGIN))
                        .show(ctx, |ui| {
                            let height = ui.available_height();
                            app.setup(ui);
                            let used = ui.min_size().y;
                            assert!(
                                used <= height,
                                "{used} > {height} at {size:?}, scale {scale}, restore={restore}"
                            );
                        });
                });
            }
        }
    }
}

#[test]
fn archive_and_automatic_trial_render_without_a_device() {
    let ctx = Context::default();
    let mut app = App::new(&ctx, false);
    let (archive_tx, archive_rx) = mpsc::channel();
    for action in [Action::Archive(archive_tx), Action::Busy] {
        app.step = Some(Step {
            stage: Stage::Rehearse,
            title: "Test".into(),
            message: "Instructions".into(),
            action,
        });
        let _ = ctx.run(RawInput::default(), |ctx| {
            CentralPanel::default().show(ctx, |ui| app.running(ui));
        });
        assert!(archive_rx.try_recv().is_err());
    }
}

#[test]
fn dispatch_uses_only_the_verified_selection_for_the_active_operation() {
    let mut app = App::new(&Context::default(), false);
    app.port = "COM4".into();
    app.ports.push(app.port.clone());
    app.package = Some(Selection::example());
    app.archive = Some(PathBuf::from("chosen archive"));

    assert!(app.selection().is_none());
    app.consent = true;
    assert!(
        matches!(app.selection(), Some(Mode::Install(package)) if package == Selection::example())
    );
    app.checking = Some(mpsc::channel().1);
    assert!(app.selection().is_none());

    app.restore = true;
    app.consent = false;
    assert!(
        matches!(app.selection(), Some(Mode::Restore(folder)) if folder == std::path::Path::new("chosen archive"))
    );
    app.events = Some(mpsc::channel().1);
    assert!(app.selection().is_none());
    app.events = None;
    app.archive = None;
    assert!(app.selection().is_none());
}
