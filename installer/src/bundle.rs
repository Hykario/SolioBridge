//! Public inputs only. Never walk the working tree or replace an earlier run.
use anyhow::{ensure, Result};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
};

type Entry = (&'static str, &'static [u8]);
macro_rules! resources {
    ($($path:literal),+ $(,)?) => { &[$(($path,include_bytes!(concat!("../../",$path)))),+] };
}
const TOOLS: &[Entry] = resources![
    "linux/bridge_trial.py",
    "linux/bridge_flash.py",
    "linux/bridge_clone.py",
    "linux/bridge_backup.py",
    "linux/bridge_backup.cjs",
    "linux/bridge_data.py",
    "linux/verify_backup.py",
    "linux/check_lan_boot.py",
    "linux/p6-write.sh",
    "linux/p8-write.sh",
];
const FILES: &[Entry] = resources![
    "firmware/prepare.sh",
    "firmware/root.squashfs",
    "firmware/SHA256SUMS",
    "firmware/README.md",
    "linux/README.md",
    "docs/usb-flash.md",
    "docs/README.md",
    "docs/software.md",
    "docs/assets/icon.png",
    "docs/hardware/uart-wiring.png",
    "docs/hardware/usb-pads.png",
    "docs/hardware/unshielded-pins.png",
    "linux/board-root.sh",
    "linux/board-init",
    "linux/bridge-hardware.sh",
    "linux/bridge-storage.sh",
    "linux/hardware-dhcp.sh",
    "linux/bridge-panel.sh",
    "linux/bridge-speaker.sh",
    "linux/bridge-zigbee.cjs",
    "linux/panel.cjs",
    "linux/panel-voice.py",
    "linux/radio-pack.py",
    "linux/radio-pack.json",
    "linux/bridge-bluetooth.cjs",
    "linux/radio.cjs",
    "linux/ipv4.cjs",
    "linux/owner.cjs",
    "linux/enrollment.cjs",
    "linux/ethernet_access.py",
    "linux/lan-status.cjs",
    "linux/manager.cjs",
    "linux/index.html",
    "linux/ethernet.cjs",
    "linux/login.html",
];
pub const MAP: &str = "docs/hardware/uart-wiring.png";
pub fn base() -> Result<PathBuf> {
    let dir = if cfg!(windows) {
        PathBuf::from(env::var("LOCALAPPDATA")?)
    } else {
        env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or(PathBuf::from(env::var("HOME")?).join(".local/share"))
    };
    ensure!(dir.is_absolute());
    Ok(dir.join("SolioBridge"))
}
fn safe_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    ensure!(path.symlink_metadata()?.is_dir());
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(path.symlink_metadata()?.file_attributes() & 0x400 == 0);
    }
    Ok(())
}
pub fn create(path: &Path, data: &[u8]) -> Result<()> {
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    f.write_all(data)?;
    f.sync_all()?;
    Ok(())
}
fn extract(base: &Path, entries: &[&[Entry]]) -> Result<PathBuf> {
    let mut h = Sha256::new();
    for &(path, data) in entries.iter().flat_map(|group| group.iter()) {
        h.update(path.as_bytes());
        h.update(Sha256::digest(data));
    }
    let root = base.join(&hex::encode(h.finalize())[..16]);
    safe_dir(base)?;
    if !root.try_exists()? {
        let scratch = tempfile::tempdir_in(base)?;
        let tmp = scratch.path().join("package");
        for &(name, data) in entries.iter().flat_map(|group| group.iter()) {
            let file = tmp.join(name);
            fs::create_dir_all(file.parent().unwrap())?;
            create(&file, data)?;
        }
        if let Err(e) = fs::rename(tmp, &root) {
            if !root.try_exists()? {
                return Err(e.into());
            }
        }
    }
    safe_dir(&root)?;
    for &(name, data) in entries.iter().flat_map(|group| group.iter()) {
        let path = root.join(name);
        ensure!(
            path.symlink_metadata()?.is_file()
                && path.canonicalize()?.starts_with(root.canonicalize()?)
                && path.metadata()?.len() == data.len() as u64
                && fs::read(&path)? == data,
            "Installer files changed."
        );
    }
    safe_dir(&root.join("dev"))?;
    safe_dir(&root.join("dev/local-backups"))?;
    Ok(root)
}
pub fn workspace() -> Result<PathBuf> {
    extract(&base()?, &[FILES, TOOLS])
}

pub fn save_tools(folder: &Path) -> Result<()> {
    let dir = folder.join("tools");
    fs::create_dir(&dir)?;
    let mut manifest = String::new();
    for &(path, data) in TOOLS {
        let file = path.strip_prefix("linux/").unwrap();
        create(&dir.join(file), data)?;
        ensure!(fs::read(dir.join(file))? == data);
        manifest.push_str(&format!("{}  {file}\n", hex::encode(Sha256::digest(data))));
    }
    create(&dir.join("SHA256SUMS"), manifest.as_bytes())?;
    create(
        &folder.join("RECOVERY.txt"),
        include_bytes!("../recovery.txt"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_listed_public_files_are_extracted_and_tampering_stops_reuse() -> Result<()> {
        let d = tempfile::tempdir()?;
        let inputs: &[Entry] = &[("linux/demo", b"known")];
        let root = extract(d.path(), &[inputs])?;
        let data = root.join("dev/local-backups/keep");
        fs::write(&data, b"private")?;
        assert_eq!(extract(d.path(), &[inputs])?, root);
        fs::write(root.join("linux/demo"), b"other")?;
        assert!(extract(d.path(), &[inputs]).is_err());
        assert_eq!(fs::read(data)?, b"private");
        Ok(())
    }
    #[test]
    fn never_package_private_archives_or_windows_python() {
        for &(name, _) in FILES.iter().chain(TOOLS) {
            assert!(["docs/", "linux/", "firmware/"]
                .iter()
                .any(|prefix| name.starts_with(prefix)));
            assert!(
                !name.contains("..")
                    && !name.contains("backup/")
                    && !name.ends_with(".exe")
                    && !name.ends_with(".pem")
            );
        }
    }
}
