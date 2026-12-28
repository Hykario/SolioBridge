"""Exercise the RAM filesystem on QEMU virt, without a disk or network."""

import argparse
import hashlib
import os
import shutil
import subprocess
from lab import build, cache, out

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--reuse", action="store_true", help="reuse the local initramfs"
    )
    parser.add_argument(
        "--pcupid",
        action="store_true",
        help="test the local vendor kernel on virtual hardware",
    )
    parser.add_argument(
        "--board-drivers",
        action="store_true",
        help="test the PCUPID driver build on QEMU virt",
    )
    parser.add_argument("--dlc173", action="store_true", help="boot the SDK kernel with embedded RAM filesystem")
    args = parser.parse_args()
    if args.dlc173 and (args.board_drivers or args.pcupid):
        parser.error("Choose just one kernel profile")
    if args.board_drivers:
        args.pcupid = True
    if args.dlc173:
        args.pcupid = True
        kernel = out / "dlc173-ram/Image"
        image = None
        raw = kernel.read_bytes()
        for line in (kernel.parent / "SHA256SUMS").read_text().splitlines():
            digest, name = line.split()
            if hashlib.sha256((kernel.parent / name).read_bytes()).hexdigest() != digest:
                raise SystemExit(f"Checksum mismatch: {name}")
        if (out / "bridge-ram.cpio.gz").read_bytes() not in raw:
            raise SystemExit("Embedded RAM filesystem mismatch")
        del raw
    elif args.reuse:
        kernel, image = out / "vmlinuz-virt", out / "bridge-ram.cpio.gz"
    else:
        kernel, image = build(z2m=True, portable=True)
    log = out / "ram-test.log"
    if args.dlc173:
        log = kernel.parent / "virt-test.log"
    elif args.pcupid:
        kernel = out / ("pcupid-drivers" if args.board_drivers else "pcupid") / "Image"
        log = kernel.parent / "virt-test.log"
    qemu = (
        os.environ.get("QEMU")
        or shutil.which("qemu-system-aarch64")
        or str(cache / "qemu/qemu-system-aarch64.exe")
    )
    command = [
        qemu,
        "-machine",
        "virt,gic-version=3" if args.pcupid else "virt",
        "-cpu",
        "cortex-a35",
        "-smp",
        "4",
        "-m",
        "507M" if args.board_drivers or args.dlc173 else "512M",
        "-nodefaults",
        "-display",
        "none",
        "-monitor",
        "none",
        "-nic",
        "none",
        "-serial",
        "stdio",
        "-no-reboot",
        "-kernel",
        str(kernel),
        *(["-initrd", str(image)] if image else []),
        "-append",
        "console=ttyAMA0 rdinit=/init panic=1 "
        # QEMU virt has no SigmaStar power-management registers.
        + (
            "earlycon=pl011,0x9000000 initcall_blacklist="
            + ("sstar_init_late" if args.dlc173 else "sgs_init_late")
            if args.pcupid
            else "quiet"
        ),
    ]
    with log.open("wb") as stream:
        try:
            proc = subprocess.run(
                command, stdout=stream, stderr=subprocess.STDOUT, timeout=360
            )
        except subprocess.TimeoutExpired:
            raise SystemExit(f"VM timed out. See {log}") from None
    data = log.read_bytes()
    if args.board_drivers and b"squashfs: version" not in data:
        raise SystemExit("SquashFS initialization missing from driver boot log")
    print(data.decode(errors="replace")[-1200:])
    if (
        proc.returncode
        or b"BRIDGE_RAM_PASS" not in data
        or b"CPU count 4" not in data
        or b"BRIDGE_RAM_FAIL" in data
        or b"Kernel panic" in data
    ):
        raise SystemExit("Portable image test failed")
