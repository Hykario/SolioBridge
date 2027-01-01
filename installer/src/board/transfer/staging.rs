//! Mount verified RAM images and start a temporary system or recovery helper.
use super::{receive_exact, send_public, Board};
use crate::{
    board::lease_address,
    disk::{digest, PUBLIC},
};
use anyhow::{bail, ensure, Context, Result};
use rand::{rngs::OsRng, Rng};
use regex::Regex;
use std::{
    net::Ipv4Addr,
    thread::sleep,
    time::{Duration, Instant},
};

fn trial_lease(lease: &str, build: &str) -> Result<Ipv4Addr> {
    let root_marker = format!("BRIDGE_STOCK_ROOT build={build} kernel=6.1.111-rt42");
    let dhcp = Regex::new(r"^Bridge-MT DHCP eth0 [0-9.]+$")?;
    let mut lines = lease
        .lines()
        .filter(|line| *line != root_marker && !dhcp.is_match(line));
    let address = lines
        .next()
        .context("Missing Ethernet lease in the RAM test.")?;
    ensure!(
        lines.next().is_none(),
        "Ambiguous Ethernet lease in the RAM test."
    );
    lease_address(address)
}

impl Board {
    fn upload_public(&mut self, ip: Ipv4Addr, public: &[u8]) -> Result<String> {
        self.activity.doing("Preparing the public helper image");
        self.run("grep -q ' /tmp tmpfs rw,' /proc/mounts")?;
        let port = OsRng.gen_range(49152u16..=u16::MAX);
        self.run(&format!(
            "nc -l -p {port} </dev/null >/tmp/bridge.sq & rx=$!"
        ))?;
        let result = (|| {
            send_public((ip, port).into(), public, &self.activity)?;
            self.activity
                .waiting("Waiting for the bridge to finish receiving the image");
            let deadline = Instant::now() + Duration::from_secs(45);
            while Instant::now() < deadline {
                let size: usize = self.run("wc -c </tmp/bridge.sq")?.parse()?;
                ensure!(size <= public.len(), "Oversized RAM upload.");
                let active =
                    self.run("if kill -0 \"$rx\" 2>/dev/null; then echo yes; else echo no; fi")?;
                if size == public.len() && active == "no" {
                    return Ok(());
                }
                sleep(Duration::from_millis(500));
            }
            bail!("The RAM upload did not finish.");
        })();
        if let Err(e) = result {
            let _ = self.run("kill \"$rx\" 2>/dev/null || true");
            return Err(e);
        }
        self.activity
            .doing("Checking the helper image checksum on the bridge");
        self.verify("/tmp/bridge.sq", PUBLIC)?;
        self.activity.done("Public helper checksum verified");
        self.mount_received(public.len(), PUBLIC)
    }

    fn mount_received(&mut self, size: usize, digest: &str) -> Result<String> {
        self.activity.doing("Loading the image into the RAM disk");
        self.run("test -b /dev/zram0 && test \"$(cat /sys/block/zram0/disksize)\" = 0")?;
        self.shell(
            &format!("echo {size} >/sys/block/zram0/disksize && dd if=/tmp/bridge.sq of=/dev/zram0 bs=64k"),
            90,
        )?;
        self.activity.doing("Checking the RAM disk checksum");
        self.verify("/dev/zram0", digest)?;
        self.activity.doing("Mounting the verified image read-only");
        self.run("mkdir /tmp/trial && mount -t squashfs -o ro /dev/zram0 /tmp/trial")?;
        self.run("test -f /tmp/trial/etc/bridge-stock-root")?;
        let build = self.run("cat /tmp/trial/etc/bridge-hardware")?;
        ensure!(
            Regex::new(r"^bridge-mt-[0-9a-f]{12}$")?.is_match(&build),
            "Unexpected RAM test build."
        );
        self.activity.done("Read-only image mounted in RAM");
        Ok(build)
    }

    fn mount_helper(&mut self) -> Result<()> {
        self.activity
            .doing("Preparing the encrypted transfer service");
        for (fs, dir) in [
            ("proc", "proc"),
            ("sysfs", "sys"),
            ("devtmpfs", "dev"),
            ("tmpfs -o size=140m,mode=700", "run"),
        ] {
            self.run(&format!("mount -t {fs} none /tmp/trial/{dir}"))?;
        }
        self.stage_helper()
    }

    fn unmount_helper(&mut self) -> Result<()> {
        for suffix in ["/run", "/dev", "/sys", "/proc", ""] {
            self.run(&format!("umount /tmp/trial{suffix}"))?;
        }
        self.run("rmdir /tmp/trial && echo 1 >/sys/block/zram0/reset")?;
        Ok(())
    }

    // Inspect the installed system as data only. Never boot it or mount it
    // as the transfer helper, even when its filesystem appears intact.
    pub fn read_p6(&mut self, ip: Ipv4Addr, public: &[u8]) -> Result<Vec<u8>> {
        self.upload_public(ip, public)?;
        self.mount_helper()?;
        let size = crate::disk::LIMIT;
        let mut bytes = Vec::with_capacity(size as usize);
        let activity = self.activity.clone();
        self.channel(ip, "p6", |tls| {
            receive_exact(tls, &mut bytes, size, &mut |n| {
                activity.transfer("Reading partition 6 over TLS", n, size);
                Ok(())
            })
        })?;
        self.verify("/dev/mmcblk0p6", &digest(&bytes))?;
        self.unmount_helper()?;
        Ok(bytes)
    }

    fn mount_private(&mut self, ip: Ipv4Addr, public: &[u8], private: &[u8]) -> Result<String> {
        ensure!(
            !private.is_empty() && private != public,
            "A distinct private image is required."
        );
        self.upload_public(ip, public)?;
        self.run("test ! -e /tmp/trial/etc/bridge-web")?;
        self.mount_helper()?;
        self.send_image(ip, private, "Sending the private image over TLS")?;
        self.activity
            .doing("Copying the private image into place in RAM");
        self.shell("cp /tmp/trial/run/original /tmp/bridge.sq", 60)?;
        self.activity
            .doing("Checking the private image checksum on the bridge");
        let hash = digest(private);
        self.verify("/tmp/bridge.sq", &hash)?;
        self.activity.done("Private image checksum verified");
        self.unmount_helper()?;
        self.mount_received(private.len(), &hash)
    }

    pub fn start_trial(
        &mut self,
        ip: Ipv4Addr,
        public: &[u8],
        private: Option<(&[u8], &crate::web::TrialPassword)>,
    ) -> Result<(Ipv4Addr, String)> {
        let (build, args) = match private {
            Some((data, password)) => (
                self.mount_private(ip, public, data)?,
                format!(" installer-trial '{}'", password.record()?),
            ),
            None => (self.upload_public(ip, public)?, String::new()),
        };
        self.activity.doing("Starting the temporary system in RAM");
        self.run(&format!(
            "umask 022; chroot /tmp/trial /linuxrc{args} </dev/null >/tmp/trial.log 2>&1 &"
        ))?;
        let address = if private.is_some() {
            self.activity
                .waiting("Waiting for the trial to report its wired address");
            let lease = self.shell(
                concat!(
                    "for i in $(seq 1 60); do test ! -s /tmp/trial/run/lease-eth0 || break; ",
                    "sleep 1; done; cat /tmp/trial/run/lease-eth0"
                ),
                70,
            )?;
            let address = trial_lease(&lease, &build)?;
            self.activity.done("RAM trial reported a wired address");
            address
        } else {
            ip
        };
        Ok((address, build))
    }

    pub fn stage(
        &mut self,
        ip: Ipv4Addr,
        public: &[u8],
        job: &crate::disk::Plan,
    ) -> Result<String> {
        job.check_range()?;
        let build = self.mount_private(ip, public, &job.custom)?;
        self.mount_helper()?;
        self.send_image(
            ip,
            &job.original,
            "Sending the original system data over TLS",
        )?;
        self.activity
            .doing("Checking the recovery data checksum in RAM");
        self.verify("/tmp/trial/run/original", &digest(&job.original))?;
        self.activity.done("Recovery data verified in RAM");
        Ok(build)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accept_only_a_single_lan_lease_with_known_notices() {
        let build = "bridge-mt-123456abcdef";
        let addr = "192.168.10.23";
        let lease = format!("BRIDGE_STOCK_ROOT build={build} kernel=6.1.111-rt42\nBridge-MT DHCP eth0 {addr}\n{addr}");
        assert_eq!(trial_lease(&lease, build).unwrap().to_string(), addr);
        for bad in [
            "127.0.0.1",
            "169.254.1.1",
            "8.8.8.8",
            "192.168.0.1\n192.168.0.2",
            "",
        ] {
            assert!(trial_lease(bad, build).is_err());
        }
    }
}
