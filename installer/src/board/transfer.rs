//! The one reviewed public image is the only plain TCP payload. A fresh key
//! delivered over the local console authenticates each subsequent TLS stream.
mod staging;

use super::{Board, Reporter};
use crate::disk::{digest, LENGTH, PUBLIC, SIZE};
use anyhow::{bail, ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use openssl::ssl::{
    ErrorCode, ShutdownResult, Ssl, SslContext, SslContextBuilder, SslMethod, SslStream, SslVersion,
};
use rand::{rngs::OsRng, Rng};
use std::fs::OpenOptions;
use std::io::Write;
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

const HELPER: &str = include_str!("../../../linux/bridge_backup.cjs");
const CIPHER: &str = "ECDHE-PSK-CHACHA20-POLY1305";
const IDENTITY: &[u8] = b"bridge-backup\0";

/// The helper fixes the size of raw images. Only a JSON export carries a
/// byte count from the bridge, which is bounded before opening a file.
pub enum Download {
    Disk,
    Data,
    Dashboard(u64),
}

impl Download {
    fn request(self) -> Result<(&'static str, u64)> {
        match self {
            Self::Disk => Ok(("backup", SIZE)),
            Self::Data => Ok(("data", LENGTH)),
            Self::Dashboard(size @ 1..=8_388_608) => Ok(("json", size)),
            Self::Dashboard(_) => bail!("Invalid backup size."),
        }
    }
}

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
        download: Download,
        progress: &mut dyn FnMut(u64) -> Result<()>,
    ) -> Result<()> {
        let (mode, size) = download.request()?;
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, thread};

    #[test]
    fn download_requests_fix_image_lengths_and_bound_the_export() -> Result<()> {
        assert_eq!(Download::Disk.request()?, ("backup", SIZE));
        assert_eq!(Download::Data.request()?, ("data", LENGTH));
        for n in [1, 8_388_608] {
            assert_eq!(Download::Dashboard(n).request()?, ("json", n));
        }
        for n in [0, 8_388_609, u64::MAX] {
            assert!(Download::Dashboard(n).request().is_err());
        }
        Ok(())
    }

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
