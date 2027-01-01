//! Preserve the current p8 data and rehearse every changed region before writing.
use super::{
    archive_plan, check_manifest, check_private, digest, expect_line, file_digest, guard,
    image::{self, sized, write_new, OFFSET, START},
    manifest, update, Operation, Plan, LENGTH, SIZE,
};
use crate::board::{Board, Download};
use anyhow::{ensure, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    net::Ipv4Addr,
    path::{Path, PathBuf},
};

pub(super) const EXTENT: u64 = 32768 * 512;

/// Never replay the ext4 journal. Preserve every attempt, including an incomplete
/// transfer after a disconnect. Only a verified transfer gets a manifest.
fn snapshot(board: &mut Board, ip: Ipv4Addr, folder: &Path) -> Result<PathBuf> {
    guard(board)?;
    let dir = tempfile::Builder::new()
        .prefix("p8-")
        .tempdir_in(folder)?
        .keep();
    let saved = dir.join("data.img");
    let activity = board.activity.clone();
    activity.waiting("Waiting for the current data backup to start");
    let mut last_percent = None;
    board.receive(ip, &saved, Download::Data, &mut |n| {
        let percent = n * 100 / LENGTH;
        if last_percent != Some(percent) {
            activity.transfer("Saving the current partition 8 data", n, LENGTH);
            last_percent = Some(percent);
        }
        Ok(())
    })?;
    activity.doing("Calculating the data backup checksum");
    let hash = file_digest(&mut sized(&saved, LENGTH)?, LENGTH)?;
    activity.waiting("Waiting for the bridge to verify the backup against partition 8");
    board.verify("/dev/mmcblk0p8", &hash)?;
    write_new(
        &dir.join("SHA256SUMS"),
        format!("{hash}  data.img\n").as_bytes(),
    )?;
    activity.done("Saved and verified the current partition 8 data");
    Ok(saved)
}

// Only the p8 sector range may differ from the original capture. In particular
// the disk bytes after p8 still participate in the board's outside-prefix hash.
pub(super) fn live_outside(disk: &mut File, live: &mut File, prefix: u64) -> Result<String> {
    let end = OFFSET + prefix;
    ensure!(end <= START, "The p6 payload overlaps the data partition.");
    let mut outside = Sha256::new();
    disk.rewind()?;
    update(disk, OFFSET, &mut [&mut outside])?;
    disk.seek(SeekFrom::Start(end))?;
    update(disk, START - end, &mut [&mut outside])?;
    live.rewind()?;
    update(live, LENGTH, &mut [&mut outside])?;
    disk.seek(SeekFrom::Start(START + LENGTH))?;
    update(disk, SIZE - START - LENGTH, &mut [&mut outside])?;
    Ok(hex::encode(outside.finalize()))
}

#[derive(Clone, Copy)]
enum Phase {
    Rehearse,
    Write,
}

/// Recheck the archive and snapshot before both rehearsal and the confirmed
/// write. A prior interrupted install can have an incomplete p6 prefix.
fn check_restore(
    board: &mut Board,
    ip: Ipv4Addr,
    folder: &Path,
    job: &Plan,
    saved: &Path,
    phase: Phase,
) -> Result<()> {
    let activity = board.activity.clone();
    activity.doing("Rechecking both backups and the personalized firmware");
    check_private(folder, job)?;
    ensure!(
        archive_plan(folder, job.cleanup.clone())? == *job,
        "The recovery archive changed."
    );
    activity.done("Verified the recovery archive against the staged firmware");
    guard(board)?;
    activity.doing("Checking the data backup identity and checksum");
    let mut disk = sized(&folder.join("first.img"), SIZE)?;
    let mut live = sized(saved, LENGTH)?;
    ensure!(
        image::identity(&mut live, 0)? == job.identity,
        "The live data volume does not match the archive."
    );
    let hash = file_digest(&mut live, LENGTH)?;
    ensure!(
        manifest(&saved.with_file_name("SHA256SUMS"))?
            .lines()
            .eq([format!("{hash}  data.img")]),
        "The data snapshot changed."
    );
    activity.doing("Calculating the expected checksum for protected disk regions");
    let outside = live_outside(&mut disk, &mut live, job.original.len() as u64)?;
    Operation::CheckRestore(&outside).execute(board, job)?;

    // Rehash the exact open files after checking the protected disk regions.
    activity.doing("Rechecking the original disk and current data files");
    ensure!(
        file_digest(&mut disk, SIZE)? == job.stock && file_digest(&mut live, LENGTH)? == hash,
        "The original disk or current data changed."
    );
    check_manifest(folder, &job.stock)?;
    guard(board)?;
    activity.waiting("Waiting for the bridge to confirm partition 8 is unchanged");
    board.verify("/dev/mmcblk0p8", &hash)?;
    activity.done("Partition 8 still matches the saved data");
    board.shell("mv /tmp/trial/run/original /tmp/trial/run/p6.saved", 10)?;
    let (mode, marker, progress, completed) = match phase {
        Phase::Rehearse => (
            "check",
            "BRIDGE_P8_CHECKED",
            "Checking partition 8 region without writing",
            "Checked all changed partition 8 regions without writing",
        ),
        Phase::Write => (
            "restore",
            "BRIDGE_P8_VERIFIED",
            "Restoring and verifying partition 8 region",
            "Verified all changed partition 8 regions after restoration",
        ),
    };
    disk.seek(SeekFrom::Start(START))?;
    live.rewind()?;
    activity.doing("Comparing partition 8 with the original SONOFF data");
    changes(
        &mut disk,
        &mut live,
        LENGTH,
        EXTENT,
        |index, before, payload| {
            // These are positions within p8. Unchanged regions need no transfer.
            let total = LENGTH.div_ceil(EXTENT);
            activity.region("Sending original partition 8 region", index + 1, total);
            board.send(ip, payload)?;
            let command = format!("sh /tmp/p8.sh {mode} {index} {before} {}", digest(payload));
            activity.region(progress, index + 1, total);
            expect_line(&board.shell(&command, 120)?, marker)?;
            board.shell("rm /tmp/trial/run/original", 10)?;
            activity.doing("Comparing remaining partition 8 regions");
            Ok(())
        },
    )?;
    board.shell("mv /tmp/trial/run/p6.saved /tmp/trial/run/original", 10)?;
    activity.done(completed);
    Ok(())
}

pub(super) fn changes(
    stock: &mut impl Read,
    live: &mut impl Read,
    length: u64,
    extent: u64,
    mut changed: impl FnMut(u64, String, &[u8]) -> Result<()>,
) -> Result<()> {
    let mut was = vec![0; extent as usize];
    let mut want = vec![0; extent as usize];
    for index in 0..length.div_ceil(extent) {
        let n = (length - index * extent).min(extent) as usize;
        live.read_exact(&mut was[..n])?;
        stock.read_exact(&mut want[..n])?;
        if was[..n] != want[..n] {
            changed(index, digest(&was[..n]), &want[..n])?;
        }
    }
    Ok(())
}

pub fn rehearse_restore(
    board: &mut Board,
    ip: Ipv4Addr,
    folder: &Path,
    job: &Plan,
) -> Result<PathBuf> {
    let saved = snapshot(board, ip, folder)?;
    check_restore(board, ip, folder, job, &saved, Phase::Rehearse)?;
    Ok(saved)
}

// Recovery has no running dashboard. Use the same backup codec and settings
// checks in the verified RAM image with p8 mounted read-only, without replay.
pub fn save_dashboard_backup(
    board: &mut Board,
    ip: Ipv4Addr,
    saved: &Path,
    identity: &str,
) -> Result<Option<PathBuf>> {
    let activity = board.activity.clone();
    activity.doing("Preparing the encrypted SolioBridge export");
    for (name, script) in [
        ("snapshot", include_str!("../../../linux/snapshot.cjs")),
        (
            "gateway-settings",
            include_str!("../../../linux/gateway-settings.cjs"),
        ),
        (
            "recovery-export",
            include_str!("../../../linux/recovery-export.cjs"),
        ),
    ] {
        board.stage_file(
            script.replace("\r\n", "\n").as_bytes(),
            &format!("/tmp/trial/run/{name}.cjs"),
        )?;
    }
    guard(board)?;
    board.check_volume(identity)?;
    ensure!(board.shell("cat /tmp/trial/etc/bridge-web/p8.sha256", 10)? == identity);
    board.shell(
        concat!(
            "mkdir /tmp/trial/run/p8 && ",
            "mount -t ext4 -o ro,noload,nodev,nosuid,noexec /dev/mmcblk0p8 /tmp/trial/run/p8"
        ),
        15,
    )?;
    let export = board.shell(
        concat!(
            "grep -q ' 259:0 / /tmp/trial/run/p8 ro,' /proc/self/mountinfo && ",
            "chroot /tmp/trial /usr/bin/node /run/recovery-export.cjs 2>/dev/null"
        ),
        60,
    );
    board.shell("umount /tmp/trial/run/p8 && rmdir /tmp/trial/run/p8", 15)?;
    guard(board)?;
    match export?.as_str() {
        "NO_SOLIO_DATA" => {
            activity.done("No SolioBridge data directory on partition 8");
            return Ok(None);
        }
        "BACKUP_SAVED" => (),
        _ => anyhow::bail!("Unexpected backup response"),
    }
    const RAM: &str = "/tmp/trial/run/soliobridge-backup.json";
    let size = board.shell(&format!("wc -c <{RAM}"), 10)?.parse::<u64>()?;
    let path = saved.with_file_name("soliobridge-backup.json");
    activity.waiting("Downloading the encrypted SolioBridge JSON");
    board.receive(ip, &path, Download::Dashboard(size), &mut |_| Ok(()))?;
    let hash = file_digest(&mut sized(&path, size)?, size)?;
    board.verify(RAM, &hash)?;
    board.shell(&format!("rm {RAM}"), 10)?;
    activity.done("SolioBridge JSON downloaded and verified");
    Ok(Some(path))
}

pub fn finish_restore(
    board: &mut Board,
    ip: Ipv4Addr,
    folder: &Path,
    job: &Plan,
    saved: &Path,
) -> Result<()> {
    check_restore(board, ip, folder, job, saved, Phase::Write)?;
    // p6-write.sh verifies the complete factory p8 before changing the prefix,
    // then reads back all 480 MiB against the original factory checksum.
    Operation::Restore.execute(board, job)
}
