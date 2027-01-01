"""Install pinned ARM64 runtime packages into the temporary hardware root."""
import hashlib
import json
import math
from pathlib import Path
import shutil
import struct
import sys
import tarfile
import urllib.request
import wave

from overlay import LAB_ASSETS

HERE = Path(__file__).resolve().parent
CACHE = HERE.parent / "dev/work/linux"


def install(root):
    packages = json.loads((HERE / "hardware-apks.json").read_text())
    for name, digest in packages.items():
        apk = CACHE / name
        if not apk.exists():
            urllib.request.urlretrieve(
                "https://dl-cdn.alpinelinux.org/alpine/v3.23/main/aarch64/" + name, apk
            )
        if hashlib.sha256(apk.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Bad checksum for {name}")
        with tarfile.open(apk, ignore_zeros=True) as tar:
            for entry in tar:
                if not entry.name.startswith(("usr/", "etc/", "sbin/", "lib/")):
                    continue
                if entry.isfile() or entry.issym():
                    tar.extract(entry, path=root, filter="data")
    for source, target in [
        ("bridge-hardware.sh", "usr/sbin/bridge-hardware"),
        ("hardware-dhcp.sh", "usr/lib/bridge/dhcp"),
        ("lan-status.cjs", "opt/lan-status.cjs"),
    ]:
        dest = root / target
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(HERE / source, dest)
        dest.chmod(0o755 if source.endswith(".sh") else 0o644)
    for rel, target in [("etc/resolv.conf", "/run/resolv.conf"),
                        ("etc/machine-id", "/run/machine-id"),
                        ("var/lib/bluetooth", "/run/bluetooth")]:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.unlink(missing_ok=True)
        path.symlink_to(target)
    for name, record in [("passwd", "messagebus:x:298:298:dbus:/run/dbus:/sbin/nologin"),
                         ("group", "messagebus:x:298:")]:
        file = root / "etc" / name
        if any(line.split(":")[2] == "298" for line in file.read_text().splitlines()):
            raise ValueError("D-Bus user ID in use")
        with file.open("a") as out:
            print(record, file=out)
    with wave.open(str(root / "usr/lib/bridge/test.wav"), "wb") as audio:
        audio.setparams((2, 2, 48000, 0, "NONE", "NONE"))
        audio.writeframes(b"".join(struct.pack("<h", round(
            512 * math.sin(2 * math.pi * 600 * i / 48000) * min(1, i / 480, (9600-i) / 480)
        )) * 2 for i in range(9600)))
    build = hashlib.sha256()
    build.update((root / "opt/soliobridge.png").read_bytes())
    for name in ("board-init", "board-selftest.sh", "bridge-hardware.sh", "hardware-dhcp.sh", *LAB_ASSETS,
                 "lan-status.cjs", "hardware-apks.json", "hardware_root.py", "hardware_tree.py",
                 "hardware-config.sh", "package-lock.json"):
        build.update((HERE / name).read_bytes())
    (root / "etc/bridge-hardware").write_text("bridge-mt-" + build.hexdigest()[:12] + "\n")


if __name__ == "__main__":
    install(Path(sys.argv[1]).resolve())
