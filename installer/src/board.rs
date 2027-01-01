//! CH340 console for the reviewed Bridge-MT V1.1 boot chain.
//! Keep raw UART output (including temporary transfer keys) out of errors and logs.
mod transfer;
pub use transfer::Download;

use crate::activity::Reporter;
use anyhow::{bail, ensure, Context, Result};
use regex::Regex;
use serialport::{ClearBuffer, SerialPort, SerialPortType};
use std::io::{self, Read, Write};
use std::net::Ipv4Addr;
use std::thread::sleep;
use std::time::{Duration, Instant};

// Build time and SDK build number can change without changing the boot protocol.
const BANNER: &str = r"^U-Boot [0-9]{4}\.[0-9]{2} \([A-Za-z]{3} [ 0-9][0-9] [0-9]{4} - [0-9]{2}:[0-9]{2}:[0-9]{2} [+-][0-9]{4}\), Build: jenkins-Bridge-MT-SDK-[0-9]{1,9}$";
const BOOTCMD: &str = concat!(
    "pwmled init 50 20 0; dcache on; fdisk -r 0:5 0x23000000 0 0x5000; ",
    "sigauth 23000000 0x21000000; bootm 0x23000000;"
);
const BOOTARGS: &str = concat!(
    "console=null root=/dev/mmcblk0p6 rootwait rootfstype=squashfs ro ",
    "init=/linuxrc LX_MEM=0x1000000000,0x1FB00000 cma=2M mtdparts="
);
const QUIET_CHECK: &str = concat!(
    "test \"$(cat /proc/1/comm)\" = sh && ",
    "test \"$(grep -c '^proc /proc proc ' /proc/mounts)\" = 1 && ",
    "grep -q '^3[[:space:]]' /proc/sys/kernel/printk && ",
    "grep -Eq ' 179:[67] / / ro,.* - squashfs ' /proc/self/mountinfo && ",
    "! grep -q ' 259:0 ' /proc/self/mountinfo && echo CHECK''ED"
);
const AUTHENTICATED: &str = "[U-Boot] Authenticate pass!";
const PROMPT: &str = "\nSigmaStar # ";

pub fn adapters() -> Vec<String> {
    let mut names: Vec<_> = serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| match p.port_type {
            SerialPortType::UsbPort(info) if (info.vid, info.pid) == (0x1a86, 0x7523) => {
                (!cfg!(target_os = "macos") || p.port_name.starts_with("/dev/cu."))
                    .then_some(p.port_name)
            }
            _ => None,
        })
        .collect();
    names.sort();
    names
}

trait Wire: Send {
    fn reset(&mut self) -> Result<()>;
    fn send(&mut self, data: &[u8]) -> Result<()>;
    fn read(&mut self, buf: &mut [u8]) -> Result<usize>;
}

struct Uart(Box<dyn SerialPort>);
impl Wire for Uart {
    fn reset(&mut self) -> Result<()> {
        self.0.clear(ClearBuffer::Input)?;
        Ok(())
    }

    fn send(&mut self, data: &[u8]) -> Result<()> {
        ensure!(
            self.0.write(data)? == data.len(),
            "Incomplete CH340 command."
        );
        Ok(())
    }

    fn read(&mut self, buf: &mut [u8]) -> Result<usize> {
        let n = (self.0.bytes_to_read()? as usize).clamp(1, buf.len());
        match self.0.read(&mut buf[..n]) {
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
                ) =>
            {
                Ok(0)
            }
            result => Ok(result?),
        }
    }
}

pub struct Board {
    wire: Box<dyn Wire>,
    pub(crate) activity: Reporter,
}

fn lease_address(value: &str) -> Result<Ipv4Addr> {
    let address: Ipv4Addr = value.parse().context("Malformed Ethernet lease.")?;
    ensure!(
        address.is_private(),
        "Expected a private IPv4 lease on wired Ethernet."
    );
    Ok(address)
}

pub(crate) fn valid_mac(mac: &str) -> bool {
    mac != "00:00:00:00:00:00"
        && Regex::new(r"^[0-9a-f][048c](:[0-9a-f]{2}){5}$")
            .unwrap()
            .is_match(mac)
}

impl Board {
    pub fn open(port: &str, activity: Reporter) -> Result<Self> {
        activity.doing("Opening the serial connection");
        ensure!(
            adapters().iter().any(|name| name == port),
            "Reconnect the selected CH340."
        );
        let mut serial = serialport::new(port, 115200)
            .dtr_on_open(false)
            .timeout(Duration::from_millis(100))
            .open()
            .context("Cannot open the CH340. Close other serial tools.")?;
        serial.write_request_to_send(false)?;
        activity.done("Serial adapter connected");
        Ok(Self {
            wire: Box::new(Uart(serial)),
            activity,
        })
    }

    fn read_until(
        &mut self,
        pattern: &str,
        seconds: u64,
        cancel: &dyn Fn() -> bool,
    ) -> Result<String> {
        let pattern = regex::bytes::Regex::new(pattern)?;
        let deadline = Instant::now() + Duration::from_secs(seconds);
        let mut data = Vec::new();
        let mut buf = [0; 4096];
        while Instant::now() < deadline && data.len() < 256 * 1024 {
            ensure!(!cancel(), "Cancelled while waiting for the bridge.");
            let count = self.wire.read(&mut buf)?;
            if count == 0 {
                continue;
            }
            data.extend(buf[..count].iter().copied().filter(|&b| b != b'\r'));
            if pattern.is_match(&data) {
                return Ok(String::from_utf8_lossy(&data).into_owned());
            }
        }
        bail!("Timed out waiting for the CH340 console.");
    }

    fn uboot(&mut self, line: &str) -> Result<String> {
        self.wire.send(format!("{line}\r").as_bytes())?;
        let output = self.read_until(PROMPT, 5, &|| false)?;
        let body = output
            .strip_prefix(line)
            .and_then(|s| s.strip_prefix('\n'))
            .and_then(|s| s.strip_suffix("SigmaStar # "))
            .context("Unexpected bootloader echo or prompt.")?;
        Ok(body.to_owned())
    }

    fn check_environment(&mut self, args: &str) -> Result<()> {
        ensure!(
            self.uboot("printenv bootargs bootcmd")?
                == format!("bootargs={args}\nbootcmd={BOOTCMD}\n"),
            "The bootloader settings differ from the tested Bridge-MT V1.1."
        );
        Ok(())
    }

    pub fn boot(&mut self, recovery: bool, cancel: &dyn Fn() -> bool) -> Result<()> {
        self.boot_once(recovery, 180, cancel)
    }

    fn boot_once(&mut self, recovery: bool, timeout: u64, cancel: &dyn Fn() -> bool) -> Result<()> {
        let version = Regex::new(BANNER)?;
        self.wire.reset()?;
        self.activity.waiting("Waiting for the bridge to start");
        let banner = self.read_until("In:    serial", timeout, cancel)?;
        ensure!(
            banner.lines().any(|s| version.is_match(s)) && !banner.contains("fdisk read"),
            "Unexpected board version or missed boot window."
        );
        self.wire.send(b" ")?;
        self.activity.doing("Checking the bootloader settings");
        self.read_until(PROMPT, 8, &|| false)?;
        self.check_environment(BOOTARGS)?;
        let part = if recovery { 7 } else { 6 };
        // Temporary environment for this boot only. Never persist boot arguments.
        let args = BOOTARGS
            .replace("console=null", "console=ttyS0,115200n8")
            .replace("init=/linuxrc", "init=/bin/sh")
            .replace("mmcblk0p6", &format!("mmcblk0p{part}"))
            + " devtmpfs.mount=1";
        self.uboot(&format!("setenv bootargs {args}"))?;
        self.check_environment(&args)?;
        self.wire.send(b"run bootcmd\r")?;
        self.activity
            .waiting("Waiting for the signed kernel to start");
        let boot = self.read_until("\n/ # ", 60, &|| false)?;
        let mut remaining = boot.as_str();
        for marker in [
            AUTHENTICATED,
            "Starting kernel ...",
            &format!("Kernel command line: {args}\n"),
            &format!("VFS: Mounted root (squashfs filesystem) readonly on device 179:{part}."),
            "devtmpfs: mounted",
            "Run /bin/sh as init process",
        ] {
            remaining = remaining
                .split_once(marker)
                .context("Unconfirmed kernel authentication or read-only root.")?
                .1;
        }
        self.activity.done(if recovery {
            "Read-only recovery boot verified"
        } else {
            "Read-only system boot verified"
        });
        Ok(())
    }

    pub fn shell(&mut self, line: &str, timeout_secs: u64) -> Result<String> {
        ensure!(
            !line.is_empty() && line.bytes().all(|b| (32..=126).contains(&b)),
            "Expected one printable ASCII command."
        );
        // The echoed command wraps on this console. Neither output marker is
        // present literally in the echo, even when it spans several lines.
        let sep = if line.ends_with('&') { ' ' } else { ';' };
        let command = format!("echo BMT''BEGIN;{line}{sep}printf '\\nBMTEND=%d\\n' $?\r");
        self.wire.send(command.as_bytes())?;
        let output = self.read_until(r"BMTEND=[0-9]+\n/ # ", timeout_secs, &|| false)?;
        let (_, body) = output
            .split_once("\nBMTBEGIN\n")
            .context("Missing serial response frame.")?;
        let (body, status) = body
            .split_once("\nBMTEND=")
            .context("Incomplete serial response frame.")?;
        ensure!(
            status.starts_with("0\n/ # "),
            "The bridge rejected a maintenance check."
        );
        Ok(body.trim().to_owned())
    }

    fn run(&mut self, line: &str) -> Result<String> {
        self.shell(line, 10)
    }

    fn quiet_console(&mut self) -> Result<()> {
        // The first reply can overlap late kernel output. Never repeat a
        // mount or a write on a missing frame. Prove the postcondition with
        // a fresh, read-only exchange before continuing.
        if self.run("mount -t proc proc /proc && dmesg -n 3").is_err() {
            self.activity
                .doing("Verifying the initial console response");
        }
        ensure!(
            self.run(QUIET_CHECK).as_deref().ok() == Some("CHECKED"),
            crate::job::Notice("Could not verify the maintenance console after boot. Check the CH340 connection and retry from the power prompt.")
        );
        Ok(())
    }

    pub fn prepare(&mut self) -> Result<Ipv4Addr> {
        self.activity.doing("Verifying the maintenance console");
        self.quiet_console()?;
        self.activity.doing("Checking storage and preparing RAM");
        self.run("mount -t sysfs sysfs /sys")
            .map_err(|_| crate::job::Notice("Could not mount sysfs in maintenance. Check the serial connection and restart the installer."))?;
        self.run("grep -q '^/dev/root / squashfs ro,' /proc/mounts")?;
        ensure!(
            self.run("uname -r")? == "6.1.111-rt42",
            crate::job::Notice("This kernel does not match the Bridge-MT radio drivers.")
        );
        for (node, value) in [
            ("mmcblk0/size", "983040"),
            ("mmcblk0/mmcblk0p6/start", "60559"),
            ("mmcblk0/mmcblk0p6/size", "262337"),
            ("zram0/disksize", "0"),
        ] {
            ensure!(
                self.run(&format!("cat /sys/block/{node}"))? == value,
                "Unexpected storage layout."
            );
        }
        self.run("mount -t tmpfs -o size=320m tmpfs /tmp")?;
        self.activity.done("Storage checked and RAM ready");
        self.lease(false)
    }

    pub fn maintenance(&mut self) -> Result<Ipv4Addr> {
        // Only a read-only maintenance boot with p8 offline may restart here.
        self.activity
            .doing("Checking that the bridge can safely restart");
        self.run(concat!(
            "test \"$(cat /proc/1/comm)\" = sh && ",
            "grep -Eq ' 179:[67] / / ro,.* - squashfs ' /proc/self/mountinfo && ",
            "! grep -q ' 259:0 ' /proc/self/mountinfo"
        ))?;
        self.wire.send(b"reboot -f\r")?;
        self.boot_once(true, 60, &|| false)?;
        self.prepare()
    }

    fn lease(&mut self, factory: bool) -> Result<Ipv4Addr> {
        self.run("ip link set lo up")?;
        self.run("ifconfig eth0 up")?;
        self.run(concat!(
            "printf '%s\\n' '#!/bin/sh' '[ \"$1\" = bound ] || exit 0' ",
            "'ifconfig \"$interface\" \"$ip\" netmask \"$subnet\" up && echo \"$ip\" >/tmp/ip' ",
            ">/tmp/lease && chmod 700 /tmp/lease"
        ))?;
        let name = if factory {
            " -x hostname:bridge-mt-test"
        } else {
            ""
        };
        self.activity.waiting("Waiting for a wired DHCP address");
        self.shell(
            &format!("udhcpc -i eth0 -n -q -s /tmp/lease -T 2 -t 6{name}"),
            30,
        )?;
        let ip = lease_address(&self.run("cat /tmp/ip")?)?;
        self.activity.done("Ethernet address assigned");
        Ok(ip)
    }

    pub fn lease_factory(&mut self, mac: &str) -> Result<Ipv4Addr> {
        ensure!(valid_mac(mac), "Invalid factory Ethernet address.");
        self.activity.doing("Applying the factory Ethernet address");
        self.run("ifconfig eth0 down && ifconfig eth0 0.0.0.0 && ifconfig eth0 down")?;
        self.run(&format!("ip link set eth0 address {mac} && rm -f /tmp/ip"))?;
        ensure!(
            self.run("cat /sys/class/net/eth0/address")? == mac,
            "Factory Ethernet address mismatch."
        );
        self.lease(true)
    }

    pub fn check_volume(&mut self, identity: &str) -> Result<()> {
        self.activity
            .doing("Matching the data partition to the backup");
        let digest =
            self.run("dd if=/dev/mmcblk0p8 bs=1 skip=1128 count=16 2>/dev/null | sha256sum")?;
        ensure!(
            digest.split_whitespace().next() == Some(identity),
            "Backup belongs to a different data volume."
        );
        self.activity.done("Data partition identity verified");
        Ok(())
    }

    pub fn factory_macs(&mut self, identity: &str) -> Result<[String; 2]> {
        self.run(concat!(
            "grep -q ' 179:7 / / ro,.* - squashfs ' /proc/self/mountinfo && ",
            "test \"$(cat /proc/1/comm)\" = sh && ",
            "! grep -Eq ' (179:6|259:0) ' /proc/self/mountinfo && ",
            "test \"$(cat /sys/class/block/mmcblk0p8/start)\" = 372884 && ",
            "test \"$(cat /sys/class/block/mmcblk0p8/size)\" = 609274 && ",
            "! pidof tee-supplicant >/dev/null && ! pidof license_storage >/dev/null"
        ))?;
        self.check_volume(identity)?;
        self.activity
            .doing("Reading the factory Ethernet and Wi-Fi addresses");
        self.run("test -d /run && ! grep -q ' /run ' /proc/mounts && mount -t tmpfs -o size=1m,mode=700 tmpfs /run")?;
        // Always unwind mounts and the companion service, including on failure.
        let result = self.read_stock_addresses();
        self.run("umount /run")?;
        let pair = result?;
        self.activity.done("Both factory addresses verified");
        Ok(pair)
    }

    fn read_stock_addresses(&mut self) -> Result<[String; 2]> {
        self.run("mount -t ext4 -o ro,noload,nodev,nosuid,noexec /dev/mmcblk0p8 /data")?;
        let result = (|| {
            self.run(concat!(
                "grep -q ' 259:0 / /data ro,' /proc/self/mountinfo && ",
                "test -d /data/tee/fs && test ! -L /data/tee && test ! -L /data/tee/fs"
            ))?;
            self.run("test ! -e /data/bridgemax && test ! -L /data/bridgemax")?;
            self.run(
                "LD_LIBRARY_PATH=/usr/lib /usr/bin/tee-supplicant >/run/tee.log 2>&1 & supp=$!",
            )?;
            let pair = self.read_pair();
            self.run("kill \"$supp\" 2>/dev/null || true; sleep 1")?;
            pair
        })();
        self.run("umount /data && ! grep -q ' 259:0 ' /proc/self/mountinfo")?;
        result
    }

    fn read_pair(&mut self) -> Result<[String; 2]> {
        sleep(Duration::from_secs(1));
        self.run("kill -0 \"$supp\" && pidof tee-supplicant >/dev/null")?;
        let mut pair = [String::new(), String::new()];
        for (addr, field) in pair.iter_mut().zip(["sta_mac", "sap_mac"]) {
            self.run(&format!("LD_LIBRARY_PATH=/usr/lib /usr/bin/license_storage -r {field} >/run/read-mac 2>/dev/null & reader=$!"))?;
            for attempt in 1..=25 {
                sleep(Duration::from_millis(200));
                if self.run("pidof license_storage || true")?.is_empty() {
                    break;
                }
                if attempt == 25 {
                    self.run("kill \"$reader\" 2>/dev/null || true")?;
                    bail!("Factory address reader timed out.");
                }
            }
            *addr = self.run("cat /run/read-mac")?.to_ascii_lowercase();
            ensure!(valid_mac(addr), "Missing or invalid factory address.");
        }
        ensure!(
            pair[0] != pair[1],
            "Factory Ethernet and Wi-Fi addresses must differ."
        );
        Ok(pair)
    }

    pub fn restart(&mut self, build: Option<&str>) -> Result<Option<Ipv4Addr>> {
        self.wire.reset()?;
        self.wire.send(b"reboot -f\r")?;
        self.activity
            .waiting("Waiting for kernel authentication after restart");
        let boot = self.read_until(r"Starting kernel \.\.\.", 45, &|| false)?;
        ensure!(
            boot.contains(AUTHENTICATED),
            "Kernel authentication was not confirmed."
        );
        self.activity.done("Signed kernel started");
        let Some(build) = build else {
            return Ok(None);
        };
        self.activity
            .waiting("Waiting for SolioBridge to report its wired address");
        let pattern = r"Bridge-MT (?:DHCP|STATIC) eth0 ([0-9.]+)\n";
        let boot = self.read_until(pattern, 150, &|| false)?;
        ensure!(
            boot.contains(&format!(
                "BRIDGE_STOCK_ROOT build={build} kernel=6.1.111-rt42"
            )),
            "Installed firmware build marker missing."
        );
        let address = Regex::new(pattern)?
            .captures(&boot)
            .context("No boot address.")?;
        let ip = lease_address(&address[1])?;
        self.activity
            .done("Installed build and wired address confirmed");
        Ok(Some(ip))
    }
}

#[cfg(test)]
mod tests;
