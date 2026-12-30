//! Device workflow runs on a worker. Only fixed, reviewed status messages reach the UI.
use crate::{
    activity::{Reporter, Update},
    backups,
    board::Board,
    builder, bundle, disk, web,
};
use anyhow::{ensure, Result};
use std::{
    fmt, fs,
    net::Ipv4Addr,
    path::{Path, PathBuf},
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
    Install,
    Restore(PathBuf),
}
pub enum Success {
    Installed(Ipv4Addr, String),
    Restored(Option<PathBuf>),
}
pub enum Action {
    Busy,
    Power,
    Backup(u8),
    Tap(u64),
    Ready(Sender<()>),
    Retry(Sender<()>),
    Archive(Sender<PathBuf>),
}
pub struct Step {
    pub index: usize,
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

pub fn public_error(e: &anyhow::Error, step: usize, restore: bool) -> String {
    if let Some(msg) = e.downcast_ref::<Notice>() {
        return msg.to_string();
    }
    if let Some(msg) = e.downcast_ref::<web::Error>() {
        return msg.to_string();
    }
    match (restore,step) {
        (true,0)=>"Select a complete backup for this bridge. Both stock images, checksums and private release must be intact.",
        (false,0)=>"Check the installer checksum and free space on the PC.",
        (_,1)=>"Check the CH340 connection, TX and RX, board version and Ethernet. Close other serial tools and reconnect USB-C only at the prompt.",
        (true,2)=>"The unmounted data partition could not be matched to the selected archive.",
        (false,2)=>"Both backups must pass the disk layout and kernel checks. Check the original SONOFF version and Ethernet.",
        (false,3)=>"Could not prepare the private firmware. Check the stock backup, factory addresses and DHCP lease.",
        (true,3)=>"Could not load recovery into RAM. Check Ethernet and the private release.",
        (false,4)=>"The temporary image or network identity check failed. Verify Ethernet and the DHCP reservation.",
        (true,4)=>"The live data or rollback check failed. Keep every snapshot and check the archive.",
        (_,5)=>"Could not confirm the original disk contents or rollback plan. Keep the backup folder.",
        (_,6)=>"Could not verify the disk write. Leave power connected and preserve the latest archive.",
        _=>"The disk passed readback. Check Ethernet and the current DHCP address before continuing."
    }.into()
}

pub fn preflight(activity: &Reporter) -> Result<(PathBuf, PathBuf, Vec<u8>)> {
    activity.doing("Checking encrypted transfer support and installer files");
    Board::check_transport()?;
    let root = bundle::workspace()?;
    activity.done("Installer files and transfer support verified");
    activity.doing("Checking backup space in Documents and the build folder");
    let destination = backups::directory().map_err(|_| {
        Notice(
            "Cannot access Documents. Check that the SolioBridge folder is available and writable.",
        )
    })?;
    for folder in [&destination, &root.join("dev/local-backups")] {
        ensure!(
            fs2::available_space(folder)? >= 3 * 1024u64.pow(3),
            Notice("Allow 3 GiB of free space on the Documents and installer drives.")
        );
        let _probe = tempfile::tempfile_in(folder)
            .map_err(|_| Notice("Check write access to Documents and the installer workspace."))?;
    }
    activity.done("Documents and the build folder have space for the backup");
    activity.doing("Verifying the base firmware checksum");
    let public = disk::load_public(&root.join("firmware/root.squashfs"))?;
    activity.done("Base firmware checksum matched");
    activity.doing("Checking the built-in firmware tools and voice prompts");
    builder::check(&public)?;
    activity.done("Firmware files verified");
    Ok((root, destination, public))
}
pub fn archive_path(path: &Path) -> Result<PathBuf> {
    let dir = if path.join("release/first.img").is_file() {
        path.join("release")
    } else {
        path.to_owned()
    };
    ensure!(dir.join("release/PRIVATE").is_file() && dir.join("release/PERSISTENT").is_file());
    Ok(dir)
}
pub fn recovery(path: &Path, activity: &Reporter) -> Result<(PathBuf, Vec<u8>, disk::Plan)> {
    activity.doing("Checking the recovery folder and available space");
    Board::check_transport()?;
    let dir = archive_path(path)?;
    ensure!(
        fs2::available_space(&dir)? >= disk::LENGTH + 64 * 1024 * 1024,
        Notice("Free at least 362 MiB beside the archive to save the current settings.")
    );
    let public = disk::load_public(&dir.join("transport/root.squashfs"))?;
    activity.done("Recovery image and free space checked");
    activity.doing("Comparing the two 480 MiB backups and kernel checksums");
    let job = disk::plan(&dir)?;
    disk::check_private(&dir, &job)?;
    activity.done("Both disk copies and the private release verified");
    Ok((dir, public, job))
}
struct Job {
    port: String,
    control: Control,
    events: Sender<Event>,
    index: usize,
}
pub fn run(port: String, mode: Mode, control: Control, events: Sender<Event>) {
    let mut job = Job {
        port,
        control,
        events,
        index: 0,
    };
    let restore = matches!(mode, Mode::Restore(_));
    let outcome = match mode {
        Mode::Install => job.install(),
        Mode::Restore(folder) => job.restore(&folder),
    };
    let _ = job.events.send(Event::End(
        outcome.map_err(|e| public_error(&e, job.index, restore)),
    ));
}
impl Job {
    fn show(
        &mut self,
        index: usize,
        title: impl Into<String>,
        message: impl Into<String>,
        action: Action,
    ) -> Result<()> {
        self.control.check()?;
        self.index = index;
        let progress = Event::Progress(Step {
            index,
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
    fn busy(&mut self, index: usize, title: &str, message: &str) -> Result<()> {
        self.show(index, title, message, Action::Busy)
    }
    fn prompt<T>(
        &mut self,
        index: usize,
        title: &str,
        message: &str,
        action: fn(Sender<T>) -> Action,
    ) -> Result<T> {
        let (tx, rx) = mpsc::channel();
        self.show(index, title, message, action(tx))?;
        let limit = Instant::now() + Duration::from_secs(600);
        loop {
            self.control.check()?;
            ensure!(
                Instant::now() < limit,
                Notice("The 10-minute confirmation window expired. Nothing was written.")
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
            1,
            "Connecting to the CH340",
            "Keep Ethernet and the adapter connected.",
        )?;
        let mut board = Board::open(&self.port, Reporter::new(self.events.clone()))?;
        self.show(1,"Connect USB-C power","If already powered, unplug only USB-C for five seconds and reconnect it. Keep Ethernet and the CH340 attached. Leave power connected after this step.",Action::Power)?;
        board.boot(recovery, &|| self.control.cancelled())?;
        Ok(board)
    }
    fn approval(&mut self, p: web::Prompt) -> Result<()> {
        match p {
            web::Prompt::Ready=>self.prompt(4,"Ready to test the button?","Keep the browser closed. When you’re beside the bridge, start the 60-second timer below. Wait for the blue light before pressing the button.",Action::Ready),
            web::Prompt::Expired=>self.prompt(4,"The tap window expired","The trial is still running in RAM. Start another 60-second window when you’re ready. Your backups and build will be reused.",Action::Retry),
            web::Prompt::Tap(s)=>self.show(4,"Tap the bridge button once","When the light flashes blue, press and release the button in less than one second. Leave the browser closed.",Action::Tap(s)),
            web::Prompt::Checking=>self.busy(4,"Button confirmed","Checking the dashboard, local MQTT broker and Zigbee2MQTT with a temporary password."),
        }
    }
    fn install(&mut self) -> Result<Success> {
        self.busy(
            0,
            "Checking this PC",
            "Verifying the included firmware and checking backup space.",
        )?;
        let activity = Reporter::new(self.events.clone());
        let (root, destination, public) = preflight(&activity)?;
        self.control.check()?;
        let now =
            time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
        let folder = tempfile::Builder::new()
            .prefix("staging-")
            .tempdir_in(root.join("dev/local-backups"))?
            .keep();
        let (stock, release) = (folder.join("stock"), folder.join("release"));
        let _ = self.events.send(Event::Folder(folder.clone()));
        let mut board = self.connect(false)?;
        self.busy(
            1,
            "Checking the factory system",
            "Waiting for Ethernet and the read-only backup environment.",
        )?;
        let ip = board.prepare()?;
        activity.doing("Checking for the original SONOFF system");
        ensure!(board.shell("if test -e /etc/bridge-stock-root; then echo installed; else echo stock; fi",10)?=="stock",
            Notice("SolioBridge is already installed. Use its private release archive and the upgrade instructions."));
        activity.done("Original SONOFF system detected");
        let (address, base) = board.start_trial(ip, &public, None)?;
        ensure!(address == ip && base == "bridge-mt-c405809beee0");
        let state = web::health(ip, &base, &activity)?;
        ensure!(state["gateway"] == "Setup ready" && state["broker"] == "Online");
        self.busy(
            2,
            "Backing up SONOFF",
            "Starting two encrypted reads of the original disk.",
        )?;
        let mut last = None;
        let capture = disk::capture(&mut board, ip, &stock, &public, &mut |n, done| {
            let percent = (done * 100 / disk::SIZE) as u8;
            if last != Some((n, percent)) {
                self.show(
                    2,
                    format!("Reading backup {n} of 2"),
                    format!("{} of 480 MiB received over Ethernet.", done >> 20),
                    Action::Backup(percent),
                )?;
                last = Some((n, percent));
            }
            if n == 2 && done == disk::SIZE {
                self.busy(
                    2,
                    "Verifying both backups",
                    "Comparing both full disk reads, partition layout and kernel checksums.",
                )?;
            }
            self.control.check()
        })?;
        activity.doing("Reading the stock firmware version and checking radio files");
        let original = builder::prepare(&folder, &capture)?;
        let version = original.version.clone();
        activity.done("Saved the stock firmware details and verified the radio files");
        self.busy(
            3,
            "Reading factory identity",
            "Restarting in read-only maintenance to verify the bridge’s network addresses.",
        )?;
        board.maintenance()?;
        let pair = board.factory_macs(&capture.identity)?;
        let identity = serde_json::json!({"stock":capture.stock,"eth0":pair[0],"wlan0":pair[1]});
        bundle::create(
            &stock.join("factory-macs.json"),
            &serde_json::to_vec(&identity)?,
        )?;
        let ip = board.lease_factory(&pair[0])?;
        self.busy(
            3,
            "Building your firmware",
            "Preparing the wireless drivers, voice prompts and a unique HTTPS certificate.",
        )?;
        activity.doing("Building and verifying the private firmware image on this PC");
        builder::build(&folder, &public, &capture, ip, original)?;
        activity.done("Private firmware image built");
        activity.doing("Comparing the new release with both SONOFF backups");
        let job = disk::plan(&release)?;
        disk::check_private(&release, &job)?;
        let access = release.join("access");
        ensure!(
            job.stock == capture.stock
                && job.identity == capture.identity
                && !access.join("password.txt").try_exists()?
        );
        drop(capture);
        activity.done("Release matched the original disk and data partition");
        activity.doing("Checking both network addresses and the HTTPS certificate");
        for (dev, mac) in ["eth0", "wlan0"].iter().zip(&pair) {
            ensure!(fs::read_to_string(access.join(dev))?.trim() == mac);
        }
        let fingerprint = web::fingerprint(&access)?;
        ensure!(fs::read_to_string(access.join("fingerprint.txt"))?
            .lines()
            .eq(["Certificate SHA-256", fingerprint.as_str()]));
        activity.done("Network addresses and HTTPS fingerprint verified");
        activity.doing("Saving a copy of the recovery tools");
        bundle::save_tools(&release)?;
        activity.done("Recovery tools saved with the private backup");
        activity.doing("Saving the complete backup in Documents");
        let saved = backups::publish(&folder, &destination, now, &version)
            .map_err(|_| Notice("Could not save the backup in Documents. Keep the staging folder shown below. Check free space and folder permissions."))?;
        let release = saved.join("release");
        let access = release.join("access");
        let _ = self.events.send(Event::Folder(saved));
        activity.done("Backup saved in Documents under SolioBridge");
        self.busy(4,"Starting the RAM trial","Testing the temporary system before writing to flash. Wait for the button prompt and keep the dashboard closed.")?;
        let (trial_ip, build) = board.start_trial(ip, &public, Some(&job.custom))?;
        ensure!(
            trial_ip == ip,
            Notice(
                "The trial address changed. Reserve the bridge’s wired DHCP lease before retrying."
            )
        );
        ensure!(web::health(ip, &build, &activity)?["storage"] == "temporary");
        activity.doing("Checking that the trial is using temporary storage");
        board.shell("! grep -Eq ' (179:6|259:0) ' /proc/self/mountinfo && grep -q ' /tmp/trial/data tmpfs ' /proc/mounts",10)?;
        activity.done("Trial data is in RAM and partitions 6 and 8 are unmounted");
        activity.doing("Matching Ethernet and Wi-Fi addresses to the backup");
        for (dev, mac) in ["eth0", "wlan0"].iter().zip(&pair) {
            ensure!(board.shell(&format!("cat /sys/class/net/{dev}/address"), 10)? == *mac);
        }
        activity.done("Ethernet and Wi-Fi addresses matched");
        web::verify_trial(ip, &access, &mut |prompt| self.approval(prompt), &activity)?;
        self.busy(
            5,
            "Preparing recovery",
            "Restarting into maintenance and staging the tested firmware and recovery files.",
        )?;
        let address = board.maintenance()?;
        ensure!(board.stage(address, &public, &job)? == build);
        activity.done("Staged firmware matches the tested build");
        self.busy(
            5,
            "Rehearsing rollback",
            "Comparing the live disk with both backups. No flash write has started.",
        )?;
        disk::check_install(&mut board, &job)?;
        activity.doing("Rechecking the private release and both backups before writing");
        disk::check_private(&release, &job)?;
        ensure!(disk::plan(&release)? == job);
        activity.done("Final pre-write checks passed");
        self.control.lock()?;
        self.busy(6,"Writing partition 6","Keep power, Ethernet and the adapter connected. The complete 480 MiB disk will be checked.")?;
        disk::install(&mut board, &job)?;
        self.control.readback();
        self.busy(7,"Verifying the installed system","Waiting for authenticated startup, persistent storage, local MQTT and both HTTPS services.")?;
        let address = board
            .restart(Some(&build))?
            .ok_or_else(|| anyhow::anyhow!("No address"))?;
        let live = web::health(address, &build, &activity)?;
        ensure!(
            live["storage"] == "p8"
                && live["broker"] == "Online"
                && matches!(live["gateway"].as_str(), Some("Running" | "Setup ready"))
        );
        activity.done("Installed gateway is using persistent storage");
        web::verify_installed(address, &access, &activity)?;
        Ok(Success::Installed(address, fingerprint))
    }

    fn change_archive(
        &mut self,
        activity: &Reporter,
        identity: &str,
    ) -> Result<(PathBuf, Vec<u8>, disk::Plan)> {
        let mut reason = "Changes beyond this backup’s firmware could not be verified as a larger SolioBridge update. Choose the folder from this bridge’s latest attempted write. Keep power connected.";
        loop {
            let path = self.prompt(2, "Choose another backup", reason, Action::Archive)?;
            self.busy(
                2,
                "Checking the new backup",
                "Verifying both disk copies and the private firmware.",
            )?;
            match recovery(&path, activity) {
                Ok(candidate) if candidate.2.identity == identity => {
                    let _ = self.events.send(Event::Folder(path));
                    return Ok(candidate);
                }
                Ok(_) => reason = "This backup belongs to a different data volume. Keep power connected and choose a backup for this bridge.",
                Err(_) => reason = "Could not verify this folder. Select a complete private backup with at least 362 MiB free on its drive. Keep power connected.",
            }
        }
    }

    fn restore(&mut self, archive: &Path) -> Result<Success> {
        self.busy(
            0,
            "Verifying the SONOFF archive",
            "Checking both full disk copies, recovery files and the personalized firmware.",
        )?;
        let activity = Reporter::new(self.events.clone());
        let (mut folder, mut public, mut job) = recovery(archive, &activity)?;
        let _ = self.events.send(Event::Folder(archive.to_owned()));
        let mut board = self.connect(true)?;
        self.busy(
            2,
            "Matching the bridge",
            "Checking the identity of the unmounted data partition.",
        )?;
        let ip = board.prepare()?;
        loop {
            disk::check_volume(&mut board, &job.identity)?;
            if disk::covers_p6(&mut board, ip, &public, &folder, &mut job).map_err(|_| {
                Notice("Could not verify partition 6. Check Ethernet, the serial connection and the backup files.")
            })? {
                break;
            }
            (folder, public, job) = self.change_archive(&activity, &job.identity)?;
        }
        self.busy(
            3,
            "Loading recovery in RAM",
            "Staging the original system over encrypted Ethernet.",
        )?;
        board.stage(ip, &public, &job)?;
        self.busy(4,"Saving your current data","Backing up partition 8 and rehearsing the restore without writing. This takes several minutes.")?;
        let saved = disk::rehearse_restore(&mut board, ip, &folder, &job)?;
        self.busy(
            5,
            "Saving the SolioBridge backup",
            "Checking the saved gateway settings and Zigbee2MQTT files.",
        )?;
        let json = disk::save_dashboard_backup(&mut board, ip, &saved, &job.identity)
            .map_err(|_| Notice("Could not verify the SolioBridge JSON backup. No flash writes started. Keep the data snapshot and check the gateway and coordinator files."))?;
        self.control.lock()?;
        self.busy(6,"Restoring SONOFF","Keep power connected. Rechecking your backups, restoring partitions 8 and 6, then verifying all 480 MiB. This may take ten minutes.")?;
        disk::finish_restore(&mut board, ip, &folder, &job, &saved)?;
        self.control.readback();
        self.busy(
            7,
            "Starting SONOFF",
            "All 480 MiB matched the original backup. Checking kernel authentication.",
        )?;
        board.restart(None)?;
        Ok(Success::Restored(json))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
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
    fn expiry_needs_a_fresh_action_and_cancel_cannot_approve() {
        let (events, rx) = mpsc::channel();
        let control = Control::default();
        let mut job = Job {
            events,
            port: String::new(),
            control: control.clone(),
            index: 4,
        };
        let worker = thread::spawn(move || -> Result<()> {
            job.approval(web::Prompt::Ready)?;
            job.approval(web::Prompt::Expired)?;
            job.control.lock()
        });
        let Event::Progress(Step {
            action: Action::Ready(start),
            ..
        }) = rx.recv().unwrap()
        else {
            panic!()
        };
        start.send(()).unwrap();
        let Event::Progress(Step {
            action: Action::Retry(_retry),
            ..
        }) = rx.recv().unwrap()
        else {
            panic!()
        };
        assert!(start.send(()).is_err());
        assert!(!control.locked());
        assert!(control.cancel());
        assert!(worker.join().unwrap().is_err());
    }
    #[test]
    fn invalid_replacement_reprompts_and_cancellation_stays_read_only() {
        let (events, rx) = mpsc::channel();
        let control = Control::default();
        let mut job = Job {
            events,
            port: String::new(),
            control: control.clone(),
            index: 2,
        };
        let worker = thread::spawn(move || job.change_archive(&Reporter::default(), "unit"));
        let next_folder = || loop {
            match rx.recv_timeout(Duration::from_secs(5)).unwrap() {
                Event::Progress(Step {
                    index: 2,
                    action: Action::Archive(tx),
                    ..
                }) => break tx,
                Event::Progress(Step {
                    index: 2,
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
        for n in 0..8 {
            assert!(!public_error(&anyhow::anyhow!("sensitive"), n, false).contains("sensitive"));
            assert!(!public_error(&anyhow::anyhow!("sensitive"), n, true).contains("sensitive"));
        }
        assert_eq!(public_error(&Notice("safe").into(), 0, false), "safe");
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
        assert!(recovery(d.path(), &Reporter::default()).is_err());
        Ok(())
    }
}
