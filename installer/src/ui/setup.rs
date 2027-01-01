//! Installation requirements and selection of firmware, backup and adapter.
use super::{
    open_error, shell,
    theme::{button, note, section, semibold, text, BLUE, GREEN, INK, RED, SOFT, TEXT, WHITE},
    App,
};
use crate::{backups, bundle};
use eframe::egui::*;
use std::path::PathBuf;

pub(super) fn choose_archive() -> Option<PathBuf> {
    let mut dialog = rfd::FileDialog::new().set_title("Select a complete backup for this bridge");
    if let Ok(path) = backups::directory() {
        dialog = dialog.set_directory(path);
    }
    dialog.pick_folder()
}

fn choose_port(ui: &mut Ui, ports: &[String], selected: &mut String) {
    let id = "CH340 serial port";
    ui.label(semibold(id, 14., TEXT));
    ComboBox::from_id_salt(id)
        .width(ui.available_width() - 2.)
        .height(160.)
        .selected_text(text(
            if selected.is_empty() {
                "Select an adapter"
            } else {
                selected.as_str()
            },
            15.,
            INK,
        ))
        .show_ui(ui, |ui| {
            for port in ports {
                ui.selectable_value(selected, port.clone(), port);
            }
        });
}

fn wiring(ui: &mut Ui, compact: bool) {
    Frame::new()
        .fill(Color32::from_rgb(242, 247, 252))
        .inner_margin(Margin::symmetric(16, if compact { 8 } else { 12 }))
        .corner_radius(10)
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.label(semibold("CH340 wiring   ·   3.3 V", 15., INK));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if ui.link("Wiring diagram").clicked()
                        && shell::open_resource(bundle::MAP).is_err()
                    {
                        open_error(
                            "Could not open the wiring diagram. Check that you have an app for SVG files.",
                        );
                    }
                });
            });
            ui.label(text(
                "GND to GND       RX1 to TXD       TX1 to RXD",
                15.,
                INK,
            ));
            ui.label(text(
                "Leave VCC and the FLASH pads disconnected.",
                14.,
                TEXT,
            ));
        });
}

impl App {
    pub(super) fn setup(&mut self, ui: &mut Ui) {
        let compact = ui.available_height() < 580.;
        // Leave room for a second line in the versioned backup path.
        let gap = match (compact, self.restore) {
            (true, true) => 4.,
            (true, false) => 5.,
            (false, true) => 10.,
            (false, false) => 14.,
        };
        ui.spacing_mut().interact_size.y = 24.;
        if compact {
            ui.spacing_mut().item_spacing.y = 4.;
        }
        self.setup_toolbar(ui);
        ui.add_space(gap);
        if self.restore {
            section(
                ui,
                "Restore original SONOFF",
                "Choose a complete backup for this bridge. After an interrupted write, use its latest folder. We’ll save your settings first.",
            );
        } else {
            section(
                ui,
                "Connect your bridge",
                "Start with an unmodified SONOFF bridge and wired Ethernet with DHCP. Wait for the power prompt before connecting USB-C.",
            );
        }
        ui.add_space(gap);
        wiring(ui, compact);
        ui.add_space(gap);
        self.connection_options(ui);
        ui.add_space(gap * 0.5);
        ui.separator();
        ui.add_space(gap * 0.5);
        self.confirm_operation(ui, gap);
    }

    fn setup_toolbar(&mut self, ui: &mut Ui) {
        ui.horizontal(|ui| {
            for (restore, label) in [(false, "Install SolioBridge"), (true, "Restore SONOFF")] {
                let active = self.restore == restore;
                let tab = Button::new(semibold(label, 15., if active { BLUE } else { TEXT }))
                    .fill(if active { SOFT } else { WHITE })
                    .corner_radius(8)
                    .stroke(Stroke::NONE);
                if ui.add(tab).clicked() && !active {
                    self.restore = restore;
                    self.consent = false;
                    self.archive = None;
                    self.detect();
                }
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.link("Requirements").clicked() {
                    self.help = true;
                }
                ui.add_space(8.);
                if ui.link("Licenses").clicked()
                    && bundle::licenses()
                        .and_then(|path| shell::open_folder(&path))
                        .is_err()
                {
                    open_error(
                        "Could not open the license folder. Check access to local app data.",
                    );
                }
            });
        });
    }

    fn connection_options(&mut self, ui: &mut Ui) {
        ui.columns(2, |cols| {
            choose_port(&mut cols[0], &self.ports, &mut self.port);
            if self.restore {
                cols[1].label(semibold("Private backup", 14., TEXT));
                if button(
                    &mut cols[1],
                    if self.archive.is_some() {
                        "Change folder"
                    } else {
                        "Choose folder…"
                    },
                    SOFT,
                )
                .clicked()
                {
                    if let Some(folder) = choose_archive() {
                        self.archive = Some(folder);
                    }
                }
            } else {
                self.choose_package(&mut cols[1]);
            }
        });
        ui.horizontal(|ui| {
            if ui
                .add_enabled(self.scan.is_none(), Link::new("Refresh"))
                .clicked()
            {
                self.detect();
            }
            let (hint, tint) = if self.scan.is_some() {
                ("Looking for CH340 adapters…", TEXT)
            } else if self.ports.is_empty() {
                ("No CH340 found. Reconnect it and refresh.", RED)
            } else if self.port.is_empty() {
                ("Choose the bridge’s CH340.", TEXT)
            } else {
                ("CH340 detected. Close other serial tools.", GREEN)
            };
            ui.label(text(hint, 14., tint));
        });
        if let Some(path) = &self.archive {
            ui.add(
                Label::new(text(path.display().to_string(), 15., INK))
                    .wrap()
                    .selectable(true),
            );
        }
    }

    fn choose_package(&mut self, col: &mut Ui) {
        col.label(semibold("Signed firmware (.sbu)", 14., TEXT));
        let label = if self.checking.is_some() {
            "Verifying package…".to_owned()
        } else if let Some(package) = &self.package {
            format!("{} · Change package", package.tag)
        } else {
            "Choose package…".to_owned()
        };
        let response = col
            .add_enabled_ui(self.checking.is_none(), |ui| button(ui, &label, SOFT))
            .inner;
        if response.clicked() {
            if let Some(path) = rfd::FileDialog::new()
                .set_title("Select signed SolioBridge firmware")
                .add_filter("SolioBridge firmware", &["sbu"])
                .pick_file()
            {
                self.check_package(Some(path));
            }
        }
        if let Some(package) = &self.package {
            response.on_hover_text(package.path.display().to_string());
        }
    }

    fn confirm_operation(&mut self, ui: &mut Ui, gap: f32) {
        if self.restore {
            ui.label(text(
                "Starting recovery replaces SolioBridge and current settings after all checks pass.",
                15.,
                TEXT,
            ));
        } else {
            ui.label(text(
                "Private backups go to Documents › SolioBridge. If Documents syncs to the cloud, your backups will sync too.",
                14.,
                TEXT,
            ));
            let consent = text(
                "Replace the SONOFF system on partition 6 after both backups and all tests pass.",
                15.,
                INK,
            );
            ui.add_enabled(
                self.package.is_some(),
                Checkbox::new(&mut self.consent, consent),
            );
        }
        ui.add_space(gap);
        let selection = self.selection();
        ui.add_enabled_ui(selection.is_some(), |ui| {
            if button(
                ui,
                if self.restore {
                    "Start SONOFF restore"
                } else {
                    "Install SolioBridge"
                },
                BLUE,
            )
            .clicked()
            {
                if let Some(mode) = selection {
                    self.start(mode);
                }
            }
        });
    }

    pub(super) fn requirements(&mut self, ctx: &Context) {
        Window::new("Requirements")
            .open(&mut self.help)
            .collapsible(false)
            .resizable(false)
            .default_width(430.)
            .show(ctx, |ui| {
                let requirements = [
                    "Use a SONOFF Bridge-MT with its original firmware. Connect a 3.3 V CH340 and wired Ethernet with DHCP. Use stable USB-C power.",
                    "Place one signed .sbu beside the installer or choose it manually. Recovery needs only your private backup. Both work offline.",
                    "Allow 3 GiB of free space for installation. If Documents and your local app data are on different drives, allow 3 GiB on each.",
                    "Use a complete backup from this bridge with at least 362 MiB free on the same drive. After an interrupted write, use the latest folder.",
                ];
                for (index, line) in requirements.into_iter().enumerate() {
                    if index > 0 {
                        ui.add_space(9.);
                    }
                    note(ui, line);
                }
            });
    }
}
