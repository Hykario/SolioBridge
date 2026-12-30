//! Hand local files and folders to the desktop as paths, never as command lines.
use crate::bundle;
use anyhow::{ensure, Result};
use std::path::{Path, PathBuf};

/// Windows joins can contain both '/' and '\'. Use the same native spelling
/// for the displayed path, the clipboard and the shell, without resolving links.
pub(super) fn native_path(path: PathBuf) -> PathBuf {
    std::path::absolute(&path).unwrap_or(path)
}

pub(super) fn open_folder(folder: &Path) -> Result<()> {
    ensure!(
        folder.is_absolute() && folder.is_dir(),
        "Folder unavailable"
    );
    launch(folder)
}

pub(super) fn open_resource(relative: &str) -> Result<()> {
    let path = native_path(bundle::workspace()?.join(relative));
    ensure!(path.is_file(), "Installer file unavailable");
    launch(&path)
}

#[cfg(windows)]
fn launch(path: &Path) -> Result<()> {
    use std::{os::windows::ffi::OsStrExt, ptr};
    use windows_sys::{
        core::w,
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    };

    let mut name: Vec<u16> = path.as_os_str().encode_wide().collect();
    ensure!(!name.contains(&0), "Invalid path");
    name.push(0);
    // SAFETY: Both strings are NUL-terminated and remain valid for the call.
    // The target is a single Unicode shell item, with no executable arguments.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            w!("open"),
            name.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    ensure!(result as isize > 32, "Windows could not open this location");
    Ok(())
}

#[cfg(not(windows))]
fn launch(path: &Path) -> Result<()> {
    std::process::Command::new(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    })
    .arg(path)
    .spawn()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_path_preserves_the_exact_folder_and_uses_native_separators() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("Solio Bridge ü");
        let base = root.join("dev/local-backups");
        std::fs::create_dir_all(&base)?;
        let dir = tempfile::Builder::new()
            .prefix("install-")
            .tempdir_in(&base)?;
        let run = native_path(dir.path().to_owned());
        // Path equality alone treats both separator spellings as equivalent.
        let expected = root
            .join("dev")
            .join("local-backups")
            .join(dir.path().file_name().unwrap());
        assert_eq!(run.as_os_str(), expected.as_os_str());
        assert!(same_file::is_same_file(&run, dir.path())?);
        let release = run.join("release");
        assert_eq!(
            native_path(release.clone()).as_os_str(),
            release.as_os_str()
        );
        Ok(())
    }

    #[test]
    fn missing_backup_or_regular_file_is_never_launched() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let target = temp.path().join("install-example");
        assert!(open_folder(&target).is_err());
        std::fs::write(&target, b"example")?;
        assert!(open_folder(&target).is_err());
        Ok(())
    }
}
