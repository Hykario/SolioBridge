"""Rehearse RAM activation under isolated ARM64 QEMU with a disposable signed package."""
import argparse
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
@DISK_CHECKS@
mount -t tmpfs tmpfs /run
mkdir -p fixture/bridgemax/app/z2m
echo paired >fixture/bridgemax/app/z2m/database.db
chown -R nobody fixture/bridgemax/app
node exercise.cjs
test -x /run/release/linuxrc
test -s /opt/recovery-export.cjs
test -s /opt/manager.cjs
echo '@WORKER@  /opt/matter.mjs' | sha256sum -c -
test "$(readlink /etc/bridge-web)" = /mnt/etc/bridge-web
test "$(readlink /lib/modules)" = /mnt/lib/modules
test "$(cat fixture/bridgemax/app/z2m/database.db)" = paired
test "$(stat -c %u fixture/bridgemax/app)" = "$(id -u nobody)"
grep -q ' /opt squashfs ro,' /proc/mounts

# Simulate the installed p6 bind and a second signed system boot. Use the
# same test image for both disks and an older supervisor version in tmpfs.
mount -t tmpfs tmpfs /mnt/opt
mkdir -p /run/private/p8
mount -t tmpfs -o nodev,nosuid,noexec tmpfs /run/private/p8
mount -t tmpfs tmpfs /data
mkdir -p /run/private/p8/bridgemax/app /data/app
echo paired >/run/private/p8/bridgemax/app/database.db
mount -o bind /run/private/p8/bridgemax/app /data/app
before=$(stat -c %i /data/app)
dev=$(awk '$5=="/run/private/p8" {print $3}' /proc/self/mountinfo)
test -n "$dev"
sed -i "s/ 259:0 / $dev /g" boot-update.cjs
sed -i 's/version: "v[0-9.a-z-]*",/version: "v0.0.1",/' updates.cjs
# Simulate an older built-in pair. The service candidate is the actual
# signed ARM64 archive, including its matching startup guard.
mkdir -p node_modules/zigbee2mqtt node_modules/zigbee-herdsman
for dep in zigbee2mqtt zigbee-herdsman; do
    echo '{"version":"0.0.1"}' >"node_modules/$dep/package.json"
done
cp part5 /data/app/.zigbee-5
node -e 'require("fs").writeFileSync("/data/app/.zigbee-pending", JSON.stringify({
    pkg:require("./header.json"),scope:"z2m",phase:"Running"}))'
node boot-update.cjs service
test -f /run/update-service-watch
test -s /run/zigbee/node_modules/zigbee2mqtt/index.js
cmp /opt/bridge-zigbee.cjs /run/zigbee/bridge-zigbee.cjs
grep -q ' /run/zigbee tmpfs ro,' /proc/mounts
su -s /bin/sh nobody -c 'node --require /run/zigbee/bridge-zigbee.cjs -e "require(\"/run/zigbee/node_modules/zigbee-herdsman\")"'
test "$(stat -c %i /data/app)" != "$before"
echo changed >/data/app/database.db
umount /run/zigbee
rmdir /run/zigbee
umount /data/app
node boot-update.cjs recover
rm /run/update-service-watch /run/update-trial
mount -o bind /run/private/p8/bridgemax/app /data/app
test "$(stat -c %i /data/app)" = "$before"
test "$(cat /data/app/database.db)" = paired
node boot-update.cjs service
test ! -e /run/zigbee
echo 'exports.firmwareTag = () => true' >/mnt/opt/updates.cjs
node boot-update.cjs handoff
test ! -e /run/update-supervisor
echo 'module.exports = {}' >/mnt/opt/updates.cjs
touch /run/update-trial
node boot-update.cjs handoff
test -f /run/update-supervisor
test ! -e /run/update-watch
rm /run/update-trial
node stage.cjs || { sha256sum part4 /data/app/.runtime-4; exit 1; }
test -s /data/app/.runtime-pending
test ! -e /data/app/.update-pending
# On hardware both archives live on p8. Free the temporary input copies
# before allocating the second RAM disk in this 507 MiB guest.
rm part4 part5
node boot-update.cjs handoff
test -x /run/system/linuxrc
test -f /run/update-trial
test -f /run/update-watch
test "$(stat -c %i /data/app)" != "$before"
test "$(stat -c %i /run/private/p8/soliobridge-updates/previous/app)" = "$before"
test "$(cat /data/app/database.db)" = paired
test "$(readlink /etc/bridge-web)" = /mnt/etc/bridge-web
grep -q ' /mnt/opt tmpfs ' /proc/mounts
grep -q ' /run/release squashfs ro,' /proc/mounts
grep -q ' /run/system squashfs ro,' /proc/mounts
for target in /run/release /run/system; do
    device=$(awk -v path="$target" '$2==path {print $1}' /proc/mounts)
    test "$(blockdev --getsize64 "$device")" = @SIZE@
    echo "@IMAGE@  $device" | sha256sum -c -
done
ip link set lo up
mkdir /run/bridge-control
node health.cjs &
health=$!
node boot-update.cjs watch
kill "$health"
test ! -e /run/update-trial
test ! -e /run/private/p8/soliobridge-updates/previous
test -s /run/private/p8/soliobridge-updates/active-v0.0.1
rm fixture/soliobridge-updates/*.bin /run/private/p8/soliobridge-updates/*.bin
echo SOLIO_HANDOFF_PASS
cd /opt
# Check the installed files as the gateway account, without starting services.
su -s /bin/sh nobody -c 'node -' <<'JS'
const fs = require("node:fs");
for (const name of ["mqtt", "js-yaml", "./snapshot.cjs", "./gateway-http.cjs", "./gateway-broker.cjs",
  "./wifi.cjs", "./cpu-power.cjs", "./cpu-metrics.cjs", "./bridge-api.cjs", "./bridge-mqtt.cjs"])
  require(name);
const dashboard = require("./dashboard.json");
for (const name of ["index.html", "inter.woff2", ...Object.values(dashboard).flat()]) {
  if (!fs.readFileSync(name).length) throw Error("Empty dashboard file " + name);
}
JS
ip link set eth0 up
ip addr add 192.0.2.1/24 dev eth0
su -s /bin/sh nobody -c 'umask 077; node /tmp/matter-worker.cjs'
echo SOLIO_UPDATE_PASS
"""

HEALTH = r"""
const fs = require("node:fs");
const {tag, z2m, herdsman} = require("./header.json");
require("node:http").createServer((req, res) => {
  fs.writeFileSync("/run/bridge-control/https-ready", "1");
  res.end(JSON.stringify({ persistent:true, phase:"Running", config:{local:true},
    broker:"Online", release:tag, version:z2m, herdsman }));
}).listen(8081, "127.0.0.1");
"""

STAGE = r"""
const fs = require("node:fs");
const pkg = require("./header.json");
const { policy } = require("./updates.cjs");
const transfer = require("./app-update.cjs").transfer("/data/app", { ...pkg, tag: policy.version });
const { id } = transfer.begin(pkg, "system");
async function upload() {
  let offset = 0;
  for await (const chunk of fs.createReadStream("part4", { highWaterMark: 384 * 1024 }))
    offset = transfer.chunk(id, offset, chunk).offset;
  await transfer.finish(id, () => "Running");
}
upload();
"""

EXERCISE = r"""
const fs = require("node:fs");
const { slots, mountRelease } = require("./boot-update.cjs");
const pkg = require("./header.json");
const base = {tag:"v0.0.1", z2m:"0.0.0", herdsman:pkg.herdsman};
const store = slots("fixture", base);
const pending = "fixture/bridgemax/app/.update-";
fs.copyFileSync("part4", pending + 4);
fs.writeFileSync(pending + "pending", JSON.stringify({pkg, scope:"system", phase:"Running"}));
const result = store.prepare();
if (!result.trial) throw Error("Trial refused");
mountRelease(result.state, store);
store.commit();
"""


def rehearse(package, zram_kernel=None):
    with (package / "test.sbu").open("rb") as stream:
        header = json.loads(stream.readline())
        header["signature"] = stream.readline().decode().strip()
        parts = [stream.read(n) for n, _ in header["sections"]]
        assert not stream.read(1) and len(parts) == 6
        for data, (size, checksum) in zip(parts, header["sections"], strict=True):
            assert len(data) == size and hashlib.sha256(data).hexdigest() == checksum
        worker = base64.b64decode(json.loads(parts[3])["matter.mjs"], validate=True)
        digest = hashlib.sha256(worker).hexdigest()
        assert (ROOT / "linux/matter/SHA256SUMS").read_text() == f"{digest}  matter.mjs\n"
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        disks = [] if zram_kernel else [work / "supervisor.img", work / "system.img"]
        for disk in disks:
            disk.write_bytes(bytes(len(parts[4])))
        staging = work / "fixture.tar"
        boot = (ROOT / "linux/boot-update.cjs").read_text(encoding="utf-8")
        guest = GUEST.replace("@IMAGE@", header["sections"][4][1])
        if zram_kernel:
            guest = guest.replace("@DISK_CHECKS@", 'test -b /dev/zram0 && test -r /sys/class/zram-control/hot_add')
        else:
            # The stock-root virtual kernel has no zram. Only the two fresh
            # virtio images below may be used for writes in this fixture.
            guest = guest.replace("@DISK_CHECKS@", '\n'.join(
                f'test "$(blockdev --getsize64 /dev/{dev})" = @SIZE@' for dev in ("vdc", "vdd")))
            boot = boot.replace('"/dev/zram" + id', 'id === "0" ? "/dev/vdc" : "/dev/vdd"')
            boot = boot.replace('"/sys/block/zram" + id + "/disksize"', '"/tmp/disksize" + id')
            boot = boot.replace("/sys/class/zram-control/hot_add", "/tmp/hot_add")
        with tarfile.open(staging, "w") as archive:
            for worker_name in ["matter-worker.cjs", "bridge-mqtt-worker.cjs"]:
                archive.add(ROOT / "tests" / worker_name, arcname=worker_name)
            for name in ["updates.cjs", "app-update.cjs"]:
                archive.add(ROOT / "linux" / name, arcname=name)
            archive.add(package / "update-key.pub", arcname="update-key.pub")
            for name, data in {
                "boot-update.cjs": (boot + "\nmodule.exports.mountRelease = mountRelease;\n").encode(),
                "exercise.cjs": EXERCISE.encode(), "stage.cjs": STAGE.encode(), "health.cjs": HEALTH.encode(),
                "disksize0": b"0", "disksize1": b"0", "hot_add": b"1",
                "header.json": json.dumps(header).encode(), "part4": parts[4], "part5": parts[5],
                "guest.sh": guest.replace("@SIZE@", str(len(parts[4]))).replace("@WORKER@", digest).encode(),
            }.items():
                item = tarfile.TarInfo(name)
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
        qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(CACHE / "qemu/qemu-system-aarch64.exe")
        cmd = [qemu, "-machine", "virt,gic-version=3", "-cpu", "cortex-a35", "-smp", "4", "-m", "507M",
               "-nodefaults", "-display", "none", "-monitor", "none", "-serial", "stdio",
               # An isolated hub lets the production worker bind IPv6 and mDNS without a host uplink.
               "-netdev", "hubport,id=isolated,hubid=0", "-device", "virtio-net-device,netdev=isolated,bus=virtio-mmio-bus.4",
               "-no-reboot", "-kernel", str(zram_kernel or CACHE / "out/stock-root-virt/Image"),
               "-append", "console=ttyAMA0 earlycon=pl011,0x9000000 initcall_blacklist=sgs_init_late "
               "root=/dev/vda rootfstype=squashfs ro init=/bin/sh devtmpfs.mount=1 panic=1"]
        for index, file in enumerate([ROOT / "firmware/root.squashfs", staging, *disks]):
            mode = "off" if file in disks else "on"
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
                             b"mount -t tmpfs tmpfs /tmp && cd /tmp && tar xf /dev/vdb && sh -x guest.sh; poweroff -f\n\n"):
                    process.stdin.write(bytes([byte]))
                    process.stdin.flush()
                    time.sleep(0.005)
                # Allow time for the signed handoff and three emulated Matter starts.
                try:
                    process.wait(timeout=1200)
                except subprocess.TimeoutExpired as exc:
                    raise RuntimeError(log.read_bytes()[-1800:]) from exc
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
        markers = {b"SOLIO_UPDATE_PASS", b"SOLIO_HANDOFF_PASS"}
        if process.returncode or not markers.issubset(log.read_bytes().replace(b"\r", b"").splitlines()):
            raise RuntimeError(log.read_bytes()[-1800:])
        if any(disk.read_bytes() != parts[4] for disk in disks):
            raise RuntimeError("Unexpected RAM image")
        print("ARM64 signed supervisor handoff, data switch, rollback, readbacks and Matter pairing window passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zram-kernel", type=Path, help="ARM64 virt kernel with built-in zram and virtio support")
    rehearse(Path(os.environ["SOLIO_TEST_PACKAGE"]), parser.parse_args().zram_kernel)
