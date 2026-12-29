"""Read the complete Bridge-MT SD NAND twice over TLS during a RAM trial."""

import argparse
import base64
from contextlib import contextmanager
import hashlib
import ipaddress
import os
from pathlib import Path
import secrets
import socket
import ssl
import time

from bridge_clone import (
    OFFSET, ROOT, SIZE, check_kernel, check_layout, save_version, stock_size, stock_version,
)
from verify_backup import verify

HERE = Path(__file__).resolve().parent
PRIVATE = HERE.parent / "dev/local-backups"
RUN = "/tmp/trial/run"


def stage_file(board, source, path):
    encoded = base64.b64encode(source).decode()
    board.shell(f"(umask 077; : >{RUN}/source.b64)")
    for i in range(0, len(encoded), 120):
        board.shell(f"echo {encoded[i : i + 120]} >>{RUN}/source.b64")
    board.shell(f"base64 -d {RUN}/source.b64 >{path}")
    board._verify(path, hashlib.sha256(source).hexdigest())


def stage_helper(board):
    stage_file(board, (HERE / "bridge_backup.cjs").read_bytes(), f"{RUN}/read.cjs")


@contextmanager
def channel(board, ip, mode):
    ip = str(ipaddress.IPv4Address(ip))
    if mode not in ("backup", "data", "stage"):
        raise ValueError("Invalid transfer")
    key = secrets.token_bytes(32)
    port = 35000 + secrets.randbelow(20000)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    # The PSK authenticates both peers without a CA or an onboard clock.
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    ctx.minimum_version = ctx.maximum_version = ssl.TLSVersion.TLSv1_2
    ctx.set_ciphers("ECDHE-PSK-CHACHA20-POLY1305")
    ctx.set_psk_client_callback(lambda hint: ("bridge-backup", key))
    board.shell(f"(umask 077; echo {key.hex()} >{RUN}/once)")
    board.shell(
        f"chroot /tmp/trial /usr/bin/node /run/read.cjs {ip} {port} {mode} "
        f"<{RUN}/once >{RUN}/export.log 2>&1 & exporter=$!"
    )
    try:
        # A cold Node startup from a compressed root can exceed five seconds.
        for _ in range(100):
            time.sleep(0.2)
            if "ready" in board.shell(f"cat {RUN}/export.log"):
                break
            if board.shell('if kill -0 "$exporter" 2>/dev/null; then echo running; fi') != "running":
                raise RuntimeError("Backup helper exited before listening")
        else:
            raise RuntimeError("Backup helper did not start")
        with socket.create_connection((ip, port), timeout=30) as raw:
            with ctx.wrap_socket(raw, suppress_ragged_eofs=False) as conn:
                yield conn
        board.shell("wait $exporter")
    except BaseException:
        board.shell('kill "$exporter" 2>/dev/null || true; wait "$exporter" 2>/dev/null || true')
        raise
    finally:
        board.shell(f"rm -f {RUN}/once")


def receive(board, ip, dest, *, mode="backup", size=SIZE, progress=None):
    with channel(board, ip, mode) as conn, dest.open("xb") as disk:
        dest.chmod(0o600)
        while chunk := conn.recv(262144):
            if disk.tell() + len(chunk) > size:
                raise ValueError("Excess bytes from bridge")
            disk.write(chunk)
            if progress:
                progress(disk.tell(), size)
        if disk.tell() != size:
            raise ValueError("Short disk read")
        disk.flush()
        os.fsync(disk.fileno())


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
    from bridge_trial import load_image

    data = load_image(root)
    digest = hashlib.sha256(data).hexdigest()
    board._verify("/dev/zram0", digest)
    release = folder / "release"
    release.mkdir()
    (release / ROOT.name).write_bytes(data)
    (release / "SHA256SUMS").write_text(f"{digest}  {ROOT.name}\n", encoding="ascii")
    print("Partition map and both kernel CRCs passed.")
    return folder


if __name__ == "__main__":
    from bridge_trial import PUBLIC, Console, open_port

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("--published", action="store_true", help="archive the bundled RAM trial")
    parser.add_argument("ip", type=ipaddress.IPv4Address)
    args = parser.parse_args()
    with open_port(args.port) as uart:
        capture(Console(uart), args.ip, PUBLIC if args.published else ROOT)
