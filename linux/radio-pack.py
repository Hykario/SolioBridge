"""Install Bridge-MT V1.1 radio support into the private Alpine staging root."""

import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import urllib.request

from bridge_clone import OFFSET, SIZE, check_kernel, check_layout, squashfs

HERE = Path(__file__).resolve().parent
CACHE = HERE.parent / "dev/work/linux"
ALPINE = "https://dl-cdn.alpinelinux.org/alpine/v3.23/main/aarch64/"
TOOLS = {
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
        with urllib.request.urlopen(ALPINE + name, timeout=30) as response:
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
            install(binary, tar.extractfile(entry).read(), 0o755)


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
        if squashfs(f.read(96)) != (6180, 81089774):
            raise ValueError("Expected the original SONOFF V1.1.0 p6")
    manifest = json.loads((HERE / "radio-pack.json").read_text())
    # The caller has already checked both stock captures. Read only the
    # approved drivers and firmware from p6, never the configured data on p8.
    for name, digest in manifest["stock"].items():
        payload = subprocess.check_output(
            ["unsquashfs", "-o", str(OFFSET), "-no-wildcards", "-cat", stock, name]
        )
        if hashlib.sha256(payload).hexdigest() != digest:
            raise ValueError(f"Unexpected stock radio file: {name}")
        install(name, payload, 0o644)
    for name, digest in manifest["alpine"].items():
        package(name, digest)


if __name__ == "__main__":
    if sys.argv[1:] == ["--cache-only"]:
        for name, digest in json.loads((HERE / "radio-pack.json").read_text())["alpine"].items():
            cached(name, digest)
    else:
        main(Path(sys.argv[1]).resolve())
