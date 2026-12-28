"""Install Bridge-MT p6, preserve persistent data, or restore stock p8 and p6."""

import argparse
from dataclasses import dataclass
import hashlib
import ipaddress
from pathlib import Path
import re
import stat

import bridge_data as data
from bridge_backup import RUN, channel, stage_file, stage_helper
from bridge_clone import OFFSET, SIZE, check_kernel, check_layout, squashfs
from bridge_trial import Console, health, load_image, load_public, open_port
from verify_backup import verify


@dataclass(frozen=True, repr=False)
class Plan:
    custom: bytes
    original: bytes
    script: bytes
    live_data: bool = False


def stock_hash(folder):
    first, second = folder / "first.img", folder / "second.img"
    digest = verify(first, second, SIZE)
    manifest = folder / "SHA256SUMS"
    if not stat.S_ISREG(manifest.lstat().st_mode):
        raise ValueError("Expected a regular backup manifest")
    if manifest.read_text(encoding="ascii").splitlines() != [
        f"{digest}  first.img",
        f"{digest}  second.img",
    ]:
        raise ValueError("Both backup hashes must match the capture manifest")
    return digest


def plan(folder, previous=None, *, current_data=None):
    """Derive both installed disk states from a single verified stock capture."""
    private = (folder / "release/PRIVATE").exists() or (folder / "access").exists()
    if private and not (folder / "transport/root.squashfs").is_file():
        raise ValueError("Private release requires its public transfer image")
    stock = stock_hash(folder)
    if current_data is not None:
        if not data.persistent(folder) or current_data.stat().st_size != data.LENGTH:
            raise ValueError("Expected a complete data snapshot for this release")
    custom = load_image(folder / "release/root.squashfs")
    installed = b""
    if previous is not None:
        if stock_hash(previous) != stock:
            raise ValueError("The releases must share the same stock disk image")
        installed = load_image(previous / "release/root.squashfs")
        # A standalone restore from the latest archive must cover every
        # byte ever replaced. Never append private stock data to the upload.
        if len(installed) > len(custom):
            raise ValueError(
                "Restore stock from the previous archive before installing a shorter release"
            )
        if installed == custom:
            raise ValueError("Previous and new releases are identical")

    with (folder / "first.img").open("rb") as disk:
        check_layout(disk)
        check_kernel(disk)
        disk.seek(0)
        outside = hashlib.sha256(disk.read(OFFSET))
        original = disk.read(len(custom))
        if len(original) != len(custom) or squashfs(original) != (6180, 81089774):
            raise ValueError("Unexpected stock p6")
        modified = outside.copy()
        modified.update(custom)
        untouched = outside.copy()
        untouched.update(original)
        current = untouched.copy()
        if installed:
            current = outside.copy()
            current.update(installed)
            current.update(memoryview(original)[len(installed) :])
        states = [outside, modified, current]
        if current_data is not None:
            # Keep the original raw digest independent of the live comparison.
            # Only the exact sectors comprising p8 can vary after first boot.
            before_data = data.START - disk.tell()
            if before_data < 0:
                raise ValueError("Overlapping partitions")
            for _ in range(0, before_data, 1024**2):
                part = disk.read(min(data.START - disk.tell(), 1024**2))
                for h in [untouched, *states]:
                    h.update(part)
            with current_data.open("rb") as live:
                for pos in range(0, data.LENGTH, 1024**2):
                    size = min(data.LENGTH - pos, 1024**2)
                    original_data, actual = disk.read(size), live.read(size)
                    if len(original_data) != size or len(actual) != size:
                        raise ValueError("Short read on p8")
                    untouched.update(original_data)
                    for h in states:
                        h.update(actual)
        while chunk := disk.read(1024**2):
            untouched.update(chunk)
            for h in states:
                h.update(chunk)
    if untouched.hexdigest() != stock:
        raise ValueError("Backup changed during staging")
    script = Path(__file__).with_name("p6-write.sh").read_text(encoding="ascii")
    for token, value in {
        "OLD_DISK": current.hexdigest(),
        "NEW_DISK": modified.hexdigest(),
        "STOCK_DISK": stock,
        "OUTSIDE": outside.hexdigest(),
        "ORIGINAL": hashlib.sha256(original).hexdigest(),
        "CUSTOM": hashlib.sha256(custom).hexdigest(),
        "BLOCKS": str(len(custom) // 4096),
    }.items():
        script = script.replace(f"@{token}@", value)
    if "@" in script:
        raise ValueError("Unexpected template variable")
    return Plan(custom, original, script.encode("ascii"), current_data is not None)


def stage(board, ip, job):
    # The new root supplies Node for TLS. Do not start any gateway services.
    build = board.mount_image(ip, job.custom)
    for fs, subdir in [
        ("proc", "proc"),
        ("sysfs", "sys"),
        ("devtmpfs", "dev"),
        ("tmpfs -o size=140m,mode=700", "run"),
    ]:
        board.shell(f"mount -t {fs} none /tmp/trial/{subdir}")
    stage_helper(board)
    with channel(board, ip, "stage") as conn:
        conn.sendall(job.original)
        conn.unwrap().close()
    board._verify(f"{RUN}/original", hashlib.sha256(job.original).hexdigest())
    return build


def execute(board, job, action):
    if action not in ("check", "check-restore", "install", "restore"):
        raise ValueError("Unknown action")
    if action == "restore" and job.live_data:
        raise ValueError("Restore p8 first and verify against the original stock plan")
    stage_file(board, job.script, "/tmp/p6.sh")
    print(
        f"Checking disk and RAM payloads for {action}. Keep power connected.",
        flush=True,
    )
    result = board.shell(f"sh /tmp/p6.sh {action}", timeout=300)
    if "BRIDGE_P6_READY" not in result.splitlines():
        raise ValueError("Missing recovery checks")
    if action in ("install", "restore"):
        if "BRIDGE_DISK_VERIFIED" not in result.splitlines():
            raise ValueError("Whole disk readback not confirmed")
        print("All 503,316,480 bytes match the expected disk SHA-256.", flush=True)
    else:
        print("Checks passed. Nothing written to SD NAND.")


def _check_volume(folder, saved):
    if data.identity(saved) != data.identity(folder / "first.img", data.START):
        raise ValueError("Live data volume does not match the stock capture")


def _check_restore(board, folder, job, saved):
    # Bind the protected regions to the exact snapshot and staged payloads.
    # The p6 prefix itself can be partially written after an interrupted install.
    live = plan(folder, current_data=saved) if saved is not None else job
    execute(board, live, "check-restore")
    if saved is not None:
        _check_volume(folder, saved)


def rehearse_restore(board, ip, folder, job) -> Path | None:
    """Save live data and rehearse all changed extents without writing to flash."""
    saved = data.snapshot(board, ip, folder) if data.persistent(folder) else None
    _check_restore(board, folder, job, saved)
    if saved is not None:
        data.recover(board, ip, folder, saved)
    return saved


def _write_restore(board, ip, folder, job, saved):
    if saved is not None:
        # recover rechecks the mount guard, archive and live snapshot, then
        # verifies each changed extent before and after writing it.
        data.recover(board, ip, folder, saved, write=True)
    # Recheck every byte outside the prefix against factory bytes, including p8.
    execute(board, job, "restore")


def finish_restore(board, ip, folder, job, saved):
    """Revalidate the staged job after the user confirms the destructive step."""
    if data.persistent(folder) != (saved is not None) or plan(folder) != job:
        raise ValueError("The recovery archive changed after rehearsal")
    data.guard(board)
    _check_restore(board, folder, job, saved)
    _write_restore(board, ip, folder, job, saved)


def run_staged(board, ip, folder, previous, job, action):
    """After first persistent boot, treat live p8 as data, never as stock."""
    if not data.persistent(folder):
        if previous and data.persistent(previous):
            raise ValueError("A persistent upgrade needs a persistent release archive")
        return execute(board, job, action)
    if action in ("restore", "check-restore"):
        saved = rehearse_restore(board, ip, folder, job)
        if action == "restore":
            # The CLI received --restore up front. There is no confirmation gap.
            _write_restore(board, ip, folder, job, saved)
        return
    if not (previous and data.persistent(previous)):
        # First use: p8 must still be byte-for-byte identical to both stock reads.
        data.guard(board)
        return execute(board, job, action)
    saved = data.snapshot(board, ip, folder)
    _check_volume(folder, saved)
    execute(board, plan(folder, previous, current_data=saved), action)


def restart(board, build=None):
    board.uart.reset_input_buffer()
    board.uart.write(b"reboot -f\r")
    boot = board._read(rb"Starting kernel \.\.\.", 45, "normal boot")
    if b"[U-Boot] Authenticate pass!" not in boot:
        raise ValueError("Kernel authentication not confirmed")
    if build is None:
        print("Factory kernel started. Check the stock console after startup.")
        return
    state = board._read(rb"Bridge-MT (?:DHCP|STATIC) eth0 [0-9.]+\r*\n", 150, "wired address")
    if f"BRIDGE_STOCK_ROOT build={build} kernel=6.1.111-rt42".encode() not in state:
        raise ValueError("Missing custom root marker")
    ip = str(
        ipaddress.IPv4Address(
            re.search(rb"Bridge-MT (?:DHCP|STATIC) eth0 ([0-9.]+)", state)[1].decode()
        )
    )
    print(f"Booted {build} at http://{ip}:8082/health", flush=True)
    result = health(ip, build)
    print(result["gateway"], "MQTT", result["broker"])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, help="CH340 UART, e.g. COM3 or /dev/ttyUSB0")
    parser.add_argument(
        "backup", type=Path, help="private folder from bridge_backup.py"
    )
    parser.add_argument(
        "--previous",
        type=Path,
        metavar="BACKUP_FOLDER",
        help="expect this installed release for check/install. Restore always uses stock bytes from the latest archive",
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--install", action="store_true", help="replace p6 prefix and reboot"
    )
    group.add_argument(
        "--restore", action="store_true", help="save current p8, restore stock data and p6, reboot"
    )
    group.add_argument(
        "--check-restore", action="store_true", help="rehearse rollback without writing"
    )
    args = parser.parse_args()
    action = "check"
    if args.install:
        action = "install"
    elif args.restore:
        action = "restore"
    elif args.check_restore:
        action = "check-restore"
    if args.previous and action in ("restore", "check-restore"):
        parser.error("Use only the latest archive for stock recovery")
    job = plan(args.backup, previous=args.previous)
    transport = args.backup / "transport/root.squashfs"
    bootstrap = load_public(transport) if transport.exists() else None
    with open_port(args.port) as uart:
        board = Console(uart)
        print(
            f"Mode {action}. Connect wired LAN and power-cycle the bridge now.",
            flush=True,
        )
        board.boot(recovery=True)
        ip = board.prepare()
        board.bootstrap = bootstrap
        print("Read-only recovery boot confirmed. Staging both payloads.", flush=True)
        build = stage(board, ip, job)
        run_staged(board, ip, args.backup, args.previous, job, action)
        if action in ("install", "restore"):
            restart(board, build if action == "install" else None)


if __name__ == "__main__":
    main()
