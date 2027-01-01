"""Opt-in diskless ARM64 Dropbear test. Requires lab.py's z2m image and Paramiko."""
import io
import json
import os
from pathlib import Path
import queue
import shutil
import socket
import subprocess
import tarfile
import tempfile
import threading
import time

import paramiko
from cryptography.hazmat.primitives.asymmetric.ec import SECP384R1
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat

from _bootstrap import LINUX
from lab import cache, out

# No device, disks, production settings, shell commands from the network or host keys.
INIT = b"""#!/bin/sh
set -eu
export PATH=/sbin:/bin:/usr/sbin:/usr/bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs devtmpfs /dev
exec </dev/console >/dev/console 2>&1
stty -echo
mkdir -p /dev/pts /run /tmp
mount -t devpts devpts /dev/pts
mount -t tmpfs -o size=8m,mode=755 tmpfs /run
cd /opt
for m in virtio_mmio failover net_failover virtio_net af_packet; do insmod "$m.ko"; done
ip link set lo up
ip link set eth0 up
ip addr add 10.0.2.15/24 dev eth0
echo 10.0.2.15 >/run/lease-eth0
mkdir -p /run/private/p8/bridgemax
chmod 700 /run/private
node /opt/check.cjs
poweroff -f
"""
CONTROL = b"""
const fs = require("node:fs");
process.umask(0o077);
const ssh = require("./ssh.cjs").service({
  directory:"/run/private/p8/bridgemax",
  replace(path,data) {
    fs.writeFileSync(path + ".tmp",data);
    fs.renameSync(path + ".tmp",path);
  },
  read(path) { try { return fs.readFileSync(path, "utf8").trim(); } catch { return ""; } }
});
function report() { console.log("STATUS " + JSON.stringify(ssh.status())); }
require("node:readline").createInterface({input:process.stdin, terminal:false}).on("line", line => {
  const request = JSON.parse(line);
  const [code,message] = ssh.change({...request,revision:ssh.status().revision});
  if (code !== 200) throw Error(request.operation + ": " + message);
  setTimeout(report, 100);
});
report();
"""


def image(path):
    overlay = bytearray()

    def add(name, data, mode=0o100755):
        label = name.encode() + b"\0"
        fields = (len(overlay)+1, mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(label), 0)
        overlay.extend(b"070701" + b"".join(b"%08x" % v for v in fields) + label)
        overlay.extend(bytes(-len(overlay) % 4))
        overlay.extend(data)
        overlay.extend(bytes(-len(overlay) % 4))

    with tarfile.open(LINUX.parent / "installer/assets/public.tar.gz") as tar:
        for name in ("usr/sbin/dropbear", "usr/bin/dropbearkey", "usr/lib/libutmps.so.0.1",
                     "usr/lib/libskarnet.so.2.15"):
            add(name, tar.extractfile(name).read())
    for name in ("ssh.cjs", "ssh-session.sh"):
        add("opt/" + name, (LINUX / name).read_bytes())
    add("opt/check.cjs", CONTROL)
    add("ssh-init", INIT)
    add("TRAILER!!!", b"", 0)
    with path.open("wb") as target, (out / "z2m.cpio.gz").open("rb") as source:
        shutil.copyfileobj(source, target)
        target.write(overlay)


def exercise(vm, port, user):
    statuses = queue.Queue()
    expected_uid = b"uid=0(root)" if user == "root" else b"uid=2200(solio)"

    def read():
        for line in vm.stdout:
            if line.startswith(b"STATUS "):
                statuses.put(json.loads(line[7:]))
            else:
                print(line.decode(errors="replace").strip())
        statuses.put(None)

    threading.Thread(target=read, daemon=True).start()

    def change(operation=None, **data):
        if operation:
            # Pace the emulated UART to avoid overrunning its small FIFO.
            for byte in json.dumps(dict(operation=operation, **data)).encode() + b"\n":
                vm.stdin.write(bytes([byte]))
                vm.stdin.flush()
                time.sleep(0.005)
        result = statuses.get(timeout=90)
        assert result and result["enabled"] == result["listening"], result
        return result

    class CheckHost(paramiko.MissingHostKeyPolicy):
        def missing_host_key(self, client, hostname, key):
            assert key.fingerprint == identity

    def login(username=user, **auth):
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(CheckHost())
        client.connect("127.0.0.1", port, username=username, allow_agent=False, look_for_keys=False,
                       timeout=10, auth_timeout=10, **auth)
        return client

    def denied(**auth):
        try:
            with login(**auth):
                raise AssertionError("Unexpected login")
        except paramiko.AuthenticationException:
            pass

    def check_account(client):
        command = "id"
        if user == "solio":
            command += "; /sbin/ip link; test ! -r /etc/shadow && echo protected"
        _, stdout, stderr = client.exec_command(command, get_pty=False, timeout=10)
        output = stdout.read() + stderr.read()
        assert stdout.channel.recv_exit_status() == 0
        assert expected_uid in output, output
        if user == "solio":
            assert b"protected" in output and b"lo:" in output and b"eth0" not in output, output

    pem = Ed25519PrivateKey.generate().private_bytes(Encoding.PEM, PrivateFormat.OpenSSH, NoEncryption())
    key = paramiko.Ed25519Key.from_private_key(io.StringIO(pem.decode()))
    p384 = paramiko.ECDSAKey.generate(curve=SECP384R1())
    password = "test-only-" + os.urandom(16).hex()
    initial = change()
    assert not initial["enabled"] and initial["root"] is False
    assert not change("password", password=password)["listening"]
    identity = change("enable")["fingerprint"]
    if user == "solio":
        with login(password=password) as client:
            check_account(client)
        denied(username="root", password=password)
    for public in (key, p384):
        kind = public.get_name()
        state = change("add", key=kind + " " + public.get_base64(), name=kind)
        assert state["fingerprint"] == identity
        assert state["keys"][-1]["fingerprint"] == public.fingerprint
    assert change("root", enabled=True)["root"] is True
    with login(password=password) as by_password, login(pkey=key) as by_key:
        check_account(by_password)
        check_account(by_key)
    if user == "solio":
        assert change("root", enabled=False)["root"] is False
    assert not change("clear")["password"]
    assert change("remove", fingerprint=key.fingerprint)["enabled"]
    denied(password=password)
    if user == "root":
        denied(pkey=key)
    with login(pkey=p384) as client:
        shell = client.invoke_shell()
        shell.settimeout(8)
        shell.sendall(b"id\n")
        response = b""
        while expected_uid not in response:
            chunk = shell.recv(4096)
            assert chunk, (response, shell.recv_exit_status())
            response += chunk
        if user == "root":
            state = change("root", enabled=False)
            assert state["root"] is False and state["listening"]
        else:
            assert not change("disable")["enabled"]
        for _ in range(50):
            if shell.closed:
                break
            time.sleep(0.1)
        assert shell.closed
    if user == "root":
        denied(pkey=p384)
    print(f"ARM64 Dropbear {user} password, Ed25519, ECDSA P-384, dual login and session shutdown passed.")


def main():
    qemu = os.environ.get("QEMU") or shutil.which("qemu-system-aarch64") or cache / "qemu/qemu-system-aarch64.exe"
    with tempfile.TemporaryDirectory() as tmp:
        initrd = Path(tmp) / "ssh-test.cpio"
        image(initrd)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        args = [qemu, "-machine", "virt", "-cpu", "cortex-a35", "-smp", "4", "-m", "512M",
                "-nodefaults", "-display", "none", "-monitor", "none", "-serial", "stdio", "-no-reboot",
                "-device", "virtio-net-device,netdev=lan", "-netdev",
                f"user,id=lan,restrict=on,hostfwd=tcp:127.0.0.1:{port}-:22",
                "-kernel", out / "vmlinuz-virt", "-initrd", initrd,
                "-append", "console=ttyAMA0 rdinit=/ssh-init panic=1 quiet"]
        # Fresh guests keep each scenario within the real six connections per minute.
        for user in ("solio", "root"):
            with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as vm:
                try:
                    exercise(vm, port, user)
                finally:
                    vm.terminate()


if __name__ == "__main__":
    main()
