//! Build in a private workspace. Finished runs belong in
//! the user's Documents folder, independently of installer bundle versions.
use anyhow::{ensure, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};
use time::OffsetDateTime;

/// Stock captures and generated keys must stay private even with a permissive umask.
pub fn private_dir(parent: &Path, prefix: &str) -> Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    Ok(builder.prefix(prefix).tempdir_in(parent)?)
}

#[cfg(windows)]
fn documents() -> Result<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr};
    use windows_sys::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_Documents, SHGetKnownFolderPath},
    };

    let mut raw = ptr::null_mut();
    // Query the current user's *configured* folder, including localized,
    // moved and OneDrive-backed Documents. Never cache or guess its path.
    // SAFETY: The shell returns an allocated, terminated UTF-16 string on
    // success. Copy it before releasing the allocation, including on error.
    let path = unsafe {
        let hr = SHGetKnownFolderPath(&FOLDERID_Documents, 0, ptr::null_mut(), &mut raw);
        let path = if hr == 0 && !raw.is_null() {
            let mut n = 0;
            while *raw.add(n) != 0 {
                n += 1;
            }
            Some(OsString::from_wide(std::slice::from_raw_parts(raw, n)))
        } else {
            None
        };
        CoTaskMemFree(raw.cast());
        path
    };
    Ok(PathBuf::from(
        path.ok_or_else(|| anyhow::anyhow!("Documents unavailable"))?,
    ))
}

#[cfg(not(windows))]
fn documents() -> Result<PathBuf> {
    Ok(PathBuf::from(
        std::env::var_os("HOME").ok_or_else(|| anyhow::anyhow!("Missing home folder"))?,
    )
    .join("Documents"))
}

fn root_in(documents: &Path) -> Result<PathBuf> {
    ensure!(documents.is_absolute());
    let root = documents.join("SolioBridge");
    fs::create_dir_all(&root)?;
    // Cloud files can be reparse points. Reject directory links without
    // rejecting ordinary folders managed by the Windows sync provider.
    ensure!(root.symlink_metadata()?.is_dir());
    Ok(root)
}

pub fn directory() -> Result<PathBuf> {
    root_in(&documents()?)
}

pub fn archive_path(path: &Path) -> Result<PathBuf> {
    let dir = if path.join("release/first.img").is_file() {
        path.join("release")
    } else {
        path.to_owned()
    };
    ensure!(dir.join("release/PRIVATE").is_file() && dir.join("release/PERSISTENT").is_file());
    Ok(dir)
}

/// Suggest a run only when there is a single candidate. A folder name is
/// never proof of device identity. Recovery still validates the full archive.
pub fn single_run(root: &Path) -> Option<PathBuf> {
    let mut selected = None;
    for entry in fs::read_dir(root).ok()? {
        let entry = entry.ok()?;
        if !entry.file_type().ok()?.is_dir() || entry.file_name().to_string_lossy().starts_with('.')
        {
            continue;
        }
        let path = entry.path();
        if path.join("release/first.img").is_file()
            && path.join("release/second.img").is_file()
            && archive_path(&path).is_ok()
        {
            if selected.is_some() {
                return None;
            }
            selected = Some(path);
        }
    }
    selected
}

fn hash(path: &Path) -> Result<impl Eq> {
    let mut digest = Sha256::new();
    io::copy(&mut File::open(path)?, &mut digest)?;
    Ok(digest.finalize())
}

/// Only used when Documents is on a different volume. Keep the source
/// intact until the copy is independently verified and published.
fn copy_verified(source: &Path, dest: &Path) -> Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let from = entry.path();
        let to = dest.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            fs::create_dir(&to)?;
            copy_verified(&from, &to)?;
        } else {
            ensure!(kind.is_file(), "Unexpected backup entry");
            let mut file = File::create_new(&to)?;
            io::copy(&mut File::open(&from)?, &mut file)?;
            file.sync_all()?;
            drop(file);
            ensure!(hash(&from)? == hash(&to)?, "Backup copy mismatch");
        }
    }
    Ok(())
}

pub fn publish(
    staging: &Path,
    root: &Path,
    start: OffsetDateTime,
    version: &str,
) -> Result<PathBuf> {
    ensure!(
        version == "unknown"
            || regex::Regex::new(r"^V[0-9]{1,8}(\.[0-9]{1,8}){1,3}$")?.is_match(version)
    );
    let name = format!(
        "backups_{:04}-{:02}-{:02}_{:02}-{:02}-{:02}_SONOFF-{version}",
        start.year(),
        start.month() as u8,
        start.day(),
        start.hour(),
        start.minute(),
        start.second()
    );
    let mut dest = root.join(&name);
    let mut number = 1;
    while dest.try_exists()? {
        number += 1;
        dest = root.join(format!("{name}_{number}"));
    }
    // A same-volume rename preserves both independent captures and avoids
    // holding two multi-gigabyte runs during a normal installation.
    match fs::rename(staging, &dest) {
        Ok(()) => (),
        Err(e) if e.kind() == ErrorKind::CrossesDevices => {
            let scratch = private_dir(root, ".copy-")?;
            copy_verified(staging, scratch.path())?;
            ensure!(!dest.try_exists()?);
            fs::rename(scratch.path(), &dest)?;
            let _ = scratch.keep();
        }
        Err(e) => return Err(e.into()),
    }
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn staging_and_cross_volume_copies_are_private() -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let parent = tempfile::tempdir()?;
        for prefix in ["staging-", ".copy-"] {
            let dir = private_dir(parent.path(), prefix)?;
            assert_eq!(dir.path().metadata()?.permissions().mode() & 0o777, 0o700);
        }
        Ok(())
    }

    fn example(path: &Path) -> Result<()> {
        let archive = path.join("release");
        fs::create_dir_all(archive.join("release"))?;
        for item in [
            "first.img",
            "second.img",
            "release/PRIVATE",
            "release/PERSISTENT",
        ] {
            fs::write(archive.join(item), b"fixture")?;
        }
        Ok(())
    }

    #[test]
    fn moved_documents_and_renamed_runs_use_the_current_location() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let old = root_in(&temp.path().join("Documents"))?;
        let redirected = root_in(&temp.path().join("OneDrive").join("Dokumente ü"))?;
        assert_ne!(old, redirected);
        assert_eq!(redirected.file_name().unwrap(), "SolioBridge");
        let run = old.join("backups_original");
        example(&run)?;
        assert_eq!(single_run(&old).as_deref(), Some(run.as_path()));
        assert_eq!(single_run(&redirected), None);
        let renamed = redirected.join("My bridge");
        fs::rename(run, &renamed)?;
        assert_eq!(single_run(&redirected).as_ref(), Some(&renamed));
        assert_eq!(single_run(&old), None);
        // A directory listing is a suggestion, never a successful restore.
        assert!(
            crate::job::Recovery::verify(&renamed, &crate::activity::Reporter::default()).is_err()
        );
        Ok(())
    }

    #[test]
    fn repeated_time_never_overwrites_or_guesses_between_runs() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = root_in(temp.path())?;
        let staged = temp.path().join("stage");
        example(&staged)?;
        assert!(publish(&staged, &root, OffsetDateTime::UNIX_EPOCH, "../test").is_err());
        let first = publish(&staged, &root, OffsetDateTime::UNIX_EPOCH, "V1.2.0")?;
        assert_eq!(
            first,
            root.join("backups_1970-01-01_00-00-00_SONOFF-V1.2.0")
        );
        example(&staged)?;
        fs::write(staged.join("release/first.img"), b"new")?;
        let second = publish(&staged, &root, OffsetDateTime::UNIX_EPOCH, "V1.2.0")?;
        assert_eq!(
            second,
            root.join("backups_1970-01-01_00-00-00_SONOFF-V1.2.0_2")
        );
        assert_eq!(fs::read(first.join("release/first.img"))?, b"fixture");
        assert_eq!(fs::read(second.join("release/first.img"))?, b"new");
        assert_eq!(single_run(&root), None);
        Ok(())
    }

    #[test]
    fn copied_runs_are_independent_and_incomplete_copies_are_ignored() -> Result<()> {
        let from = tempfile::tempdir()?;
        let to = tempfile::tempdir()?;
        let partial = tempfile::Builder::new()
            .prefix(".copy-")
            .tempdir_in(to.path())?;
        example(from.path())?;
        copy_verified(from.path(), partial.path())?;
        assert!(single_run(to.path()).is_none());
        assert!(copy_verified(from.path(), partial.path()).is_err());
        let first = "release/first.img";
        assert!(!same_file::is_same_file(
            from.path().join(first),
            partial.path().join(first)
        )?);
        assert_eq!(fs::read(partial.path().join(first))?, b"fixture");
        Ok(())
    }
}
