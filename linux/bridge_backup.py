"""Read the complete Bridge-MT SD NAND twice over TLS during a RAM trial."""

import argparse
import hashlib
import ipaddress
from pathlib import Path
import ssl
import time

import bridge_trial
from bridge_clone import (
    OFFSET, ROOT, SIZE, check_kernel, check_layout, save_version, stock_size, stock_version,
)
from bridge_transfer import receive, stage_helper
from verify_backup import verify

HERE = Path(__file__).resolve().parent
PRIVATE = HERE.parent / "dev/local-backups"


def capture(board, ip, root=ROOT, *, folder=None, progress=None):
    ip = str(ipaddress.IPv4Address(ip))
    if not getattr(ssl, "HAS_PSK", False):
        raise RuntimeError("Use Python 3.13 or newer with OpenSSL PSK support")
    mounts = board.shell("cat /proc/mounts")
    if (
        "/dev/zram0 /tmp/trial squashfs ro," not in mounts
        or "tmpfs /tmp/trial/run tmpfs " not in mounts
        or "/dev/root / squashfs ro," not in mounts
        or "/dev/mmcblk" in mounts
        or f"inet {ip}/" not in board.shell("ip -o -4 addr show eth0")
    ):
        raise ValueError("Expected the read-only RAM trial and its wired IPv4 address")
    board.shell(
        "grep -q ' 179:6 / / ro,.* - squashfs ' /proc/self/mountinfo && "
        "test ! -e /etc/bridge-stock-root"
    )
    profile = board.shell("grep '^[[:space:]]*export CUBE_VERSION=' /etc/profile 2>/dev/null || true")
    version = stock_version(profile)
    if folder is None:
        folder = PRIVATE / (time.strftime("stock-%Y%m%d-%H%M%S") + f"_SONOFF-{version}")
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    stage_helper(board)
    first, second = folder / "first.img", folder / "second.img"
    for index, dest in enumerate((first, second), 1):
        print(f"Reading {SIZE} bytes into {dest.name}", flush=True)
        receive(board, ip, dest, progress=(
            (lambda done, total, n=index: progress(n, done, total)) if progress else None
        ))
    digest = verify(first, second, SIZE)
    print(f"Both full disk reads match in {folder}", flush=True)
    (folder / "SHA256SUMS").write_text(
        "".join(f"{digest}  {f.name}\n" for f in (first, second)), encoding="ascii"
    )
    with first.open("rb") as disk:
        check_layout(disk)
        check_kernel(disk)
        disk.seek(OFFSET)
        stock_size(disk.read(96))
    save_version(folder, version, digest)
    # Keep the exact tested payload for recovery even after later rebuilds.
    data = bridge_trial.load_image(root)
    digest = hashlib.sha256(data).hexdigest()
    board.verify_digest("/dev/zram0", digest)
    release = folder / "release"
    release.mkdir()
    (release / ROOT.name).write_bytes(data)
    (release / "SHA256SUMS").write_text(f"{digest}  {ROOT.name}\n", encoding="ascii")
    print("Partition map and both kernel CRCs passed.")
    return folder


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("--published", action="store_true", help="archive the bundled RAM trial")
    parser.add_argument("ip", type=ipaddress.IPv4Address)
    args = parser.parse_args()
    with bridge_trial.open_port(args.port) as uart:
        capture(bridge_trial.Console(uart), args.ip, bridge_trial.PUBLIC if args.published else ROOT)
