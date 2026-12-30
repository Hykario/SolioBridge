"""Verify the installer payload against the reviewed licenses and dnsmasq source."""

import argparse
import gzip
from hashlib import sha256, sha512
import io
import json
from pathlib import Path
import re
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
ASSETS = ROOT / "installer/assets"
SOURCE = HERE / "dnsmasq-2.91-r1-source.tar"
SOURCE_SHA256 = "192eeb21c76f0d30cda9463400abc5e3ec8667d57245e1796bd8e316a6471c96"
# Pin the tar contents, independent of zlib compression details.
PAYLOAD_SHA256 = "69195b4e91d790edfeefa98530f45817b53b476a128efdf6f9a5fc50d56a959b"
PACKAGES = {
    "dropbear-2026.95-r0.apk": (
        "aa0e476dce7284572dbd1b313e7b9d93e02ec8ee6fcb987fe9876e4b621a9988",
        "4f90635f6be4baea945c1549f6f9bee72c46b770",
        ("usr/sbin/dropbear", "usr/bin/dropbearkey"),
    ),
    "utmps-libs-0.1.3.3-r0.apk": (
        "d6487b6f260728969191314f6706d4cc62527370e757ec3ac6f7fee8ed38cf88",
        "900a4ecef77ae677eab8243b99f2c40cbf8ea35b",
        ("usr/lib/libutmps.so.0.1.3.3",),
    ),
    "skalibs-libs-2.15.0.0-r0.apk": (
        "7ea58fb512067402b519079fcce8a48381eb2b9c690341c4a017aa15f719c198",
        "f148233038fa9b35932a7996df29f110b32c2160",
        ("usr/lib/libskarnet.so.2.15.0.0",),
    ),
    "dnsmasq-2.91-r1.apk": (
        "ee0643977bc4db3ca618d3bca6ec31d1cecd28b3fc911f5cc9f2f434c299d83a",
        "dd670a296c3f2dd13c9ea43590ede4845aa7dad6",
        ("usr/sbin/dnsmasq",),
    ),
    "hostapd-2.11-r4.apk": (
        "b60dda7a19b8b5b67c5a29319718695fca6ebb6168bfde0874c803b8d1d84ec6",
        "f6e4cdf0245ddfb478e2b58905a7c5ab8bb34838",
        ("usr/sbin/hostapd", "usr/bin/hostapd_cli"),
    ),
}


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def verify_source():
    data = SOURCE.read_bytes()
    check(sha256(data).hexdigest() == SOURCE_SHA256, "Unexpected dnsmasq source archive")
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        recipe = archive.extractfile("dnsmasq/APKBUILD").read().decode()
        entries = re.findall(r"^([0-9a-f]{128})  (\S+)$", recipe, re.MULTILINE)
        check(len(entries) == 12, "Unexpected Alpine recipe inputs")
        for digest, name in entries:
            contents = archive.extractfile("dnsmasq/" + name).read()
            check(sha512(contents).hexdigest() == digest, f"Source mismatch for {name}")
        with tarfile.open(fileobj=archive.extractfile("dnsmasq/dnsmasq-2.91.tar.xz")) as upstream:
            for name in ("COPYING", "COPYING-v3", "src/dnsmasq.c"):
                check(upstream.getmember("dnsmasq-2.91/" + name).size > 0, f"Missing {name}")


def verify_payload(apks):
    packages = json.loads((ROOT / "linux/radio-pack.json").read_text())["alpine"]
    check(packages == {k: v[0] for k, v in PACKAGES.items()}, "Review Alpine package changes")
    data = (ASSETS / "public.tar.gz").read_bytes()
    check((ASSETS / "SHA256SUMS").read_text() == f"{sha256(data).hexdigest()}  public.tar.gz\n",
          "Unexpected installer asset checksum")
    payload = gzip.decompress(data)
    check(sha256(payload).hexdigest() == PAYLOAD_SHA256, "Review installer asset changes")
    if apks is None:
        return
    with tarfile.open(fileobj=io.BytesIO(payload)) as assets:
        for name, (digest, commit, executables) in PACKAGES.items():
            package = (apks / name).read_bytes()
            check(sha256(package).hexdigest() == digest, f"Package mismatch for {name}")
            # APK v2 stores metadata and data in concatenated gzip streams.
            with tarfile.open(fileobj=io.BytesIO(package), ignore_zeros=True) as archive:
                metadata = archive.extractfile(".PKGINFO").read().decode().splitlines()
                check(f"commit = {commit}" in metadata and "arch = aarch64" in metadata,
                      f"Unexpected build origin for {name}")
                for executable in executables:
                    installed = executable.rsplit(".", 2)[0] if executable.startswith("usr/lib/") else executable
                    check(archive.extractfile(executable).read() == assets.extractfile(installed).read(),
                          f"Binary mismatch for {executable}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apks", type=Path, help="also compare binaries against this APK directory")
    args = parser.parse_args()
    verify_source()
    verify_payload(args.apks)
    print("Verified installer asset pins and dnsmasq source" + (" against Alpine APKs" if args.apks else ""))
