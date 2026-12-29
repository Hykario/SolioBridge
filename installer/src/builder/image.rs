//! Modify the pinned SquashFS tree directly, preserving Linux links, modes,
//! the console device and every file outside the explicit update set.
use crate::disk;
use anyhow::{ensure, Context, Result};
use backhand::{FilesystemReader, FilesystemWriter, InnerNode, NodeHeader};
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read},
    path::Path,
};

const ARCHIVE: &[u8] = include_bytes!("../../assets/public.tar.gz");
const SUM: &str = include_str!("../../assets/SHA256SUMS");
const RADIO: &str = include_str!("../../../linux/radio-pack.json");
const WEB: &str = "etc/bridge-web";
const BUILD: &str = "etc/bridge-hardware";
const MAX_FILE: usize = 16 * 1024 * 1024;

// Relative POSIX paths are image names only. Never unpack the tar or the
// stock filesystem to a host directory.
pub(super) type Files = BTreeMap<String, (u16, Vec<u8>)>;

fn embedded() -> Result<Files> {
    ensure!(SUM.trim_end() == format!("{}  public.tar.gz", disk::digest(ARCHIVE)));
    let mut files = Files::new();
    let mut archive = tar::Archive::new(GzDecoder::new(ARCHIVE));
    for entry in archive.entries()? {
        let mut entry = entry?;
        let path = String::from_utf8(entry.path_bytes().into_owned())?;
        let mode = match path.as_str() {
            "usr/sbin/hostapd" | "usr/bin/hostapd_cli" | "usr/sbin/dnsmasq" => 0o755,
            name => {
                let prompt = name
                    .strip_prefix("usr/lib/bridge/voice/")
                    .and_then(|n| n.strip_suffix(".wav"));
                ensure!(matches!(
                    prompt,
                    Some(
                        "new"
                            | "pending"
                            | "claimed"
                            | "holding"
                            | "release"
                            | "cancelled"
                            | "resetting"
                            | "failed"
                    )
                ));
                0o644
            }
        };
        ensure!(entry.header().entry_type().is_file() && entry.header().mode()? == mode as u32);
        ensure!((1..=2_097_152).contains(&entry.size()));
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 == entry.size() && files.insert(path, (mode, bytes)).is_none());
    }
    ensure!(files.len() == 11);
    macro_rules! install {
        ($mode:literal, $($dest:literal => $src:literal),+ $(,)?) => {$(
            let bytes = include_bytes!(concat!("../../../linux/", $src));
            ensure!(files.insert($dest.to_owned(), ($mode, bytes.to_vec())).is_none());
        )+};
    }
    install!(0o755,
        "linuxrc" => "board-init",
        "usr/sbin/bridge-hardware" => "bridge-hardware.sh",
        "usr/sbin/bridge-storage" => "bridge-storage.sh",
        "usr/lib/bridge/dhcp" => "hardware-dhcp.sh",
        "opt/bridge-panel.sh" => "bridge-panel.sh",
        "opt/bridge-speaker.sh" => "bridge-speaker.sh",
    );
    install!(0o644,
        "opt/panel.cjs" => "panel.cjs",
        "opt/bridge-zigbee.cjs" => "bridge-zigbee.cjs",
        "opt/bridge-bluetooth.cjs" => "bridge-bluetooth.cjs",
        "opt/radio.cjs" => "radio.cjs",
        "opt/ipv4.cjs" => "ipv4.cjs",
        "opt/owner.cjs" => "owner.cjs",
        "opt/enrollment.cjs" => "enrollment.cjs",
        "opt/language.js" => "language.js",
        "opt/network.cjs" => "network.cjs",
        "opt/network-ui.js" => "network-ui.js",
        "opt/sensors.cjs" => "sensors.cjs",
        "opt/bthome.cjs" => "bthome.cjs",
        "opt/sensors.js" => "sensors.js",
        "opt/updates.cjs" => "updates.cjs",
        "opt/updates.js" => "updates.js",
        "opt/diagnostics.cjs" => "diagnostics.cjs",
        "opt/build-id.cjs" => "build-id.cjs",
        "opt/snapshot.cjs" => "snapshot.cjs",
        "opt/lan-status.cjs" => "lan-status.cjs",
        "opt/gateway-settings.cjs" => "gateway-settings.cjs",
        "opt/manager.cjs" => "manager.cjs",
        "opt/index.html" => "index.html",
        "opt/soliobridge.png" => "../docs/assets/icon.png",
        "opt/ethernet.cjs" => "ethernet.cjs",
        "opt/login.html" => "login.html",
    );
    #[cfg(solio_matter)]
    {
        let bundle = include_bytes!(env!("SOLIO_MATTER_BUNDLE"));
        ensure!((1..=MAX_FILE).contains(&bundle.len()));
        files.insert("opt/matter.mjs".into(), (0o644, bundle.to_vec()));
    }
    Ok(files)
}

fn read_file(fs: &FilesystemReader<'_>, name: &str) -> Result<(NodeHeader, Vec<u8>)> {
    let path = format!("/{name}");
    let mut matching = fs.files().filter(|n| n.fullpath == Path::new(&path));
    let node = matching.next().context("Missing firmware file")?;
    ensure!(matching.next().is_none(), "Ambiguous firmware file");
    let InnerNode::File(file) = &node.inner else {
        anyhow::bail!("Expected a regular firmware file")
    };
    ensure!(file.file_len() <= MAX_FILE);
    let mut bytes = Vec::with_capacity(file.file_len());
    fs.file(file)
        .reader_checked()?
        .take(file.file_len() as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() == file.file_len());
    Ok((node.header, bytes))
}

/// Only a single literal stock export may become a folder label. Never source the profile.
fn version(profile: &[u8]) -> Option<String> {
    let mut exports = std::str::from_utf8(profile)
        .ok()?
        .lines()
        .map(str::trim)
        .filter_map(|s| s.strip_prefix("export CUBE_VERSION="));
    let value = exports.next()?;
    if exports.next().is_some() {
        return None;
    }
    let value = value
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .or_else(|| value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
        .unwrap_or(value);
    let value = value.strip_prefix(['v', 'V']).unwrap_or(value);
    regex::Regex::new(r"^[0-9]{1,8}(\.[0-9]{1,8}){1,3}$")
        .unwrap()
        .is_match(value)
        .then(|| format!("V{value}"))
}

pub(super) fn stock_version(fs: &FilesystemReader<'_>) -> String {
    read_file(fs, "etc/profile")
        .ok()
        .and_then(|(_, data)| version(&data))
        .unwrap_or_else(|| "unknown".into())
}

type Pins = BTreeMap<String, String>;

fn read_radio(fs: &FilesystemReader<'_>, manifest: &Pins) -> Result<Files> {
    let mut files = Files::new();
    for (name, hash) in manifest {
        let (_, bytes) = read_file(fs, name)?;
        ensure!(disk::digest(&bytes) == *hash, "Unexpected radio file");
        files.insert(name.clone(), (0o644, bytes));
    }
    Ok(files)
}

pub(super) fn radio(fs: &FilesystemReader<'_>) -> Result<Files> {
    let mut pins: serde_json::Value = serde_json::from_str(RADIO)?;
    let common: Pins = serde_json::from_value(pins["common"].take())?;
    let variants: Vec<Pins> = serde_json::from_value(pins["variants"].take())?;
    select_radio(fs, &common, variants)
}

fn select_radio(fs: &FilesystemReader<'_>, common: &Pins, variants: Vec<Pins>) -> Result<Files> {
    // Check a complete set. Never mix individual hashes across driver packages
    // or silently leave out a new patch required by a later stock release.
    let directory = Path::new("/lib/firmware/aic8800D80");
    let count = fs
        .files()
        .filter(|n| n.fullpath.parent() == Some(directory))
        .count();
    for mut set in variants {
        set.extend(common.clone());
        if set
            .keys()
            .filter(|p| p.starts_with("lib/firmware/aic8800D80/"))
            .count()
            == count
        {
            if let Ok(files) = read_radio(fs, &set) {
                return Ok(files);
            }
        }
    }
    anyhow::bail!("Unrecognized stock radio files")
}

fn verify_base(fs: &FilesystemReader<'_>) -> Result<()> {
    ensure!(read_file(fs, "etc/bridge-stock-root")?.1.is_empty());
    ensure!(read_file(fs, "etc/alpine-release")?.1.starts_with(b"3.23."));
    ensure!(fs.files().any(|node| node.fullpath == Path::new("/dev/console")
        && node.header.permissions == 0o600
        && matches!(node.inner, InnerNode::CharacterDevice(dev) if dev.device_number == 0x501)));
    Ok(())
}

pub(crate) fn check_installed(image: &[u8], identity: &str) -> Result<()> {
    let fs = FilesystemReader::from_reader(Cursor::new(image))?;
    verify_base(&fs)?;
    ensure!(read_file(&fs, "etc/bridge-web/p8.sha256")?.1 == format!("{identity}\n").as_bytes());
    ensure!(regex::bytes::Regex::new(r"^bridge-mt-[0-9a-f]{12}\n$")?
        .is_match(&read_file(&fs, BUILD)?.1));
    Ok(())
}

pub(super) fn check(public: &[u8]) -> Result<()> {
    let fs = FilesystemReader::from_reader(Cursor::new(public))?;
    verify_base(&fs)?;
    ensure!(!fs
        .files()
        .any(|n| n.fullpath.starts_with("/etc/bridge-web")));
    embedded()?;
    Ok(())
}

pub(super) fn personalize(
    public: &[u8],
    radio: Files,
    access: &Path,
    identity: &str,
) -> Result<Vec<u8>> {
    let mut files = embedded()?;
    files.extend(radio);
    for name in ["cert.pem", "key.pem", "eth0", "wlan0"] {
        let mode = if name == "key.pem" { 0o600 } else { 0o644 };
        let data = disk::manifest(&access.join(name))?;
        files.insert(format!("{WEB}/{name}"), (mode, data.into_bytes()));
    }
    files.insert(
        format!("{WEB}/p8.sha256"),
        (0o644, format!("{identity}\n").into_bytes()),
    );
    // Bind the running build ID to the public base, installed files, device
    // certificate and volume. The private key never contributes to a public ID.
    let mut id = Sha256::new();
    id.update(disk::PUBLIC);
    for (path, (mode, bytes)) in &files {
        if path != "etc/bridge-web/key.pem" {
            id.update(path.as_bytes());
            id.update(mode.to_le_bytes());
            id.update(Sha256::digest(bytes));
        }
    }
    let build = format!("bridge-mt-{}\n", &hex::encode(id.finalize())[..12]);
    files.insert(BUILD.into(), (0o644, build.into_bytes()));
    let base = FilesystemReader::from_reader(Cursor::new(public))?;
    let mut writer = FilesystemWriter::from_fs_reader(&base)?;
    writer.set_kib_padding(4);
    for (path, (mode, bytes)) in &files {
        let source = Cursor::new(bytes.as_slice());
        if writer.mut_file(path).is_some() {
            writer.replace_file(path, source)?;
        } else {
            if let Some(parent) = Path::new(path).parent() {
                writer.push_dir_all(parent, NodeHeader::new(0o755, 0, 0, 0))?;
            }
            writer.push_file(source, path, NodeHeader::new(*mode, 0, 0, 0))?;
        }
    }
    let mut output = Cursor::new(Vec::new());
    writer.write(&mut output)?;
    drop(writer);
    drop(base);
    let bytes = output.into_inner();
    let fs = FilesystemReader::from_reader(Cursor::new(bytes.as_slice()))?;
    verify_base(&fs)?;
    for (path, (mode, expected)) in files {
        let (header, data) = read_file(&fs, &path)?;
        ensure!(
            header == NodeHeader::new(mode, 0, 0, 0) && data == expected,
            "Private image verification failed for {path}"
        );
    }
    drop(fs);
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_a_single_literal_stock_export_is_a_backup_label() {
        for v in ["1.1.0", "1.2.0", "9.87.654"] {
            let profile = format!("export OTHER=1.2.3\nexport CUBE_VERSION={v}\n");
            assert_eq!(version(profile.as_bytes()), Some(format!("V{v}")));
        }
        assert_eq!(
            version(b"export CUBE_VERSION='v1.2.0'\r\n").as_deref(),
            Some("V1.2.0")
        );
        for bad in [
            "",
            "export CUBE_VERSION=../../other",
            "export CUBE_VERSION=$(id)",
            "export CUBE_VERSION=1.2.0\nexport CUBE_VERSION=1.1.0",
        ] {
            assert!(version(bad.as_bytes()).is_none());
        }
    }

    #[test]
    fn radio_variants_require_a_complete_matching_set() -> Result<()> {
        let header = NodeHeader::new(0o644, 0, 0, 0);
        let mut writer = FilesystemWriter::default();
        let dir = "lib/firmware/aic8800D80";
        writer.push_dir_all(dir, header)?;
        let name = |file: &str| format!("{dir}/{file}");
        writer.push_file(&b"common"[..], name("common"), header)?;
        writer.push_file(&b"new"[..], name("patch"), header)?;
        writer.push_file(&b"extra"[..], name("ext1"), header)?;
        let mut out = Cursor::new(Vec::new());
        writer.write(&mut out)?;
        let fs = FilesystemReader::from_reader(Cursor::new(out.into_inner()))?;
        let common = Pins::from([(name("common"), disk::digest(b"common"))]);
        let old = Pins::from([(name("patch"), disk::digest(b"old"))]);
        let new = Pins::from([
            (name("patch"), disk::digest(b"new")),
            (name("ext1"), disk::digest(b"extra")),
        ]);
        let mut mixed = new.clone();
        mixed.insert(name("patch"), disk::digest(b"old"));
        assert!(select_radio(&fs, &common, vec![old.clone(), mixed]).is_err());
        let mut incomplete = new.clone();
        incomplete.remove(&name("ext1"));
        assert!(select_radio(&fs, &common, vec![incomplete]).is_err());
        assert_eq!(select_radio(&fs, &common, vec![old, new])?.len(), 3);
        Ok(())
    }

    #[test]
    fn radio_is_limited_to_regular_files_with_the_pinned_digest() -> Result<()> {
        let mut writer = FilesystemWriter::default();
        let header = NodeHeader::new(0o644, 0, 0, 0);
        writer.push_file(&b"driver"[..], "driver", header)?;
        writer.push_file(&b"ignored"[..], "other", header)?;
        writer.push_symlink("driver", "link", header)?;
        let mut out = Cursor::new(Vec::new());
        writer.write(&mut out)?;
        let root = out.into_inner();
        let fs = FilesystemReader::from_reader(Cursor::new(&root))?;
        let extract = |name: &str, data: &[u8]| {
            read_radio(
                &fs,
                &BTreeMap::from([(name.to_owned(), disk::digest(data))]),
            )
        };
        let files = extract("driver", b"driver")?;
        assert_eq!(files.len(), 1);
        assert_eq!(files["driver"], (0o644, b"driver".to_vec()));
        assert!(extract("driver", b"changed").is_err());
        assert!(extract("other", b"driver").is_err());
        assert!(extract("link", b"driver").is_err());
        assert!(extract("absent", b"driver").is_err());
        assert!(radio(&fs).is_err());
        Ok(())
    }

    #[test]
    fn native_image_preserves_the_base_and_adds_only_the_expected_files() -> Result<()> {
        let public = include_bytes!("../../../firmware/root.squashfs").as_slice();
        assert_eq!(disk::digest(public), disk::PUBLIC);
        check(public)?;
        let tmp = tempfile::tempdir()?;
        let access = tmp.path();
        for item in ["cert.pem", "key.pem", "eth0", "wlan0"] {
            fs::write(access.join(item), format!("test-{item}\n"))?;
        }
        let driver = "lib/modules/6.1.111-rt42/test.ko";
        let radio = Files::from([(driver.into(), (0o644, b"test-driver".to_vec()))]);
        let private = personalize(public, radio, access, &disk::digest(b"test volume"))?;
        assert!(private.len().is_multiple_of(4096) && private.len() <= 262337 * 512);
        assert_eq!(private[12..16], 131072u32.to_le_bytes());
        assert_eq!(private[20..24], [4, 0, 17, 0]);
        let base = FilesystemReader::from_reader(Cursor::new(public))?;
        let fs = FilesystemReader::from_reader(Cursor::new(private.as_slice()))?;
        let updated = embedded()?;
        let nodes: BTreeMap<_, _> = fs.files().map(|n| (&n.fullpath, n)).collect();
        for old in base.files() {
            let new = nodes[&old.fullpath];
            assert_eq!(old.header, new.header);
            match (&old.inner, &new.inner) {
                (InnerNode::File(a), InnerNode::File(b)) => {
                    let path = old
                        .fullpath
                        .strip_prefix("/")?
                        .to_str()
                        .unwrap()
                        .replace('\\', "/");
                    if path != BUILD && !updated.contains_key(&path) {
                        assert_eq!(a.file_len(), b.file_len(), "{path}");
                        let mut before = Vec::new();
                        let mut after = Vec::new();
                        base.file(a).reader_checked()?.read_to_end(&mut before)?;
                        fs.file(b).reader_checked()?.read_to_end(&mut after)?;
                        ensure!(before == after, "Changed base file {path}");
                    }
                }
                (before, after) => assert_eq!(before, after),
            }
        }
        assert_eq!(read_file(&fs, driver)?.1, b"test-driver");
        let (header, icon) = read_file(&fs, "opt/soliobridge.png")?;
        assert_eq!(header, NodeHeader::new(0o644, 0, 0, 0));
        assert_eq!(
            icon.as_slice(),
            include_bytes!("../../../docs/assets/icon.png")
        );
        assert_eq!(
            read_file(&fs, "etc/bridge-web/key.pem")?.0.permissions,
            0o600
        );
        assert!(read_file(&fs, "etc/bridge-web/password.txt").is_err());
        assert!(read_file(&fs, BUILD)?.1.starts_with(b"bridge-mt-"));
        Ok(())
    }
}
