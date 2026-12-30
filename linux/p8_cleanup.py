"""Audit a Bridge-MT cache. Remove only the stock-matching downloaded OTA on request."""

import argparse
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import subprocess
import tarfile
import tempfile
import zlib

import bridge_data as data
import bridge_flash as flash
from bridge_backup import stage_file
from bridge_clone import PRIMARY, SECTOR, squashfs
from bridge_trial import Console, load_public, open_port


CACHE = "/.bridge/ota/downloaded/SStarOta.bin.gz"
# Outer size -> (gzip member size, p6 image size). Only these two stock
# downloads have been inspected. This is a geometric check, not authentication.
CACHE_LAYOUT = {
    98_022_215: (98_007_687, 83_623_936),
    100_906_980: (100_892_092, 86_511_616),
}
CLEANER = Path(__file__).with_name("p8-cleanup.sh")


def archive_path(path):
    """Resolve the same two backup layouts as the desktop restore action."""
    folder = path / "release" if (path / "release/first.img").is_file() else path
    if not all((folder / "release" / marker).is_file() for marker in ("PRIVATE", "PERSISTENT")):
        raise ValueError("Select the installer backup or the installed private release archive")
    return folder


def inspect(image, request):
    # All requests are constants or use decimal inode numbers, never arbitrary
    # file names from the volume. Keep private file contents out of the console.
    result = subprocess.run(
        ["debugfs", "-R", request, image.resolve()], capture_output=True, timeout=90,
        env={**os.environ, "LC_ALL": "C"},
    )
    if result.returncode or len(result.stderr.splitlines()) != 1 or not result.stderr.startswith(b"debugfs "):
        raise ValueError("Could not verify a required p8 entry")
    return result.stdout


def inode(image, path, kind):
    info = inspect(image, "stat " + path)
    match = re.match(rb"Inode:\s+(\d+)\s+Type:\s+([a-z]+)\s", info)
    if not match or match[2] != kind:
        raise ValueError("Unexpected p8 file type")
    return match[1].decode("ascii"), info


def cached_file(image):
    for path in ["/.bridge", "/.bridge/ota", "/.bridge/ota/downloaded"]:
        inode(image, path, b"directory")
    number, info = inode(image, CACHE, b"regular")
    size = re.search(rb"\sSize:\s+([0-9]+)\s", info)
    if not (re.search(rb"\nLinks:\s+1\s", info) and re.search(rb"\nUser:\s+0\s", info)
            and size and int(size[1]) in CACHE_LAYOUT):
        raise ValueError("Unknown OTA cache or unsafe links")
    content = inspect(image, f"cat <{number}>")
    if len(content) != int(size[1]):
        raise ValueError("Incomplete OTA cache")
    return content


def verify_package(content, misc):
    """Inspect one bounded tar member in memory. Never unpack or execute its files."""
    if len(content) not in CACHE_LAYOUT or len(misc) != 655_360:
        raise ValueError("Unexpected OTA package or p3 size")
    packed, root_size = CACHE_LAYOUT[len(content)]
    images = (
        (b"misc.fwfs", b"p3", 1, len(misc)),
        (b"rootfs.sqfs", b"p6", 1, root_size),
        (b"rootfs_recovery.sqfs", b"p7", 2, 14_331_904),
    )
    total = sum(size for _, _, _, size in images)
    core_size = 128 + len(images) * 1640 + total
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(content)) as outer:
            member = tarfile.TarInfo.frombuf(outer.read(512), "utf-8", "strict")
            if not (member.isfile() and member.name == "SStarOta_core.bin.gz" and member.size == packed):
                raise ValueError("Unknown OTA tar member")
            inner = outer.read(packed)
            # End-of-archive records and the rest of the 10 KiB tar block.
            padding = 1024 + (-(512 + packed + 1024) % 10240)
            if len(inner) != packed or outer.read(padding + 1) != bytes(padding):
                raise ValueError("Unexpected OTA tar contents")
        with gzip.GzipFile(fileobj=io.BytesIO(inner)) as stream:
            core = stream.read(core_size + 1)
    except (OSError, EOFError, tarfile.TarError, zlib.error) as exc:
        raise ValueError("Invalid OTA compression or tar header") from exc
    if (len(core) != core_size or struct.unpack_from("<III", core, 32) != (1, 6, 3)
            or struct.unpack_from("<Q", core, 48)[0] != total):
        raise ValueError("Unknown OTA core header")
    offset = 128
    for name, part, mask, length in images:
        if (struct.unpack_from("<Q", core, offset + 16)[0] != length
                or not core.startswith(name + b"\0", offset + 24)
                or not core.startswith(part + b"\0", offset + 548)
                or struct.unpack_from("<I", core, offset + 1572)[0] != mask):
            raise ValueError("Unknown OTA image record")
        offset += 1640
        image = memoryview(core)[offset:offset + length]
        if part == b"p3":
            if image != misc:
                raise ValueError("OTA misc image differs from this bridge's stock p3")
        else:
            count, used = squashfs(image)
            if not count or not 96 <= used <= length or any(image[used:]):
                raise ValueError("Invalid OTA SquashFS")
        offset += length
    return hashlib.sha256(content).hexdigest()


def protected(image):
    # Recheck the file names, modes, owners, inodes and bytes of all three
    # protected trees. Only traverse directory entries by inode number.
    seen = set()
    fingerprint = hashlib.sha256()

    def tree(number):
        if number in seen:
            raise ValueError("Unexpected p8 directory cycle")
        seen.add(number)
        listing = inspect(image, f"ls -p <{number}>")
        if not listing.startswith(b"/" + number.encode() + b"/"):
            raise ValueError("Missing protected directory")
        fingerprint.update(listing)
        for line in listing.splitlines():
            if not line:
                continue
            fields = line.split(b"/")
            if len(fields) != 8 or not fields[1].isdigit():
                raise ValueError("Unexpected protected directory entry")
            if fields[5] in (b".", b"..") or fields[1] == b"0":
                continue
            child, mode = fields[1].decode("ascii"), int(fields[2], 8)
            if stat.S_ISDIR(mode):
                tree(child)
            elif stat.S_ISREG(mode):
                value = inspect(image, f"cat <{child}>")
                if len(value) != int(fields[6]):
                    raise ValueError("Incomplete protected file")
                fingerprint.update(hashlib.sha256(value).digest())
            else:
                raise ValueError("Unexpected special file in a protected directory")

    for name in ["/tee", "/tee/fs", "/.bridge-cube", "/.bridge-cube/data", "/bridgemax", "/bridgemax/app"]:
        number, _ = inode(image, name, b"directory")
        if name in ("/tee/fs", "/.bridge-cube/data", "/bridgemax"):
            tree(number)
    for name in ["coordinator_backup.json", "nodeDatabase.db"]:
        inode(image, "/.bridge-cube/data/" + name, b"regular")
    if inspect(image, "cat /bridgemax/volume") != b"bridge-mt-v1\n":
        raise ValueError("Unrecognized application volume")
    return fingerprint.digest()


def snapshot(image, identity):
    manifest = image.with_name("SHA256SUMS")
    if (image.name != "data.img" or not stat.S_ISREG(image.lstat().st_mode)
            or image.stat().st_size != data.LENGTH or not stat.S_ISREG(manifest.lstat().st_mode)
            or data.identity(image) != identity):
        raise ValueError("Expected a complete snapshot from this bridge")
    with image.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
        stream.seek(1024)
        header = stream.read(1024)
    if manifest.read_text(encoding="ascii").splitlines() != [f"{digest}  data.img"]:
        raise ValueError("Data snapshot changed")
    if header[58:60] != b"\x01\0" or header[96] & 4:
        raise ValueError("Unclean p8. Preserve the snapshot and investigate offline")
    if subprocess.run(["e2fsck", "-fn", image.resolve()], capture_output=True, timeout=120).returncode:
        raise ValueError("Read-only ext4 check failed")
    return digest, protected(image)


def reference(folder):
    stock = folder / "first.img"
    if not data.persistent(folder):
        raise ValueError("A persistent release archive is required")
    with tempfile.TemporaryDirectory() as work:
        copy = Path(work) / "stock.img"
        with stock.open("rb") as source, copy.open("xb") as target:
            source.seek(PRIMARY[2][0] * SECTOR)
            misc = source.read(655_360)
            source.seek(data.START)
            for offset in range(0, data.LENGTH, 1024**2):
                target.write(source.read(min(data.LENGTH - offset, 1024**2)))
        return data.identity(copy), verify_package(cached_file(copy), misc)


def review(image, identity, expected):
    digest, trees = snapshot(image, identity)
    if hashlib.sha256(cached_file(image)).hexdigest() != expected:
        raise ValueError("Cached package differs from the original stock capture")
    return digest, trees


def check_installed(board, job):
    # Recovery permits an interrupted p6 install. Cache cleanup requires the
    # entire installed prefix to match this archive, including the TLS identity.
    prefix = board.shell(f"dd if=/dev/mmcblk0p6 bs=4096 count={len(job.custom) // 4096} "
                         "2>/dev/null | sha256sum", timeout=120)
    if prefix.split()[:1] != [hashlib.sha256(job.custom).hexdigest()]:
        raise ValueError("Current release does not match this archive")


def check_cleaned(image, identity, trees):
    if snapshot(image, identity)[1] != trees or b"/SStarOta.bin.gz/" in inspect(
        image, "ls -p /.bridge/ota/downloaded"
    ):
        raise ValueError("Post-cleanup check failed. Preserve both snapshots")


def maintenance(board, ip, folder, job, identity, expected, remove):
    before = flash.rehearse_restore(board, ip, folder, job)
    if not before:
        raise ValueError("Missing live snapshot")
    digest, trees = review(before, identity, expected)
    check_installed(board, job)
    print("Verified the recovery path, live p8 snapshot and stock-matching OTA cache.")
    if not remove:
        return
    if flash.plan(folder) != job:
        raise ValueError("Recovery archive changed before cleanup")
    data.guard(board)
    stage_file(board, CLEANER.read_bytes(), "/tmp/cleanup.sh")
    reply = board.shell(f"sh /tmp/cleanup.sh {digest} {expected}", timeout=300)
    if "BRIDGE_CACHE_REMOVED" not in reply.splitlines():
        raise ValueError("Unconfirmed cleanup. Keep the original snapshot")
    # Rehearse from the cleaned volume too. This checks every changed p8
    # extent and binds the rest of the disk, including factory p7, to stock.
    after = flash.rehearse_restore(board, ip, folder, job)
    if not after or after == before:
        raise ValueError("Missing separate post-cleanup snapshot")
    check_installed(board, job)
    check_cleaned(after, identity, trees)
    print("Downloaded OTA removed. Protected files, volume identity and stock recovery checks passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--snapshot", type=Path, help="audit a saved p8-*/data.img offline")
    source.add_argument("--port", help="boot read-only p7 and capture current p8")
    parser.add_argument("--remove-cached-ota", action="store_true", help="delete only the verified OTA cache on p8")
    args = parser.parse_args()
    args.archive = archive_path(args.archive)
    if args.remove_cached_ota and not args.port:
        parser.error("Deletion requires a new live snapshot and recovery rehearsal")
    if not all(shutil.which(tool) for tool in ("debugfs", "e2fsck")):
        parser.error("Run on Linux with e2fsprogs available")
    if args.port and shutil.disk_usage(args.archive).free < (2 if args.remove_cached_ota else 1) * data.LENGTH:
        parser.error("Insufficient space to preserve live snapshots")
    os.umask(0o077)
    job = flash.plan(args.archive)
    bootstrap = load_public(args.archive / "transport/root.squashfs")
    identity, expected = reference(args.archive)
    if args.snapshot:
        review(args.snapshot, identity, expected)
        print("Saved snapshot and downloaded OTA cache verified. No live checks or changes.")
    else:
        with open_port(args.port) as uart:
            board = Console(uart)
            board.bootstrap = bootstrap
            print("Keep wired Ethernet connected. Select Restart bridge on the dashboard now.", flush=True)
            board.boot(recovery=True)
            ip = board.prepare()
            flash.stage(board, ip, job)
            maintenance(board, ip, args.archive, job, identity, expected, args.remove_cached_ota)
            print("Stopped in p7 maintenance. Power-cycle to check the normal boot.")
