"""Install SolioBridge on stock hardware or restore a verified SONOFF archive."""

from dataclasses import dataclass
import hashlib
from pathlib import Path
import shutil
import ssl
import sys
import tempfile
import threading
import time

import bridge_backup as backup
import bridge_data as data
import bridge_flash as flash
import bridge_macs as macs
import bridge_trial as trial
import installer_build as build
import installer_bundle as bundle
import installer_web as web


STEPS = (
    "Check this PC",
    "Connect bridge",
    "Back up stock",
    "Build firmware",
    "Test in RAM",
    "Check rollback",
    "Flash system",
    "Verify reboot",
)
HINTS = (
    "Check the builder, project files and available storage.",
    "Check the CH340 wiring, Ethernet, DHCP and board version. Close other serial tools.",
    "The stock backup could not be verified. Check Ethernet, free space and the original SONOFF version.",
    "Check the factory address reader, original data volume and wired DHCP lease.",
    "The RAM trial failed. Check the wired link, DHCP reservation and bridge button.",
    "The staged files or disk state failed recovery checks. Keep the archives and review the board version.",
    "Write or readback could not be confirmed. Keep the bridge powered and use the recovery guide.",
    "The disk passed readback. Check Ethernet and the router lease before starting setup.",
)


class Stop(RuntimeError):
    """Only trusted, user-facing text. Do not display raw UART or command errors."""


class Cancelled(Stop):
    pass


@dataclass(frozen=True)
class Progress:
    step: int
    title: str
    message: str
    action: bool = False
    percent: int | None = None


@dataclass(frozen=True)
class Result:
    address: str
    gateway: str
    fingerprint: str


def check_transport():
    if sys.version_info < (3, 13) or not getattr(ssl, "HAS_PSK", False):
        raise Stop("Use Python 3.13 or newer with OpenSSL PSK support.")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.set_ciphers("ECDHE-PSK-CHACHA20-POLY1305")


def preflight(root: Path, builder: str):
    check_transport()
    if any(not (root / f).is_file() for f in bundle.INPUTS):
        raise Stop("Missing installer files. Use the complete release or a fresh checkout.")
    base = root / "dev/local-backups"
    if base.resolve() != base:
        raise Stop("Use a local project folder without a redirected dev/local-backups directory.")
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    if shutil.disk_usage(base).free < 3 * 1024**3:
        raise Stop("Free at least 3 GiB on the drive that holds the private backups.")
    with tempfile.TemporaryFile(dir=base):
        pass
    public = trial.load_public(root / "firmware/root.squashfs")
    build.preflight(builder, root)
    return public


def maintenance(previous):
    # Only reboot our temporary chroot on a read-only root. Never reboot from
    # a running installed OS or with the persistent data partition mounted.
    previous.shell(
        'test "$(cat /proc/1/comm)" = sh && '
        "grep -Eq ' 179:[67] / / ro,.* - squashfs ' /proc/self/mountinfo && "
        "! grep -q ' 259:0 ' /proc/self/mountinfo"
    )
    previous._send(b"reboot -f\r")
    board = trial.Console(previous.uart)
    board.boot(timeout=60, recovery=True)
    return board, board.prepare()


class Session:
    def __init__(self, port, notify):
        self.port = port
        self.notify = notify
        self.folder = None
        self.step = 0
        self._lock = threading.Lock()
        self._cancel = False
        self.locked = False
        self.verified = False

    def cancel(self):
        # Serialize cancellation with the single transition that permits writes.
        with self._lock:
            if self.locked:
                return False
            self._cancel = True
            return True

    def checkpoint(self):
        if self._cancel:
            raise Cancelled("Cancelled before flashing. No firmware was written.")

    def show(self, step, title, message, **kwargs):
        self.checkpoint()
        self.step = step
        self.notify(Progress(step, title, message, **kwargs))

    def lock_for_write(self):
        with self._lock:
            self.checkpoint()
            self.locked = True


class Install(Session):
    def __init__(self, port, builder, notify):
        super().__init__(port, notify)
        self.builder = builder

    def run(self):
        self.show(
            0,
            "Checking this PC",
            "Verifying the public image, disk space and Linux build packages.",
        )
        root = bundle.workspace()
        public = preflight(root, self.builder)
        self.checkpoint()
        if self.port not in trial.adapters():
            raise Stop("The selected CH340 is missing. Reconnect it and refresh the adapter list.")
        self.step = 1
        with trial.open_port(self.port) as uart:
            stamp = time.strftime("install-%Y%m%d-%H%M%S-")
            self.folder = Path(tempfile.mkdtemp(prefix=stamp, dir=root / "dev/local-backups"))
            stock, release = self.folder / "stock", self.folder / "release"
            board = trial.Console(uart)
            self.show(
                1,
                "Power-cycle the bridge",
                "Unplug only USB-C power for five seconds, then reconnect it. Leave Ethernet and the CH340 attached.",
                action=True,
            )
            board.boot(waiting=self.checkpoint)
            self.show(
                1,
                "Checking the factory system",
                "Keep power connected. The installer will handle the remaining restarts.",
            )
            ip = board.prepare()
            if (
                board.shell(
                    "if test -e /etc/bridge-stock-root; then echo installed; else echo stock; fi"
                )
                != "stock"
            ):
                raise Stop(
                    "SolioBridge is already installed. Use its private release archive and the upgrade guide."
                )
            state = board.start_trial(ip, public)
            # The pinned transport reports gateway and broker only. capture()
            # checks the RAM mounts over UART before reading a single sector.
            if (
                state["build"] != "bridge-mt-c405809beee0"
                or state["gateway"] != "Setup ready"
                or state["broker"] != "Online"
            ):
                raise Stop("The public RAM trial did not reach the expected temporary setup state.")
            self.show(2, "Creating two backups", "Starting the encrypted transfer over Ethernet.")
            last = None

            def progress(n, done, total):
                nonlocal last
                percent = done * 100 // total
                if last != (n, percent):
                    self.show(
                        2,
                        f"Reading backup {n} of 2",
                        f"{done // 2**20} of {total // 2**20} MiB received over Ethernet.",
                        percent=percent,
                    )
                    last = (n, percent)

            backup.capture(
                board, ip, root / "firmware/root.squashfs", folder=stock, progress=progress
            )
            self.show(
                2,
                "Verifying both copies",
                "Checking the stock disk layout, signed kernel and original system partition.",
            )
            digest = flash.stock_hash(stock)
            flash.plan(stock)
            data.identity(stock / "first.img", data.START)
            self.show(
                3,
                "Reading factory identity",
                "Restarting into read-only maintenance to get this bridge’s network addresses.",
            )
            board, _ = maintenance(board)
            pair = macs.save(board, stock, digest, first_install=True)
            ip = board.lease(factory_mac=pair["eth0"])
            self.show(
                3,
                "Building your firmware",
                "Preparing the wireless drivers, voice prompts and a unique HTTPS certificate.",
            )
            build.prepare(self.builder, root, stock, release, ip)
            access = release / "access"
            if (
                not (release / "release/PRIVATE").is_file()
                or not data.persistent(release)
                or flash.stock_hash(release) != digest
                or (access / "password.txt").exists()
                or any(
                    (access / dev).read_text("ascii").strip() != value
                    for dev, value in pair.items()
                )
            ):
                raise Stop(
                    "The private archive does not match the verified bridge. No write was attempted."
                )
            job = flash.plan(release)
            board.bootstrap = trial.load_public(release / "transport/root.squashfs")
            cert = ssl.PEM_cert_to_DER_cert((access / "cert.pem").read_text("ascii"))
            fingerprint = hashlib.sha256(cert).digest().hex(":").upper()
            if (access / "fingerprint.txt").read_text("ascii").splitlines() != [
                "Certificate SHA-256",
                fingerprint,
            ]:
                raise Stop("The release certificate does not match the recorded fingerprint.")
            bundle.save_tools(root, release)
            self.show(
                4,
                "Starting the RAM trial",
                "Testing your personalized image before changing the device.",
            )
            state = board.start_trial(ip, job.custom)
            if state["storage"] != "temporary" or state["address"] != ip:
                raise Stop(
                    "The RAM trial changed address or storage. Reserve the Ethernet lease and check the archive."
                )
            board.shell(
                "! grep -Eq ' (179:6|259:0) ' /proc/self/mountinfo && "
                "grep -q ' /tmp/trial/data tmpfs ' /proc/mounts"
            )
            for dev in ("eth0", "wlan0"):
                if board.shell(f"cat /sys/class/net/{dev}/address") != pair[dev]:
                    raise Stop("The RAM trial could not verify both factory network addresses.")
            web.verify_trial(
                ip,
                access,
                lambda message: self.show(4, "Tap the bridge button", message, action=True),
            )
            self.show(
                5,
                "Preparing recovery",
                "Staging the exact tested image and original partition data in RAM.",
            )
            board, address = maintenance(board)
            board.bootstrap = trial.load_public(release / "transport/root.squashfs")
            if flash.stage(board, address, job) != state["build"]:
                raise Stop("The staged firmware differs from the tested build.")
            self.show(
                5,
                "Rehearsing rollback",
                "Checking the original bytes and all protected regions without writing.",
            )
            data.guard(board)
            # This is stock only. The first installation must match every
            # original byte including p8. No live-data exception or p8 writer.
            flash.execute(board, job, "check-restore")
            self.show(
                5,
                "Checking the complete disk",
                "Ensuring the live disk still matches both factory backups.",
            )
            flash.run_staged(board, address, release, None, job, "check")
            if not data.persistent(release) or flash.plan(release) != job:
                raise Stop("The private release or backups changed during testing.")
            self.lock_for_write()
            self.show(
                6,
                "Writing partition 6",
                "Keep power, Ethernet and the CH340 connected. Verifying all 480 MiB after the write.",
            )
            flash.run_staged(board, address, release, None, job, "install")
            self.verified = True
            self.show(
                7,
                "Verifying the installed system",
                "Waiting for a normal boot, persistent storage, MQTT and both HTTPS services.",
            )
            live = flash.restart(board, state["build"])
            if (
                live["storage"] != "p8"
                or live["broker"] != "Online"
                or live["gateway"] not in ("Running", "Setup ready")
            ):
                raise Stop(
                    "Disk verified. Check the installed gateway and persistent storage before setup."
                )
            web.verify_installed(live["address"], access)
            return Result(live["address"], live["gateway"], fingerprint)


RESTORE_STEPS = (
    "Check archive",
    "Connect bridge",
    "Verify identity",
    "Load recovery",
    "Save current data",
    "Confirm restore",
    "Restore SONOFF",
    "Verify reboot",
)
RESTORE_HINTS = (
    "Check the latest private release archive. Both original disk images, their checksums, release and transport are required.",
    HINTS[1],
    "Board identity check failed. Only use this bridge’s own archive.",
    "Recovery staging failed. Check Ethernet, power and the latest private release.",
    "The live disk or rollback check failed. Keep every snapshot and verify the selected archive.",
    "Recovery stopped at the confirmation step.",
    HINTS[6],
    "The original disk matched. The signed kernel startup was not confirmed over UART.",
)


@dataclass(frozen=True)
class Restored:
    snapshot: Path


def recovery_archive(folder):
    """Accept an installer run folder or a manually prepared device archive."""
    folder = Path(folder).resolve(strict=True)
    if (folder / "release/first.img").is_file():
        folder = folder / "release"
    if not (folder / "release/PRIVATE").is_file() or not data.persistent(folder):
        raise Stop(
            "Select the latest installation folder with its personalized release. A stock capture alone is insufficient."
        )
    if shutil.disk_usage(folder).free < data.LENGTH + 64 * 1024**2:
        raise Stop("Free at least 362 MiB beside this archive for a current data snapshot.")
    with tempfile.TemporaryFile(dir=folder):
        pass
    return folder, trial.load_public(folder / "transport/root.squashfs"), flash.plan(folder)


class Restore(Session):
    """A read-only rehearsal cannot turn into a restore without a fresh approval."""

    def __init__(self, port, archive, notify):
        super().__init__(port, notify)
        self.archive = archive
        self.approved = threading.Event()
        self.snapshot = None

    def confirm(self):
        with self._lock:
            if self.step != 5 or self._cancel or self.locked or self.snapshot is None:
                return False
            self.approved.set()
            return True

    def run(self):
        self.show(
            0,
            "Verifying the SONOFF archive",
            "Checking both disk copies, the firmware and the recovery files. No Linux builder is needed.",
        )
        check_transport()
        folder, public, job = recovery_archive(self.archive)
        self.checkpoint()
        self.step = 1
        with trial.open_port(self.port) as uart:
            self.folder = folder
            board = trial.Console(uart)
            self.show(
                1,
                "Power-cycle the bridge",
                "Unplug only USB-C for five seconds and reconnect it. Keep Ethernet and the CH340 attached.",
                action=True,
            )
            board.boot(recovery=True, waiting=self.checkpoint)
            self.show(
                2,
                "Matching the bridge",
                "Checking the unmounted data volume against this archive before transferring firmware.",
            )
            ip = board.prepare()
            data.check_volume(board, data.identity(folder / "first.img", data.START))
            self.show(
                3,
                "Loading recovery in RAM",
                "Staging the original system bytes over encrypted Ethernet.",
            )
            board.bootstrap = public
            flash.stage(board, ip, job)
            self.show(
                4,
                "Backing up current data",
                "Saving partition 8 and checking every changed region. The device is still read-only.",
            )
            self.snapshot = flash.rehearse_restore(board, ip, folder, job)
            if self.snapshot is None:
                raise Stop("Current data could not be archived. Recovery stopped.")
            self.show(
                5,
                "Restore original SONOFF?",
                "This replaces the SolioBridge system and all current settings with the original backup. The separate Zigbee coordinator keeps its state.",
                action=True,
            )
            deadline = time.monotonic() + 600
            while not self.approved.wait(0.2):
                self.checkpoint()
                if time.monotonic() >= deadline:
                    raise Cancelled("Confirmation expired. No firmware or settings were written.")
            self.lock_for_write()
            self.show(
                6,
                "Restoring SONOFF",
                "Keep power connected. Rechecking the archive, restoring partitions 8 and 6, then verifying all 480 MiB.",
            )
            flash.finish_restore(board, ip, folder, job, self.snapshot)
            self.verified = True
            self.show(
                7,
                "Starting the factory kernel",
                "The whole disk matches the original stock capture. Checking kernel authentication.",
            )
            flash.restart(board)
            return Restored(self.snapshot)
