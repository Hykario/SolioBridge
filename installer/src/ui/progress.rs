//! Ordered workflow stages and live progress while the worker is active.
use super::{
    activity_panel::{clock, live_detail, recent},
    setup::choose_archive,
    theme::{
        button, heading, note, progress_track, semibold, text, BLUE, INK, RED, SOFT, TEXT, WHITE,
    },
    App,
};
use crate::{
    activity::{Kind, Update},
    job::{self, Action, Stage},
};
use eframe::egui::*;

fn label(stage: Stage, restore: bool) -> &'static str {
    match (stage, restore) {
        (Stage::Preflight, false) => "Check this PC",
        (Stage::Preflight, true) => "Check archive",
        (Stage::Connect, _) => "Connect bridge",
        (Stage::VerifySource, false) => "Back up SONOFF",
        (Stage::VerifySource, true) => "Verify identity",
        (Stage::PrepareImage, false) => "Build firmware",
        (Stage::PrepareImage, true) => "Load recovery",
        (Stage::Rehearse, false) => "Test in RAM",
        (Stage::Rehearse, true) => "Save current data",
        (Stage::PrepareWrite, false) => "Check rollback",
        (Stage::PrepareWrite, true) => "Save backup JSON",
        (Stage::Write, false) => "Flash system",
        (Stage::Write, true) => "Restore SONOFF",
        (Stage::Reboot, _) => "Verify reboot",
    }
}

pub(super) fn backup_progress(ui: &mut Ui, percent: u8, message: &str) {
    ui.horizontal(|ui| {
        note(ui, message);
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            ui.label(semibold(format!("{percent}%"), 26., INK));
        });
    });
    progress_track(ui, f32::from(percent) / 100.);
}

impl App {
    pub(super) fn sidebar(&self, ctx: &Context) {
        let active = self.step.as_ref().map(|s| s.stage);
        let complete = matches!(self.outcome, Some(Ok(_)));
        SidePanel::left("steps")
            .exact_width(244.)
            .resizable(false)
            .frame(
                Frame::new()
                    .fill(INK)
                    .inner_margin(Margin::symmetric(22, 27)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.image((self.logo.id(), vec2(41., 41.)));
                    ui.label(semibold("SolioBridge", 23., WHITE));
                });
                let muted = Color32::from_rgb(167, 190, 218);
                ui.add_space(25.);
                ui.label(semibold(
                    if self.restore {
                        "STOCK RECOVERY"
                    } else {
                        "FIRMWARE INSTALLER"
                    },
                    12.,
                    muted,
                ));
                ui.add_space(12.);
                let height =
                    ((ui.available_height() - 83.) / Stage::ALL.len() as f32).clamp(39., 53.);
                ui.spacing_mut().item_spacing.y = 0.;
                for (n, stage) in Stage::ALL.into_iter().enumerate() {
                    let (r, _) =
                        ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
                    let p = pos2(r.left() + 14., r.center().y);
                    let current = active == Some(stage) && !complete;
                    let done = active.is_some_and(|value| value > stage) || complete;
                    let accent = if done {
                        Color32::from_rgb(93, 220, 199)
                    } else if current {
                        Color32::from_rgb(255, 208, 55)
                    } else {
                        muted
                    };
                    let painter = ui.painter();
                    if n + 1 < Stage::ALL.len() {
                        painter.line_segment(
                            [p + vec2(0., 13.), p + vec2(0., height - 13.)],
                            Stroke::new(1.0_f32, Color32::from_rgb(62, 88, 121)),
                        );
                    }
                    if current || done {
                        painter.circle_filled(p, 12., accent);
                    } else {
                        painter.circle_stroke(
                            p,
                            11.,
                            Stroke::new(1.0_f32, Color32::from_rgb(80, 107, 144)),
                        );
                    }
                    if done {
                        painter.line_segment(
                            [p + vec2(-5., 0.), p + vec2(-1., 4.)],
                            Stroke::new(2.0_f32, INK),
                        );
                        painter.line_segment(
                            [p + vec2(-1., 4.), p + vec2(6., -4.)],
                            Stroke::new(2.0_f32, INK),
                        );
                    } else {
                        painter.text(
                            p,
                            Align2::CENTER_CENTER,
                            (n + 1).to_string(),
                            FontId::proportional(13.),
                            if current { INK } else { accent },
                        );
                    }
                    painter.text(
                        p + vec2(25., 0.),
                        Align2::LEFT_CENTER,
                        label(stage, self.restore),
                        FontId::proportional(15.),
                        if current || done { WHITE } else { muted },
                    );
                }
                ui.with_layout(Layout::bottom_up(Align::Min), |ui| {
                    ui.label(text("Stock firmware check", 13., muted));
                    ui.add_space(4.);
                    ui.label(text("SONOFF Bridge-MT", 14., WHITE));
                });
            });
    }

    pub(super) fn running(&mut self, ui: &mut Ui) {
        let Some(step) = &mut self.step else {
            return;
        };
        let elapsed = self.since.elapsed().as_secs();
        ui.horizontal(|ui| {
            let stage = label(step.stage, self.restore).to_uppercase();
            ui.label(semibold(
                format!(
                    "STEP {} OF {}     /     {stage}",
                    step.stage as usize + 1,
                    Stage::ALL.len()
                ),
                13.,
                BLUE,
            ));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.label(text(
                    format!("Total time   {}", clock(self.activity.start.elapsed())),
                    14.,
                    TEXT,
                ));
            });
        });
        ui.add_space(12.);
        heading(ui, &step.title);
        if !matches!(step.action, Action::Backup(_)) {
            ui.add_space(5.);
            note(ui, &step.message);
            ui.add_space(12.);
        }
        let mut submitted = false;
        match &step.action {
            Action::Archive(tx) => {
                if let Some(path) = &self.archive {
                    ui.add(Label::new(text(path.display().to_string(), 14., TEXT)).wrap());
                }
                if ui
                    .add_enabled_ui(!self.control.cancelled(), |ui| {
                        button(ui, "Change folder", BLUE)
                    })
                    .inner
                    .clicked()
                {
                    if let Some(path) = choose_archive() {
                        submitted = tx.send(path.clone()).is_ok();
                        self.archive = Some(path);
                    }
                }
            }
            Action::Backup(n) => {
                ui.add_space(14.);
                backup_progress(ui, *n, &step.message);
                if matches!(
                    self.activity.current,
                    Some(Update {
                        kind: Kind::Waiting,
                        ..
                    })
                ) {
                    live_detail(ui, &self.activity, self.since);
                }
            }
            Action::Power | Action::Busy => live_detail(ui, &self.activity, self.since),
        }
        if matches!(step.action, Action::Archive(_)) {
            ui.add_space(8.);
            let remaining = job::ARCHIVE_TIMEOUT.as_secs().saturating_sub(elapsed);
            ui.label(text(
                format!(
                    "Choose a folder within {}:{:02}",
                    remaining / 60,
                    remaining % 60
                ),
                14.,
                TEXT,
            ));
            if submitted {
                step.action = Action::Busy;
                step.title = "Checking the bridge".into();
                step.message = "Keep the bridge connected.".into();
            }
        }
        ui.add_space(12.);
        // Leave room for the separator and the cancel button or power warning.
        recent(ui, &self.activity, 80.);
        ui.add_space(10.);
        ui.separator();
        ui.add_space(8.);
        if self.control.locked() {
            ui.label(semibold(
                "Keep USB-C, Ethernet and the CH340 connected until verification finishes.",
                15.,
                RED,
            ));
        } else if self.control.cancelled() {
            note(ui, "Stopping at the next safe point. Keep power connected.");
        } else {
            ui.horizontal(|ui| {
                if button(ui, "Cancel before writing", SOFT).clicked() {
                    self.control.cancel();
                }
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.label(text("No flash writes yet", 14., TEXT));
                });
            });
        }
    }
}
