"""Rehearse two payload writes on a disposable synthetic Bridge-MT disk only."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile


OUT = Path(__file__).resolve().parents[1] / "dev/work/linux/out"
SECTOR = 512
SIZE = 480 * 1024**2
PRIMARY = [(8649, 8649, 6), (17298, 961, 0x83), (18259, 21142, 0x83), (39401, 942741, 5)]
LOGICAL = [(39417, 21126), (60559, 262337), (322912, 49956), (372884, 609274)]


def table(entries):
    block = bytearray(SECTOR)
    for i, (start, count, kind) in enumerate(entries):
        struct.pack_into("<B3xB3xII", block, 446 + 16*i, 0, kind, start, count)
    block[-2:] = b"\x55\xaa"
    return block


def initialize(disk):
    # Distinct filler from zero padding. EBR locations inferred from 16-sector gaps.
    for _ in range(SIZE // 2**20):
        disk.write(b"\xa5" * 2**20)
    disk.seek(0)
    disk.write(table(PRIMARY))
    for i, (start, count) in enumerate(LOGICAL):
        entries = [(16, count, 0x83)]
        if i + 1 < len(LOGICAL):
            following, length = LOGICAL[i + 1]
            entries.append((following - 16 - PRIMARY[3][0], length + 16, 5))
        disk.seek((start - 16) * SECTOR)
        disk.write(table(entries))


def untouched(disk, ranges):
    digest = hashlib.sha256()
    cursor = 0
    for start, end in ranges + [(SIZE, SIZE)]:
        disk.seek(cursor)
        while cursor < start:
            data = disk.read(min(start - cursor, 2**20))
            if not data:
                raise ValueError("Short read")
            digest.update(data)
            cursor += len(data)
        cursor = end
    return digest.digest()


def main():
    review = OUT / "dlc173-unsigned/offline-review.json"
    hashes = {item["file"]: item["sha256"] for item in json.loads(review.read_text())["files"]}
    payloads, ranges = [], []
    for i, name in enumerate(("dlc173-unsigned/uImage.xz-unsigned", "board-root/root.squashfs")):
        data = (OUT / name).read_bytes()
        if not data or hashlib.sha256(data).hexdigest() != hashes[name]:
            raise ValueError(f"Unverified payload {name}")
        data += bytes(-len(data) % SECTOR)
        start, capacity = LOGICAL[i]
        if len(data) > SECTOR * (min(capacity, 0x5000) if i == 0 else capacity):
            raise ValueError("Payload exceeds stock limit")
        ranges.append((start * SECTOR, start * SECTOR + len(data)))
        payloads.append(data)

    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        path = Path(tmp) / "synthetic.raw"
        with path.open("x+b") as disk:
            initialize(disk)
            before = untouched(disk, ranges)
            for (start, _), data in zip(ranges, payloads, strict=True):
                disk.seek(start)
                disk.write(data)
            disk.flush()
            os.fsync(disk.fileno())
        with path.open("rb") as disk:
            for (start, end), data in zip(ranges, payloads, strict=True):
                disk.seek(start)
                if disk.read(end - start) != data:
                    raise ValueError("Readback mismatch")
                print(f"Verified {len(data)//SECTOR} sectors at {start//SECTOR}", flush=True)
            if path.stat().st_size != SIZE or before != untouched(disk, ranges):
                raise ValueError("Unexpected change outside payloads")
            print("All other bytes unchanged", flush=True)
        qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(
            OUT.parent / "qemu/qemu-system-aarch64.exe"
        )
        log = review.parent / "virtual-flash-trial.log"
        with log.open("wb") as stream:
            subprocess.run([
                qemu, "-machine", "virt,gic-version=3", "-cpu", "cortex-a35",
                "-smp", "4", "-m", "507M", "-nodefaults", "-display", "none",
                "-monitor", "none", "-nic", "none", "-serial", "stdio", "-no-reboot",
                "-kernel", str(OUT / "root-test/Image"),
                "-drive", f"if=none,id=root,format=raw,readonly=on,file={path}",
                "-device", "virtio-blk-device,drive=root,bus=virtio-mmio-bus.0",
                "-append", "console=ttyAMA0 initcall_blacklist=sgs_init_late "
                "root=/dev/vda6 rootfstype=squashfs ro init=/linuxrc panic=1 bridge.selftest=1",
            ], stdout=stream, stderr=subprocess.STDOUT, timeout=180, check=True)
        result = log.read_bytes()
        if b"Kernel panic" in result or not all(
            x in result for x in (b"vda6", b"BRIDGE_VOLATILE_PASS", b"Power down")
        ):
            raise SystemExit(result[-1500:].decode(errors="replace"))
        print("Virtual p6 boot passed with separate test kernel")


if __name__ == "__main__":
    main()
