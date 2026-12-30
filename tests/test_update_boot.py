"""Rehearse RAM activation under isolated ARM64 QEMU with a disposable signed package."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "dev/work/linux"

GUEST = r"""
set -eu
test ! -e /dev/mmcblk0
test "$(blockdev --getro /dev/vda)" = 1
test "$(blockdev --getsize64 /dev/vdb)" = @SIZE@
mount -t tmpfs tmpfs /run
mkdir -p fixture/bridgemax/app/z2m
echo paired >fixture/bridgemax/app/z2m/database.db
chown -R nobody fixture/bridgemax/app
node exercise.cjs
test -x /run/release/linuxrc
test -s /opt/recovery-export.cjs
test -s /opt/manager.cjs
echo '@WORKER@  /opt/matter.mjs' | sha256sum -c -
test -s /run/zigbee/node_modules/zigbee2mqtt/index.js
test "$(readlink /etc/bridge-web)" = /mnt/etc/bridge-web
test "$(readlink /lib/modules)" = /mnt/lib/modules
test "$(cat fixture/bridgemax/app/z2m/database.db)" = paired
test "$(stat -c %u fixture/bridgemax/app)" = "$(id -u nobody)"
grep -q ' /opt squashfs ro,' /proc/mounts
grep -q ' /run/zigbee tmpfs ro,' /proc/mounts
cd /opt
su -s /bin/sh nobody -c 'node -e "require(\"mqtt\");require(\"js-yaml\");require(\"./snapshot.cjs\")"'
ip link set lo up
ip link set eth0 up
ip addr add 192.0.2.1/24 dev eth0
su -s /bin/sh nobody -c 'umask 077; node /tmp/matter-worker.cjs'
echo SOLIO_UPDATE_PASS
"""

EXERCISE = r"""
const fs = require("node:fs");
const { slots, mountRelease } = require("./boot-update.cjs");
const pkg = require("./header.json");
const base = {tag:"v0.0.0", z2m:"0.0.0", herdsman:pkg.herdsman};
const store = slots("fixture", base);
const pending = "fixture/bridgemax/app/.update-";
function stage(scope, i) {
  fs.copyFileSync("part" + i, pending + i);
  fs.writeFileSync(pending + "pending", JSON.stringify({pkg, scope, phase:"Running"}));
  const result = store.prepare();
  if (!result.trial) throw Error("Trial refused");
  return result.state;
}
stage("z2m", 5);
fs.writeFileSync("fixture/bridgemax/app/z2m/database.db", "changed");
if (!store.recover()) throw Error("Rollback failed");
const state = stage("system", 4);
// Exercise both mounts. The real system only mounts a second module tree
// after a separately reviewed, newer standalone Zigbee release.
fs.copyFileSync("part5", store.archive(pkg.sections[5]));
mountRelease({...state, zigbee:pkg}, store);
store.commit();
"""


def rehearse(package):
    with (package / "test.sbu").open("rb") as stream:
        header = json.loads(stream.readline())
        header["signature"] = stream.readline().decode().strip()
        parts = [stream.read(n) for n, _ in header["sections"]]
        assert not stream.read(1) and len(parts) == 6
        for data, (size, checksum) in zip(parts, header["sections"]):
            assert len(data) == size and hashlib.sha256(data).hexdigest() == checksum
        worker = base64.b64decode(json.loads(parts[3])["matter.mjs"], validate=True)
        digest = hashlib.sha256(worker).hexdigest()
        assert (ROOT / "linux/matter/SHA256SUMS").read_text() == f"{digest}  matter.mjs\n"
    with tempfile.TemporaryDirectory() as work:
        work = Path(work)
        disk = work / "ram.img"
        disk.write_bytes(bytes(len(parts[4])))
        staging = work / "fixture.tar"
        # This development kernel has no zram. Substitute a fresh, image-sized
        # virtio disk only inside the guest, retaining dd and full readback.
        boot = (ROOT / "linux/boot-update.cjs").read_text(encoding="utf-8")
        boot = boot.replace("/dev/zram0", "/dev/vdb").replace("/sys/block/zram0/disksize", "/tmp/disksize")
        with tarfile.open(staging, "w") as archive:
            archive.add(ROOT / "tests/matter-worker.cjs", arcname="matter-worker.cjs")
            for name in ["updates.cjs", "app-update.cjs"]:
                archive.add(ROOT / "linux" / name, arcname=name)
            archive.add(package / "update-key.pub", arcname="update-key.pub")
            for name, data in {
                "boot-update.cjs": (boot + "\nmodule.exports.mountRelease = mountRelease;\n").encode(),
                "exercise.cjs": EXERCISE.encode(), "disksize": b"0",
                "header.json": json.dumps(header).encode(), "part4": parts[4], "part5": parts[5],
                "guest.sh": GUEST.replace("@SIZE@", str(len(parts[4]))).replace("@WORKER@", digest).encode(),
            }.items():
                item = tarfile.TarInfo(name)
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
        qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(CACHE / "qemu/qemu-system-aarch64.exe")
        cmd = [qemu, "-machine", "virt,gic-version=3", "-cpu", "cortex-a35", "-smp", "4", "-m", "507M",
               "-nodefaults", "-display", "none", "-monitor", "none", "-serial", "stdio",
               # An isolated hub lets the production worker bind IPv6 and mDNS without a host uplink.
               "-netdev", "hubport,id=isolated,hubid=0", "-device", "virtio-net-device,netdev=isolated,bus=virtio-mmio-bus.3",
               "-no-reboot", "-kernel", str(CACHE / "out/stock-root-virt/Image"),
               "-append", "console=ttyAMA0 earlycon=pl011,0x9000000 initcall_blacklist=sgs_init_late "
               "root=/dev/vda rootfstype=squashfs ro init=/bin/sh devtmpfs.mount=1 panic=1"]
        for index, file in enumerate([ROOT / "firmware/root.squashfs", disk, staging]):
            mode = "off" if file == disk else "on"
            cmd += ["-drive", f"if=none,id=d{index},format=raw,readonly={mode},file={file}",
                    "-device", f"virtio-blk-device,drive=d{index},bus=virtio-mmio-bus.{index}"]
        log = work / "console"
        with log.open("wb") as stream, subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stdout=stream, stderr=subprocess.STDOUT
        ) as process:
            try:
                deadline = time.monotonic() + 40
                while b"# " not in log.read_bytes()[-200:]:
                    if process.poll() is not None or time.monotonic() > deadline:
                        raise RuntimeError(log.read_bytes()[-1000:])
                    time.sleep(0.25)
                for byte in (b"mount -t proc proc /proc && mount -t sysfs sysfs /sys && "
                             b"mount -t tmpfs tmpfs /tmp && cd /tmp && tar xf /dev/vdc && sh -x guest.sh; poweroff -f\n\n"):
                    process.stdin.write(bytes([byte]))
                    process.stdin.flush()
                    time.sleep(0.005)
                process.wait(timeout=600)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
        if process.returncode or b"SOLIO_UPDATE_PASS" not in log.read_bytes().replace(b"\r", b"").splitlines():
            raise RuntimeError(log.read_bytes()[-1800:])
        if disk.read_bytes() != parts[4]:
            raise RuntimeError("Unexpected RAM image")
        print("ARM64 virtual update, module mount, Matter startup and pairing window, data rollback and readback passed.")


if __name__ == "__main__":
    rehearse(Path(os.environ["SOLIO_TEST_PACKAGE"]))
