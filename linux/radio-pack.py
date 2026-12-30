"""Install Bridge-MT V1.1 radio support into the private Alpine staging root."""

import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

from bridge_clone import OFFSET, SIZE, check_kernel, check_layout, save_version, stock_size, stock_version

HERE = Path(__file__).resolve().parent
CACHE = HERE.parent / "dev/work/linux"
ALPINE = "https://dl-cdn.alpinelinux.org/alpine/v3.23/main/aarch64/"
# Only these ARM64 add-ons use Alpine 3.24. Keep the patched Dropbear
# release and its two accounting libraries together on the 3.23 root.
SSH = {
    "dropbear": ("usr/sbin/dropbear", "usr/bin/dropbearkey"),
    "utmps": ("usr/lib/libutmps.so.0.1.3.3",),
    "skalibs": ("usr/lib/libskarnet.so.2.15.0.0",),
}
SONAMES = {
    "usr/lib/libutmps.so.0.1.3.3": "usr/lib/libutmps.so.0.1",
    "usr/lib/libskarnet.so.2.15.0.0": "usr/lib/libskarnet.so.2.15",
}
TOOLS = {
    **SSH,
    "hostapd": ("usr/sbin/hostapd", "usr/bin/hostapd_cli"),
    "dnsmasq": ("usr/sbin/dnsmasq",),
}


def install(name, data, mode):
    dest = Path(name)
    if not dest.resolve().is_relative_to(Path.cwd()):
        raise ValueError(f"Destination escapes the staging directory: {name}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("xb") as f:
        f.write(data)
    dest.chmod(mode)


def cached(name, digest):
    # Pin APKs verified with the aarch64 keys in the public Alpine root.
    path = CACHE / name
    if path.exists():
        payload = path.read_bytes()
    else:
        repo = ALPINE.replace("v3.23", "v3.24") if name.split("-", 1)[0] in SSH else ALPINE
        with urllib.request.urlopen(repo + name, timeout=30) as response:
            payload = response.read()
    if hashlib.sha256(payload).hexdigest() != digest:
        raise ValueError(f"Alpine package checksum failed: {name}")
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)
    return payload


def package(name, digest):
    payload = cached(name, digest)
    # Omit example credentials, default configurations, service and install scripts.
    with tarfile.open(fileobj=io.BytesIO(payload), ignore_zeros=True) as tar:
        for binary in TOOLS[name.split("-", 1)[0]]:
            entry = tar.getmember(binary)
            if not entry.isfile():
                raise ValueError(f"Expected a regular file: {binary}")
            install(SONAMES.get(binary, binary), tar.extractfile(entry).read(), 0o755)


def read_stock(root, manifest):
    # Use only regular files in a complete reviewed set. Never mix variants.
    listing = subprocess.check_output(
        ["unsquashfs", "-lln", root, "lib/firmware/aic8800D80", "lib/modules", "etc/profile"],
        text=True,
    ).splitlines()
    regular = set()
    firmware = set()
    for line in listing:
        _, separator, name = line.partition(" squashfs-root/")
        if not separator:
            continue
        if line.startswith("-"):
            regular.add(name)
        if name.startswith("lib/firmware/aic8800D80/"):
            firmware.add(name)

    def read(name):
        return subprocess.check_output(["unsquashfs", "-no-wildcards", "-cat", root, name])

    profile = read("etc/profile").decode("ascii", "replace") if "etc/profile" in regular else ""
    for variant in manifest["variants"]:
        pins = manifest["common"] | variant
        if not pins.keys() <= regular or firmware != {p for p in pins if p.startswith("lib/firmware/")}:
            continue
        files = {}
        for name, digest in pins.items():
            payload = read(name)
            if hashlib.sha256(payload).hexdigest() != digest:
                break
            files[name] = payload
        else:
            return stock_version(profile), files
    raise ValueError("Unrecognized SONOFF radio drivers or firmware")


def main(stock):
    if os.geteuid() == 0 or not Path("etc/bridge-stock-root").is_file():
        raise ValueError("Run as a regular user inside the extracted Bridge-MT root")
    if not Path("etc/alpine-release").read_text().startswith("3.23."):
        raise ValueError("Expected the pinned Alpine 3.23 base")
    if not stock.is_file() or stock.stat().st_size != SIZE or stock.name != "first.img":
        raise ValueError("Expected a complete private stock capture")
    with stock.open("rb") as f:
        check_layout(f)
        check_kernel(f)
        f.seek(OFFSET)
        used = stock_size(f.read(96))
        manifest = json.loads((HERE / "radio-pack.json").read_text())
        # Restrict unsquashfs to the stock root, even for malformed offsets.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "p6.sqfs"
            f.seek(OFFSET)
            root.write_bytes(f.read(used))
            version, files = read_stock(root, manifest)
        f.seek(0)
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    save_version(stock.parent, version, digest)
    for name, payload in files.items():
        install(name, payload, 0o644)
    for name, digest in manifest["alpine"].items():
        package(name, digest)


if __name__ == "__main__":
    if sys.argv[1:] == ["--cache-only"]:
        for name, digest in json.loads((HERE / "radio-pack.json").read_text())["alpine"].items():
            cached(name, digest)
    else:
        main(Path(sys.argv[1]).resolve())
