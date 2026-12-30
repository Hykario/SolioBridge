//! Keep the two original captures, the personalized p6 prefix and each live p8
//! snapshot separate. Only the reviewed p7 maintenance scripts can write flash.

mod image;
#[cfg(test)]
mod tests;

use crate::board::Board;
use anyhow::{ensure, Result};
pub(crate) use image::{digest, manifest, regular, LIMIT, PUBLIC};
pub use image::{load_public, LENGTH, SIZE};
use image::{sized, write_new, OFFSET, START};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

const P6: &str = include_str!("../../linux/p6-write.sh");
const P8: &str = include_str!("../../linux/p8-write.sh");
const EXTENT: u64 = 32768 * 512;

// Intentionally no Debug impl. Both payloads can contain device secrets.
#[derive(PartialEq, Eq)]
pub struct Plan {
    pub custom: Vec<u8>,
    pub original: Vec<u8>,
    pub stock: String,
    pub identity: String,
    p6_tail: String,
    outside: String,
    installed: String,
    cleanup: Option<Cleanup>,
}

#[derive(Clone, PartialEq, Eq)]
struct Cleanup {
    end: usize,
    live_p6: String,
}

impl Plan {
    pub fn cleans_update(&self) -> bool {
        self.cleanup.is_some()
    }

    pub fn check_range(&self) -> Result<()> {
        let end = self.original.len();
        ensure!(end.is_multiple_of(4096) && end as u64 <= LIMIT);
        match &self.cleanup {
            None => ensure!(end == self.custom.len(), "Mismatched recovery range."),
            Some(c) => ensure!(
                end == c.end && end > self.custom.len(),
                "Invalid cleanup range."
            ),
        }
        Ok(())
    }
}

fn update(file: &mut File, mut n: u64, hashes: &mut [&mut Sha256]) -> Result<()> {
    let mut buffer = vec![0; 1024 * 1024];
    while n > 0 {
        let len = n.min(buffer.len() as u64) as usize;
        file.read_exact(&mut buffer[..len])?;
        for hash in &mut *hashes {
            hash.update(&buffer[..len]);
        }
        n -= len as u64;
    }
    Ok(())
}

fn file_digest(file: &mut File, size: u64) -> Result<String> {
    file.rewind()?;
    let mut hash = Sha256::new();
    update(file, size, &mut [&mut hash])?;
    ensure!(file.read(&mut [0])? == 0, "Disk image changed size.");
    Ok(hex::encode(hash.finalize()))
}

fn build_plan(
    mut disk: File,
    stock: String,
    custom: Vec<u8>,
    cleanup: Option<Cleanup>,
) -> Result<Plan> {
    image::layout(&mut disk)?;
    image::kernel(&mut disk)?;
    let identity = image::identity(&mut disk, START)?;

    // Hash the unmodified disk, the installed disk and every byte outside the
    // exact replacement prefix. The unused tail of p6 remains protected.
    disk.rewind()?;
    let mut outside = Sha256::new();
    update(&mut disk, OFFSET, &mut [&mut outside])?;
    let end = cleanup.as_ref().map_or(custom.len(), |c| c.end);
    ensure!(end >= custom.len() && end.is_multiple_of(4096) && end as u64 <= LIMIT);
    let mut original = vec![0; end];
    disk.read_exact(&mut original)?;
    image::stock_size(&original)?;
    let mut unchanged = outside.clone();
    unchanged.update(&original);
    let mut installed = outside.clone();
    installed.update(&custom);
    installed.update(&original[custom.len()..]);
    let mut p6_tail = Sha256::new();
    update(
        &mut disk,
        image::LIMIT - end as u64,
        &mut [&mut outside, &mut unchanged, &mut installed, &mut p6_tail],
    )?;
    update(
        &mut disk,
        SIZE - OFFSET - image::LIMIT,
        &mut [&mut outside, &mut unchanged, &mut installed],
    )?;
    ensure!(
        disk.read(&mut [0])? == 0 && hex::encode(unchanged.finalize()) == stock,
        "Original disk changed during staging."
    );
    Ok(Plan {
        custom,
        original,
        stock,
        identity,
        p6_tail: hex::encode(p6_tail.finalize()),
        outside: hex::encode(outside.finalize()),
        installed: hex::encode(installed.finalize()),
        cleanup,
    })
}

pub(crate) fn check_manifest(folder: &Path, stock: &str) -> Result<()> {
    ensure!(
        manifest(&folder.join("SHA256SUMS"))?
            .lines()
            .eq(image::stock_manifest(stock).lines()),
        "Both disk reads must match the stock manifest."
    );
    Ok(())
}

pub fn plan(folder: &Path) -> Result<Plan> {
    archive_plan(folder, None)
}

fn archive_plan(folder: &Path, cleanup: Option<Cleanup>) -> Result<Plan> {
    if folder.join("release/PRIVATE").exists() || folder.join("access").exists() {
        load_public(&folder.join("transport/root.squashfs"))?;
    }
    let (disk, stock) = image::compare(folder, SIZE)?;
    check_manifest(folder, &stock)?;
    build_plan(
        disk,
        stock,
        image::replacement(&folder.join("release/root.squashfs"))?,
        cleanup,
    )
}

/// Restrict the firmware reader to the declared filesystem on p6. Never
/// expose a partition after it, even if a directory entry has a bad offset.
pub(crate) fn stock_root(folder: &Path, capture: &Plan) -> Result<Vec<u8>> {
    let (mut file, hash) = image::compare(folder, SIZE)?;
    ensure!(
        hash == capture.stock,
        "Stock backup changed during preparation."
    );
    check_manifest(folder, &hash)?;
    file.seek(SeekFrom::Start(OFFSET))?;
    let mut root = vec![0; image::stock_size(&capture.original)?];
    file.read_exact(&mut root)?;
    ensure!(root.starts_with(&capture.original) || capture.original.starts_with(&root));
    Ok(root)
}

pub fn check_private(folder: &Path, job: &Plan) -> Result<()> {
    regular(&folder.join("release/PRIVATE"))?;
    ensure!(
        manifest(&folder.join("release/PERSISTENT"))?.trim() == job.identity,
        "The persistent release belongs to another data volume."
    );
    Ok(())
}

pub fn check_volume(board: &mut Board, identity: &str) -> Result<()> {
    board.check_volume(identity)
}

// A damaged prefix inside the archived range is recoverable without parsing it.
// Only an intact, larger SolioBridge filesystem can justify extending that range.
pub fn covers_p6(
    board: &mut Board,
    ip: Ipv4Addr,
    public: &[u8],
    folder: &Path,
    job: &mut Plan,
) -> Result<bool> {
    board
        .activity
        .waiting("Checking the protected end of partition 6");
    let blocks = job.custom.len() / 4096;
    let reply = board.shell(
        &format!("(set -o pipefail && dd if=/dev/mmcblk0p6 bs=4096 skip={blocks} 2>/dev/null | sha256sum)"),
        90,
    )?;
    if tail_matches(&reply, &job.p6_tail)? {
        board
            .activity
            .done("Protected end of partition 6 matches the backup");
        return Ok(true);
    }
    board
        .activity
        .doing("Checking for a larger SolioBridge update");
    let live = board.read_p6(ip, public)?;
    let Some(extended) = cleanup_plan(folder, job, &live)? else {
        return Ok(false);
    };
    *job = extended;
    board
        .activity
        .done("Verified larger SolioBridge image and unchanged partition 6 tail");
    Ok(true)
}

fn installed_end(live: &[u8], archived: usize) -> Option<usize> {
    if live.len() as u64 != LIMIT {
        return None;
    }
    let used = image::stock_size(live).ok()?;
    let end = used.next_multiple_of(4096);
    (end > archived && end <= live.len() && live[used..end].iter().all(|&b| b == 0)).then_some(end)
}

fn cleanup_plan(folder: &Path, job: &Plan, live: &[u8]) -> Result<Option<Plan>> {
    let Some(end) = installed_end(live, job.custom.len()) else {
        return Ok(None);
    };
    if crate::builder::check_installed(&live[..end], &job.identity).is_err() {
        return Ok(None);
    }
    // Both stock copies must still agree. Only their original SONOFF bytes
    // are sent back to the device. No live firmware is used as a payload.
    let extended = archive_plan(
        folder,
        Some(Cleanup {
            end,
            live_p6: digest(live),
        }),
    )?;
    ensure!(
        extended.stock == job.stock
            && extended.custom == job.custom
            && extended.identity == job.identity,
        "The recovery archive changed."
    );
    check_private(folder, &extended)?;
    Ok((digest(&live[end..]) == extended.p6_tail).then_some(extended))
}

fn tail_matches(reply: &str, expected: &str) -> Result<bool> {
    let mut fields = reply.split_whitespace();
    let hash = fields.next().unwrap_or_default();
    ensure!(
        hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) && fields.eq(["-"]),
        "Invalid partition 6 checksum response."
    );
    Ok(hash == expected)
}

pub fn capture(
    board: &mut Board,
    ip: Ipv4Addr,
    stock: &Path,
    public: &[u8],
    progress: &mut dyn FnMut(u8, u64) -> Result<()>,
) -> Result<Plan> {
    ensure!(digest(public) == PUBLIC, "Unexpected public image.");
    board.check_capture(ip)?;
    fs::create_dir(stock)?;
    let activity = board.activity.clone();
    for (number, name, saved) in [
        (1, "first.img", "First 480 MiB backup saved"),
        (2, "second.img", "Second 480 MiB backup saved"),
    ] {
        activity.waiting("Waiting for the backup stream");
        let mut started = false;
        board.receive(ip, &stock.join(name), "backup", SIZE, &mut |n| {
            if !started {
                activity.doing("Receiving the encrypted disk backup");
                started = true;
            }
            progress(number, n)
        })?;
        activity.done(saved);
    }
    activity.doing("Comparing the two complete disk reads");
    let (disk, hash) = image::compare(stock, SIZE)?;
    write_new(
        &stock.join("SHA256SUMS"),
        image::stock_manifest(&hash).as_bytes(),
    )?;
    check_manifest(stock, &hash)?;
    activity.done("Both 480 MiB backups match byte for byte");
    activity.waiting("Waiting for the bridge to verify the RAM image");
    board.verify("/dev/zram0", PUBLIC)?;
    activity.doing("Saving the verified RAM image for recovery");
    let release = stock.join("release");
    fs::create_dir(&release)?;
    write_new(&release.join("root.squashfs"), public)?;
    write_new(
        &release.join("SHA256SUMS"),
        format!("{PUBLIC}  root.squashfs\n").as_bytes(),
    )?;
    activity.doing("Checking the disk layout, kernel and data volume");
    let job = build_plan(
        disk,
        hash,
        load_public(&release.join("root.squashfs"))?,
        None,
    )?;
    activity.done("Verified the disk layout, kernel checksums and data volume identity");
    Ok(job)
}

fn expect_line(output: &str, marker: &str) -> Result<()> {
    ensure!(
        output.lines().any(|line| line == marker),
        "The bridge did not confirm the requested disk check."
    );
    Ok(())
}

fn guard(board: &mut Board) -> Result<()> {
    board
        .activity
        .doing("Sending partition safety checks to RAM");
    board.stage_file(P8.replace("\r\n", "\n").as_bytes(), "/tmp/p8.sh")?;
    board
        .activity
        .waiting("Checking that partitions 6 and 8 are idle");
    expect_line(&board.shell("sh /tmp/p8.sh guard", 10)?, "BRIDGE_P8_READY")
}

// Only the read-only rehearsal can substitute live data for the stock p8.
enum Operation<'a> {
    Check,
    CheckRestore(&'a str),
    Install,
    Restore,
}

impl Operation<'_> {
    fn command(&self) -> &'static str {
        match self {
            Self::Check => "check",
            Self::CheckRestore(_) => "check-restore",
            Self::Install => "install",
            Self::Restore => "restore",
        }
    }

    fn script(&self, job: &Plan) -> Result<String> {
        job.check_range()?;
        ensure!(!job.cleans_update() || matches!(self, Self::CheckRestore(_) | Self::Restore));
        let outside = match self {
            Self::CheckRestore(live) => *live,
            _ => &job.outside,
        };
        let script = P6
            .replace("\r\n", "\n")
            .replace("@OLD_DISK@", &job.stock)
            .replace("@NEW_DISK@", &job.installed)
            .replace("@STOCK_DISK@", &job.stock)
            .replace("@OUTSIDE@", outside)
            .replace("@ORIGINAL@", &digest(&job.original))
            .replace("@CUSTOM@", &digest(&job.custom))
            .replace("@BLOCKS@", &(job.original.len() / 4096).to_string());
        ensure!(!script.contains('@'), "Incomplete recovery script.");
        Ok(script)
    }

    fn verify(&self, output: &str) -> Result<&'static str> {
        expect_line(output, "BRIDGE_P6_READY")?;
        if matches!(self, Self::Install | Self::Restore) {
            expect_line(output, "BRIDGE_DISK_VERIFIED")?;
        }
        Ok(match self {
            Self::Check => "The whole disk matches the original backups",
            Self::CheckRestore(_) => "Verified recovery files and protected disk regions",
            Self::Install => "Verified all 480 MiB against the planned SolioBridge image",
            Self::Restore => "Verified all 480 MiB against the original SONOFF backup",
        })
    }

    fn execute(self, board: &mut Board, job: &Plan) -> Result<()> {
        board.activity.doing(match self {
            Self::Check | Self::CheckRestore(_) => "Preparing read-only disk checks in RAM",
            Self::Install | Self::Restore => "Staging the partition 6 writer in RAM",
        });
        board.stage_file(self.script(job)?.as_bytes(), "/tmp/p6.sh")?;
        if let Some(cleanup) = &job.cleanup {
            board
                .activity
                .waiting("Rechecking the entire installed partition 6");
            board.verify("/dev/mmcblk0p6", &cleanup.live_p6)?;
        }
        // The script confirms a write and full readback in a single reply.
        // Neither the write start nor a partial byte count is observable.
        board.activity.waiting(match self {
            Self::Check => "Waiting for the bridge to compare all 480 MiB with the backups",
            Self::CheckRestore(_) => "Waiting for the bridge to verify protected disk regions",
            Self::Install => "Waiting for the partition 6 write and full disk readback",
            Self::Restore => "Waiting for the partition 6 restore and full disk readback",
        });
        let output = board.shell(&format!("sh /tmp/p6.sh {}", self.command()), 300)?;
        board.activity.done(self.verify(&output)?);
        Ok(())
    }
}

pub fn check_install(board: &mut Board, job: &Plan) -> Result<()> {
    guard(board)?;
    Operation::CheckRestore(&job.outside).execute(board, job)?;
    guard(board)?;
    Operation::Check.execute(board, job)
}

pub fn install(board: &mut Board, job: &Plan) -> Result<()> {
    guard(board)?;
    Operation::Install.execute(board, job)
}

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
    board.receive(ip, &saved, "data", LENGTH, &mut |n| {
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
fn live_outside(disk: &mut File, live: &mut File, prefix: u64) -> Result<String> {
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

/// Recheck the archive and snapshot before both rehearsal and the confirmed
/// write. A prior interrupted install can have an incomplete p6 prefix.
fn check_restore(
    board: &mut Board,
    ip: Ipv4Addr,
    folder: &Path,
    job: &Plan,
    saved: &Path,
    write: bool,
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
    let (mode, marker) = if write {
        ("restore", "BRIDGE_P8_VERIFIED")
    } else {
        ("check", "BRIDGE_P8_CHECKED")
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
            activity.region(
                if write {
                    "Restoring and verifying partition 8 region"
                } else {
                    "Checking partition 8 region without writing"
                },
                index + 1,
                total,
            );
            expect_line(&board.shell(&command, 120)?, marker)?;
            board.shell("rm /tmp/trial/run/original", 10)?;
            activity.doing("Comparing remaining partition 8 regions");
            Ok(())
        },
    )?;
    board.shell("mv /tmp/trial/run/p6.saved /tmp/trial/run/original", 10)?;
    activity.done(if write {
        "Verified all changed partition 8 regions after restoration"
    } else {
        "Checked all changed partition 8 regions without writing"
    });
    Ok(())
}

fn changes(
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
    check_restore(board, ip, folder, job, &saved, false)?;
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
        ("snapshot", include_str!("../../linux/snapshot.cjs")),
        (
            "gateway-settings",
            include_str!("../../linux/gateway-settings.cjs"),
        ),
        (
            "recovery-export",
            include_str!("../../linux/recovery-export.cjs"),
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
    board.shell("mkdir /tmp/trial/run/p8 && mount -t ext4 -o ro,noload,nodev,nosuid,noexec /dev/mmcblk0p8 /tmp/trial/run/p8", 15)?;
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
    board.receive(ip, &path, "json", size, &mut |_| Ok(()))?;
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
    check_restore(board, ip, folder, job, saved, true)?;
    // p6-write.sh verifies the complete factory p8 before changing the prefix,
    // then reads back all 480 MiB against the original factory checksum.
    Operation::Restore.execute(board, job)
}
