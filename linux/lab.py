"""Build a RAM-only ARM64 Linux lab. No physical device access."""

import argparse
import gzip
import hashlib
import io
import os
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import threading
import time
import urllib.request
from pathlib import Path, PurePosixPath

here = Path(__file__).resolve().parent
cache = here.parent / "dev/work/linux"
out = cache / "out"
base = "https://dl-cdn.alpinelinux.org/alpine/v3.23/releases/aarch64/"
rootsha = "3f1bd6811370264cc363bb991ff15ac67621b239ea6e25ff2eb22af3d0641473"
isos = "a7a629b626a7bb9e72590b5ff37261aea99cf3fa5ddd395ca4681f15465a6f94"
ksha = "4ac63d06e6cf5820905ffa7741292cfbe90fb0cf1edba4c42e871f6daf699437"


def checked(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected digest for {path}")


def fetch(name, filename, expected):
    target = cache / name
    if not target.exists():
        temp = target.with_suffix(".partial")
        with (
            urllib.request.urlopen(base + filename, timeout=90) as src,
            temp.open("wb") as file,
        ):
            shutil.copyfileobj(src, file)
        checked(temp, expected)
        temp.replace(target)
    checked(target, expected)
    return target


def build(z2m=False, portable=False, builtin=False):
    out.mkdir(parents=True, exist_ok=True)
    root = fetch("root.tar.gz", "alpine-minirootfs-3.23.8-aarch64.tar.gz", rootsha)
    kernel = out / "pcupid-virt/Image" if builtin else out / "vmlinuz-virt"
    if builtin and not kernel.is_file():
        raise SystemExit(
            "Build the virtual gateway kernel with pcupid-build.sh --virt-gateway first"
        )
    if not builtin and not kernel.exists():
        iso = fetch("virt.iso", "alpine-virt-3.23.8-aarch64.iso", isos)
        with kernel.open("wb") as f:
            subprocess.run(
                [
                    os.environ.get("BSDTAR", "tar"),
                    "-xOf",
                    str(iso),
                    "boot/vmlinuz-virt",
                ],
                stdout=f,
                check=True,
            )
    if not builtin:
        checked(kernel, ksha)
    buf = io.BytesIO()

    def pad():
        buf.write(bytes(-buf.tell() % 4))

    def add(name, mode, data=b"", uid=0, gid=0, major=0, minor=0):
        label = name.encode() + bytes(1)
        fields = (
            buf.tell() // 4 + 1,
            mode,
            uid,
            gid,
            1,
            0,
            len(data),
            0,
            0,
            major,
            minor,
            len(label),
            0,
        )
        buf.write(b"070701" + b"".join(b"%08x" % x for x in fields) + label)
        pad()
        buf.write(data)
        pad()

    with tarfile.open(root) as tar:
        for m in tar:
            name = str(PurePosixPath(m.name))
            if name in (".", "init", "dev/console"):
                continue
            if name.startswith("/") or ".." in PurePosixPath(name).parts:
                raise ValueError(name)
            if m.isdir():
                kind, data = stat.S_IFDIR, b""
            elif m.issym():
                kind, data = stat.S_IFLNK, m.linkname.encode()
            elif m.isfile():
                kind, data = stat.S_IFREG, tar.extractfile(m).read()
            else:
                raise ValueError(m.name)
            add(name, kind | m.mode, data, m.uid, m.gid)
    add("dev/console", stat.S_IFCHR | 0o600, major=5, minor=1)
    add(
        "init",
        stat.S_IFREG | 0o755,
        (here / ("init-ram" if portable else "init"))
        .read_bytes()
        .replace(b"\r\n", b"\n"),
    )
    if z2m:
        from overlay import populate

        if not builtin and not portable:
            fetch("virt.iso", "alpine-virt-3.23.8-aarch64.iso", isos)
        populate(add, cache, here, checked, portable, builtin)
        print("Uncompressed cpio bytes:", buf.tell(), flush=True)
    add("TRAILER!!!", 0)
    initrd = out / (
        "pcupid-virt/z2m.cpio.gz"
        if builtin
        else "bridge-ram.cpio.gz"
        if portable
        else "z2m.cpio.gz"
        if z2m
        else "bridge-lab.cpio.gz"
    )
    initrd.write_bytes(
        gzip.compress(buf.getvalue(), compresslevel=1 if z2m else 6, mtime=0)
    )
    print("RAM filesystem bytes:", initrd.stat().st_size)
    return kernel, initrd


def console(cmd, test):
    # Keep the emulated UART local. QEMU is the client, never a shell server.
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(15)
        cmd[cmd.index("stdio")] = "tcp:127.0.0.1:%s" % listener.getsockname()[1]
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL)
        try:
            conn, _ = listener.accept()
            listener.close()
            with conn:
                conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

                def send(line):
                    for byte in line.rstrip("\r\n").encode() + b"\r":
                        conn.sendall(bytes([byte]))
                        time.sleep(0.004)

                def input_loop():
                    try:
                        for line in sys.stdin:
                            send(line)
                            if line.strip() == "exit":
                                return
                        send("exit")
                    except OSError:
                        pass

                if test:
                    conn.settimeout(25)
                ready = False
                tail = b""
                while True:
                    try:
                        data = conn.recv(4096)
                    except ConnectionResetError:
                        break
                    if not data:
                        break
                    sys.stdout.buffer.write(data)
                    sys.stdout.buffer.flush()
                    tail = (tail + data)[-8192:]
                    if not ready and b"# " in tail:
                        ready = True
                        if test:
                            send(
                                "echo CHECK-$(uname -m)-$(hostname)-$(cat /etc/alpine-release); exit"
                            )
                        else:
                            threading.Thread(target=input_loop, daemon=True).start()
                if proc.wait(timeout=10) or (
                    test and b"CHECK-aarch64-bridge-lab-3.23.8" not in tail
                ):
                    raise SystemExit("Console test failed")
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


def run(
    interactive,
    test,
    z2m=False,
    reuse=False,
    rollback=False,
    fixture=False,
    pcupid=False,
):
    profile = out / "pcupid-virt" if pcupid else out
    kernel, initrd = (
        (profile / ("Image" if pcupid else "vmlinuz-virt"), profile / "z2m.cpio.gz")
        if reuse
        else build(z2m, builtin=pcupid)
    )
    qemu = (
        os.environ.get("QEMU")
        or shutil.which("qemu-system-aarch64")
        or str(cache / "qemu/qemu-system-aarch64.exe")
    )
    boot = "console=ttyAMA0 rdinit=/init panic=1 quiet" + (
        " lab.interactive=1" if interactive else ""
    )
    cmd = [
        qemu,
        "-machine",
        "virt",
        "-cpu",
        "cortex-a35",
        "-smp",
        "4",
        "-m",
        "512M",
        "-nodefaults",
        "-display",
        "none",
        "-monitor",
        "none",
        "-nic",
        "none",
        "-serial",
        "stdio",
        "-no-reboot",
        "-kernel",
        str(kernel),
        "-initrd",
        str(initrd),
        "-append",
        boot,
    ]
    if z2m:
        from slots import launch

        if pcupid:
            cmd[cmd.index("-machine") + 1] = "virt,gic-version=3"
            cmd[-1] += " lab.builtin=1 initcall_blacklist=sgs_init_late"
        return launch(cmd, profile, not reuse, rollback, fixture, pcupid)
    if interactive:
        return console(cmd, test)
    p = subprocess.run(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90
    )
    (out / "boot.log").write_bytes(p.stdout)
    print(p.stdout.decode(errors="replace")[-1400:])
    if (
        p.returncode
        or b"BRIDGE_LAB_TEST_PASS" not in p.stdout
        or b"Kernel panic" in p.stdout
    ):
        raise SystemExit("Boot test failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--interactive", action="store_true")
    parser.add_argument("--test-console", action="store_true")
    parser.add_argument("--z2m", action="store_true")
    parser.add_argument("--reuse", action="store_true")
    parser.add_argument("--rollback", action="store_true")
    parser.add_argument("--fixture", action="store_true")
    parser.add_argument(
        "--pcupid",
        action="store_true",
        help="Run the separate PCUPID virtual gateway fixture",
    )
    args = parser.parse_args()
    if args.pcupid and not args.fixture:
        parser.error("--pcupid requires --fixture")
    if sum(
        (args.z2m, args.reuse, args.rollback, args.interactive, args.test_console)
    ) > 1 or (args.fixture and not (args.z2m or args.reuse or args.rollback)):
        parser.error("Choose one launch mode. --fixture requires a gateway mode.")
    run(
        args.interactive or args.test_console,
        args.test_console,
        args.z2m or args.reuse or args.rollback,
        args.reuse or args.rollback,
        args.rollback,
        args.fixture,
        args.pcupid,
    )
