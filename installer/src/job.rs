//! Device workflow runs on a worker. Only fixed, reviewed status messages reach the UI.
mod install;
mod restore;
#[cfg(test)]
mod tests;

pub use install::preflight;
pub use restore::Recovery;

use crate::{
    activity::{Reporter, Update},
    board::Board,
    builder, web,
};
use anyhow::{ensure, Result};
use std::{
    fmt,
    net::Ipv4Addr,
    path::PathBuf,
    sync::{
        atomic::{AtomicU8, Ordering::SeqCst},
        mpsc::{self, RecvTimeoutError, Sender},
        Arc,
    },
    time::{Duration, Instant},
};

#[derive(Debug)]
pub struct Notice(pub &'static str);

impl fmt::Display for Notice {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Notice {}

pub enum Mode {
    Install(builder::package::Selection),
    Restore(PathBuf),
}

pub enum Success {
    Installed(Ipv4Addr, String),
    Restored(Option<PathBuf>),
}

pub const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

pub enum Action {
    Busy,
    Power,
    Backup(u8),
    Archive(Sender<PathBuf>),
}

/// Shared order for worker progress, the sidebar and stage-specific errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub enum Stage {
    Preflight,
    Connect,
    VerifySource,
    PrepareImage,
    Rehearse,
    PrepareWrite,
    Write,
    Reboot,
}

impl Stage {
    pub const ALL: [Self; 8] = [
        Self::Preflight,
        Self::Connect,
        Self::VerifySource,
        Self::PrepareImage,
        Self::Rehearse,
        Self::PrepareWrite,
        Self::Write,
        Self::Reboot,
    ];
}

pub struct Step {
    pub stage: Stage,
    pub title: String,
    pub message: String,
    pub action: Action,
}

pub enum Event {
    Progress(Step),
    Detail(Update),
    Folder(PathBuf),
    End(std::result::Result<Success, String>),
}

// Cancel and lock compete in one atomic transition. The worker alone advances
// from locked to verified, after a whole-disk readback.
const IDLE: u8 = 0;
const CANCEL: u8 = 1;
const WRITE: u8 = 2;
const VERIFIED: u8 = 3;

#[derive(Clone, Default)]
pub struct Control(Arc<AtomicU8>);

impl Control {
    pub fn cancel(&self) -> bool {
        self.0
            .compare_exchange(IDLE, CANCEL, SeqCst, SeqCst)
            .is_ok()
    }

    pub fn cancelled(&self) -> bool {
        self.0.load(SeqCst) == CANCEL
    }

    pub fn locked(&self) -> bool {
        self.0.load(SeqCst) >= WRITE
    }

    pub fn verified(&self) -> bool {
        self.0.load(SeqCst) == VERIFIED
    }

    fn check(&self) -> Result<()> {
        ensure!(!self.cancelled(), Notice("Cancelled before writing."));
        Ok(())
    }

    fn lock(&self) -> Result<()> {
        ensure!(
            self.0.compare_exchange(IDLE, WRITE, SeqCst, SeqCst).is_ok(),
            Notice("Stopped before writing.")
        );
        Ok(())
    }

    fn readback(&self) {
        self.0.store(VERIFIED, SeqCst);
    }
}

fn public_error(e: &anyhow::Error, stage: Stage, restore: bool) -> String {
    if let Some(msg) = e.downcast_ref::<Notice>() {
        return msg.to_string();
    }
    if let Some(msg) = e.downcast_ref::<web::Error>() {
        return msg.to_string();
    }
    let message = match (restore, stage) {
        (true, Stage::Preflight) => {
            "Select a complete backup for this bridge. Both stock images, checksums and private release must be intact."
        }
        (false, Stage::Preflight) => {
            "Check the installer checksum and free space on the PC."
        }
        (_, Stage::Connect) => {
            "Check the CH340 connection, TX and RX, board version and Ethernet. Close other serial tools and reconnect USB-C only at the prompt."
        }
        (true, Stage::VerifySource) => {
            "The unmounted data partition could not be matched to the selected archive."
        }
        (false, Stage::VerifySource) => {
            "Both backups must pass the disk layout and kernel checks. Check the original SONOFF version and Ethernet."
        }
        (false, Stage::PrepareImage) => {
            "Could not prepare the private firmware. Check the stock backup, factory addresses and DHCP lease."
        }
        (true, Stage::PrepareImage) => {
            "Could not load recovery into RAM. Check Ethernet and the private release."
        }
        (false, Stage::Rehearse) => {
            "The temporary image or network identity check failed. Verify Ethernet and the DHCP reservation."
        }
        (true, Stage::Rehearse) => {
            "The live data or rollback check failed. Keep every snapshot and check the archive."
        }
        (_, Stage::PrepareWrite) => {
            "Could not confirm the original disk contents or rollback plan. Keep the backup folder."
        }
        (_, Stage::Write) => {
            "Could not verify the disk write. Leave power connected and preserve the latest archive."
        }
        (_, Stage::Reboot) => "The disk passed readback. Check Ethernet and the current DHCP address before continuing."
    };
    message.to_owned()
}

struct Job {
    port: String,
    control: Control,
    events: Sender<Event>,
    stage: Stage,
}

pub fn run(port: String, mode: Mode, control: Control, events: Sender<Event>) {
    let mut job = Job {
        port,
        control,
        events,
        stage: Stage::Preflight,
    };
    let restore = matches!(mode, Mode::Restore(_));
    let outcome = match mode {
        Mode::Install(package) => job.install(package),
        Mode::Restore(folder) => job.restore(&folder),
    };
    let _ = job.events.send(Event::End(
        outcome.map_err(|e| public_error(&e, job.stage, restore)),
    ));
}

impl Job {
    fn show(
        &mut self,
        stage: Stage,
        title: impl Into<String>,
        message: impl Into<String>,
        action: Action,
    ) -> Result<()> {
        self.control.check()?;
        self.stage = stage;
        let progress = Event::Progress(Step {
            stage,
            title: title.into(),
            message: message.into(),
            action,
        });
        // A disappearing window must never interrupt a write or verification.
        if self.events.send(progress).is_err() && !self.control.locked() {
            anyhow::bail!("Window closed");
        }
        Ok(())
    }

    fn busy(&mut self, stage: Stage, title: &str, message: &str) -> Result<()> {
        self.show(stage, title, message, Action::Busy)
    }

    fn prompt(&mut self, stage: Stage, title: &str, message: &str) -> Result<PathBuf> {
        let (tx, rx) = mpsc::channel();
        self.show(stage, title, message, Action::Archive(tx))?;
        let limit = Instant::now() + ARCHIVE_TIMEOUT;
        loop {
            self.control.check()?;
            ensure!(
                Instant::now() < limit,
                Notice("The 10-minute backup selection window expired. Nothing was written.")
            );
            match rx.recv_timeout(Duration::from_millis(150)) {
                Ok(answer) => {
                    ensure!(Instant::now() < limit);
                    self.control.check()?;
                    return Ok(answer);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => anyhow::bail!("Window closed"),
            }
        }
    }

    fn connect(&mut self, recovery: bool) -> Result<Board> {
        self.busy(
            Stage::Connect,
            "Connecting to the CH340",
            "Keep Ethernet and the adapter connected.",
        )?;
        let mut board = Board::open(&self.port, Reporter::new(self.events.clone()))?;
        self.show(
            Stage::Connect,
            "Connect USB-C power",
            "If already powered, unplug only USB-C for five seconds and reconnect it. Keep Ethernet and the CH340 attached. Leave power connected after this step.",
            Action::Power,
        )?;
        board.boot(recovery, &|| self.control.cancelled())?;
        Ok(board)
    }
}
