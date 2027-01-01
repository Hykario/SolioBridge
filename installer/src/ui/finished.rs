//! Result, verified backup location and recovery advice.
use super::{
    activity_panel::{clock, recent},
    open_error, shell,
    theme::{button, note, section, semibold, text, BLUE, GREEN, INK, RED, SOFT, TEXT},
    App,
};
use crate::{activity::Activity, job::Success};
use eframe::egui::*;

impl App {
    pub(super) fn finished(&mut self, ui: &mut Ui) {
        let Some(result) = &self.outcome else { return };
        let uncertain = result.is_err() && self.control.locked() && !self.control.verified();
        match result {
            Ok(Success::Installed(ip, hash)) => {
                section(
                    ui,
                    "SolioBridge is installed",
                    "Disk readback and startup checks passed. Match the certificate fingerprint, then start setup in the dashboard. Tap the bridge button to approve your browser and create your password.",
                );
                ui.add_space(14.);
                ui.label(semibold("Certificate SHA-256", 14., TEXT));
                ui.label(text(hash, 14., INK).monospace());
                if button(ui, "Open dashboard", BLUE).clicked() {
                    ui.ctx()
                        .open_url(OpenUrl::new_tab(format!("https://{ip}/")));
                }
                ui.label(text(format!("https://{ip}/"), 15., BLUE));
            }
            Ok(Success::Restored(json)) => {
                section(
                    ui,
                    "SONOFF restored",
                    "All 480 MiB matched the original backup and the authenticated factory kernel started. Allow time for startup, then check the SONOFF console. The DHCP address can change.",
                );
                if let Some(path) = json {
                    ui.label(text("SolioBridge backup saved", 15., GREEN));
                    ui.add(
                        Label::new(text(path.display().to_string(), 14., INK))
                            .wrap()
                            .selectable(true),
                    );
                } else {
                    note(ui, "No SolioBridge settings were present to export.");
                }
                if button(ui, "Open SONOFF console", BLUE).clicked() {
                    ui.ctx()
                        .open_url(OpenUrl::new_tab("http://bridgemt.local/"));
                }
            }
            Err(msg) => {
                let (title, advice) = if self.control.verified() {
                    (
                        "Disk verified, startup incomplete",
                        "Check Ethernet and the router’s lease. Do not retry the write.",
                    )
                } else if uncertain {
                    (
                        "Write not verified",
                        "Keep power connected and preserve the latest archive. Use the recovery guide before taking further action.",
                    )
                } else {
                    let title = if self.control.cancelled() {
                        "Cancelled before writing"
                    } else {
                        "Stopped before writing"
                    };
                    (
                        title,
                        "No flash write started. If the bridge is in maintenance, power-cycle it to resume the existing system.",
                    )
                };
                section(ui, title, msg);
                ui.add_space(10.);
                ui.label(text(advice, 15., if uncertain { RED } else { TEXT }));
            }
        }
        ui.add_space(10.);
        if result.is_err() {
            if let Some(last) = self.activity.current {
                ui.label(text(
                    format!("Last activity   ·   {}", last.detail()),
                    15.,
                    INK,
                ));
            }
        }
        ui.label(text(
            format!(
                "Total time   {}",
                clock(self.activity.time().duration_since(self.activity.start))
            ),
            14.,
            TEXT,
        ));
        ui.add_space(10.);
        if let Some(path) = &self.folder {
            ui.horizontal(|ui| {
                ui.label(semibold("PRIVATE BACKUP FOLDER", 13., TEXT));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if let Some(name) = path.to_str() {
                        if ui.link(semibold("Copy path", 14., BLUE)).clicked() {
                            ui.ctx().copy_text(name.to_owned());
                        }
                    }
                });
            });
            ui.add(
                Label::new(text(path.display().to_string(), 15., INK))
                    .wrap()
                    .selectable(true),
            );
            note(ui, "Keep the whole folder on separate private storage.");
            ui.add_space(12.);
        }
        ui.horizontal_wrapped(|ui| {
            if let Some(path) = &self.folder {
                if button(ui, "Open backups", SOFT).clicked() && shell::open_folder(path).is_err() {
                    open_error(
                        "Could not open this backup folder. Use Copy path and check the location in your file manager. If the folder was moved, keep the entire copy together.",
                    );
                }
            }
            if uncertain {
                if button(ui, "Recovery guide", SOFT).clicked()
                    && shell::open_resource("linux/README.md").is_err()
                {
                    open_error(
                        "Could not open the recovery guide. Keep power connected. See linux/README.md in the SolioBridge repository.",
                    );
                }
            } else if button(ui, "Back to setup", SOFT).clicked() {
                self.step = None;
                self.outcome = None;
                self.activity = Activity::default();
                self.folder = None;
                self.consent = false;
                self.archive = None;
                self.detect();
            }
        });
        ui.add_space(12.);
        recent(ui, &self.activity, 0.);
    }
}
