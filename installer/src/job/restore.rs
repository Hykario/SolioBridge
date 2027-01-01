//! Stock recovery keeps the verified plan, transfer image and archive together.
use super::{Event, Job, Notice, Stage, Success};
use crate::{activity::Reporter, backups, board::Board, disk};
use anyhow::{ensure, Result};
use std::{
    net::Ipv4Addr,
    path::{Path, PathBuf},
};

pub struct Recovery {
    pub folder: PathBuf,
    pub plan: disk::Plan,
    public: Vec<u8>,
}

impl Recovery {
    pub fn verify(path: &Path, activity: &Reporter) -> Result<Self> {
        activity.doing("Checking the recovery folder and available space");
        Board::check_transport()?;
        let dir = backups::archive_path(path)?;
        ensure!(
            fs2::available_space(&dir)? >= disk::LENGTH + 64 * 1024 * 1024,
            Notice("Free at least 362 MiB beside the archive to save the current settings.")
        );
        let public = disk::load_public(&dir.join("transport/root.squashfs"))?;
        activity.done("Recovery image and free space checked");
        activity.doing("Comparing the two 480 MiB backups and kernel checksums");
        let plan = disk::plan(&dir)?;
        disk::check_private(&dir, &plan)?;
        activity.done("Both disk copies and the private release verified");
        Ok(Self {
            folder: dir,
            plan,
            public,
        })
    }

    fn covers_bridge(&mut self, board: &mut Board, ip: Ipv4Addr) -> Result<bool> {
        board.check_volume(&self.plan.identity)?;
        Ok(disk::covers_p6(board, ip, &self.public, &self.folder, &mut self.plan)
            .map_err(|_| {
                Notice("Could not verify partition 6. Check Ethernet, the serial connection and the backup files.")
            })?)
    }
}

impl Job {
    pub(super) fn change_archive(
        &mut self,
        activity: &Reporter,
        identity: &str,
    ) -> Result<Recovery> {
        let mut reason = "Changes beyond this backup’s firmware could not be verified as a larger SolioBridge update. Choose the folder from this bridge’s latest attempted write. Keep power connected.";
        loop {
            let path = self.prompt(Stage::VerifySource, "Choose another backup", reason)?;
            self.busy(
                Stage::VerifySource,
                "Checking the new backup",
                "Verifying both disk copies and the private firmware.",
            )?;
            reason = match Recovery::verify(&path, activity) {
                Ok(candidate) if candidate.plan.identity == identity => {
                    let _ = self.events.send(Event::Folder(path));
                    return Ok(candidate);
                }
                Ok(_) => "This backup belongs to a different data volume. Keep power connected and choose a backup for this bridge.",
                Err(_) => "Could not verify this folder. Select a complete private backup with at least 362 MiB free on its drive. Keep power connected.",
            };
        }
    }

    pub(super) fn restore(&mut self, archive: &Path) -> Result<Success> {
        self.busy(
            Stage::Preflight,
            "Verifying the SONOFF archive",
            "Checking both full disk copies, recovery files and the personalized firmware.",
        )?;
        let activity = Reporter::new(self.events.clone());
        let mut selected = Recovery::verify(archive, &activity)?;
        let _ = self.events.send(Event::Folder(archive.to_owned()));
        let mut board = self.connect(true)?;
        self.busy(
            Stage::VerifySource,
            "Matching the bridge",
            "Checking the identity of the unmounted data partition.",
        )?;
        let ip = board.prepare()?;
        while !selected.covers_bridge(&mut board, ip)? {
            selected = self.change_archive(&activity, &selected.plan.identity)?;
        }
        self.busy(
            Stage::PrepareImage,
            "Loading recovery in RAM",
            "Staging the original system over encrypted Ethernet.",
        )?;
        let Recovery {
            folder,
            public,
            plan,
        } = selected;
        board.stage(ip, &public, &plan)?;
        self.busy(
            Stage::Rehearse,
            "Saving your current data",
            "Backing up partition 8 and rehearsing the restore without writing. This takes several minutes.",
        )?;
        let saved = disk::rehearse_restore(&mut board, ip, &folder, &plan)?;
        self.busy(
            Stage::PrepareWrite,
            "Saving the SolioBridge backup",
            "Checking the saved gateway settings and Zigbee2MQTT files.",
        )?;
        let json = disk::save_dashboard_backup(&mut board, ip, &saved, &plan.identity)
            .map_err(|_| {
                Notice("Could not verify the SolioBridge JSON backup. No flash writes started. Keep the data snapshot and check the gateway and coordinator files.")
            })?;
        self.control.lock()?;
        self.busy(
            Stage::Write,
            "Restoring SONOFF",
            "Keep power connected. Rechecking your backups, restoring partitions 8 and 6, then verifying all 480 MiB. This may take ten minutes.",
        )?;
        disk::finish_restore(&mut board, ip, &folder, &plan, &saved)?;
        self.control.readback();
        self.busy(
            Stage::Reboot,
            "Starting SONOFF",
            "All 480 MiB matched the original backup. Checking kernel authentication.",
        )?;
        board.restart(None)?;
        Ok(Success::Restored(json))
    }
}
