"""Rebuild or verify the installer's public files as an ordinary Linux user.

Run python3 -B installer/assets/build.py [--check] on Ubuntu 24.04 x86-64.
Requires the pinned Alpine packages in dev/work/linux/
or Internet access. The temporary root never receives a board image or keys.
"""

import argparse
from contextlib import chdir
import gzip
import hashlib
from importlib import import_module
import io
import json
import os
from pathlib import Path
import sys
import tarfile
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
LINUX = HERE.parents[1] / "linux"
sys.path.insert(0, str(LINUX))
radio = import_module("radio-pack")
voice = import_module("panel-voice")


def build():
    # Share the manual firmware builder's package verification and rendering.
    # Only the listed regular files enter the archive, never a directory tree.
    with TemporaryDirectory() as tmp, chdir(tmp):
        packages = json.loads((LINUX / "radio-pack.json").read_text())["alpine"]
        for name, digest in packages.items():
            radio.package(name, digest)
        prompts = Path("usr/lib/bridge/voice")
        prompts.parent.mkdir(parents=True)
        voice.render_prompts(prompts)
        files = {radio.SONAMES.get(path, path): 0o755 for group in radio.TOOLS.values() for path in group}
        files.update({f"{prompts}/{name}.wav": 0o644 for name in voice.PROMPTS})
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w", format=tarfile.USTAR_FORMAT) as tar:
            for name, mode in sorted(files.items()):
                data = Path(name).read_bytes()
                entry = tarfile.TarInfo(name)
                entry.mode = mode
                entry.size = len(data)
                tar.addfile(entry, io.BytesIO(data))
        return buf.getvalue()


def checksum(data):
    return f"{hashlib.sha256(data).hexdigest()}  public.tar.gz\n".encode("ascii")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare without writing")
    args = parser.parse_args()
    if sys.platform != "linux" or os.geteuid() == 0:
        raise SystemExit("Run as a regular user on x86-64 Linux.")
    archive = HERE / "public.tar.gz"
    manifest = HERE / "SHA256SUMS"
    contents = build()
    if args.check:
        data = archive.read_bytes()
        # zlib versions may compress the same tar stream differently.
        if manifest.read_bytes() != checksum(data) or gzip.decompress(data) != contents:
            raise SystemExit("Public installer assets differ from the pinned build.")
    else:
        buf = io.BytesIO()
        with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as stream:
            stream.write(contents)
        data = buf.getvalue()
        archive.write_bytes(data)
        manifest.write_bytes(checksum(data))
    print(checksum(data).decode("ascii"), end="")
