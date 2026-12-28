//! Synthetic disk files and protocol replies only. No serial port or LAN access.

use super::*;
use std::io::{Cursor, Write};

fn superblock(inodes: u32, used: u64) -> [u8; 96] {
    let mut sb = [0; 96];
    sb[..4].copy_from_slice(b"hsqs");
    sb[4..8].copy_from_slice(&inodes.to_le_bytes());
    sb[12..16].copy_from_slice(&131072u32.to_le_bytes());
    sb[20..24].copy_from_slice(&[4, 0, 17, 0]);
    sb[28..32].copy_from_slice(&[4, 0, 0, 0]);
    sb[40..48].copy_from_slice(&used.to_le_bytes());
    sb
}

fn ext4() -> Vec<u8> {
    let mut volume = vec![0; 2048];
    let header = &mut volume[1024..];
    header[56..58].copy_from_slice(&[0x53, 0xef]);
    header[4..8].copy_from_slice(&304636u32.to_le_bytes());
    header[96] = 0x40;
    header[104..120].fill(5);
    volume
}

fn uimage(data: &[u8], arch: u8, address: u32, compression: u8) -> Vec<u8> {
    let mut header = vec![0; 64];
    header[..4].copy_from_slice(&0x27051956u32.to_be_bytes());
    header[12..16].copy_from_slice(&(data.len() as u32).to_be_bytes());
    header[16..20].copy_from_slice(&address.to_be_bytes());
    header[20..24].copy_from_slice(&address.to_be_bytes());
    header[24..28].copy_from_slice(&crc32fast::hash(data).to_be_bytes());
    header[28..32].copy_from_slice(&[5, arch, 2, compression]);
    let crc = crc32fast::hash(&header);
    header[4..8].copy_from_slice(&crc.to_be_bytes());
    header.extend_from_slice(data);
    header
}

fn write_at(file: &mut File, offset: u64, bytes: &[u8]) -> Result<()> {
    file.seek(SeekFrom::Start(offset))?;
    file.write_all(bytes)?;
    Ok(())
}

fn fixture() -> Result<File> {
    let mut disk = tempfile::tempfile()?;
    type Entry = (u8, u32, u32);
    let tables: [(u64, &[Entry]); 5] = [
        (
            0,
            &[
                (6, 8649, 8649),
                (0x83, 17298, 961),
                (0x83, 18259, 21142),
                (5, 39401, 942741),
            ],
        ),
        (39401, &[(0x83, 16, 21126), (5, 21142, 262353)]),
        (60543, &[(0x83, 16, 262337), (5, 283495, 49972)]),
        (322896, &[(0x83, 16, 49956), (5, 333467, 609290)]),
        (372868, &[(0x83, 16, 609274)]),
    ];
    for (sector, rows) in tables {
        let mut table = [0; 512];
        let (entries, _) = table[446..510].as_chunks_mut::<16>();
        for (&(kind, start, count), out) in rows.iter().zip(entries) {
            out[4] = kind;
            out[8..12].copy_from_slice(&start.to_le_bytes());
            out[12..16].copy_from_slice(&count.to_le_bytes());
        }
        table[510..].copy_from_slice(&[0x55, 0xaa]);
        write_at(&mut disk, sector * 512, &table)?;
    }
    let mut payload = vec![0; 3_854_756];
    payload[..6].copy_from_slice(b"\xfd7zXZ\0");
    let mut inner = uimage(&payload, 22, 0x2020_0000, 3);
    inner.extend_from_slice(&[0; 288]);
    write_at(&mut disk, 39417 * 512, &uimage(&inner, 2, 0, 0))?;
    write_at(&mut disk, OFFSET, &superblock(6180, 81089774))?;
    write_at(&mut disk, START, &ext4())?;
    Ok(disk)
}

#[test]
fn disk_checks_reject_blank_changed_or_shared_captures() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let first = tmp.path().join("first.img");
    let second = tmp.path().join("second.img");
    let good = [42; 512];
    fs::write(&first, good)?;
    fs::hard_link(&first, &second)?;
    assert!(image::compare(tmp.path(), 512).is_err());
    fs::remove_file(&second)?;
    fs::write(&second, good)?;
    let hash = image::compare(tmp.path(), 512)?.1;
    assert_eq!(hash, digest(&good));
    fs::write(tmp.path().join("SHA256SUMS"), image::stock_manifest(&hash))?;
    check_manifest(tmp.path(), &hash)?;
    assert!(check_manifest(tmp.path(), &digest(&[0])).is_err());
    for bad in [&good[..511], &[77; 512][..], &[77; 513][..]] {
        fs::write(&second, bad)?;
        assert!(image::compare(tmp.path(), 512).is_err());
    }
    fs::write(&first, [0xff; 512])?;
    fs::write(&second, [0xff; 512])?;
    assert!(image::compare(tmp.path(), 512).is_err());
    Ok(())
}

#[test]
fn layout_kernel_and_identity_fail_closed() -> Result<()> {
    let mut disk = fixture()?;
    image::layout(&mut disk)?;
    image::kernel(&mut disk)?;
    assert_eq!(image::identity(&mut disk, START)?, digest(&[5; 16]));
    write_at(&mut disk, 60543 * 512 + 510, &[0])?;
    assert!(image::layout(&mut disk).is_err());
    write_at(&mut disk, 39417 * 512 + 200, &[99])?;
    assert!(image::kernel(&mut disk).is_err());
    for pos in [4, 24, 56, 96] {
        let mut bad = ext4();
        bad[1024 + pos] ^= 0x40;
        assert!(image::identity(&mut Cursor::new(bad), 0).is_err());
    }
    let mut no_id = ext4();
    no_id[1128..1144].fill(0);
    assert!(image::identity(&mut Cursor::new(no_id), 0).is_err());
    Ok(())
}

#[test]
fn root_requires_unique_checksum_valid_padding_and_pinned_public_image() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("root.squashfs");
    let sums = tmp.path().join("SHA256SUMS");
    let mut root = vec![0; 4096];
    root[..96].copy_from_slice(&superblock(1, 96));
    let line = format!("{}  root.squashfs\n", digest(&root));
    fs::write(&path, &root)?;
    fs::write(&sums, &line)?;
    assert_eq!(image::replacement(&path)?, root);
    assert!(load_public(&path).is_err());
    fs::write(&sums, line.repeat(2))?;
    assert!(image::replacement(&path).is_err());
    root[4095] = 1;
    fs::write(&path, &root)?;
    fs::write(&sums, format!("{}  root.squashfs\n", digest(&root)))?;
    assert!(image::replacement(&path).is_err());
    Ok(())
}

#[test]
fn restore_compares_only_changed_extents_and_handles_short_last_block() -> Result<()> {
    let disk = [7; 2560];
    let mut live = disk;
    live[1] = 11;
    live[2559] = 5;
    let mut changed = Vec::new();
    changes(
        &mut &disk[..],
        &mut &live[..],
        2560,
        1024,
        |i, before, payload| {
            let start = i as usize * 1024;
            let end = start + payload.len();
            assert_eq!(before, digest(&live[start..end]));
            assert_eq!(payload, &disk[start..end]);
            changed.push((i, payload.len()));
            Ok(())
        },
    )?;
    assert_eq!(changed, [(0, 1024), (2, 512)]);
    assert!(changes(
        &mut &disk[..],
        &mut &live[..2559],
        2560,
        1024,
        |_, _, _| Ok(())
    )
    .is_err());
    Ok(())
}

#[test]
fn writing_requires_both_exact_readback_markers() {
    let ready = "BRIDGE_P6_READY";
    let done = "BRIDGE_DISK_VERIFIED";
    assert!(Operation::Check.verify(ready).is_ok());
    for (op, target) in [
        (Operation::Install, "SolioBridge"),
        (Operation::Restore, "SONOFF"),
    ] {
        assert!(op.verify(ready).is_err());
        assert!(op.verify(done).is_err());
        assert!(op.verify(&format!("{ready}\n{done} suffix")).is_err());
        let summary = op
            .verify(&format!("{ready}\nprivate serial data\n{done}"))
            .unwrap();
        assert!(summary.contains("480 MiB") && summary.contains(target));
        assert!(!summary.contains("private serial data"));
    }
}

#[test]
fn one_full_synthetic_plan_protects_the_unused_p6_tail_and_all_of_p8() -> Result<()> {
    let mut disk = fixture()?;
    disk.set_len(SIZE)?;
    write_at(&mut disk, OFFSET + 4096, &[17])?;
    write_at(&mut disk, SIZE - 1, &[19])?;
    let stock = file_digest(&mut disk, SIZE)?;
    let mut custom = vec![0; 4096];
    custom[..96].copy_from_slice(&superblock(4, 96));
    let job = build_plan(disk.try_clone()?, stock.clone(), custom)?;
    write_at(&mut disk, OFFSET, &job.custom)?;
    assert_eq!(job.installed, file_digest(&mut disk, SIZE)?);
    let mut snapshot = tempfile::tempfile()?;
    snapshot.set_len(LENGTH)?;
    write_at(&mut snapshot, 0, &ext4())?;
    assert_eq!(live_outside(&mut disk, &mut snapshot, 4096)?, job.outside);
    write_at(&mut snapshot, LENGTH - 1, &[24])?;
    let changed = live_outside(&mut disk, &mut snapshot, 4096)?;
    assert_ne!(changed, job.outside);
    let trial = Operation::CheckRestore(&changed).script(&job)?;
    let restore = Operation::Restore.script(&job)?;
    assert!(trial.contains(&changed));
    assert!(!restore.contains(&changed));
    assert!(restore.contains(&format!("expected={stock}\n")));
    assert!(restore.contains("blocks=1\n"));
    assert!(restore.contains(&job.outside));
    assert!(!restore.contains('@'));
    let tmp = tempfile::tempdir()?;
    let release = tmp.path().join("release");
    fs::create_dir(&release)?;
    write_new(&release.join("PRIVATE"), b"")?;
    write_new(&release.join("PERSISTENT"), b"other volume")?;
    assert!(check_private(tmp.path(), &job).is_err());
    fs::write(release.join("PERSISTENT"), &job.identity)?;
    check_private(tmp.path(), &job)?;
    write_at(&mut disk, OFFSET, &job.original)?;
    write_at(&mut disk, OFFSET + 4096, &[18])?;
    assert!(build_plan(disk, stock, job.custom).is_err());
    Ok(())
}
