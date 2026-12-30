"""Boot the UART candidate on isolated QEMU virt. Only synthetic disks are accepted."""

import argparse
import hashlib
import io
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tarfile
import tempfile
import time

from _bootstrap import LINUX
import bridge_clone
import bridge_data
import bridge_flash
from test_bridge_clone import stock
from test_bridge_flash import CUSTOM, PREVIOUS, digest


CACHE = LINUX.parent / "dev/work/linux"
OUT = CACHE / "out/recovery"

# Start the disposable disk with an empty p7. Only the separate read-only
# boot disk can repair it, both here and after the simulated replacement.
P7_BOOT = r"""
guard_p7() {
    grep -q " $(cat /sys/class/block/vda/dev) / / ro,.* - squashfs " /proc/self/mountinfo
    test "$(cat /sys/class/block/vdb7/start)" = 322912
    test "$(cat /sys/class/block/vdb7/size)" = 49956
    test -z "$(ls -A /sys/class/block/vdb7/holders)"
    test "$(grep -c " $(cat /sys/class/block/vdb7/dev) " /proc/self/mountinfo)" = 0
    test ! -e /dev/mmcblk0
}
restore_p7() {
    guard_p7
    echo '@P7_HASH@  p7.saved' | sha256sum -cs -
    dd if=p7.saved of=/dev/vdb7 bs=512 count=49956 conv=notrunc,fsync
    blockdev --flushbufs /dev/vdb7
    blockdev --flushbufs /dev/vdb
    echo '@P7_HASH@  /dev/vdb7' | sha256sum -cs -
}
guard_p7
echo '@EMPTY_HASH@  /dev/vdb7' | sha256sum -cs -
if sh p6.sh check; then exit 1; fi
restore_p7
echo RECOVERY_EMPTY_P7_RESTORED
"""

P7_TRIAL = r"""
guard_p7
echo '@P7_HASH@  /dev/vdb7' | sha256sum -cs -
dd if=p7.candidate of=/dev/vdb7 bs=4096 conv=notrunc,fsync
blockdev --flushbufs /dev/vdb
echo '@TEST_HASH@  /dev/vdb7' | sha256sum -cs -
if sh live.sh check-restore; then exit 1; fi
restore_p7
echo RECOVERY_P7_RESTORED
"""

# Adapt only the device identities in copies of the real guarded writers.
# The development kernel has CONFIG_SWAP disabled, hence no /proc/swaps.
GUEST = r"""
set -eu
test "$(cat /proc/1/comm)" = sh
test -r /etc/soliobridge-recovery
test "$(blockdev --getro /dev/vda)" = 1
test "$(blockdev --getsize64 /dev/vdb)" = 503316480
grep -q " $(cat /sys/class/block/@ROOT@/dev) / / ro,.* - squashfs " /proc/self/mountinfo
test ! -e /dev/mmcblk0
test ! -e /proc/swaps
echo Filename >/tmp/swaps
for part in vda vdb vdb6 vdb8; do
    test -b /dev/$part
    cat /sys/class/block/$part/dev
done
echo RECOVERY_ROOT_READY
mkdir -p trial/run
for file in p6 p8 live; do
    sed -e 's/mmcblk0p/vdb/g' -e 's/mmcblk0/vdb/g' \
        -e "s/179:7/$(cat /sys/class/block/@ROOT@/dev)/g" \
        -e "s/179:0/$(cat /sys/class/block/vdb/dev)/g" \
        -e "s/179:6/$(cat /sys/class/block/vdb6/dev)/g" \
        -e "s/259:0/$(cat /sys/class/block/vdb8/dev)/g" \
        -e "s/103:0/$(stat -c %t:%T /dev/vdb8)/g" \
        -e 's,/proc/swaps,/tmp/swaps,g' "$file" >"$file.sh"
done
cp p6.saved trial/run/original
sh p8.sh guard
@P7_BOOT@
sh p6.sh install
echo RECOVERY_UPGRADE_PASS
# Simulate changed data plus a torn subsequent write inside the p6 prefix.
dd if=changed of=/dev/vdb8 bs=512 seek=32768 count=1 conv=notrunc,fsync
dd if=changed of=/dev/vdb6 bs=512 seek=2 count=1 conv=notrunc,fsync
@P7_TRIAL@
sh live.sh check-restore
dd if=/dev/zero of=trial/run/original bs=1M count=16
sh p8.sh check 1 @BEFORE@ @AFTER@
sh p8.sh restore 1 @BEFORE@ @AFTER@
cp p6.saved trial/run/original
sh p6.sh restore
echo RECOVERY_STOCK_PASS
"""


def fixture(folder, candidate, installed):
    header = bytearray(2048)
    header[1080:1082] = b"\x53\xef"
    header[1128:1144] = bytes(range(16))
    struct.pack_into("<I", header, 1028, 304636)
    struct.pack_into("<I", header, 1120, 0x40)
    previous = folder / "previous"
    previous.mkdir()
    disk = folder / "test.raw"
    first = folder / "first.img"
    p7_start, p7_length = (n * bridge_clone.SECTOR for n in bridge_clone.LOGICAL[2])
    for path in [first, folder / "second.img", disk]:
        stock(path)
        with path.open("r+b") as image:
            image.seek(bridge_data.START)
            image.write(header)
            if installed or path != disk:
                image.seek(p7_start)
                image.write(candidate if installed else b"Synthetic factory recovery")
                image.seek(p7_start + p7_length - 1)
                image.write(b"!")
            if path == disk:
                image.seek(bridge_clone.OFFSET)
                image.write(PREVIOUS)
            else:
                os.link(path, previous / path.name)
    with first.open("rb") as source:
        expected = hashlib.file_digest(source, "sha256").hexdigest()
    for archive, payload in [(folder, CUSTOM), (previous, PREVIOUS)]:
        (archive / "SHA256SUMS").write_text(f"{expected}  first.img\n{expected}  second.img\n")
        release = archive / "release"
        release.mkdir()
        (release / "root.squashfs").write_bytes(payload)
        (release / "SHA256SUMS").write_text(f"{digest(payload)}  root.squashfs\n")
        (release / "PERSISTENT").write_text(bridge_data.identity(first, bridge_data.START))
    changed = b"?" * 512
    live = folder / "data.img"
    with live.open("xb") as snapshot:
        snapshot.write(header)
        snapshot.seek(bridge_data.EXTENT)
        snapshot.write(changed)
        snapshot.truncate(bridge_data.LENGTH)
    update = bridge_flash.plan(folder, previous)
    rollback = bridge_flash.plan(folder, current_data=live)
    guest = GUEST.replace("@ROOT@", "vdb7" if installed else "vda")
    extra = {}
    guest = guest.replace("@P7_BOOT@", "" if installed else P7_BOOT)
    guest = guest.replace("@P7_TRIAL@", "" if installed else P7_TRIAL)
    if not installed:
        with first.open("rb") as source:
            source.seek(p7_start)
            original = source.read(p7_length)
        extra = {"p7.saved": original, "p7.candidate": candidate}
        guest = guest.replace("@EMPTY_HASH@", digest(bytes(p7_length)))
        guest = guest.replace("@P7_HASH@", digest(original))
        guest = guest.replace("@TEST_HASH@", digest(candidate + original[len(candidate):]))
    guest = guest.replace("@BEFORE@", digest(changed + bytes(bridge_data.EXTENT - len(changed))))
    guest = guest.replace("@AFTER@", digest(bytes(bridge_data.EXTENT)))
    staging = folder / "staging.tar"
    with tarfile.open(staging, "w") as archive:
        for name, body in {
            "p6": update.script, "p8": bridge_data.WRITER.read_bytes(), "live": rollback.script,
            "bridge.sq": update.custom, "p6.saved": update.original,
            "changed": changed, "test.sh": guest.encode(), **extra,
        }.items():
            member = tarfile.TarInfo(name)
            member.size = len(body)
            archive.addfile(member, io.BytesIO(body))
    return disk, staging, expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kernel", type=Path, default=CACHE / "out/root-test/Image")
    parser.add_argument("--installed", action="store_true", help="boot synthetic p7 and preserve it across p6/p8 recovery")
    args = parser.parse_args()
    root = OUT / "recovery.squashfs"
    candidate = bridge_clone.replacement(root)
    if len(candidate) > bridge_clone.LOGICAL[2][1] * 512:
        raise ValueError("Recovery candidate exceeds the physical partition")
    boot = "vdb7" if args.installed else "vda"
    qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(
        CACHE / "qemu/qemu-system-aarch64.exe"
    )
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        disk, staging, expected = fixture(Path(tmp), candidate, args.installed)
        cmd = [
            qemu, "-machine", "virt,gic-version=3", "-cpu", "cortex-a35", "-smp", "4", "-m", "507M",
            "-nodefaults", "-display", "none", "-monitor", "none", "-nic", "none", "-serial", "stdio",
            "-no-reboot", "-kernel", str(args.kernel),
            "-append", "console=ttyAMA0 earlycon=pl011,0x9000000 initcall_blacklist=sgs_init_late "
            f"root=/dev/{boot} rootfstype=squashfs ro init=/bin/sh devtmpfs.mount=1 panic=1",
        ]
        for index, file in enumerate([root, disk, staging]):
            mode = "off" if file == disk else "on"
            cmd += [
                "-drive", f"if=none,id=d{index},format=raw,readonly={mode},file={file}",
                "-device", f"virtio-blk-device,drive=d{index},bus=virtio-mmio-bus.{index}",
            ]
        log = OUT / ("installed.log" if args.installed else "boot.log")
        with log.open("wb") as stream, subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stdout=stream, stderr=subprocess.STDOUT
        ) as process:
            try:
                deadline = time.monotonic() + 60
                while b"/ # " not in log.read_bytes():
                    if process.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("Missing recovery prompt")
                    time.sleep(0.25)
                command = (
                    b"mount -t proc proc /proc && mount -t sysfs sysfs /sys && "
                    b"mount -t tmpfs tmpfs /tmp && cd /tmp && tar xf /dev/vdc && sh -x test.sh; poweroff -f\n\n"
                )
                for byte in command:
                    process.stdin.write(bytes([byte]))
                    process.stdin.flush()
                    time.sleep(0.005)
                # The independent boot checks a blank p7 and a replacement.
                # Each rejected disk still incurs a full emulated read.
                process.wait(timeout=420 if args.installed else 900)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
        output = log.read_bytes().replace(b"\r", b"").splitlines()
        for marker in (b"RECOVERY_EMPTY_P7_RESTORED", b"RECOVERY_P7_RESTORED"):
            if output.count(marker) != int(not args.installed):
                raise RuntimeError(f"Unexpected synthetic p7 restore result for {marker!r}. See {log}")
        if process.returncode or output.count(b"BRIDGE_DISK_VERIFIED") != 2 or not {
            b"RECOVERY_ROOT_READY", b"RECOVERY_UPGRADE_PASS", b"BRIDGE_P8_CHECKED",
            b"BRIDGE_P8_VERIFIED", b"RECOVERY_STOCK_PASS",
        }.issubset(output):
            raise RuntimeError(f"Virtual recovery failed. See {log}")
        with disk.open("rb") as result:
            if hashlib.file_digest(result, "sha256").hexdigest() != expected:
                raise ValueError("Full virtual disk differs from synthetic stock")
    print(f"QEMU recovery boot from {boot}, p6 upgrade, torn write and p8/p6 rollback passed.")


if __name__ == "__main__":
    main()
