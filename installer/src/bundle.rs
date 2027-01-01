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
    "linux/bridge_transfer.py",
    "linux/bridge_backup.cjs",
    "linux/snapshot.cjs",
    "linux/prepare-import.cjs",
    "linux/bridge_data.py",
    "linux/verify_backup.py",
    "linux/check_lan_boot.py",
    "linux/p6-write.sh",
    "linux/p8-write.sh",
];
const FILES: &[Entry] = resources![
    "firmware/README.md",
    "linux/README.md",
    "docs/usb-flash.md",
    "docs/README.md",
    "docs/install.md",
    "docs/restore.md",
    "docs/hardware.md",
    "docs/software.md",
    "docs/assets/icon.png",
    "docs/hardware/uart-wiring.svg",
];
pub const MAP: &str = "docs/hardware/uart-wiring.svg";
const PROJECT: &[Entry] = &[
    ("NOTICE.txt", include_bytes!("../../licensing/NOTICE.txt")),
    ("GPL-3.0.txt", include_bytes!("../../LICENSE")),
];
const NOTICES: &[Entry] = &[
    (
        "Installer.txt",
        include_bytes!("../licenses/THIRD-PARTY-NOTICES.txt"),
    ),
    (
        "Installer-crates.tsv",
        include_bytes!("../licenses/crates.tsv"),
    ),
    (
        "Alpine.txt",
        include_bytes!("../../licensing/alpine/NOTICES.txt"),
    ),
    (
        "Alpine-packages.tsv",
        include_bytes!("../../licensing/base/alpine.tsv"),
    ),
    (
        "JavaScript.txt",
        include_bytes!("../../licensing/base/NOTICES.txt"),
    ),
    (
        "JavaScript-packages.tsv",
        include_bytes!("../../licensing/base/npm.tsv"),
    ),
    (
        "Frontends.txt",
        include_bytes!("../../licensing/base/FRONTEND-NOTICES.txt"),
    ),
    (
        "Matter.txt",
        include_bytes!("../../licensing/matter/NOTICES.txt"),
    ),
    (
        "Radio-and-voice.txt",
        include_bytes!("../../licensing/assets/NOTICES.txt"),
    ),
    ("Inter.txt", include_bytes!("../../linux/Inter-LICENSE.txt")),
    (
        "Apache-2.0.txt",
        include_bytes!("../../licensing/texts/Apache-2.0.txt"),
    ),
    (
        "MPL-2.0.txt",
        include_bytes!("../../licensing/texts/MPL-2.0.txt"),
    ),
    (
        "GPL-2.0.txt",
        include_bytes!("../../licensing/texts/GPL-2.txt"),
    ),
    (
        "LGPL-2.0.txt",
        include_bytes!("../../licensing/texts/LGPL-2.txt"),
    ),
    (
        "LGPL-2.1.txt",
        include_bytes!("../../licensing/texts/LGPL-2.1.txt"),
    ),
    (
        "LGPL-3.0.txt",
        include_bytes!("../../licensing/texts/LGPL-3.txt"),
    ),
];
pub fn base() -> Result<PathBuf> {
    let dir = if cfg!(windows) {
        PathBuf::from(env::var("LOCALAPPDATA")?)
    } else if cfg!(target_os = "macos") {
        PathBuf::from(env::var_os("HOME").ok_or_else(|| anyhow::anyhow!("Missing home folder"))?)
            .join("Library/Application Support")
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
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut f = options.write(true).create_new(true).open(path)?;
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
    Ok(root)
}
pub fn licenses() -> Result<PathBuf> {
    let parent = base()?;
    safe_dir(&parent)?;
    extract(&parent.join("Licenses"), &[PROJECT, NOTICES])
}
pub fn workspace() -> Result<PathBuf> {
    let root = extract(&base()?, &[FILES, TOOLS])?;
    safe_dir(&root.join("dev"))?;
    safe_dir(&root.join("dev/local-backups"))?;
    Ok(root)
}

pub fn save_tools(folder: &Path) -> Result<()> {
    let dir = folder.join("tools");
    fs::create_dir(&dir)?;
    let mut manifest = String::new();
    for &(path, data) in TOOLS.iter().chain(PROJECT) {
        let file = path.strip_prefix("linux/").unwrap_or(path);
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
        fs::create_dir_all(root.join("dev/local-backups"))?;
        let data = root.join("dev/local-backups/keep");
        fs::write(&data, b"private")?;
        assert_eq!(extract(d.path(), &[inputs])?, root);
        fs::write(root.join("linux/demo"), b"other")?;
        assert!(extract(d.path(), &[inputs]).is_err());
        assert_eq!(fs::read(data)?, b"private");
        Ok(())
    }
    #[test]
    fn notices_are_available_before_installing_or_creating_backups() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = extract(tmp.path(), &[PROJECT, NOTICES])?;
        assert!(!dir.join("dev").exists());
        assert_eq!(fs::read_dir(&dir)?.count(), PROJECT.len() + NOTICES.len());
        for &(name, data) in PROJECT.iter().chain(NOTICES) {
            assert!(!data.is_empty() && (name.ends_with(".txt") || name.ends_with(".tsv")));
            assert_eq!(fs::read(dir.join(name))?, data);
        }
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
