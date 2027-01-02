"""Produce reproducible RAM boot archives from the same public inputs as the installer."""
import base64
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile


def archive(root, names):
    output = io.BytesIO()

    def normalize(info):
        if not (info.isfile() or info.isdir() or info.issym()):
            raise ValueError("Unexpected device or hard link")
        info.uid = info.gid = info.mtime = 0
        info.uname = info.gname = ""
        info.mode &= 0o777
        return info

    with gzip.GzipFile(fileobj=output, mode="wb", mtime=0, compresslevel=6) as stream:
        with tarfile.open(fileobj=stream, mode="w", format=tarfile.GNU_FORMAT) as tar:
            for name in names:
                tar.add(root / name, arcname=name, filter=normalize)
    return output.getvalue()


def radio(root, pins):
    """Ship a complete reviewed set for this kernel or use the installed set."""
    directories = ("lib/modules", "lib/firmware/aic8800D80")
    if all(not (root / name).exists() for name in directories):
        for name in directories:
            (root / name).symlink_to("/mnt/" + name)
        return
    actual = {}
    for name in directories:
        folder = root / name
        if not folder.is_dir() or folder.is_symlink():
            raise ValueError("Incomplete radio set")
        for file in folder.rglob("*"):
            if file.is_symlink():
                raise ValueError("Invalid radio link")
            if file.is_file():
                relative = file.relative_to(root).as_posix()
                if name == "lib/modules" and not relative.startswith("lib/modules/6.1.111-rt42/"):
                    raise ValueError("Wrong module kernel")
                actual[relative] = hashlib.sha256(file.read_bytes()).hexdigest()
    if not any(actual == (variant | pins["common"]) for variant in pins["variants"]):
        raise ValueError("Unreviewed radio set")


def build():
    os.umask(0o022)
    with tempfile.TemporaryDirectory() as work:
        root = Path(work) / "root"
        subprocess.run(["unsquashfs", "-no-progress", "-strict-errors", "-no-xattrs",
                        "-d", root, "-excludes", "firmware/root.squashfs", "dev/console"],
                       check=True, stdout=subprocess.DEVNULL)
        if (root / "etc/bridge-web").exists() or not (root / "etc/bridge-stock-root").is_file():
            raise ValueError("Expected public root")
        with tarfile.open("installer/assets/public.tar.gz") as assets:
            assets.extractall(root, filter="data")
        paths = json.loads(Path("installer/firmware.json").read_bytes())
        inputs = json.load(sys.stdin)
        if inputs.keys() != paths.keys():
            raise ValueError("Incomplete or unexpected firmware components")
        for name, encoded in inputs.items():
            dest = root / paths[name]
            if dest.is_symlink() or not dest.resolve().is_relative_to(root):
                raise ValueError("Invalid runtime destination")
            dest.write_bytes(base64.b64decode(encoded, validate=True))
            dest.chmod(0o755 if name == "board-init" or name.endswith(".sh") else 0o644)
        modules = root / "opt/node_modules"
        service = json.loads((modules / "zigbee2mqtt/package.json").read_bytes())
        version = service["version"]
        herdsman = json.loads((modules / "zigbee-herdsman/package.json").read_bytes())["version"]
        if (service["dependencies"]["zigbee-herdsman"] != herdsman or
                (modules / "zigbee2mqtt/node_modules/zigbee-herdsman").exists()):
            raise ValueError("Inconsistent Zigbee2MQTT driver")
        if f'!== "{herdsman}"' not in (root / "opt/bridge-zigbee.cjs").read_text():
            raise ValueError("Review the coordinator resume guard before updating herdsman")
        # The installed read-only p6 stays mounted at /mnt during a RAM boot.
        (root / "etc/bridge-web").symlink_to("/mnt/etc/bridge-web")
        radio(root, json.loads(Path("linux/radio-pack.json").read_bytes()))
        build = hashlib.sha256()
        for file in sorted(root.rglob("*")):
            if not file.is_symlink() and file.is_file():
                build.update(str(file.relative_to(root)).encode() + b"\0")
                with file.open("rb") as stream:
                    build.update(hashlib.file_digest(stream, "sha256").digest())
        (root / "etc/bridge-hardware").write_text("bridge-mt-" + build.hexdigest()[:12] + "\n")
        image = Path(work) / "runtime.squashfs"
        subprocess.run(["mksquashfs", root, image, "-noappend", "-all-root", "-no-xattrs",
                        "-comp", "xz", "-b", "131072", "-all-time", "0", "-mkfs-time", "0",
                        "-processors", "2", "-no-progress"], check=True, stdout=subprocess.DEVNULL)
        system = image.read_bytes()
        if len(system) % 4096:
            raise ValueError("Unaligned zram image")
        # Ship the reviewed startup guard with the exact driver it protects.
        zigbee = archive(root / "opt", ["node_modules", "bridge-zigbee.cjs"])
        out = sys.stdout.buffer
        out.write(json.dumps([version, herdsman, len(system)]).encode() + b"\n")
        out.write(system)
        out.write(zigbee)


if __name__ == "__main__":
    build()
