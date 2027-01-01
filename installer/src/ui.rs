//! Desktop entry point, background worker coordination and screen selection.
mod activity_panel;
mod finished;
mod progress;
mod setup;
mod shell;
#[cfg(test)]
mod tests;
mod theme;

use crate::{
    activity::{Activity, Kind},
    backups, board,
    builder::package::{self, Selection},
    job::{self, Action, Control, Event, Mode, Stage, Step, Success},
};
use eframe::egui::{self, *};
use std::{
    path::PathBuf,
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};
use theme::{PAGE_MARGIN, WHITE};

const ICON: &[u8] = include_bytes!("../../docs/assets/icon.png");

fn open_error(message: &str) {
    rfd::MessageDialog::new()
        .set_title("SolioBridge Installer")
        .set_level(rfd::MessageLevel::Warning)
        .set_description(message)
        .show();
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
    checking: Option<Receiver<Result<Option<Selection>, &'static str>>>,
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
        theme::configure(ctx);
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
                Some(path) => Selection::select(path).map(Some).map_err(|_| {
                    "Could not verify this package. Choose an intact, signed SolioBridge .sbu file for Bridge-MT V1.1."
                }),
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

    /// The same checks gate the start button and supply the worker's inputs.
    fn selection(&self) -> Option<Mode> {
        if self.scan.is_some() || self.events.is_some() || !self.ports.contains(&self.port) {
            return None;
        }
        if self.restore {
            self.archive.clone().map(Mode::Restore)
        } else if self.consent && self.checking.is_none() {
            self.package.clone().map(Mode::Install)
        } else {
            None
        }
    }

    fn start(&mut self, mode: Mode) {
        let (tx, rx) = mpsc::channel();
        self.control = Control::default();
        self.events = Some(rx);
        self.folder = None;
        self.outcome = None;
        self.since = Instant::now();
        self.activity = Activity::default();
        self.step = Some(Step {
            stage: Stage::Preflight,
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
                            open_error(message);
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
                            step.message = "Keep the bridge powered. The installer will handle the remaining restarts."
                                .into();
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
        self.requirements(ctx);
    }
}
