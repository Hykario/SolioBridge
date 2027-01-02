"""Pinned Alpine runtime plus precompiled Z2M. No npm lifecycle scripts."""

import json
import shutil
import stat
import subprocess
import tarfile
import os
from pathlib import Path

LAB_ASSETS = (
    "manager.cjs", "cpu-metrics.cjs", "gateway-settings.cjs", "gateway-http.cjs", "gateway-broker.cjs",
    "index.html", "dashboard.json", "inter.woff2", "Inter-LICENSE.txt",
    *json.loads(Path(__file__).with_name("dashboard.json").read_bytes())["shared"],
)


def populate(add, cache, here, checked, portable=False, builtin=False):
    app = cache / "app"
    app.mkdir(exist_ok=True)
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(here / name, app / name)
    subprocess.run(
        [
            shutil.which("npm.cmd" if os.name == "nt" else "npm"),
            "ci",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--os=linux",
            "--cpu=arm64",
            "--libc=musl",
        ],
        cwd=app,
        check=True,
    )
    dirs = {"bin", "etc", "sbin", "usr", "usr/bin", "usr/lib", "opt"}

    def put(name, data, mode=stat.S_IFREG | 0o644):
        for parent in reversed(Path(name).parents):
            p = parent.as_posix()
            if p != "." and p not in dirs:
                dirs.add(p)
                add(p, stat.S_IFDIR | 0o755)
        add(name, mode, data)

    for name, digest in json.loads((here / "apks.json").read_text()).items():
        apk = cache / name
        if not apk.exists():
            import urllib.request

            urllib.request.urlretrieve(
                "https://dl-cdn.alpinelinux.org/alpine/v3.23/main/aarch64/" + name, apk
            )
        checked(apk, digest)
        with tarfile.open(apk, ignore_zeros=True) as tar:
            for m in tar:
                if portable and m.name in (
                    "usr/bin/socat",
                    "sbin/mke2fs",
                    "etc/mke2fs.conf",
                ):
                    continue
                if m.name.startswith(
                    (
                        "usr/lib/",
                        "usr/bin/socat",
                        "usr/sbin/mosquitto",
                        "sbin/mke2fs",
                        "etc/mke2fs.conf",
                        "usr/bin/node",
                        "bin/udevadm",
                        "usr/share/icu/",
                    )
                ):
                    if m.isfile():
                        put(m.name, tar.extractfile(m).read(), stat.S_IFREG | m.mode)
                    elif m.issym():
                        put(m.name, m.linkname.encode(), stat.S_IFLNK | 0o777)
    if not portable and not builtin:
        iso = cache / "virt.iso"
        subprocess.run(
            [os.environ.get("BSDTAR", "tar"), "-xf", str(iso), "boot/initramfs-virt"],
            cwd=cache,
            check=True,
        )
        for mod in (
            "virtio_mmio",
            "failover",
            "net_failover",
            "virtio_net",
            "af_packet",
            "virtio_blk",
            "crc16",
            "mbcache",
            "jbd2",
            "ext4",
        ):
            data = subprocess.check_output(
                [
                    os.environ.get("BSDTAR", "tar"),
                    "-xOf",
                    str(cache / "boot/initramfs-virt"),
                    "*/" + mod + ".ko",
                ]
            )
            if not data:
                raise ValueError(mod)
            put("opt/" + mod + ".ko", data)
    for f in sorted((app / "node_modules").rglob("*")):
        if not f.is_file() or ".bin" in f.parts or f.name.endswith((".map", ".d.ts")):
            continue
        if "prebuilds" in f.parts and "linux-arm64" not in f.parts:
            continue
        put("opt/" + f.relative_to(app).as_posix(), f.read_bytes())
    if not portable:
        put(
            "opt/boot-gateway",
            (here / "boot-gateway").read_bytes().replace(b"\r\n", b"\n"),
            stat.S_IFREG | 0o755,
        )
    if portable:
        put("opt/ram-test.cjs", (here / "ram-test.cjs").read_bytes())
    for name in LAB_ASSETS:
        put("opt/" + name, (here / name).read_bytes())
    put("opt/soliobridge.png", (here.parent / "docs/assets/icon.png").read_bytes())
