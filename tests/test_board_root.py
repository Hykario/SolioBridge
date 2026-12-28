"""Test temporary settings and two persistent boots on isolated virtio hardware."""
import argparse
import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hardware", action="store_true", help="test the full peripheral profile's root")
    args = parser.parse_args()
    cache = Path(__file__).resolve().parents[1] / "dev/work/linux"
    out = cache / ("out/hardware" if args.hardware else "out/board-root")
    kernel = cache / "out/root-test/Image"
    qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(
        cache / "qemu/qemu-system-aarch64.exe"
    )
    for line in (out / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split()
        if hashlib.sha256((out / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f"Checksum mismatch: {name}")
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        disk = Path(tmp) / "data.ext4"
        shutil.copyfile(out / "test-data.ext4", disk)
        for i, marker in enumerate((b"BRIDGE_VOLATILE_PASS", b"BRIDGE_ROOT_PASS", b"BRIDGE_PERSISTENCE_PASS")):
            cmd = [
                qemu, "-machine", "virt,gic-version=3", "-cpu", "cortex-a35",
                "-smp", "4", "-m", "507M", "-nodefaults", "-display", "none",
                "-monitor", "none", "-nic", "none", "-serial", "stdio", "-no-reboot",
                "-kernel", str(kernel),
                "-drive", f"if=none,id=root,format=raw,readonly=on,file={out / 'root.squashfs'}",
                "-device", "virtio-blk-device,drive=root,bus=virtio-mmio-bus.0",
                "-drive", f"if=none,id=data,format=raw,file={disk}",
                "-device", "virtio-blk-device,drive=data,bus=virtio-mmio-bus.1",
                "-append", "console=ttyAMA0 earlycon=pl011,0x9000000 initcall_blacklist=sgs_init_late "
                "root=/dev/vda rootfstype=squashfs ro init=/linuxrc panic=1 "
                "bridge.selftest=1" + (" bridge.data=/dev/vdb" if i else ""),
            ]
            log = out / f"boot-{i}.log"
            with log.open("wb") as stream:
                subprocess.run(cmd, stdout=stream, stderr=subprocess.STDOUT, timeout=120, check=True)
            data = log.read_bytes()
            if marker not in data or b"Power down" not in data or b"Kernel panic" in data:
                raise SystemExit(data[-1400:].decode(errors="replace"))
            print(marker.decode(), flush=True)


if __name__ == "__main__":
    main()
