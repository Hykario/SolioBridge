use super::*;

/// Optional build rehearsal. A user's own installer run is input only. No
/// serial access and no install path. Never make these files CI artifacts.
#[test]
#[ignore = "requires a verified private installer run"]
fn offline_personalized_build() -> Result<()> {
    use crate::{bundle, disk, job, web};
    use std::{env, fs, path::PathBuf};
    let src =
        PathBuf::from(env::var_os("SOLIO_TEST_RUN").expect("Set SOLIO_TEST_RUN")).join("stock");
    let archived = disk::plan(&src)?;
    let activity = crate::activity::Reporter::default();
    let root = job::preflight(&activity)?.root;
    let path = PathBuf::from(env::var_os("SOLIO_TEST_SBU").expect("Set SOLIO_TEST_SBU"));
    let package = package::Selection::select(path)?.load()?;
    let scratch = crate::backups::private_dir(&root.join("dev/local-backups"), "test-")?;
    let stock = scratch.path().join("stock");
    let release = scratch.path().join("release");
    fs::create_dir(&stock)?;
    for item in ["first.img", "second.img", "SHA256SUMS", "factory-macs.json"] {
        fs::copy(src.join(item), stock.join(item))?;
    }
    // A real capture saves the selected package's public helper. Recreate
    // that plan in scratch even if the original run used an older helper.
    save_image(&stock.join("release"), &package.public)?;
    let source = disk::plan(&stock)?;
    ensure!(source.stock == archived.stock && source.identity == archived.identity);
    let original = prepare(scratch.path(), &source, &package.pins)?;
    let version = original.version.clone();
    if let Ok(expected) = env::var("SOLIO_TEST_VERSION") {
        ensure!(version == expected);
    }
    ensure!(
        fs::read(stock.join("stock-version.txt"))? == fs::read(release.join("stock-version.txt"))?
    );
    build(
        scratch.path(),
        &package.public,
        &source,
        Ipv4Addr::new(192, 168, 10, 20),
        original,
        package.files,
    )?;
    bundle::save_tools(&release)?;
    let destination = tempfile::tempdir()?;
    let saved = crate::backups::publish(
        scratch.path(),
        destination.path(),
        time::OffsetDateTime::now_utc(),
        &version,
    )?;
    ensure!(crate::backups::single_run(destination.path()).as_ref() == Some(&saved));
    let verified = job::Recovery::verify(&saved, &activity)?;
    let job = verified.plan;
    ensure!(job.stock == source.stock && job.identity == source.identity);
    let access = verified.folder.join("access");
    let fp = web::fingerprint(&access)?;
    ensure!(fs::read_to_string(access.join("fingerprint.txt"))?
        .lines()
        .eq(["Certificate SHA-256", fp.as_str()]));
    ensure!(!access.join("password.txt").exists());
    Ok(())
}
