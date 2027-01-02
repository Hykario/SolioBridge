//! Offline checks for the measured Bridge-MT disk layout.
//! Images are regular files. This module never opens a physical disk.

use anyhow::{ensure, Result};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

pub const SIZE: u64 = 983_040 * 512;
pub const LENGTH: u64 = 609_274 * 512;
pub(super) const START: u64 = 372_884 * 512;
pub(crate) const OFFSET: u64 = 60_559 * 512;
pub(crate) const LIMIT: u64 = 262_337 * 512;
pub(crate) const PUBLIC: &str = "03f84e339ffb923a6bcc0eeda0d2762bc0c19eabb63c00e30b607b5226a4a73e";
// Existing signed packages and private recovery archives carry the original
// public helper. Never trust a new plain TCP payload just because it is signed.
pub(crate) const ORIGINAL_PUBLIC: &str =
    "0901776ff29c6bb3a973154ba884b908d735cf4fa9e3cfc70ebdbb52799449fe";

pub(crate) fn reviewed_root(hash: &str) -> bool {
    matches!(hash, PUBLIC | ORIGINAL_PUBLIC)
}

pub(crate) fn public_digest(data: &[u8]) -> Result<String> {
    let hash = digest(data);
    ensure!(reviewed_root(&hash), "Unexpected public transfer image.");
    Ok(hash)
}

pub(crate) fn digest(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

pub(crate) fn regular(path: &Path) -> Result<File> {
    ensure!(
        fs::symlink_metadata(path)?.file_type().is_file(),
        "Expected a regular file in the backup."
    );
    let mut options = OpenOptions::new();
    options.read(true);
    // Keep already-verified image handles stable throughout the Windows operation.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ
    }
    let file = options.open(path)?;
    ensure!(file.metadata()?.is_file(), "Invalid backup file.");
    Ok(file)
}

pub(super) fn sized(path: &Path, size: u64) -> Result<File> {
    let file = regular(path)?;
    ensure!(file.metadata()?.len() == size, "Incomplete disk capture.");
    Ok(file)
}

pub(super) fn write_new(path: &Path, data: &[u8]) -> Result<()> {
    let mut file = File::create_new(path)?;
    file.write_all(data)?;
    file.sync_all()?;
    Ok(())
}

pub(crate) fn manifest(path: &Path) -> Result<String> {
    let mut text = String::new();
    regular(path)?.take(65_537).read_to_string(&mut text)?;
    ensure!(text.len() <= 65_536 && text.is_ascii(), "Invalid manifest.");
    Ok(text.replace("\r\n", "\n"))
}

pub(super) fn stock_manifest(hash: &str) -> String {
    format!("{hash}  first.img\n{hash}  second.img\n")
}

/// Compare two *different* files, including on NTFS where two names may be hard links.
pub(super) fn compare(folder: &Path, size: u64) -> Result<(File, String)> {
    let first = folder.join("first.img");
    let second = folder.join("second.img");
    let mut left = sized(&first, size)?;
    let mut right = sized(&second, size)?;
    ensure!(
        !same_file::is_same_file(first, second)?,
        "The two backups must be independent files."
    );
    let mut hash = Sha256::new();
    let mut a = vec![0; 1024 * 1024];
    let mut b = vec![0; a.len()];
    let mut nonblank = false;
    let mut remaining = size;
    while remaining > 0 {
        let n = remaining.min(a.len() as u64) as usize;
        left.read_exact(&mut a[..n])?;
        right.read_exact(&mut b[..n])?;
        ensure!(a[..n] == b[..n], "The stock disk reads differ.");
        nonblank = nonblank || a[..n].iter().any(|&v| v != 0 && v != 255);
        hash.update(&a[..n]);
        remaining -= n as u64;
    }
    ensure!(nonblank, "Both stock images are blank.");
    ensure!(
        left.read(&mut a[..1])? == 0 && right.read(&mut b[..1])? == 0,
        "A stock image grew during verification."
    );
    Ok((left, hex::encode(hash.finalize())))
}

type Partition = (u64, u64, u8);
fn table(disk: &mut (impl Read + Seek), sector: u64) -> Result<[Partition; 4]> {
    let mut buf = [0; 512];
    disk.seek(SeekFrom::Start(sector * 512))?;
    disk.read_exact(&mut buf)?;
    ensure!(buf[510..] == [0x55, 0xaa], "Invalid partition signature.");
    let mut parts = [(0, 0, 0); 4];
    let (entries, _) = buf[446..510].as_chunks::<16>();
    for (out, entry) in parts.iter_mut().zip(entries) {
        ensure!(matches!(entry[0], 0 | 0x80), "Invalid DOS boot flag.");
        *out = (
            u32::from_le_bytes(entry[8..12].try_into().unwrap()) as u64,
            u32::from_le_bytes(entry[12..16].try_into().unwrap()) as u64,
            entry[4],
        );
    }
    Ok(parts)
}

pub(super) fn layout(disk: &mut (impl Read + Seek)) -> Result<()> {
    let primary = [
        (8649, 8649, 6),
        (17298, 961, 0x83),
        (18259, 21142, 0x83),
        (39401, 942741, 5),
    ];
    let logical = [
        (39417, 21126),
        (60559, 262337),
        (322912, 49956),
        (372884, 609274),
    ];
    ensure!(table(disk, 0)? == primary, "Unexpected primary partitions.");
    // The measured p8 ends 16 sectors beyond p4. Never recompute that entry.
    let base = primary[3].0;
    let mut ebr = base;
    let empty = (0, 0, 0);
    for (i, &(start, count)) in logical.iter().enumerate() {
        let [data, link, third, fourth] = table(disk, ebr)?;
        ensure!(
            ebr + 16 == start && data == (16, count, 0x83) && third == empty && fourth == empty,
            "Unexpected logical partition."
        );
        if let Some(&(_, next_size)) = logical.get(i + 1) {
            let (relative, len, kind) = link;
            ebr = base + relative;
            ensure!(
                kind == 5 && ebr == start + count && len >= next_size && ebr + len <= SIZE / 512,
                "Invalid extended partition link."
            );
        } else {
            ensure!(link == empty, "Unexpected partition after p8.");
        }
    }
    Ok(())
}

/// Check both uImage wrappers for corruption. Authentication is still performed by U-Boot.
pub(super) fn kernel(disk: &mut (impl Read + Seek)) -> Result<()> {
    disk.seek(SeekFrom::Start(39417 * 512))?;
    // bootcmd loads 0x5000 sectors. Check the outer length before allocating,
    // then require the nested image and the complete 288-byte signed trailer.
    let mut image = vec![0; 64];
    disk.read_exact(&mut image)?;
    let outer = u32::from_be_bytes(image[12..16].try_into().unwrap()) as usize;
    ensure!(
        (64 + 6 + 288..=0x5000 * 512 - 64).contains(&outer),
        "Invalid p5 length."
    );
    image.resize(64 + outer, 0);
    disk.read_exact(&mut image[64..])?;
    let inner = outer - 64 - 288;
    ensure!(
        &image[128 + inner..136 + inner] == b"SSTARSBT",
        "Missing signed kernel trailer."
    );
    for (pos, size, addr, cpu, codec) in [(0, outer, 0, 2, 0), (64, inner, 0x2020_0000, 22, 3)] {
        let mut header = [0; 64];
        header.copy_from_slice(&image[pos..pos + 64]);
        let word = |at: usize| u32::from_be_bytes(header[at..at + 4].try_into().unwrap());
        let checksum = word(4);
        ensure!(
            word(0) == 0x2705_1956
                && word(12) == size as u32
                && word(16) == addr
                && word(20) == addr
                && header[28..32] == [5, cpu, 2, codec]
                && crc32fast::hash(&image[pos + 64..pos + 64 + size]) == word(24),
            "Unexpected p5 kernel image or invalid data CRC."
        );
        header[4..8].fill(0);
        ensure!(
            crc32fast::hash(&header) == checksum,
            "Invalid kernel header CRC."
        );
    }
    ensure!(&image[128..134] == b"\xfd7zXZ\0", "Expected an XZ kernel.");
    Ok(())
}

pub(super) fn identity(disk: &mut (impl Read + Seek), offset: u64) -> Result<String> {
    disk.seek(SeekFrom::Start(offset + 1024))?;
    let mut sb = [0; 1024];
    disk.read_exact(&mut sb)?;
    let uuid = &sb[104..120];
    ensure!(
        sb[56..58] == [0x53, 0xef]
            && sb[4..8] == 304636u32.to_le_bytes()
            && sb[24..28] == [0; 4]
            && sb[96] & 0x40 != 0
            && uuid.iter().any(|&v| v != 0),
        "Unexpected p8 filesystem geometry or identity."
    );
    Ok(digest(uuid))
}

pub(super) fn squashfs(data: &[u8]) -> Result<(u32, u64)> {
    ensure!(
        data.len() >= 96
            && &data[..4] == b"hsqs"
            && data[12..16] == 131072u32.to_le_bytes()
            && data[20..24] == [4, 0, 17, 0]
            && data[28..32] == [4, 0, 0, 0],
        "Expected XZ SquashFS 4.0 with 128 KiB blocks."
    );
    Ok((
        u32::from_le_bytes(data[4..8].try_into().unwrap()),
        u64::from_le_bytes(data[40..48].try_into().unwrap()),
    ))
}

/// Bound the filesystem reader to p6, independently of the stock release.
pub(super) fn stock_size(data: &[u8]) -> Result<usize> {
    let (inodes, used) = squashfs(data)?;
    ensure!(
        (97..=LIMIT).contains(&used) && inodes != 0 && u64::from(inodes) <= used,
        "Invalid stock p6 filesystem size or inode count."
    );
    Ok(used as usize)
}

pub(super) fn replacement(path: &Path) -> Result<Vec<u8>> {
    let root = regular(path)?;
    let len = root.metadata()?.len();
    ensure!(
        (96..=LIMIT).contains(&len) && len % 4096 == 0,
        "Invalid firmware size or alignment."
    );
    let mut data = Vec::with_capacity(len as usize);
    root.take(len + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 == len,
        "Firmware changed during the read."
    );
    let sums = manifest(&path.with_file_name("SHA256SUMS"))?;
    let mut entries = sums
        .lines()
        .filter(|s| s.split_whitespace().last() == Some("root.squashfs"));
    let expected = format!("{}  root.squashfs", digest(&data));
    ensure!(
        entries.next() == Some(expected.as_str()) && entries.next().is_none(),
        "Missing, ambiguous or incorrect root checksum."
    );
    let (inodes, used) = squashfs(&data)?;
    ensure!(
        inodes != 0 && (96..=len).contains(&used) && data[used as usize..].iter().all(|&b| b == 0),
        "Invalid SquashFS size, padding or inode count."
    );
    Ok(data)
}

pub fn load_public(path: &Path) -> Result<Vec<u8>> {
    let data = replacement(path)?;
    public_digest(&data)?;
    Ok(data)
}
