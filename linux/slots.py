"""Local QEMU image slots. Never opens a physical disk."""

import hashlib
import json
import shutil
import subprocess
import socket
import time
import urllib.request
from http.client import HTTPException


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value))
    tmp.replace(path)


def launch(cmd, out, rebuild, rollback, fixture, pcupid=False):
    root = out / ("fixture" if fixture else "gateway")
    root.mkdir(exist_ok=True)
    base = 28080 if fixture else 18080
    for port in (base, base + 1, base + 3, base + 4):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", port))
    active = root / "active.json"
    old = json.loads(active.read_text()) if active.exists() else None
    other = "B" if old == "A" else "A"
    slot = other if rollback or rebuild or not old else old
    folder = root / slot
    folder.mkdir(exist_ok=True)
    manifest = folder / "manifest.json"
    names = ("Image" if pcupid else "vmlinuz-virt", "z2m.cpio.gz")
    if rebuild or (not old and not rollback):
        for name in names:
            shutil.copyfile(out / name, folder / name)
        write(manifest, {name: digest(folder / name) for name in names})
    if not manifest.exists():
        raise SystemExit("No previous image in this profile")
    hashes = json.loads(manifest.read_text())
    for name in names:
        if digest(folder / name) != hashes[name]:
            raise SystemExit("Slot integrity check failed for " + name)
    disk = root / "settings.raw"
    if disk.is_symlink() or (disk.exists() and not disk.is_file()):
        raise SystemExit("Expected a regular virtual disk")
    if not disk.exists():
        with disk.open("xb") as f:
            f.truncate(64 * 1024 * 1024)
        cmd[-1] += " lab.newdisk=1"
    if fixture:
        cmd[-1] += " lab.fixture=1"
    build = hashes[names[1]][:12]
    cmd[-1] += f" lab.z2m=1 lab.slot={slot} lab.build={build} lab.port={base + 1}"
    cmd[cmd.index("-kernel") + 1] = str(folder / names[0])
    cmd[cmd.index("-initrd") + 1] = str(folder / names[1])
    forwards = [(base, 8080), (base + 1, 8081), (base + 3, 1883), (base + 4, 6638)]
    net = "user,id=n" + "".join(
        f",hostfwd=tcp:127.0.0.1:{src}-:{dst}" for src, dst in forwards
    )
    i = cmd.index("-nic")
    cmd[i : i + 2] = [
        "-netdev",
        net,
        "-device",
        "virtio-net-device,netdev=n",
        "-drive",
        "file=" + str(disk).replace(",", ",,") + ",format=raw,if=none,id=data",
        "-device",
        "virtio-blk-device,drive=data",
    ]
    url = f"http://127.0.0.1:{base + 1}"
    print(f"Booting {slot} ({build}) at {url}", flush=True)
    with subprocess.Popen(cmd, stdin=subprocess.DEVNULL) as proc:
        try:
            deadline = time.monotonic() + 180
            while proc.poll() is None and time.monotonic() < deadline:
                try:
                    with urllib.request.urlopen(url + "/status", timeout=3) as r:
                        data = json.load(r)
                    if (
                        data.get("build") == build
                        and data.get("slot") == slot
                        and data.get("storage")
                    ):
                        write(active, slot)
                        print("Gateway healthy", flush=True)
                        if proc.wait():
                            raise SystemExit("Guest exited with error")
                        return
                except (OSError, ValueError, HTTPException):
                    pass
                time.sleep(2)
            raise SystemExit("Boot failed. Active slot unchanged.")
        finally:
            if proc.poll() is None:
                proc.terminate()
