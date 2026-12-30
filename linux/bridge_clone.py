"""Build a private, offline Bridge-MT V1.1 clone from two independent disk reads."""

import argparse
import hashlib
import io
import ntpath
import os
import re
from pathlib import Path, PureWindowsPath
import shutil
import stat
import struct
import tempfile
import zlib

from verify_backup import verify


ROOT = Path(__file__).resolve().parents[1] / "dev/work/linux/out/stock-root/root.squashfs"
SECTOR = 512
SIZE = 983040 * SECTOR
PRIMARY = [
    (8649, 8649, 6),
    (17298, 961, 0x83),
    (18259, 21142, 0x83),
    (39401, 942741, 5),
]
LOGICAL = [(39417, 21126), (60559, 262337), (322912, 49956), (372884, 609274)]
OFFSET = LOGICAL[1][0] * SECTOR
LIMIT = LOGICAL[1][1] * SECTOR


def partition_table(disk, sector):
    disk.seek(sector * SECTOR)
    data = disk.read(SECTOR)
    if len(data) != SECTOR or data[510:] != b"\x55\xaa":
        raise ValueError(f"Bad DOS partition signature at sector {sector}")
    entries = []
    for pos in range(446, 510, 16):
        boot, kind, start, count = struct.unpack_from("<B3xB3xII", data, pos)
        if boot not in (0, 0x80):
            raise ValueError(f"Invalid boot indicator at sector {sector}")
        entries.append((start, count, kind))
    return entries


def check_layout(disk):
    primary = partition_table(disk, 0)
    if primary != PRIMARY:
        raise ValueError("Unexpected Bridge-MT primary partitions")
    # Data offsets are relative to each EBR. Links are relative to p4.
    # Measured p8 ends 16 sectors beyond p4. Preserve both entries verbatim.
    base = ebr = primary[3][0]
    empty = (0, 0, 0)
    for i, (start, count) in enumerate(LOGICAL):
        data, link, third, fourth = partition_table(disk, ebr)
        if (
            ebr + 16 != start
            or data != (16, count, 0x83)
            or (third, fourth) != (empty, empty)
        ):
            raise ValueError(f"Unexpected Bridge-MT logical partition p{i + 5}")
        if i == len(LOGICAL) - 1:
            if link != empty:
                raise ValueError("Unexpected EBR link after p8")
            break
        relative, length, kind = link
        ebr = base + relative
        if (
            kind != 5
            or ebr != start + count
            or length < LOGICAL[i + 1][1]
            or ebr + length > SIZE // SECTOR
        ):
            raise ValueError(f"Invalid EBR link after p{i + 5}")


def check_kernel(disk):
    disk.seek(LOGICAL[0][0] * SECTOR)
    header = disk.read(64)
    if len(header) != 64:
        raise ValueError("Short p5 read")
    outer = struct.unpack_from(">I", header, 12)[0]
    # The checked U-Boot command loads 0x5000 sectors from p5.
    if not 64 + 6 + 288 <= outer <= 0x5000 * SECTOR - 64:
        raise ValueError("Invalid p5 length")
    image = header + disk.read(outer)
    if len(image) != 64 + outer or image[-288:-280] != b"SSTARSBT":
        raise ValueError("Short p5 read or missing signed kernel trailer")
    # The outer uImage wraps an ARM64 uImage and a 288-byte trailer.
    # CRCs check corruption only. Authentication stays with the original bootloader.
    for offset, size, address, arch, comp in (
        (0, outer, 0, 2, 0),
        (64, outer - 64 - 288, 0x20200000, 22, 3),
    ):
        header = image[offset : offset + 64]
        magic, crc, _, length, load, entry, dcrc, system, cpu, kind, codec = (
            struct.unpack_from(">7I4B", header)
        )
        if (
            (magic, length, load, entry, system, cpu, kind, codec)
            != (0x27051956, size, address, address, 5, arch, 2, comp)
            or zlib.crc32(header[:4] + bytes(4) + header[8:]) != crc
            or zlib.crc32(image[offset + 64 : offset + 64 + size]) != dcrc
        ):
            raise ValueError(f"Unexpected p5 uImage or CRC at byte {offset}")
    if image[128:134] != b"\xfd7zXZ\0":
        raise ValueError("Expected XZ in p5")


def squashfs(header):
    if len(header) < 96:
        raise ValueError("Missing SquashFS superblock")
    magic, inodes, block, codec, log, major, minor, used = struct.unpack_from(
        "<4sI4xI4xHH4xHH8xQ", header
    )
    if (magic, block, codec, log, major, minor) != (b"hsqs", 131072, 4, 17, 4, 0):
        raise ValueError("Expected XZ SquashFS 4.0 with 128 KiB blocks")
    return inodes, used


def stock_version(profile):
    # This file is shell input on the device. Never evaluate it on the host.
    prefix = "export CUBE_VERSION="
    values = [
        line.strip().removeprefix(prefix)
        for line in profile.splitlines() if line.strip().startswith(prefix)
    ]
    if len(values) != 1:
        return "unknown"
    value = values[0]
    if len(value) >= 2 and value[0] in ("'", '"') and value[-1] == value[0]:
        value = value[1:-1]
    match = re.fullmatch(r"[vV]?([0-9]{1,8}(?:\.[0-9]{1,8}){1,3})", value)
    return "V" + match[1] if match else "unknown"


def save_version(folder, version, digest):
    with (folder / "stock-version.txt").open("x", encoding="ascii") as out:
        out.write(f"SONOFF Bridge-MT\nStock firmware {version}\nDisk SHA-256 {digest}\n")


def stock_size(header):
    inodes, used = squashfs(header)
    if not (96 < used <= LIMIT and 0 < inodes <= used):
        raise ValueError("Invalid stock p6 filesystem size or inode count")
    return used


def replacement(path):
    manifest = path.with_name("SHA256SUMS")
    for item in (path, manifest):
        if not stat.S_ISREG(item.lstat().st_mode):
            raise ValueError("Root and manifest must be regular files")
    if not 96 <= path.stat().st_size <= LIMIT:
        raise ValueError("Replacement size outside p6")
    data = path.read_bytes()
    lines = manifest.read_text(encoding="ascii").splitlines()
    entries = [line for line in lines if line.split()[-1:] == [path.name]]
    if entries != [f"{hashlib.sha256(data).hexdigest()}  {path.name}"]:
        raise ValueError("Missing, ambiguous or mismatched root checksum")
    inodes, used = squashfs(data)
    if (
        not inodes
        or not 96 <= used <= len(data) <= LIMIT
        or len(data) % SECTOR
        or any(data[used:])
    ):
        raise ValueError("Invalid replacement SquashFS size, padding or inode count")
    return data


def readback(source, clone, root, source_hash):
    original = hashlib.sha256()
    result = hashlib.sha256()
    source.seek(0)
    for remaining, expected in (
        (OFFSET, None),
        (len(root), io.BytesIO(root)),
        (SIZE - OFFSET - len(root), None),
    ):
        while remaining:
            n = min(remaining, 1024**2)
            before, after = source.read(n), clone.read(n)
            if len(before) != n or after != (
                before if expected is None else expected.read(n)
            ):
                raise ValueError("Clone readback mismatch")
            original.update(before)
            result.update(after)
            remaining -= n
    if source.read(1) or clone.read(1) or original.hexdigest() != source_hash:
        raise ValueError("Source or clone changed during build")
    return result.hexdigest()


def build(first, second, output, root=ROOT):
    for path in (first, second, output):
        win = PureWindowsPath(path)
        reserved = (
            ntpath.isreserved(win)
            if hasattr(ntpath, "isreserved")
            else win.is_reserved()
        )
        if win.drive.startswith("\\\\") or ":" in win.name or reserved:
            raise ValueError("Use local disk image files only")
    if os.path.lexists(output):
        raise FileExistsError("Output must be a new file")
    payload = replacement(root)
    source_hash = verify(first, second, SIZE)
    with first.open("rb") as source:
        check_layout(source)
        check_kernel(source)
        source.seek(OFFSET)
        stock_size(source.read(96))
        # Only the temporary file is opened for writing. Publish a checked
        # file without overwriting even a destination created during the copy.
        with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
            candidate = Path(tmp) / "clone.raw"
            source.seek(0)
            with candidate.open("xb") as dest:
                candidate.chmod(0o600)
                shutil.copyfileobj(source, dest, length=1024**2)
                dest.seek(OFFSET)
                dest.write(payload)
                dest.flush()
                os.fsync(dest.fileno())
            with candidate.open("rb") as clone:
                digest = readback(source, clone, payload, source_hash)
            os.link(candidate, output)
    return digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("first", type=Path, help="first 480 MiB stock image")
    parser.add_argument(
        "second", type=Path, help="independent second 480 MiB stock image"
    )
    parser.add_argument(
        "output", type=Path, help="new private file on a filesystem with hard links"
    )
    parser.add_argument("--root", type=Path, default=ROOT, help="exact archived root.squashfs")
    args = parser.parse_args()
    try:
        digest = build(args.first, args.second, args.output, root=args.root)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(f"Verified clone SHA-256 {digest}")
    print(
        "Only the p6 payload was replaced. Keep this comparison image private. Do not flash it."
    )


if __name__ == "__main__":
    main()
