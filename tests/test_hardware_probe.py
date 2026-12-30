"""Boot the diskless hardware initramfs on QEMU virt with and without Ethernet."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess


def main():
    cache = Path(__file__).resolve().parents[1] / "dev/work/linux"
    out = cache / "out/hardware/ram"
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--kernel", type=Path, default=out.parent / "virt-probe/Image",
                     help="DLC173 virtual kernel with virtio-net and no built-in DTB")
    args = cli.parse_args()
    qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(
        cache / "qemu/qemu-system-aarch64.exe"
    )
    initrd = out / "probe.cpio.gz"
    for path in (initrd, out / "Image"):
        expected = hashlib.sha256(path.read_bytes()).hexdigest() + "  " + path.name
        if expected not in (out / "SHA256SUMS").read_text().splitlines():
            raise SystemExit(f"Checksum mismatch: {path.name}")
    if (out / "Image").read_bytes().count(initrd.read_bytes()) != 1:
        raise SystemExit("The initramfs must match the hardware image")
    if b"#MS_DTB#" in args.kernel.read_bytes():
        raise SystemExit("Use the virtual kernel without the built-in board DTB")
    command = [
        qemu, "-machine", "virt,gic-version=3", "-cpu", "cortex-a35", "-smp", "4",
        "-m", "507M", "-nodefaults", "-display", "none", "-monitor", "none",
        "-serial", "stdio", "-no-reboot", "-kernel", str(args.kernel), "-initrd", str(initrd),
        "-append", "console=ttyAMA0 rdinit=/init initcall_blacklist=sstar_init_late panic=1",
    ]
    for network, marker in (
        (["-nic", "none"], "BRIDGE_PROBE_FAIL ethernet"),
        (["-netdev", "user,id=lan,restrict=on", "-device", "virtio-net-device,netdev=lan"],
         "BRIDGE_PROBE_PASS model=linux,dummy-virt cpu=4 storage=ram eth0=carrier"),
    ):
        boot = subprocess.run(command + network, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              timeout=90, check=True)
        log = boot.stdout.decode(errors="replace")
        results = [line for line in log.splitlines() if line.startswith("BRIDGE_PROBE_")]
        if results != [marker] or "Kernel panic" in log or "reboot: Restarting system" not in log:
            raise SystemExit(log[-1600:])
        print("QEMU observed the expected result:", marker)


if __name__ == "__main__":
    main()
