//! WSL receives fixed scripts on stdin. All names and paths are positional arguments.
use anyhow::{bail, ensure, Result};
use std::{
    io::Write,
    net::Ipv4Addr,
    path::Path,
    process::{Command, Output, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

fn run(mut cmd: Command, input: &[u8], seconds: u64) -> Result<Output> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .stderr(Stdio::null())
        .stdout(if input.is_empty() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdin(Stdio::piped())
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input);
    }
    let start = Instant::now();
    loop {
        if child.try_wait()?.is_some() {
            return Ok(child.wait_with_output()?);
        }
        if start.elapsed() >= Duration::from_secs(seconds) {
            let _ = child.kill();
            let _ = child.wait();
            bail!("The build host timed out.");
        }
        sleep(Duration::from_millis(100));
    }
}
fn names(raw: &[u8]) -> Vec<String> {
    let s = if raw.contains(&0) {
        String::from_utf16_lossy(
            &raw.as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .collect::<Vec<_>>(),
        )
    } else {
        String::from_utf8_lossy(raw).to_string()
    };
    s.trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('-') && !s.chars().any(char::is_control))
        .map(String::from)
        .collect()
}
pub fn options() -> Vec<String> {
    if !cfg!(windows) {
        return vec!["Linux".into()];
    }
    let mut cmd = Command::new("wsl.exe");
    cmd.args(["--list", "--quiet"]);
    run(cmd, &[], 15)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| names(&o.stdout))
        .unwrap_or_default()
}
fn relative(root: &Path, path: &Path) -> Result<String> {
    let rel = path.strip_prefix(root)?;
    ensure!(
        rel.starts_with("dev/local-backups")
            && rel
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
    );
    Ok(rel
        .to_str()
        .ok_or_else(|| anyhow::anyhow!("Invalid path"))?
        .replace('\\', "/"))
}
pub fn build(root: &Path, name: &str, job: Option<(&Path, &Path, Ipv4Addr)>) -> Result<()> {
    ensure!(root.is_absolute() && options().iter().any(|b| b == name));
    let mut cmd = if cfg!(windows) {
        let command = || {
            let mut c = Command::new("wsl.exe");
            c.args(["--distribution", name, "--cd"]).arg(root);
            c
        };
        let mut probe = command();
        probe.args([
            "--exec",
            "/bin/bash",
            "-c",
            "if (( UID )); then id -un; else id -un 1000; fi",
        ]);
        let out = run(probe, &[], 30)?;
        let user = std::str::from_utf8(&out.stdout)?.trim();
        ensure!(
            out.status.success()
                && !user.is_empty()
                && !user.starts_with('-')
                && !user.contains(char::is_whitespace)
        );
        let mut c = command();
        c.args(["--user", user, "--exec", "/bin/bash"]);
        c
    } else {
        Command::new("/bin/bash")
    };
    cmd.current_dir(root)
        .args(["--noprofile", "--norc", "-s", "--"]);
    if let Some((stock, release, ip)) = job {
        let base = root.join("dev/local-backups").canonicalize()?;
        ensure!(
            stock.is_dir()
                && stock.canonicalize()?.starts_with(&base)
                && release.symlink_metadata().is_err()
                && release.parent() == stock.parent()
                && ip.is_private()
        );
        cmd.args([
            relative(root, stock)?,
            relative(root, release)?,
            ip.to_string(),
        ]);
    }
    let script = include_str!("../builder.sh").replace("\r\n", "\n");
    let result = run(
        cmd,
        script.as_bytes(),
        if job.is_some() { 1800 } else { 360 },
    )?;
    if !result.status.success() {
        return Err(crate::job::Notice(match result.status.code(){
            Some(20)=>"Select a WSL distribution with an ordinary Linux user.",
            Some(21)=>"The installer folder is not writable from the Linux builder.",
            Some(22)=>"Install openssl, dpkg, python3, diffutils, coreutils and squashfs-tools inside WSL.",
            Some(23|24)=>"Use Ubuntu 24.04 x64 with Python 3.12 or newer in WSL.",
            Some(25)=>"Free 320 MiB in /tmp inside the Linux builder.",
            Some(26)=>"Check the base image and XZ support in squashfs-tools.",
            Some(27)=>"The private firmware build failed. Keep the backup folder and check free space.",
            Some(28)=>"Could not verify the build packages. Check Internet access from WSL.",
            _=>"Check the selected Linux distribution and its access to the working folder."
        }).into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wsl_encoding_and_options() {
        let bytes: Vec<u8> = "\u{feff}Ubuntu 24\r\n--bad\r\n"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(names(&bytes), ["Ubuntu 24"]);
        assert_eq!(names(b"one\n\ntwo\n"), ["one", "two"]);
    }
    #[test]
    fn build_paths_stay_in_private_workspace() {
        let root = Path::new("base");
        assert!(relative(root, Path::new("base/dev/local-backups/../bad")).is_err());
        assert!(relative(root, Path::new("base/outside")).is_err());
        assert_eq!(
            relative(root, Path::new("base/dev/local-backups/run/stock")).unwrap(),
            "dev/local-backups/run/stock"
        );
    }
}

/// Optional build rehearsal. A user's own installer run is input only. No
/// serial access and no install path. Never make these files CI artifacts.
#[test]
#[ignore = "requires a verified private installer run and working Linux builder"]
fn offline_personalized_build() -> Result<()> {
    use crate::{bundle, disk, job, web};
    use std::{env, fs, path::PathBuf};
    let src =
        PathBuf::from(env::var_os("SOLIO_TEST_RUN").expect("Set SOLIO_TEST_RUN")).join("stock");
    let source = disk::plan(&src)?;
    let host = options().into_iter().next().expect("No builder");
    let activity = crate::activity::Reporter::default();
    let (root, _, _) = job::preflight(&host, &activity)?;
    let scratch = tempfile::Builder::new()
        .prefix("test-")
        .tempdir_in(root.join("dev/local-backups"))?;
    let stock = scratch.path().join("stock");
    let release = scratch.path().join("release");
    fs::create_dir(&stock)?;
    for item in ["first.img", "second.img", "SHA256SUMS", "factory-macs.json"] {
        fs::copy(src.join(item), stock.join(item))?;
    }
    build(
        &root,
        &host,
        Some((&stock, &release, Ipv4Addr::new(192, 168, 10, 20))),
    )?;
    bundle::save_tools(&release)?;
    let destination = tempfile::tempdir()?;
    let saved = crate::backups::publish(
        scratch.path(),
        destination.path(),
        time::OffsetDateTime::now_utc(),
    )?;
    ensure!(crate::backups::single_run(destination.path()).as_ref() == Some(&saved));
    let (release, _, job) = job::recovery(&saved, &activity)?;
    ensure!(job.stock == source.stock && job.identity == source.identity);
    let access = release.join("access");
    let fp = web::fingerprint(&access)?;
    ensure!(fs::read_to_string(access.join("fingerprint.txt"))?
        .lines()
        .eq(["Certificate SHA-256", fp.as_str()]));
    ensure!(!access.join("password.txt").exists());
    Ok(())
}
