//! Build the private release in-process. No host tools, downloads, mounts or
//! extraction of Linux filenames onto the Windows filesystem.
mod access;
mod image;
#[cfg(test)]
mod tests;

use crate::{bundle, disk, job::Notice};
use anyhow::{ensure, Result};
use std::{
    fs::{self, File},
    io,
    net::Ipv4Addr,
    path::Path,
};

pub fn check(public: &[u8]) -> Result<()> {
    image::check(public).map_err(|_| {
        Notice("Could not verify the included firmware. Check the installer checksum.").into()
    })
}

fn save_image(dir: &Path, image: &[u8]) -> Result<()> {
    fs::create_dir(dir)?;
    bundle::create(&dir.join("root.squashfs"), image)?;
    bundle::create(
        &dir.join("SHA256SUMS"),
        format!("{}  root.squashfs\n", disk::digest(image)).as_bytes(),
    )
}

pub fn build(folder: &Path, public: &[u8], capture: &disk::Plan, ip: Ipv4Addr) -> Result<()> {
    let stock = folder.join("stock");
    let release = folder.join("release");
    ensure!(folder.is_absolute() && folder.symlink_metadata()?.is_dir());
    ensure!(stock.symlink_metadata()?.is_dir() && ip.is_private());
    ensure!(disk::digest(public) == disk::PUBLIC && capture.custom == public);
    // Keep the original and the recovery copies independent. Never overwrite
    // an existing run, even if the previous attempt stopped midway.
    fs::create_dir(&release)?;
    for item in ["first.img", "second.img", "SHA256SUMS"] {
        let mut src = disk::regular(&stock.join(item))?;
        let mut dest = File::create_new(release.join(item))?;
        io::copy(&mut src, &mut dest)?;
        dest.sync_all()?;
    }
    let root = disk::stock_root(&release, capture)?;
    let radio = image::radio(&root).map_err(|_| {
        Notice("The radio files do not match the supported SONOFF firmware. Check the board and stock version.")
    })?;
    drop(root);
    let access = release.join("access");
    access::provision(&stock, &access, ip, &capture.stock)?;
    save_image(&release.join("transport"), public)?;
    let private = image::personalize(public, radio, &access, &capture.identity)?;
    let dir = release.join("release");
    save_image(&dir, &private)?;
    bundle::create(
        &dir.join("PERSISTENT"),
        format!("{}\n", capture.identity).as_bytes(),
    )?;
    bundle::create(&dir.join("PRIVATE"), b"")
}
