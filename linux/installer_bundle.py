"""Public inputs for the portable installer. Never package a whole checkout."""

import hashlib
import os
from pathlib import Path
import shutil
import sys
import tempfile


RECOVERY = """
bridge_trial.py bridge_flash.py bridge_clone.py bridge_backup.py bridge_backup.cjs
bridge_data.py verify_backup.py check_lan_boot.py p6-write.sh p8-write.sh
""".split()
BUILD = """
board-root.sh board-init bridge-hardware.sh bridge-storage.sh hardware-dhcp.sh
bridge-panel.sh bridge-speaker.sh bridge-zigbee.cjs panel.cjs panel-voice.py
radio-pack.py radio-pack.json bridge-bluetooth.cjs radio.cjs ipv4.cjs owner.cjs
enrollment.cjs ethernet_access.py lan-status.cjs manager.cjs index.html
ethernet.cjs login.html
""".split()
INPUTS = [
    "firmware/prepare.sh",
    "firmware/root.squashfs",
    "firmware/SHA256SUMS",
    "firmware/README.md",
    "linux/README.md",
    "docs/usb-flash.md",
    "docs/README.md",
    "docs/software.md",
    "docs/assets/icon.png",
    "docs/hardware/usb-pads.png",
    "docs/hardware/unshielded-pins.png",
    *("linux/" + name for name in RECOVERY + BUILD),
]


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def workspace():
    """Frozen resources disappear at exit. Keep build files and recovery data on disk."""
    if not getattr(sys, "frozen", False):
        return Path(__file__).resolve().parents[1]
    source = Path(sys._MEIPASS)
    # Each public bundle gets an isolated workspace. Never replace a user's files.
    manifest = {name: checksum(source / name) for name in INPUTS}
    tag = hashlib.sha256("".join(manifest.values()).encode()).hexdigest()[:16]
    base = Path(os.environ["LOCALAPPDATA"]) / "SolioBridge"
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = base / tag
    if not root.exists():
        with tempfile.TemporaryDirectory(dir=base) as scratch:
            tmp = Path(scratch) / "bundle"
            for name in INPUTS:
                (tmp / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source / name, tmp / name)
            tmp.rename(root)
    if any(checksum(root / name) != expected for name, expected in manifest.items()):
        raise ValueError("Installer resources changed. Preserve backups and extract a fresh copy.")
    return root.resolve()


def save_tools(root, release):
    """Keep the tested recovery scripts together with this private release."""
    target = release / "tools"
    target.mkdir(mode=0o700)
    lines = []
    for name in RECOVERY:
        src = root / "linux" / name
        shutil.copyfile(src, target / name)
        if checksum(src) != checksum(target / name):
            raise ValueError("Recovery file copy failed")
        lines.append(f"{checksum(src)}  {name}\n")
    (target / "SHA256SUMS").write_text("".join(lines), encoding="ascii", newline="\n")
    (release / "RECOVERY.txt").write_text(
        "Private SolioBridge recovery archive for this physical bridge only.\n"
        "Preserve the complete folder and the sibling stock capture on separate private storage.\n"
        "The verified recovery path requires working p7, Ethernet, USB-C and the CH340.\n"
        "Read docs/usb-flash.md and linux/README.md in the installer workspace first.\n"
        "From this folder with Python 3.13+ (OpenSSL PSK) and pyserial, replace PORT with your adapter:\n"
        "python tools/bridge_flash.py --port PORT . --check-restore\n"
        "Only for a deliberate stock restore after checks pass, replacing p8 data and p6:\n"
        "python tools/bridge_flash.py --port PORT . --restore\n"
        "Power-cycle only at the prompt. Never write a whole-disk file to the bridge.\n"
        "The MG24 is separate. Disk restoration cannot restore coordinator state.\n",
        encoding="ascii",
    )
