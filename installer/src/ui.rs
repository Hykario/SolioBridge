mod activity_panel;
mod shell;
use crate::{
    activity::{Activity, Kind, Update},
    backups, board,
    builder::package::{self, Selection},
    bundle,
    job::{self, Action, Control, Event, Mode, Step, Success},
};
use activity_panel::*;
use eframe::egui::{self, *};
use std::{
    path::PathBuf,
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

const INK: Color32 = Color32::from_rgb(12, 32, 63);
const BLUE: Color32 = Color32::from_rgb(0, 98, 187);
const SOFT: Color32 = Color32::from_rgb(234, 245, 255);
const TRACK: Color32 = Color32::from_rgb(212, 225, 238);
const TEXT: Color32 = Color32::from_rgb(64, 84, 108);
const GREEN: Color32 = Color32::from_rgb(0, 110, 85);
const RED: Color32 = Color32::from_rgb(169, 50, 24);
const WHITE: Color32 = Color32::WHITE;
const PAGE_MARGIN: Margin = Margin::symmetric(35, 29);
const INSTALL: [&str; 8] = [
    "Check this PC",
    "Connect bridge",
    "Back up SONOFF",
    "Build firmware",
    "Test in RAM",
    "Check rollback",
    "Flash system",
    "Verify reboot",
];
const RESTORE: [&str; 8] = [
    "Check archive",
    "Connect bridge",
    "Verify identity",
    "Load recovery",
    "Save current data",
    "Save backup JSON",
    "Restore SONOFF",
    "Verify reboot",
];
const ICON: &[u8] = include_bytes!("../../docs/assets/icon.png");
fn choose_archive() -> Option<PathBuf> {
    let mut dialog = rfd::FileDialog::new().set_title("Select a complete backup for this bridge");
    if let Ok(path) = backups::directory() {
        dialog = dialog.set_directory(path);
    }
    dialog.pick_folder()
}

fn text(s: impl Into<String>, size: f32, color: Color32) -> RichText {
    RichText::new(s).size(size).color(color)
}
fn button(ui: &mut Ui, name: &str, color: Color32) -> Response {
    let (fg, bg) = if color == SOFT {
        (BLUE, SOFT)
    } else {
        (WHITE, color)
    };
    ui.add(
        Button::new(text(name, 15., fg).family(FontFamily::Name("Semibold".into())))
            .fill(bg)
            .stroke(Stroke::NONE)
            .corner_radius(8)
            .min_size(vec2(118., 40.)),
    )
    .on_hover_cursor(CursorIcon::PointingHand)
}
fn note(ui: &mut Ui, body: &str) {
    ui.label(text(body, 16., TEXT));
}
fn heading(ui: &mut Ui, title: &str) {
    ui.label(text(title, 29., INK).family(FontFamily::Name("Semibold".into())));
}
fn section(ui: &mut Ui, title: &str, summary: &str) {
    heading(ui, title);
    ui.add_space(5.);
    note(ui, summary);
}
fn progress_track(ui: &mut Ui, fraction: f32) {
    ui.scope(|ui| {
        ui.visuals_mut().extreme_bg_color = TRACK;
        // A rounded egui bar paints a small cap even when its value is zero.
        let fill = if fraction == 0. {
            Color32::TRANSPARENT
        } else {
            BLUE
        };
        ui.add(ProgressBar::new(fraction).fill(fill).desired_height(14.));
    });
}
fn backup_progress(ui: &mut Ui, percent: u8, message: &str) {
    ui.horizontal(|ui| {
        note(ui, message);
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            ui.label(
                text(format!("{percent}%"), 26., INK).family(FontFamily::Name("Semibold".into())),
            );
        });
    });
    progress_track(ui, f32::from(percent) / 100.);
}
fn open_error(message: &str) {
    rfd::MessageDialog::new()
        .set_title("SolioBridge Installer")
        .set_level(rfd::MessageLevel::Warning)
        .set_description(message)
        .show();
}
fn choose_port(ui: &mut Ui, ports: &[String], selected: &mut String) {
    let id = "CH340 serial port";
    ui.label(text(id, 14., TEXT).family(FontFamily::Name("Semibold".into())));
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
fn ask_attention(ctx: &Context) {
    ctx.send_viewport_cmd(ViewportCommand::RequestUserAttention(
        egui::UserAttentionType::Informational,
    ));
}
fn mark() -> IconData {
    let image = image::load_from_memory(ICON)
        .expect("Bundled SolioBridge logo")
        .into_rgba8();
    IconData {
        width: image.width(),
        height: image.height(),
        rgba: image.into_raw(),
    }
}
pub fn launch() -> eframe::Result {
    let options = eframe::NativeOptions {
        viewport: ViewportBuilder::default()
            .with_inner_size([960., 660.])
            .with_min_inner_size([830., 570.])
            .with_icon(mark()),
        ..Default::default()
    };
    eframe::run_native(
        "SolioBridge Installer",
        options,
        Box::new(|cc| Ok(Box::new(App::new(&cc.egui_ctx, true)))),
    )
}
struct App {
    logo: TextureHandle,
    restore: bool,
    consent: bool,
    help: bool,
    scan: Option<Receiver<Vec<String>>>,
    ports: Vec<String>,
    port: String,
    archive: Option<PathBuf>,
    package: Option<Selection>,
    checking: Option<Receiver<Result<Option<Selection>, String>>>,
    folder: Option<PathBuf>,
    control: Control,
    events: Option<Receiver<Event>>,
    step: Option<Step>,
    outcome: Option<Result<Success, String>>,
    since: Instant,
    activity: Activity,
}
impl App {
    fn new(ctx: &Context, detect: bool) -> Self {
        let mut fonts = FontDefinitions::default();
        let bold = FontFamily::Name("Semibold".into());
        fonts.families.insert(
            bold.clone(),
            fonts.families[&FontFamily::Proportional].clone(),
        );
        #[cfg(windows)]
        if let Some(system) = std::env::var_os("SystemRoot") {
            for (file, family) in [
                ("segoeui.ttf", FontFamily::Proportional),
                ("seguisb.ttf", bold),
            ] {
                if let Ok(bytes) = std::fs::read(PathBuf::from(&system).join("Fonts").join(file)) {
                    fonts
                        .font_data
                        .insert(file.into(), FontData::from_owned(bytes).into());
                    fonts
                        .families
                        .get_mut(&family)
                        .unwrap()
                        .insert(0, file.into());
                }
            }
        }
        ctx.set_fonts(fonts);
        ctx.set_visuals(Visuals::light());
        ctx.style_mut(|s| {
            s.visuals.hyperlink_color = BLUE;
            s.spacing.item_spacing = vec2(10., 7.);
            s.spacing.button_padding = vec2(15., 9.);
            s.spacing.interact_size.y = 34.;
            s.visuals.selection.bg_fill = SOFT;
            s.visuals.widgets.inactive.bg_fill = Color32::from_rgb(243, 247, 251);
            s.visuals.widgets.inactive.weak_bg_fill = Color32::from_rgb(243, 247, 251);
            s.visuals.widgets.inactive.bg_stroke =
                Stroke::new(1.0_f32, Color32::from_rgb(198, 213, 225));
            s.visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, INK);
        });
        let mark = mark();
        let logo = ctx.load_texture(
            "SolioBridge",
            ColorImage::from_rgba_unmultiplied(
                [mark.width as usize, mark.height as usize],
                &mark.rgba,
            ),
            Default::default(),
        );
        let mut app = Self {
            logo,
            restore: false,
            consent: false,
            help: false,
            scan: None,
            ports: vec![],
            port: String::new(),
            archive: None,
            package: None,
            checking: None,
            folder: None,
            control: Control::default(),
            events: None,
            step: None,
            outcome: None,
            since: Instant::now(),
            activity: Activity::default(),
        };
        if detect {
            app.check_package(None);
            app.detect();
        }
        app
    }
    fn check_package(&mut self, selected: Option<PathBuf>) {
        self.consent = false;
        self.package = None;
        let (tx, rx) = mpsc::channel();
        self.checking = Some(rx);
        thread::spawn(move || {
            let result = match selected {
                Some(path) => Selection::select(path).map(Some).map_err(|_| "Could not verify this package. Choose an intact, signed SolioBridge .sbu file for Bridge-MT V1.1.".to_owned()),
                None => Ok(package::adjacent()),
            };
            let _ = tx.send(result);
        });
    }
    fn detect(&mut self) {
        if self.restore && self.archive.is_none() {
            self.archive = backups::directory()
                .ok()
                .and_then(|root| backups::single_run(&root));
        }
        let (tx, rx) = mpsc::channel();
        self.scan = Some(rx);
        thread::spawn(move || {
            let _ = tx.send(board::adapters());
        });
    }
    fn enabled(&self) -> bool {
        self.scan.is_none()
            && self.events.is_none()
            && self.ports.contains(&self.port)
            && if self.restore {
                self.archive.is_some()
            } else {
                self.consent && self.package.is_some() && self.checking.is_none()
            }
    }
    fn start(&mut self) {
        if !self.enabled() {
            return;
        }
        let mode = if self.restore {
            Mode::Restore(self.archive.clone().unwrap())
        } else {
            Mode::Install(self.package.clone().unwrap())
        };
        let (tx, rx) = mpsc::channel();
        self.control = Control::default();
        self.events = Some(rx);
        self.folder = None;
        self.outcome = None;
        self.since = Instant::now();
        self.activity = Activity::default();
        self.step = Some(Step {
            index: 0,
            title: "Preparing".into(),
            message: "Checking your selection.".into(),
            action: Action::Busy,
        });
        let (port, control) = (self.port.clone(), self.control.clone());
        thread::spawn(move || job::run(port, mode, control, tx));
    }
    fn poll(&mut self, ctx: &Context) {
        if let Some(checking) = &self.checking {
            match checking.try_recv() {
                Err(mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(Duration::from_millis(100))
                }
                result => {
                    self.package = match result {
                        Ok(Ok(selection)) => selection,
                        Ok(Err(message)) => {
                            open_error(&message);
                            None
                        }
                        Err(_) => {
                            open_error("Package verification stopped unexpectedly.");
                            None
                        }
                    };
                    self.checking = None;
                }
            }
        }
        if let Some(scan) = &self.scan {
            if let Some(ports) = match scan.try_recv() {
                Ok(v) => Some(v),
                Err(mpsc::TryRecvError::Disconnected) => Some(vec![]),
                _ => None,
            } {
                self.ports = ports;
                if !self.ports.contains(&self.port) {
                    self.port = match self.ports.as_slice() {
                        [only] => only.clone(),
                        _ => String::new(),
                    };
                }
                self.scan = None;
            }
        }
        while let Some(rx) = &self.events {
            match rx.try_recv() {
                Ok(Event::Detail(update)) => {
                    if let Some(step) = &mut self.step {
                        // The first active check follows recognition of the boot banner.
                        // Retire the power prompt immediately, even during a slow boot.
                        if matches!(step.action, Action::Power) && update.kind == Kind::Doing {
                            step.title = "Bridge detected".into();
                            step.message="Keep the bridge powered. The installer will handle the remaining restarts.".into();
                            step.action = Action::Busy;
                            self.since = update.at;
                        }
                    }
                    self.activity.record(update);
                }
                Ok(Event::Folder(path)) => self.folder = Some(shell::native_path(path)),
                Ok(Event::Progress(step)) => {
                    if matches!(step.action, Action::Archive(_) | Action::Power) {
                        ask_attention(ctx);
                    }
                    if self.step.as_ref().is_none_or(|s| s.title != step.title) {
                        self.since = Instant::now();
                        if matches!(step.action, Action::Busy | Action::Power) {
                            self.activity.current = None;
                        }
                    }
                    self.step = Some(step);
                }
                Ok(Event::End(result)) => {
                    self.activity.end = Some(Instant::now());
                    self.outcome = Some(result);
                    self.events = None;
                    ask_attention(ctx);
                }
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.activity.end = Some(Instant::now());
                    self.events = None;
                    self.outcome = Some(Err("The installer worker stopped unexpectedly.".into()));
                }
            }
        }
        if self.events.is_some() || self.scan.is_some() {
            ctx.request_repaint_after(Duration::from_millis(150));
        }
    }
    fn sidebar(&self, ctx: &Context) {
        let index = self.step.as_ref().map(|s| s.index);
        let steps = if self.restore { RESTORE } else { INSTALL };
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
                    ui.label(
                        text("SolioBridge", 23., WHITE).family(FontFamily::Name("Semibold".into())),
                    );
                });
                let muted = Color32::from_rgb(167, 190, 218);
                ui.add_space(25.);
                ui.label(
                    text(
                        if self.restore {
                            "STOCK RECOVERY"
                        } else {
                            "FIRMWARE INSTALLER"
                        },
                        12.,
                        muted,
                    )
                    .family(FontFamily::Name("Semibold".into())),
                );
                ui.add_space(12.);
                let height = ((ui.available_height() - 83.) / 8.).clamp(39., 53.);
                ui.spacing_mut().item_spacing.y = 0.;
                for (n, item) in steps.iter().enumerate() {
                    let (r, _) =
                        ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
                    let p = pos2(r.left() + 14., r.center().y);
                    let current = index == Some(n) && !matches!(self.outcome, Some(Ok(_)));
                    let done = index.is_some_and(|i| i > n) || matches!(self.outcome, Some(Ok(_)));
                    let accent = if done {
                        Color32::from_rgb(93, 220, 199)
                    } else if current {
                        Color32::from_rgb(255, 208, 55)
                    } else {
                        muted
                    };
                    let painter = ui.painter();
                    if n < 7 {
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
                        item,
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
    fn setup(&mut self, ui: &mut Ui) {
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
        ui.horizontal(|ui| {
            for (restore, label) in [(false, "Install SolioBridge"), (true, "Restore SONOFF")] {
                let active = self.restore == restore;
                let b = Button::new(
                    text(label, 15., if active { BLUE } else { TEXT })
                        .family(FontFamily::Name("Semibold".into())),
                )
                .fill(if active { SOFT } else { WHITE })
                .corner_radius(8)
                .stroke(Stroke::NONE);
                if ui.add(b).clicked() && !active {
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
        ui.add_space(gap);
        if self.restore {
            section(ui,"Restore original SONOFF","Choose a complete backup for this bridge. After an interrupted write, use its latest folder. We’ll save your settings first.");
        } else {
            section(ui,"Connect your bridge","Start with an unmodified SONOFF bridge and wired Ethernet with DHCP. Wait for the power prompt before connecting USB-C.");
        }
        ui.add_space(gap);
        Frame::new()
            .fill(Color32::from_rgb(242, 247, 252))
            .inner_margin(Margin::symmetric(16, if compact { 8 } else { 12 }))
            .corner_radius(10)
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.label(
                        text("CH340 wiring   ·   3.3 V", 15., INK)
                            .family(FontFamily::Name("Semibold".into())),
                    );
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui.link("Wiring diagram").clicked()
                            && shell::open_resource(bundle::MAP).is_err() {
                            open_error("Could not open the wiring diagram. Check that you have an app for SVG files.");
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
        ui.add_space(gap);
        ui.columns(2, |cols| {
            choose_port(&mut cols[0], &self.ports, &mut self.port);
            if self.restore {
                cols[1].label(
                    text("Private backup", 14., TEXT).family(FontFamily::Name("Semibold".into())),
                );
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
                let col = &mut cols[1];
                col.label(
                    text("Signed firmware (.sbu)", 14., TEXT)
                        .family(FontFamily::Name("Semibold".into())),
                );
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
        ui.add_space(gap * 0.5);
        ui.separator();
        ui.add_space(gap * 0.5);
        if self.restore {
            ui.label(text("Starting recovery replaces SolioBridge and current settings after all checks pass.",15.,TEXT));
        } else {
            ui.label(text("Private backups go to Documents › SolioBridge. If Documents syncs to the cloud, your backups will sync too.", 14., TEXT));
            ui.add_enabled(self.package.is_some(), Checkbox::new(&mut self.consent,text("Replace the SONOFF system on partition 6 after both backups and all tests pass.",15.,INK)));
        }
        ui.add_space(gap);
        let enabled = self.enabled();
        ui.add_enabled_ui(enabled, |ui| {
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
                self.start();
            }
        });
    }
    fn running(&mut self, ui: &mut Ui) {
        let Some(step) = &mut self.step else {
            return;
        };
        let elapsed = self.since.elapsed().as_secs();
        ui.horizontal(|ui| {
            let stage = if self.restore { RESTORE } else { INSTALL }[step.index].to_uppercase();
            ui.label(semibold(
                format!("STEP {} OF 8     /     {stage}", step.index + 1),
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
            ui.label(text(
                format!(
                    "Choose a folder within {}:{:02}",
                    600_u64.saturating_sub(elapsed) / 60,
                    600_u64.saturating_sub(elapsed) % 60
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
            ui.label(
                text(
                    "Keep USB-C, Ethernet and the CH340 connected until verification finishes.",
                    15.,
                    RED,
                )
                .family(FontFamily::Name("Semibold".into())),
            );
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
    fn finished(&mut self, ui: &mut Ui) {
        let result = self.outcome.as_ref().unwrap();
        let uncertain = result.is_err() && self.control.locked() && !self.control.verified();
        match result {
            Ok(Success::Installed(ip, hash)) => {
                section(ui,"SolioBridge is installed","Disk readback and startup checks passed. Match the certificate fingerprint, then start setup in the dashboard. Tap the bridge button to approve your browser and create your password.");
                ui.add_space(14.);
                ui.label(
                    text("Certificate SHA-256", 14., TEXT)
                        .family(FontFamily::Name("Semibold".into())),
                );
                ui.label(text(hash, 14., INK).monospace());
                if button(ui, "Open dashboard", BLUE).clicked() {
                    ui.ctx()
                        .open_url(OpenUrl::new_tab(format!("https://{ip}/")));
                }
                ui.label(text(format!("https://{ip}/"), 15., BLUE));
            }
            Ok(Success::Restored(json)) => {
                section(ui,"SONOFF restored","All 480 MiB matched the original backup and the authenticated factory kernel started. Allow time for startup, then check the SONOFF console. The DHCP address can change.");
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
                    ("Write not verified","Keep power connected and preserve the latest archive. Use the recovery guide before taking further action.")
                } else if self.control.cancelled() {
                    ("Cancelled before writing","No flash write started. If the bridge is in maintenance, power-cycle it to resume the existing system.")
                } else {
                    ("Stopped before writing","No flash write started. If the bridge is in maintenance, power-cycle it to resume the existing system.")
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
                    open_error("Could not open this backup folder. Use Copy path and check the location in your file manager. If the folder was moved, keep the entire copy together.");
                }
            }
            if uncertain {
                if button(ui, "Recovery guide", SOFT).clicked()
                    && shell::open_resource("linux/README.md").is_err() {
                    open_error("Could not open the recovery guide. Keep power connected. See linux/README.md in the SolioBridge repository.");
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
impl eframe::App for App {
    fn update(&mut self, ctx: &Context, _: &mut eframe::Frame) {
        self.poll(ctx);
        if self.events.is_some() && ctx.input(|i| i.viewport().close_requested()) {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            self.control.cancel();
        }
        self.sidebar(ctx);
        CentralPanel::default()
            .frame(Frame::new().fill(WHITE).inner_margin(PAGE_MARGIN))
            .show(ctx, |ui| {
                ScrollArea::vertical()
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        if self.outcome.is_some() {
                            self.finished(ui);
                        } else if self.step.is_some() {
                            self.running(ui);
                        } else {
                            self.setup(ui);
                        }
                    });
            });
        Window::new("Requirements").open(&mut self.help).collapsible(false).resizable(false).default_width(430.).show(ctx,|ui|{
            note(ui,"Use a SONOFF Bridge-MT with its original firmware. Connect a 3.3 V CH340 and wired Ethernet with DHCP. Use stable USB-C power.");
            ui.add_space(9.);
            note(ui,"Place one signed .sbu beside the installer or choose it manually. Recovery needs only your private backup. Both work offline.");
            ui.add_space(9.);
            note(ui,"Allow 3 GiB of free space for installation. If Documents and your local app data are on different drives, allow 3 GiB on each.");
            ui.add_space(9.);
            note(ui,"Use a complete backup from this bridge with at least 362 MiB free on the same drive. After an interrupted write, use the latest folder.");
        });
    }
}

#[cfg(test)]
mod tests {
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
                index: 1,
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
            index: 4,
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
            assert!(!app.enabled());
            tx.send(ports.iter().map(|s| s.to_string()).collect())
                .unwrap();
            app.poll(&ctx);
        };
        scan(&mut app, &["COM1", "COM2"]);
        assert!(!app.enabled());
        scan(&mut app, &["COM2"]);
        assert_eq!(app.port, "COM2");
        assert!(app.enabled());
        scan(&mut app, &["COM1", "COM2"]);
        assert_eq!(app.port, "COM2");
        assert!(app.enabled());
        scan(&mut app, &[]);
        assert!(app.port.is_empty());
        assert!(!app.enabled());
    }

    #[test]
    fn setup_fits_one_page_at_supported_window_sizes() {
        let ctx = Context::default();
        let mut app = App::new(&ctx, false);
        app.port = "COM1".into();
        app.ports.push(app.port.clone());
        assert!(!app.enabled());
        app.consent = true;
        assert!(!app.enabled());
        app.package = Some(Selection::example());
        assert!(app.enabled());
        for restore in [false, true] {
            app.restore = restore;
            if restore {
                app.package = None;
                assert!(!app.enabled());
                app.archive = Some(PathBuf::from(
                    r"C:\Users\Example\Documents\SolioBridge\backups_2026-12-28_20-21-19_SONOFF-V1.2.0",
                ));
                assert!(app.enabled());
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
                index: 4,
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
}
