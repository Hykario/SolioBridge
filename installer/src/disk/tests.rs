//! Offline disk tests. Private backups are read only in explicitly selected tests.

use super::*;
use super::{
    image::sized,
    restore::{changes, live_outside, EXTENT},
};
use std::io::{Cursor, Write};
use std::path::PathBuf;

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
    inner.extend_from_slice(b"SSTARSBT");
    inner.extend_from_slice(&[0; 280]);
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
fn variable_kernel_size_still_requires_the_signed_trailer_and_nested_lengths() -> Result<()> {
    let mut disk = fixture()?;
    let mut inner = uimage(b"\xfd7zXZ\0payload", 22, 0x2020_0000, 3);
    inner.extend_from_slice(b"SSTARSBT");
    inner.extend_from_slice(&[0; 280]);
    write_at(&mut disk, 39417 * 512, &uimage(&inner, 2, 0, 0))?;
    image::kernel(&mut disk)?;
    inner.push(0);
    write_at(&mut disk, 39417 * 512, &uimage(&inner, 2, 0, 0))?;
    assert!(image::kernel(&mut disk).is_err());
    for bad in [0_u32, 357, 0x5000 * 512, u32::MAX] {
        write_at(&mut disk, 39417 * 512 + 12, &bad.to_be_bytes())?;
        assert!(image::kernel(&mut disk).is_err());
    }
    Ok(())
}

#[test]
fn stock_root_follows_the_superblock_within_p6() -> Result<()> {
    for (count, used) in [(6180, 81_089_774), (6466, 83_620_390), (7000, 90_000_000)] {
        assert_eq!(image::stock_size(&superblock(count, used))?, used as usize);
    }
    for (count, used) in [(0, 1000), (1, 96), (1, 262337 * 512 + 1), (2, u64::MAX)] {
        assert!(image::stock_size(&superblock(count, used)).is_err());
    }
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
fn recovery_requires_a_complete_p6_checksum_reply() -> Result<()> {
    let expected = digest(b"tail");
    assert!(tail_matches(&format!("{expected}  -"), &expected)?);
    assert!(!tail_matches(
        &format!("{}  -", digest(b"changed")),
        &expected
    )?);
    for bad in [
        "".into(),
        "short  -".into(),
        expected.clone(),
        format!("{expected}  -\nnoise"),
    ] {
        assert!(tail_matches(&bad, &expected).is_err());
    }
    Ok(())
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
    let job = build_plan(disk.try_clone()?, stock.clone(), custom, None)?;
    let tail_reply = |disk: &mut File| -> Result<String> {
        disk.seek(SeekFrom::Start(OFFSET + 4096))?;
        let mut h = Sha256::new();
        std::io::copy(&mut disk.take(image::LIMIT - 4096), &mut h)?;
        Ok(format!("{}  -", hex::encode(h.finalize())))
    };
    // An interrupted write inside the prefix is recoverable. Changes past
    // its boundary must never pass the standard recovery check.
    write_at(&mut disk, OFFSET, &job.custom[..512])?;
    assert!(tail_matches(&tail_reply(&mut disk)?, &job.p6_tail)?);
    write_at(&mut disk, OFFSET + 4096, &[18])?;
    assert!(!tail_matches(&tail_reply(&mut disk)?, &job.p6_tail)?);
    write_at(&mut disk, OFFSET + 4096, &[17])?;
    write_at(&mut disk, OFFSET + image::LIMIT - 1, &[1])?;
    assert!(!tail_matches(&tail_reply(&mut disk)?, &job.p6_tail)?);
    write_at(&mut disk, OFFSET + image::LIMIT - 1, &[0])?;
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
    assert!(build_plan(disk, stock, job.custom, None).is_err());
    Ok(())
}

#[test]
fn cleanup_bounds_require_a_larger_aligned_filesystem_with_clean_padding() {
    let mut live = vec![0; LIMIT as usize];
    live[..96].copy_from_slice(&superblock(2, 4100));
    assert_eq!(installed_end(&live, 4096), Some(8192));
    assert_eq!(installed_end(&live, 8192), None);
    assert_eq!(installed_end(&live[..8192], 4096), None);
    live[8191] = 1;
    assert_eq!(installed_end(&live, 4096), None);
    live[..96].copy_from_slice(&superblock(2, LIMIT));
    assert_eq!(installed_end(&live, 4096), None);
    live[..96].copy_from_slice(&superblock(2, u64::MAX));
    assert_eq!(installed_end(&live, 4096), None);
    live[..96].fill(0);
    assert_eq!(installed_end(&live, 4096), None);
}

#[test]
fn extended_range_only_restores_original_bytes_and_keeps_the_tail_protected() -> Result<()> {
    let mut disk = fixture()?;
    disk.set_len(SIZE)?;
    write_at(&mut disk, OFFSET + 4096, &[21])?;
    write_at(&mut disk, OFFSET + 8192, &[22])?;
    let stock = file_digest(&mut disk, SIZE)?;
    let custom = vec![9; 4096];
    let cleanup = Cleanup {
        end: 8192,
        live_p6: digest(b"live"),
    };
    let job = build_plan(disk.try_clone()?, stock.clone(), custom, Some(cleanup))?;
    assert_eq!(job.original.len(), 8192);
    assert_eq!(job.original[4096], 21);
    assert!(Operation::Install.script(&job).is_err());
    assert!(Operation::Check.script(&job).is_err());
    for op in [Operation::CheckRestore(&job.outside), Operation::Restore] {
        let script = op.script(&job)?;
        assert!(script.contains("blocks=2\n"));
        assert!(script.contains(&digest(&job.original)));
        assert!(script.contains(&digest(&job.custom)));
        assert!(script.contains(&job.outside));
    }
    let mut live = tempfile::tempfile()?;
    live.set_len(LENGTH)?;
    write_at(&mut live, 0, &ext4())?;
    write_at(&mut disk, OFFSET, &[7; 8192])?;
    assert_eq!(live_outside(&mut disk, &mut live, 8192)?, job.outside);
    write_at(&mut disk, OFFSET + 8192, &[23])?;
    assert_ne!(live_outside(&mut disk, &mut live, 8192)?, job.outside);
    write_at(&mut disk, OFFSET + 8192, &[22])?;
    write_at(&mut disk, OFFSET, &job.original)?;
    assert_eq!(file_digest(&mut disk, SIZE)?, stock);
    Ok(())
}

// Model the larger installation from its own stock capture, then roll back
// to an older archive, including that archive's distinct original p8.
#[test]
#[ignore = "requires two verified private archives for the same bridge"]
fn offline_larger_update_restore() -> Result<()> {
    let archive = |name| -> Result<_> {
        let path = PathBuf::from(std::env::var_os(name).expect("Set both test folders"));
        let archive = crate::job::Recovery::verify(&path, &crate::activity::Reporter::default())?;
        Ok((archive.folder, archive.plan))
    };
    let (folder, old) = archive("SOLIO_TEST_RUN")?;
    let (new_folder, new) = archive("SOLIO_TEST_UPDATE")?;
    ensure!(new.identity == old.identity && new.custom.len() > old.custom.len());
    let mut disk = fs::read(new_folder.join("first.img"))?;
    let start = OFFSET as usize;
    let live = &mut disk[start..start + LIMIT as usize];
    live[..new.custom.len()].copy_from_slice(&new.custom);
    ensure!(digest(&live[old.custom.len()..]) != old.p6_tail);
    ensure!(crate::builder::check_installed(&new.custom, &digest(b"wrong bridge")).is_err());
    let restored = cleanup_plan(&folder, &old, live)?.expect("expected a verified update");
    ensure!(restored.original.len() == new.custom.len() && restored.custom == old.custom);
    ensure!(archive_plan(&folder, restored.cleanup.clone())? == restored);
    live[new.custom.len()] ^= 1;
    ensure!(cleanup_plan(&folder, &old, live)?.is_none());
    live[new.custom.len()] ^= 1;
    ensure!(restored.cleanup.as_ref().unwrap().live_p6 == digest(live));
    let mut source = sized(&folder.join("first.img"), SIZE)?;
    let data = START as usize..(START + LENGTH) as usize;
    if let Some(path) = std::env::var_os("SOLIO_TEST_P8") {
        let path = PathBuf::from(path);
        let mut saved = sized(&path, LENGTH)?;
        ensure!(image::identity(&mut saved, 0)? == old.identity);
        let hash = file_digest(&mut saved, LENGTH)?;
        ensure!(manifest(&path.with_file_name("SHA256SUMS"))?
            .lines()
            .eq([format!("{hash}  data.img")]));
        saved.rewind()?;
        saved.read_exact(&mut disk[data.clone()])?;
        let protected = live_outside(&mut source, &mut saved, restored.original.len() as u64)?;
        let outside = |bytes: &[u8]| {
            let mut sha = Sha256::new();
            sha.update(&bytes[..start]);
            sha.update(&bytes[start + restored.original.len()..]);
            hex::encode(sha.finalize())
        };
        ensure!(outside(&disk) == protected);
        // Even a single changed byte on factory p7 must block this restore.
        let p7 = 322_912 * 512;
        disk[p7] ^= 1;
        ensure!(outside(&disk) != protected);
        disk[p7] ^= 1;
    }
    source.seek(SeekFrom::Start(START))?;
    let mut snapshot = Cursor::new(disk[data.clone()].to_vec());
    changes(
        &mut source,
        &mut snapshot,
        LENGTH,
        EXTENT,
        |index, before, payload| {
            let offset = data.start + (index * EXTENT) as usize;
            let target = &mut disk[offset..offset + payload.len()];
            ensure!(digest(target) == before);
            target.copy_from_slice(payload);
            Ok(())
        },
    )?;
    let mut outside = Sha256::new();
    outside.update(&disk[..start]);
    outside.update(&disk[start + restored.original.len()..]);
    ensure!(hex::encode(outside.finalize()) == restored.outside);
    disk[start..start + restored.original.len()].copy_from_slice(&restored.original);
    ensure!(digest(&disk) == old.stock);
    Ok(())
}
