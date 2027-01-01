"""Verify the offline DLC173 inputs and produce a non-executable review manifest."""

import hashlib
import json
import lzma
from pathlib import Path
import struct
import subprocess
import zlib


HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "dev/work/linux/out"
BUILD = OUT / "dlc173-unsigned"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def bounds(kernel_size, root_size):
    # Stock fdisk read at 0x99f9 spans 0x5000 blocks within p5.
    require(0 < kernel_size <= min(21126, 0x5000) * 512, "Outside stock kernel read")
    require(0 < root_size <= 262337 * 512, "Outside p6")


def check_load_window(image, packed_size):
    # Reserve room for the original outer legacy header and SONOFF trailer.
    # Keep the whole ARM64 runtime extent, including BSS, below the first
    # U-Boot scratch address. The compressed input starts higher at 0x23000000.
    require(0 < packed_size <= 0x5000 * 512 - 64 - 288, "Outside wrapped kernel read window")
    offset, extent = struct.unpack_from("<QQ", image, 8)
    require(offset == 0 and len(image) <= extent <= 0x21000000 - 0x20200000,
            "Invalid ARM64 load offset or runtime extent")


def check_kernel(data, image, tree):
    header, payload = data[:64], data[64:]
    magic, crc, _, size, load, entry, dcrc, os, arch, kind, comp = struct.unpack_from(
        ">7I4B", header
    )
    require((magic, os, arch, kind, comp) == (0x27051956, 5, 22, 2, 3), "Legacy header")
    require(load == entry == 0x20200000 and size == len(payload), "Address or length")
    require(crc == zlib.crc32(header[:4] + bytes(4) + header[8:]), "Header CRC")
    require(dcrc == zlib.crc32(payload), "Payload CRC")
    require(lzma.decompress(payload, format=lzma.FORMAT_XZ) == image, "XZ mismatch")
    require(image[56:60] == b"ARM\x64" and tree[:4] == b"\xd0\x0d\xfe\xed", "Image type")
    check_load_window(image, len(data))
    for tag, length in [(b"#IMG_SZ#", len(image)), (b"#MS_DTB#", len(tree))]:
        require(image.count(tag) == 1, "Ambiguous metadata")
        require(struct.unpack_from("<I", image, image.index(tag) + 8)[0] == length, "Metadata size")
    offset = image.index(b"#MS_DTB#") + 16
    require(image[offset:offset + len(tree)] == tree, "Embedded device tree mismatch")


def main():
    from overlay import LAB_ASSETS

    manifest = BUILD / "offline-review.json"
    manifest.unlink(missing_ok=True)
    kernel = BUILD / "uImage.xz-unsigned"
    root = OUT / "board-root/root.squashfs"
    tree = BUILD / "bridge-mt-sd-probe.dtb"
    bounds(kernel.stat().st_size, root.stat().st_size)
    check_kernel(kernel.read_bytes(), (BUILD / "Image").read_bytes(), tree.read_bytes())
    subprocess.run(["sha256sum", "-c", "SHA256SUMS"], cwd=BUILD, check=True)
    root_hash = hashlib.sha256(root.read_bytes()).hexdigest()
    require(f"{root_hash}  root.squashfs" in (root.parent / "SHA256SUMS").read_text().splitlines(),
            "Root checksum mismatch")
    sources = {"board-init": "linuxrc", "board-selftest.sh": "opt/board-selftest.sh"}
    sources.update({name: f"opt/{name}" for name in LAB_ASSETS})
    for src, name in sources.items():
        content = subprocess.check_output(["unsquashfs", "-cat", root, name])
        require(content == (HERE / src).read_bytes(), f"Rebuild root for {name}")
    report = {
        "board": "Bridge-MT V1.1",
        "sdk": "PCUPID DLC173 V2.3.3 20250918",
        "flash_ready": False,
        "unverified": ["boot authorization", "physical SD and power", "stock recovery",
                       "OS-only update transport", "LAN and radio"],
        "stock_kernel_read_bytes": 0x5000 * 512,
        "files": [
            {"file": str(path.relative_to(OUT)), "bytes": path.stat().st_size,
             "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
            for path in (kernel, root, tree, BUILD / "kernel.config")
        ],
    }
    manifest.write_text(json.dumps(report, indent=2) + "\n")
    print("Offline checks passed. Unsigned, hardware unverified.")


if __name__ == "__main__":
    main()
