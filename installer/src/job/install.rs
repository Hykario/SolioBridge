//! Initial installation from stock firmware through verified reboot.
use super::{Action, Event, Job, Notice, Stage, Success};
use crate::{activity::Reporter, backups, board::Board, builder, bundle, disk, web};
use anyhow::{ensure, Context, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub struct Workspace {
    pub root: PathBuf,
    destination: PathBuf,
}

pub fn preflight(activity: &Reporter) -> Result<Workspace> {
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
    Ok(Workspace { root, destination })
}

fn verify_release(
    release: &Path,
    capture: disk::Plan,
    pair: &[String; 2],
    activity: &Reporter,
) -> Result<(disk::Plan, String)> {
    activity.doing("Comparing the new release with both SONOFF backups");
    let plan = disk::plan(release)?;
    disk::check_private(release, &plan)?;
    let access = release.join("access");
    ensure!(
        plan.stock == capture.stock
            && plan.identity == capture.identity
            && !access.join("password.txt").try_exists()?
    );
    drop(capture);
    activity.done("Release matched the original disk and data partition");
    activity.doing("Checking both network addresses and the HTTPS certificate");
    for (dev, mac) in ["eth0", "wlan0"].iter().zip(pair) {
        ensure!(fs::read_to_string(access.join(dev))?.trim() == mac);
    }
    let fingerprint = web::fingerprint(&access)?;
    ensure!(fs::read_to_string(access.join("fingerprint.txt"))?
        .lines()
        .eq(["Certificate SHA-256", fingerprint.as_str()]));
    activity.done("Network addresses and HTTPS fingerprint verified");
    Ok((plan, fingerprint))
}

impl Job {
    fn capture_stock(
        &mut self,
        board: &mut Board,
        stock: &Path,
        public: &[u8],
        activity: &Reporter,
    ) -> Result<disk::Plan> {
        self.busy(
            Stage::Connect,
            "Checking the factory system",
            "Waiting for Ethernet and the read-only backup environment.",
        )?;
        let ip = board.prepare()?;
        activity.doing("Checking for the original SONOFF system");
        let system = board.shell(
            "if test -e /etc/bridge-stock-root; then echo installed; else echo stock; fi",
            10,
        )?;
        ensure!(
            system == "stock",
            Notice("SolioBridge is already installed. Use its private release archive and the upgrade instructions.")
        );
        activity.done("Original SONOFF system detected");
        let (address, base) = board.start_trial(ip, public, None)?;
        ensure!(address == ip && base == "bridge-mt-c405809beee0");
        let state = web::health(ip, &base, activity)?;
        ensure!(state["gateway"] == "Setup ready" && state["broker"] == "Online");
        self.busy(
            Stage::VerifySource,
            "Backing up SONOFF",
            "Starting two encrypted reads of the original disk.",
        )?;
        let mut last = None;
        disk::capture(board, ip, stock, public, &mut |n, done| {
            let percent = (done * 100 / disk::SIZE) as u8;
            if last != Some((n, percent)) {
                self.show(
                    Stage::VerifySource,
                    format!("Reading backup {n} of 2"),
                    format!("{} of 480 MiB received over Ethernet.", done >> 20),
                    Action::Backup(percent),
                )?;
                last = Some((n, percent));
            }
            if n == 2 && done == disk::SIZE {
                self.busy(
                    Stage::VerifySource,
                    "Verifying both backups",
                    "Comparing both full disk reads, partition layout and kernel checksums.",
                )?;
            }
            self.control.check()
        })
    }

    pub(super) fn install(&mut self, package: builder::package::Selection) -> Result<Success> {
        self.busy(
            Stage::Preflight,
            "Checking this PC",
            "Verifying the selected firmware package and checking backup space.",
        )?;
        let activity = Reporter::new(self.events.clone());
        let Workspace { root, destination } = preflight(&activity)?;
        activity.doing("Checking the signature, firmware and component checksums");
        let firmware = package.load().map_err(|_| {
            Notice("The firmware package changed or could not be verified. Select a signed Bridge-MT .sbu file.")
        })?;
        let public = firmware.public;
        activity.done("Signed firmware and public transfer image verified");
        self.control.check()?;
        let now =
            time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
        let folder = backups::private_dir(&root.join("dev/local-backups"), "staging-")?.keep();
        let (stock, release) = (folder.join("stock"), folder.join("release"));
        let _ = self.events.send(Event::Folder(folder.clone()));
        let mut board = self.connect(false)?;
        let capture = self.capture_stock(&mut board, &stock, &public, &activity)?;
        activity.doing("Reading the stock firmware version and checking radio files");
        let original = builder::prepare(&folder, &capture, &firmware.pins)?;
        let version = original.version.clone();
        activity.done("Saved the stock firmware details and verified the radio files");
        self.busy(
            Stage::PrepareImage,
            "Reading factory identity",
            "Restarting in read-only maintenance to verify the bridge’s network addresses.",
        )?;
        board.maintenance()?;
        let pair = board.factory_macs(&capture.identity)?;
        let identity = serde_json::json!({
            "stock": capture.stock,
            "eth0": pair[0],
            "wlan0": pair[1],
        });
        bundle::create(
            &stock.join("factory-macs.json"),
            &serde_json::to_vec(&identity)?,
        )?;
        let ip = board.lease_factory(&pair[0])?;
        self.busy(
            Stage::PrepareImage,
            "Building your firmware",
            "Preparing the wireless drivers, voice prompts and a unique HTTPS certificate.",
        )?;
        activity.doing("Building and verifying the private firmware image on this PC");
        builder::build(&folder, &public, &capture, ip, original, firmware.files)?;
        activity.done("Private firmware image built");
        let (plan, fingerprint) = verify_release(&release, capture, &pair, &activity)?;
        activity.doing("Saving a copy of the recovery tools");
        bundle::save_tools(&release)?;
        activity.done("Recovery tools saved with the private backup");
        activity.doing("Saving the complete backup in Documents");
        let saved = backups::publish(&folder, &destination, now, &version)
            .map_err(|_| {
                Notice("Could not save the backup in Documents. Keep the staging folder shown below. Check free space and folder permissions.")
            })?;
        let release = saved.join("release");
        let access = release.join("access");
        let _ = self.events.send(Event::Folder(saved));
        activity.done("Backup saved in Documents under SolioBridge");
        self.busy(
            Stage::Rehearse,
            "Testing in RAM",
            "The installer will check the dashboard, local MQTT broker and Zigbee2MQTT automatically. Keep the dashboard closed.",
        )?;
        let password = web::TrialPassword::generate()?;
        let (trial_ip, build) = board.start_trial(ip, &public, Some((&plan.custom, &password)))?;
        ensure!(
            trial_ip == ip,
            Notice(
                "The trial address changed. Reserve the bridge’s wired DHCP lease before retrying."
            )
        );
        ensure!(web::health(ip, &build, &activity)?["storage"] == "temporary");
        activity.doing("Checking that the trial is using temporary storage");
        board.shell(
            "! grep -Eq ' (179:6|259:0) ' /proc/self/mountinfo && grep -q ' /tmp/trial/data tmpfs ' /proc/mounts",
            10,
        )?;
        activity.done("Trial data is in RAM and partitions 6 and 8 are unmounted");
        activity.doing("Matching Ethernet and Wi-Fi addresses to the backup");
        for (dev, mac) in ["eth0", "wlan0"].iter().zip(&pair) {
            ensure!(board.shell(&format!("cat /sys/class/net/{dev}/address"), 10)? == *mac);
        }
        activity.done("Ethernet and Wi-Fi addresses matched");
        self.control.check()?;
        web::verify_trial(ip, &access, &password, &activity)?;
        self.control.check()?;
        self.busy(
            Stage::PrepareWrite,
            "Preparing recovery",
            "Restarting into maintenance and staging the tested firmware and recovery files.",
        )?;
        let address = board.maintenance()?;
        ensure!(board.stage(address, &public, &plan)? == build);
        activity.done("Staged firmware matches the tested build");
        self.busy(
            Stage::PrepareWrite,
            "Rehearsing rollback",
            "Comparing the live disk with both backups. No flash write has started.",
        )?;
        disk::check_install(&mut board, &plan)?;
        activity.doing("Rechecking the private release and both backups before writing");
        disk::check_private(&release, &plan)?;
        ensure!(disk::plan(&release)? == plan);
        activity.done("Final pre-write checks passed");
        self.control.lock()?;
        self.busy(
            Stage::Write,
            "Writing partition 6",
            "Keep power, Ethernet and the adapter connected. The complete 480 MiB disk will be checked.",
        )?;
        disk::install(&mut board, &plan)?;
        self.control.readback();
        self.busy(
            Stage::Reboot,
            "Verifying the installed system",
            "Waiting for authenticated startup, persistent storage, local MQTT and both HTTPS services.",
        )?;
        let address = board.restart(Some(&build))?.context("No address")?;
        let live = web::health(address, &build, &activity)?;
        ensure!(
            live["storage"] == "p8" && live["broker"] == "Online" && live["gateway"] == "Running"
        );
        activity.done("Installed gateway is using persistent storage");
        web::verify_installed(address, &access, &activity)?;
        Ok(Success::Installed(address, fingerprint))
    }
}
