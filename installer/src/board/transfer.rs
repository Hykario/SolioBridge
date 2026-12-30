//! The one reviewed public image is the only plain TCP payload. A fresh key
//! delivered over the local console authenticates each subsequent TLS stream.
use super::{lease_address, Board, Reporter};
use crate::disk::{digest, LENGTH, PUBLIC, SIZE};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use openssl::ssl::{
    ErrorCode, ShutdownResult, Ssl, SslContext, SslContextBuilder, SslMethod, SslStream, SslVersion,
};
use rand::{rngs::OsRng, Rng};
use regex::Regex;
use std::fs::OpenOptions;
use std::io::Write;
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

const HELPER: &str = include_str!("../../../linux/bridge_backup.cjs");
const CIPHER: &str = "ECDHE-PSK-CHACHA20-POLY1305";
const IDENTITY: &[u8] = b"bridge-backup\0";

fn public_image(data: &[u8]) -> Result<()> {
    ensure!(
        digest(data) == PUBLIC,
        "The public transfer image did not match its pinned checksum."
    );
    Ok(())
}

fn context(key: [u8; 32]) -> Result<SslContext> {
    let mut ctx = SslContextBuilder::new(SslMethod::tls_client())?;
    ctx.set_min_proto_version(Some(SslVersion::TLS1_2))?;
    ctx.set_max_proto_version(Some(SslVersion::TLS1_2))?;
    ctx.set_cipher_list(CIPHER)?;
    ctx.set_psk_client_callback(move |_, _, identity, psk| {
        if identity.len() < IDENTITY.len() || psk.len() < key.len() {
            return Ok(0);
        }
        identity[..IDENTITY.len()].copy_from_slice(IDENTITY);
        psk[..key.len()].copy_from_slice(&key);
        Ok(key.len())
    });
    Ok(ctx.build())
}

fn connect(ctx: &SslContext, address: SocketAddr) -> Result<SslStream<TcpStream>> {
    let timeout = Some(Duration::from_secs(30));
    let socket = TcpStream::connect_timeout(&address, Duration::from_secs(30))?;
    socket.set_read_timeout(timeout)?;
    socket.set_write_timeout(timeout)?;
    let mut tls = SslStream::new(Ssl::new(ctx)?, socket)?;
    tls.connect()?;
    Ok(tls)
}

fn finish(tls: &mut SslStream<TcpStream>) -> Result<()> {
    if tls.shutdown()? == ShutdownResult::Sent {
        ensure!(
            tls.shutdown()? == ShutdownResult::Received,
            "Incomplete TLS shutdown."
        );
    }
    Ok(())
}

fn receive_exact(
    tls: &mut SslStream<TcpStream>,
    output: &mut impl Write,
    size: u64,
    progress: &mut dyn FnMut(u64) -> Result<()>,
) -> Result<()> {
    let mut buffer = vec![0; 262144];
    let mut received = 0u64;
    loop {
        let count = match tls.ssl_read(&mut buffer) {
            Err(error) if error.code() == ErrorCode::ZERO_RETURN => break,
            Err(error) => return Err(error.into()),
            Ok(0) => bail!("The bridge did not close the TLS stream cleanly."),
            Ok(count) => count,
        };
        received += count as u64;
        ensure!(received <= size, "The bridge sent excess backup data.");
        output.write_all(&buffer[..count])?;
        progress(received)?;
    }
    ensure!(received == size, "Incomplete bridge backup.");
    output.flush()?;
    Ok(())
}

// Measure only bytes accepted by the transport. The bridge verifies its own
// copy separately before we mark an image ready.
fn write_image(
    stream: &mut impl Write,
    data: &[u8],
    mut report: impl FnMut(u64, u64),
) -> Result<()> {
    let total = data.len() as u64;
    let mut sent = 0;
    let mut last_percent = 0;
    for chunk in data.chunks(256 * 1024) {
        stream.write_all(chunk)?;
        sent += chunk.len() as u64;
        let percent = sent * 100 / total;
        if percent > last_percent {
            report(sent, total);
            last_percent = percent;
        }
    }
    Ok(())
}

fn send_public(address: SocketAddr, data: &[u8], activity: &Reporter) -> Result<()> {
    public_image(data)?;
    activity.waiting("Connecting to the bridge for the RAM upload");
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut stream = loop {
        match TcpStream::connect_timeout(&address, Duration::from_secs(2)) {
            Ok(stream) => break stream,
            Err(_) if Instant::now() < deadline => sleep(Duration::from_millis(250)),
            Err(err) => return Err(err.into()),
        }
    };
    stream.set_write_timeout(Some(Duration::from_secs(120)))?;
    write_image(&mut stream, data, |done, total| {
        activity.transfer("Sending the public helper image", done, total)
    })?;
    stream.shutdown(Shutdown::Write)?;
    Ok(())
}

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
    /// Fail before opening a port if the linked TLS library lacks the
    /// encrypted transfer suite used by the bridge.
    pub fn check_transport() -> Result<()> {
        context(OsRng.gen())?;
        Ok(())
    }

    pub fn verify(&mut self, path: &str, digest: &str) -> Result<()> {
        ensure!(
            path.starts_with('/')
                && path
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b)),
            "Invalid verification target."
        );
        let result = self.shell(&format!("sha256sum {path}"), 90)?;
        ensure!(
            result.split_whitespace().eq([digest, path]),
            "The bridge reported a checksum mismatch."
        );
        Ok(())
    }

    pub fn stage_file(&mut self, data: &[u8], target: &str) -> Result<()> {
        ensure!(
            matches!(
                target,
                "/tmp/trial/run/read.cjs"
                    | "/tmp/p6.sh"
                    | "/tmp/p8.sh"
                    | "/tmp/trial/run/snapshot.cjs"
                    | "/tmp/trial/run/gateway-settings.cjs"
                    | "/tmp/trial/run/recovery-export.cjs"
            ),
            "Unexpected RAM staging path."
        );
        self.run("(umask 077; : >/tmp/trial/run/source.b64)")?;
        for chunk in STANDARD.encode(data).as_bytes().chunks(120) {
            let line = std::str::from_utf8(chunk)?;
            self.run(&format!("echo {line} >>/tmp/trial/run/source.b64"))?;
        }
        self.run(&format!("base64 -d /tmp/trial/run/source.b64 >{target}"))?;
        self.verify(target, &digest(data))
    }

    fn stage_helper(&mut self) -> Result<()> {
        self.stage_file(
            HELPER.replace("\r\n", "\n").as_bytes(),
            "/tmp/trial/run/read.cjs",
        )
    }

    pub fn check_capture(&mut self, ip: Ipv4Addr) -> Result<()> {
        self.activity
            .doing("Checking that the disk is offline for backup");
        let mounts = self.run("cat /proc/mounts")?;
        ensure!(
            mounts.contains("/dev/zram0 /tmp/trial squashfs ro,")
                && mounts.contains("tmpfs /tmp/trial/run tmpfs ")
                && mounts.contains("/dev/root / squashfs ro,")
                && !mounts.contains("/dev/mmcblk")
                && self
                    .run("ip -o -4 addr show eth0")?
                    .contains(&format!("inet {ip}/")),
            "Expected the read-only RAM trial and its wired IPv4 address."
        );
        self.stage_helper()?;
        self.activity
            .done("Encrypted backup helper verified in RAM");
        Ok(())
    }

    fn wait_helper(&mut self) -> Result<()> {
        for _ in 0..100 {
            sleep(Duration::from_millis(200));
            if self
                .run("cat /tmp/trial/run/export.log")?
                .lines()
                .any(|line| line == "ready")
            {
                return Ok(());
            }
            ensure!(
                self.run("if kill -0 \"$exporter\" 2>/dev/null; then echo running; fi")?
                    == "running",
                "The encrypted transfer service stopped before listening."
            );
        }
        bail!("The encrypted transfer service did not start.");
    }

    fn channel(
        &mut self,
        ip: Ipv4Addr,
        mode: &str,
        transfer: impl FnOnce(&mut SslStream<TcpStream>) -> Result<()>,
    ) -> Result<()> {
        ensure!(
            ip.is_private() && matches!(mode, "stage" | "backup" | "data" | "p6" | "json"),
            "Invalid bridge transfer."
        );
        let port = OsRng.gen_range(35000u16..55000);
        let key: [u8; 32] = OsRng.gen();
        let ctx = context(key)?;
        self.run(&format!(
            "(umask 077; echo {} >/tmp/trial/run/once)",
            hex::encode(key)
        ))?;
        let result = (|| {
            self.run(&format!(
                "chroot /tmp/trial /usr/bin/node /run/read.cjs {ip} {port} {mode} \
                 </tmp/trial/run/once >/tmp/trial/run/export.log 2>&1 & exporter=$!"
            ))?;
            let sent = (|| {
                self.wait_helper()?;
                {
                    let mut tls = connect(&ctx, (ip, port).into())?;
                    transfer(&mut tls)?;
                    finish(&mut tls)?;
                }
                self.run("wait $exporter")?;
                Ok(())
            })();
            if sent.is_err() {
                let _ = self.run("kill \"$exporter\" 2>/dev/null || true; wait \"$exporter\" 2>/dev/null || true");
            }
            sent
        })();
        self.run("rm -f /tmp/trial/run/once")?;
        result
    }

    pub fn receive(
        &mut self,
        ip: Ipv4Addr,
        dest: &Path,
        mode: &str,
        size: u64,
        progress: &mut dyn FnMut(u64) -> Result<()>,
    ) -> Result<()> {
        ensure!(
            matches!(
                (mode, size),
                ("backup", SIZE) | ("data", LENGTH) | ("json", 1..=8_388_608)
            ),
            "Invalid backup size."
        );
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        self.channel(ip, mode, |tls| {
            let mut file = options.open(dest)?;
            receive_exact(tls, &mut file, size, progress)?;
            file.sync_all()?;
            Ok(())
        })
    }

    pub fn send(&mut self, ip: Ipv4Addr, data: &[u8]) -> Result<()> {
        self.channel(ip, "stage", |tls| {
            tls.write_all(data)?;
            Ok(())
        })
    }

    fn send_image(&mut self, ip: Ipv4Addr, data: &[u8], label: &'static str) -> Result<()> {
        let activity = self.activity.clone();
        activity.waiting("Opening an encrypted connection to the bridge");
        self.channel(ip, "stage", |tls| {
            write_image(tls, data, |done, total| {
                activity.transfer(label, done, total)
            })
        })
    }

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
    use std::{net::TcpListener, thread};

    #[test]
    fn image_progress_counts_complete_writes_including_the_final_short_chunk() {
        let chunk = 256 * 1024;
        let data = vec![42; chunk + 17];
        let mut output = Vec::new();
        let mut updates = Vec::new();
        write_image(&mut output, &data, |sent, total| {
            updates.push((sent, total))
        })
        .unwrap();
        assert_eq!(output, data);
        let size = data.len() as u64;
        assert_eq!(updates, [(chunk as u64, size), (size, size)]);

        updates.clear();
        let mut short = &mut output[..chunk + 1];
        assert!(write_image(&mut short, &data, |sent, total| updates.push((sent, total))).is_err());
        assert_eq!(updates, [(chunk as u64, size)]);
    }

    #[test]
    fn image_progress_is_throttled_to_new_whole_percentages() {
        let data = vec![0; 256 * 1024 * 103 + 1];
        let mut percents = Vec::new();
        write_image(&mut std::io::sink(), &data, |sent, total| {
            percents.push(sent * 100 / total);
        })
        .unwrap();
        assert!(percents.into_iter().eq(1..=100));
    }

    #[test]
    fn private_data_never_goes_to_the_plain_listener() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        assert!(send_public(
            listener.local_addr().unwrap(),
            b"private",
            &Reporter::default()
        )
        .is_err());
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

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

    #[test]
    fn loopback_psk_checks_identity_length_and_close_notify() -> Result<()> {
        let mut server = SslContextBuilder::new(SslMethod::tls_server())?;
        server.set_max_proto_version(Some(SslVersion::TLS1_2))?;
        server.set_cipher_list(CIPHER)?;
        let key: [u8; 32] = OsRng.gen();
        server.set_psk_server_callback(move |_, name, output| {
            if name != Some(&b"bridge-backup"[..]) || output.len() < key.len() {
                return Ok(0);
            }
            output[..key.len()].copy_from_slice(&key);
            Ok(key.len())
        });
        let server = server.build();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let address = listener.local_addr()?;
        let worker = thread::spawn(move || -> Result<()> {
            for _ in 0..3 {
                let socket = listener.accept()?.0;
                socket.set_read_timeout(Some(Duration::from_secs(5)))?;
                let mut stream = SslStream::new(Ssl::new(&server)?, socket)?;
                stream.accept()?;
                stream.write_all(b"sample")?;
                finish(&mut stream)?;
            }
            Ok(())
        });
        let ctx = context(key)?;
        for expected in [6, 7, 5] {
            let mut stream = connect(&ctx, address)?;
            let mut data = Vec::new();
            let mut done = 0;
            let result = receive_exact(&mut stream, &mut data, expected, &mut |count| {
                done = count;
                Ok(())
            });
            assert_eq!(result.is_ok(), expected == 6);
            if expected == 6 {
                assert_eq!(data, b"sample");
                assert_eq!(done, expected);
            }
            finish(&mut stream)?;
        }
        worker.join().unwrap()
    }
}
