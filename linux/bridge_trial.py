"""Try the Bridge-MT stock-kernel root in RAM over UART and trusted wired LAN."""

import argparse
from contextlib import suppress
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import secrets
from shlex import quote
import socket
import time

from bridge_clone import ROOT, replacement
from bridge_transfer import start_staging
from check_lan_boot import get


PUBLIC = Path(__file__).resolve().parents[1] / "firmware/root.squashfs"
PUBLIC_SHA256 = "03f84e339ffb923a6bcc0eeda0d2762bc0c19eabb63c00e30b607b5226a4a73e"
# Existing private recovery archives carry the earlier, reviewed transfer root.
ARCHIVED_SHA256 = "0901776ff29c6bb3a973154ba884b908d735cf4fa9e3cfc70ebdbb52799449fe"


BANNER = re.compile(
    rb"U-Boot [0-9]{4}\.[0-9]{2} \([A-Za-z]{3} [ 0-9][0-9] [0-9]{4} - "
    rb"[0-9]{2}:[0-9]{2}:[0-9]{2} [+-][0-9]{4}\), Build: jenkins-Bridge-MT-SDK-[0-9]{1,9}"
)
BOOTCMD = (
    "pwmled init 50 20 0; dcache on; fdisk -r 0:5 0x23000000 0 0x5000; "
    "sigauth 23000000 0x21000000; bootm 0x23000000;"
)
BOOTARGS = (
    "console=null root=/dev/mmcblk0p6 rootwait rootfstype=squashfs ro "
    "init=/linuxrc LX_MEM=0x1000000000,0x1FB00000 cma=2M mtdparts="
)


def adapters():
    from serial.tools.list_ports import comports

    return sorted(p.device for p in comports() if (p.vid, p.pid) == (0x1A86, 0x7523))


def open_port(port):
    import serial

    if port not in adapters():
        raise ValueError("Expected CH340 USB serial adapter missing")
    uart = serial.Serial(None, 115200, timeout=0.1, write_timeout=1)
    uart.dtr = uart.rts = False
    uart.port = port
    return uart


def load_image(path=ROOT):
    data = replacement(path)  # checks the manifest, size and XZ SquashFS header
    if len(data) % 4096:
        raise ValueError("zram requires a 4 KiB aligned image")
    return data


def load_public(path=PUBLIC):
    data = load_image(path)
    if hashlib.sha256(data).hexdigest() != PUBLIC_SHA256:
        raise ValueError("Expected the reviewed public firmware image")
    return data


def _check_transport(data: bytes) -> None:
    # Never rely on a filename or removable marker to protect a private root.
    if hashlib.sha256(data).hexdigest() not in (PUBLIC_SHA256, ARCHIVED_SHA256):
        raise ValueError("Only a reviewed public image can travel over plain TCP")


def load_transport(path: Path) -> bytes:
    data = load_image(path)
    _check_transport(data)
    return data


def send_image(ip, port, data):
    _check_transport(data)
    deadline = time.monotonic() + 10
    while True:
        try:
            conn = socket.create_connection((ip, port), timeout=2)
            break
        except OSError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.25)
    with conn:
        conn.settimeout(120)
        conn.sendall(data)
        conn.shutdown(socket.SHUT_WR)


def health(ip, build, timeout=150):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        reply = get(ip, 8082, "/health")
        if reply:
            state = json.loads(reply)
            if (
                not isinstance(state, dict)
                or state.get("system") != "Bridge-MT custom Linux"
                or state.get("build") != build
                or state.get("address") != ip
                or state.get("interface") != "eth0"
            ):
                raise ValueError("Health response does not match the mounted trial")
            if state.get("storage") == "p8":
                if state.get("gateway") == "Running" and state.get("broker") in ("Online", "External"):
                    return state
            elif state.get("gateway") == "Setup ready" and state.get("broker") == "Online":
                return state
        time.sleep(2)
    raise TimeoutError("Bridge did not report gateway and broker readiness")


class Console:
    def __init__(self, uart, *, bootstrap: bytes | None = None):
        self.uart = uart
        self.bootstrap = bootstrap

    def _read(self, pattern, timeout, stage, poll=None):
        # Keep serial contents in memory. Never print an environment or a shell log.
        data = bytearray()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline and len(data) < 256 * 1024:
            if poll:
                poll()
            data.extend(self.uart.read(max(1, self.uart.in_waiting)))
            if re.search(pattern, data):
                return bytes(data).replace(b"\r", b"")
        raise TimeoutError(f"Missing UART response during {stage}")

    def _send(self, data):
        if self.uart.write(data) != len(data):
            raise OSError("Short UART write")

    def _uboot(self, command):
        line = command.encode("ascii")
        self._send(line + b"\r")
        result = self._read(rb"\nSigmaStar # ", 5, "U-Boot command").splitlines()
        if result[0] != line or result[-1] != b"SigmaStar # ":
            raise ValueError("Unexpected U-Boot command echo or prompt")
        return result[1:-1]

    def _environment(self, args):
        if self._uboot("printenv bootargs bootcmd") != [
            f"bootargs={args}".encode(),
            f"bootcmd={BOOTCMD}".encode(),
        ]:
            raise ValueError("Unexpected boot arguments or boot command")

    def boot(self, timeout=180, recovery=False, *, waiting=None):
        """Interrupt one fresh boot. Recovery uses the second read-only root."""
        self.uart.reset_input_buffer()
        banner = self._read(rb"In:    serial", timeout, "fresh startup", waiting)
        if not any(map(BANNER.fullmatch, banner.splitlines())) or b"fdisk read" in banner:
            raise ValueError("Unexpected board version or missed boot window")
        self._send(b" ")
        self._read(rb"\nSigmaStar # ", 8, "autoboot interrupt")
        self._environment(BOOTARGS)
        part = 7 if recovery else 6
        args = (
            BOOTARGS.replace("console=null", "console=ttyS0,115200n8")
            .replace("init=/linuxrc", "init=/bin/sh")
            .replace("mmcblk0p6", f"mmcblk0p{part}")
            + " devtmpfs.mount=1"
        )
        self._uboot("setenv bootargs " + args)
        self._environment(args)
        self._send(b"run bootcmd\r")
        boot = self._read(rb"\n/ # ", 60, "Linux startup")
        for marker in (
            b"[U-Boot] Authenticate pass!",
            b"Starting kernel ...",
            f"Kernel command line: {args}\n".encode(),
            f"VFS: Mounted root (squashfs filesystem) readonly on device 179:{part}.".encode(),
            b"devtmpfs: mounted",
            b"Run /bin/sh as init process",
        ):
            _, found, boot = boot.partition(marker)
            if not found:
                raise ValueError("Unconfirmed kernel authentication or read-only root")

    def reboot(self, build: str | None = None) -> str | None:
        """Check kernel authentication and return the wired address for a custom root."""
        self.uart.reset_input_buffer()
        self._send(b"reboot -f\r")
        boot = self._read(rb"Starting kernel \.\.\.", 45, "normal boot")
        if b"[U-Boot] Authenticate pass!" not in boot:
            raise ValueError("Kernel authentication not confirmed")
        if build is None:
            return None
        address = rb"Bridge-MT (?:DHCP|STATIC) eth0 ([0-9.]+)\r*\n"
        state = self._read(address, 150, "wired address")
        if f"BRIDGE_STOCK_ROOT build={build} kernel=6.1.111-rt42".encode() not in state:
            raise ValueError("Missing custom root marker")
        return str(ipaddress.IPv4Address(re.search(address, state)[1].decode()))

    def shell(self, line: str, timeout: int = 10) -> str:
        """Run one checked line, including on an already-open maintenance prompt."""
        if not line.isascii() or not line.isprintable():
            raise ValueError("Expected one printable ASCII command")
        # ash wraps terminal echoes, so frame only the output. The literal
        # markers are absent from the transmitted line, even after wrapping.
        sep = " " if line.endswith("&") else ";"
        command = f"echo BMT''BEGIN;{line}{sep}printf '\\nBMTEND=%d\\n' $?\r"
        self._send(command.encode())
        raw = self._read(rb"BMTEND=\d+\r*\n/ # ", timeout, "Linux command")
        match = re.search(rb"\nBMTBEGIN\n(.*?)\nBMTEND=(\d+)\n/ # ", raw, re.S)
        if not match or match[2] != b"0":
            raise ValueError("Maintenance command failed or UART framing was lost")
        return match[1].decode("ascii", "replace").strip()

    def quiet_console(self):
        # A late kernel line can interrupt the first reply. Do not retry
        # the mount. Verify its effect with a distinct read-only response.
        with suppress(ValueError, TimeoutError):
            self.shell("mount -t proc proc /proc && dmesg -n 3")
        if self.shell(
            'test "$(cat /proc/1/comm)" = sh && '
            """test "$(grep -c '^proc /proc proc ' /proc/mounts)" = 1 && """
            "grep -q '^3[[:space:]]' /proc/sys/kernel/printk && "
            "grep -Eq ' 179:[67] / / ro,.* - squashfs ' /proc/self/mountinfo && "
            "! grep -q ' 259:0 ' /proc/self/mountinfo && echo CHECK''ED"
        ) != "CHECKED":
            raise ValueError("Unconfirmed maintenance console")

    def prepare(self):
        """Verify storage and configure only volatile mounts and a local LAN lease."""
        run = self.shell
        # Link and zram notifications can otherwise interleave with UART status.
        self.quiet_console()
        run("mount -t sysfs sysfs /sys")
        run("grep -q '^/dev/root / squashfs ro,' /proc/mounts")
        if run("uname -r") != "6.1.111-rt42":
            raise ValueError("Kernel does not match the Bridge-MT radio drivers")
        for node, expected in (
            ("mmcblk0/size", "983040"),
            ("mmcblk0/mmcblk0p6/start", "60559"),
            ("mmcblk0/mmcblk0p6/size", "262337"),
            ("zram0/disksize", "0"),
        ):
            if run(f"cat /sys/block/{node}") != expected:
                raise ValueError(f"Unexpected {node}")
        run("mount -t tmpfs -o size=320m tmpfs /tmp")
        return self.lease()

    def lease(self, *, factory_mac=None):
        run = self.shell
        if factory_mac is not None:
            if not re.fullmatch(r"[a-f0-9][048c](:[a-f0-9]{2}){5}", factory_mac) or factory_mac == "00:00:00:00:00:00":
                raise ValueError("Invalid factory MAC")
            run("ifconfig eth0 down && ifconfig eth0 0.0.0.0 && ifconfig eth0 down")
            run(f"ip link set eth0 address {factory_mac} && rm -f /tmp/ip")
            if run("cat /sys/class/net/eth0/address") != factory_mac:
                raise ValueError("Failed to apply the factory Ethernet address")
        run("ip link set lo up")
        run("ifconfig eth0 up")
        run(
            """printf '%s\\n' '#!/bin/sh' '[ "$1" = bound ] || exit 0' """
            """'ifconfig "$interface" "$ip" netmask "$subnet" up && echo "$ip" >/tmp/ip' """
            ">/tmp/lease && chmod 700 /tmp/lease"
        )
        name = " -x hostname:bridge-mt-test" if factory_mac else ""
        run(f"udhcpc -i eth0 -n -q -s /tmp/lease -T 2 -t 6{name}", timeout=30)
        ip = ipaddress.IPv4Address(run("cat /tmp/ip"))
        if not ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_unspecified:
            raise ValueError("Expected a private IPv4 lease on the trusted LAN")
        return str(ip)

    def verify_digest(self, path: str, digest: str) -> None:
        if self.shell(f"sha256sum {quote(path)}", timeout=90).split() != [digest, path]:
            raise ValueError(f"SHA-256 mismatch on {path}")

    def upload(self, ip, data):
        """Receive into tmpfs. The one-shot listener must exit before verification."""
        run = self.shell
        run("grep -q ' /tmp tmpfs rw,' /proc/mounts")
        port = 49152 + secrets.randbelow(16384)
        run(f"nc -l -p {port} </dev/null >/tmp/bridge.sq & rx=$!")
        try:
            send_image(ip, port, data)
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline:
                size = int(run("wc -c </tmp/bridge.sq"))
                active = run(
                    'if kill -0 "$rx" 2>/dev/null; then echo yes; else echo no; fi'
                )
                if size == len(data) and active == "no":
                    break
                if size > len(data):
                    raise ValueError("Oversized upload")
                time.sleep(0.5)
            else:
                raise TimeoutError("Incomplete upload or listener still running")
        except BaseException:
            run('kill "$rx" 2>/dev/null || true')
            raise
        digest = hashlib.sha256(data).hexdigest()
        self.verify_digest("/tmp/bridge.sq", digest)
        return digest

    def mount_image(self, ip, data):
        if self.bootstrap is None and hashlib.sha256(data).hexdigest() != PUBLIC_SHA256:
            self.bootstrap = load_public()
        if self.bootstrap is None:
            digest = self.upload(ip, data)
        else:
            digest = self._private_upload(ip, data)
        return self._mount_received(len(data), digest)

    def _private_upload(self, ip, data):
        """Only the earlier, non-personalized RAM root travels over raw TCP."""
        if not self.bootstrap or self.bootstrap == data:
            raise ValueError("A separate public transfer image is required")
        public = self.upload(ip, self.bootstrap)
        self._mount_received(len(self.bootstrap), public)
        run = self.shell
        run("test ! -e /tmp/trial/etc/bridge-web")
        start_staging(self, ip, data)
        run("cp /tmp/trial/run/original /tmp/bridge.sq", timeout=60)
        digest = hashlib.sha256(data).hexdigest()
        self.verify_digest("/tmp/bridge.sq", digest)
        for subdir in ("/run", "/dev", "/sys", "/proc", ""):
            run("umount /tmp/trial" + subdir)
        run("rmdir /tmp/trial && echo 1 >/sys/block/zram0/reset")
        return digest

    def _mount_received(self, size, digest):
        run = self.shell
        run('test -b /dev/zram0 && test "$(cat /sys/block/zram0/disksize)" = 0')
        run(
            f"echo {size} >/sys/block/zram0/disksize && "
            "dd if=/tmp/bridge.sq of=/dev/zram0 bs=64k",
            timeout=90,
        )
        self.verify_digest("/dev/zram0", digest)
        run("mkdir /tmp/trial && mount -t squashfs -o ro /dev/zram0 /tmp/trial")
        run("test -f /tmp/trial/etc/bridge-stock-root")
        build = run("cat /tmp/trial/etc/bridge-hardware")
        if not re.fullmatch(r"bridge-mt-[0-9a-f]{12}", build):
            raise ValueError("Unexpected trial build identifier")
        return build

    def start_trial(self, ip, data):
        build = self.mount_image(ip, data)
        self.shell("umask 022; chroot /tmp/trial /linuxrc </dev/null >/tmp/trial.log 2>&1 &")
        if self.bootstrap is not None:
            # The personalized MAC can give eth0 a different lease from recovery.
            lease = self.shell(
                "for i in $(seq 1 60); do test ! -s /tmp/trial/run/lease-eth0 || break; "
                "sleep 1; done; cat /tmp/trial/run/lease-eth0",
                timeout=70,
            )
            # The chroot reports its build and DHCP lease on this same UART.
            # Accept just the file output, with optional known boot notices.
            lines = [
                line for line in lease.splitlines()
                if line != f"BRIDGE_STOCK_ROOT build={build} kernel=6.1.111-rt42"
                and not re.fullmatch(r"Bridge-MT DHCP eth0 [0-9.]+", line)
            ]
            if len(lines) != 1:
                raise ValueError("Ambiguous Ethernet lease in RAM trial")
            ip = str(ipaddress.IPv4Address(lines[0]))
        return health(ip, build)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", help="CH340 UART, e.g. COM3 or /dev/ttyUSB0")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--published", action="store_true", help="try the bundled public image")
    mode.add_argument("--ethernet", type=Path, help="try a personalized archive under p7 in RAM")
    mode.add_argument("--verify-public", type=Path, help="check a public image offline and exit")
    args = parser.parse_args()
    try:
        if args.verify_public:
            load_public(args.verify_public)
            print("Public Bridge-MT image and manifest verified.")
            return
        if not args.port:
            parser.error("--port is required for a hardware trial")
        bootstrap = None
        if args.ethernet:
            bootstrap = load_transport(args.ethernet / "transport/root.squashfs")
            data = load_image(args.ethernet / "release/root.squashfs")
        else:
            data = load_public() if args.published else load_image()
        with open_port(args.port) as uart:
            board = Console(uart, bootstrap=bootstrap)
            print(
                "Connect trusted Ethernet and power-cycle the bridge now.", flush=True
            )
            board.boot(recovery=bool(args.ethernet))
            root = "p7" if args.ethernet else "p6"
            print(f"Authenticated kernel and read-only {root} confirmed.", flush=True)
            ip = board.prepare()
            print(f"Sending {len(data)} bytes to {ip} for a RAM trial.", flush=True)
            state = board.start_trial(ip, data)
        print(f"{state['build']} ready at http://{state['address']}:8082/health")
        if args.ethernet:
            print("RAM only. Test the HTTPS pages before the next power cycle.")
        else:
            print("Keep power connected for backup. A restart ends the RAM trial.")
    except (OSError, ValueError) as exc:
        raise SystemExit(f"RAM trial stopped. Power-cycle to restart normally. {exc}") from None


if __name__ == "__main__":
    main()
