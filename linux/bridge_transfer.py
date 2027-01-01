"""TLS transfers shared by the RAM trial, stock capture and recovery tools."""

import base64
from collections.abc import Callable, Iterator
from contextlib import contextmanager
import hashlib
import ipaddress
import os
from pathlib import Path
import secrets
import socket
import ssl
import time
from typing import Protocol

from bridge_clone import SIZE

RUN = "/tmp/trial/run"


class MaintenanceConsole(Protocol):
    """The transfer helper needs only checked commands and remote digest verification."""

    def shell(self, line: str, timeout: int = 10) -> str: ...

    def verify_digest(self, path: str, digest: str) -> None: ...


def stage_file(board: MaintenanceConsole, source: bytes, path: str) -> None:
    if path not in (f"{RUN}/read.cjs", "/tmp/p6.sh", "/tmp/p8.sh", "/tmp/cleanup.sh"):
        raise ValueError("Unexpected RAM staging path")
    encoded = base64.b64encode(source).decode()
    board.shell(f"(umask 077; : >{RUN}/source.b64)")
    for i in range(0, len(encoded), 120):
        board.shell(f"echo {encoded[i : i + 120]} >>{RUN}/source.b64")
    board.shell(f"base64 -d {RUN}/source.b64 >{path}")
    board.verify_digest(path, hashlib.sha256(source).hexdigest())


def stage_helper(board: MaintenanceConsole) -> None:
    stage_file(board, Path(__file__).with_name("bridge_backup.cjs").read_bytes(), f"{RUN}/read.cjs")


@contextmanager
def _channel(board: MaintenanceConsole, ip: str, mode: str) -> Iterator[ssl.SSLSocket]:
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
    started = False
    try:
        board.shell(f"(umask 077; echo {key.hex()} >{RUN}/once)")
        board.shell(
            f"chroot /tmp/trial /usr/bin/node /run/read.cjs {ip} {port} {mode} "
            f"<{RUN}/once >{RUN}/export.log 2>&1 & exporter=$!"
        )
        started = True
        # A cold Node startup from a compressed root can exceed five seconds.
        for _ in range(100):
            time.sleep(0.2)
            if "ready" in board.shell(f"cat {RUN}/export.log").splitlines():
                break
            if board.shell('if kill -0 "$exporter" 2>/dev/null; then echo running; fi') != "running":
                raise RuntimeError("Backup helper exited before listening")
        else:
            raise RuntimeError("Backup helper did not start")
        with (
            socket.create_connection((ip, port), timeout=30) as raw,
            ctx.wrap_socket(raw, suppress_ragged_eofs=False) as conn,
        ):
            yield conn
        board.shell("wait $exporter")
    except BaseException:
        if started:
            board.shell('kill "$exporter" 2>/dev/null || true; wait "$exporter" 2>/dev/null || true')
        raise
    finally:
        board.shell(f"rm -f {RUN}/once")


def stage_payload(board: MaintenanceConsole, ip: str, payload: bytes) -> None:
    """Send one private payload to the helper's exclusive tmpfs file."""
    with _channel(board, ip, "stage") as conn:
        conn.sendall(payload)
        conn.unwrap().close()


def start_staging(board: MaintenanceConsole, ip: str, payload: bytes) -> None:
    """Mount volatile storage and stage the first payload without starting the gateway."""
    for filesystem, target in (
        ("proc", "proc"),
        ("sysfs", "sys"),
        ("devtmpfs", "dev"),
        ("tmpfs -o size=140m,mode=700", "run"),
    ):
        board.shell(f"mount -t {filesystem} none /tmp/trial/{target}")
    stage_helper(board)
    stage_payload(board, ip, payload)


def receive(
    board: MaintenanceConsole,
    ip: str,
    dest: Path,
    *,
    mode: str = "backup",
    size: int = SIZE,
    progress: Callable[[int, int], None] | None = None,
) -> None:
    with _channel(board, ip, mode) as conn, dest.open("xb") as disk:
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
