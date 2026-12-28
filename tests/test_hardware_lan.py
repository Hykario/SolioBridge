"""Use a private QEMU DHCP network and reach the board root from the host."""
import hashlib
import argparse
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import time


def request(port, path, method="GET"):
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        client.request(method, path)
        reply = client.getresponse()
        return reply.status, reply.read()
    finally:
        client.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ram", action="store_true", help="boot from the hardware initramfs with no disk")
    parser.add_argument("--preview", action="store_true",
                        help="keep the virtual RAM test available on localhost for 30 minutes")
    parser.add_argument("--stock-root", action="store_true",
                        help="test the XZ root with console=null and no automatic /dev mount")
    parser.add_argument("--kernel", type=Path, help="override the QEMU root-test kernel")
    args = parser.parse_args()
    ram = args.ram or args.preview
    if args.stock_root and ram:
        parser.error("--stock-root requires a disk and cannot be used with --ram or --preview")
    cache = Path(__file__).resolve().parents[1] / "dev/work/linux"
    out = cache / ("out/stock-root" if args.stock_root else "out/hardware")
    kernel = args.kernel or cache / "out/root-test/Image"
    root = out / "root.squashfs"
    for line in (out / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split()
        if hashlib.sha256((out / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f"Checksum mismatch: {name}")
    qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(
        cache / "qemu/qemu-system-aarch64.exe"
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    log = out / (f"lan-preview-{port}.log" if args.preview else
                 "lan-ram-test.log" if ram else "lan-test.log")
    storage = ["-initrd", str(out / "hardware.cpio.gz")] if ram else [
        "-drive", f"if=none,id=root,format=raw,readonly=on,file={root}",
        "-device", "virtio-blk-device,drive=root,bus=virtio-mmio-bus.0",
    ]
    bootargs = "console=ttyAMA0 initcall_blacklist=sgs_init_late panic=1 "
    if args.stock_root:
        bootargs = "console=null devtmpfs.mount=0 initcall_blacklist=sgs_init_late panic=1 "
    bootargs += "rdinit=/init" if ram else "root=/dev/vda rootwait rootfstype=squashfs ro init=/linuxrc"
    if not ram and not args.stock_root:
        bootargs += " bridge.tools_test=1"
    command = [
        qemu, "-machine", "virt,gic-version=3", "-cpu", "cortex-a35", "-smp", "4",
        "-m", "507M", "-nodefaults", "-display", "none", "-monitor", "none",
        "-serial", "stdio", "-no-reboot", "-kernel", str(kernel),
        *storage,
        "-netdev", f"user,id=lan,restrict=on,hostfwd=tcp:127.0.0.1:{port}-:8082",
        "-device", "virtio-net-device,netdev=lan,bus=virtio-mmio-bus.1",
        "-append", bootargs,
    ]
    with log.open("wb") as stream:
        vm = subprocess.Popen(command, stdout=stream, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 210
            while vm.poll() is None and time.monotonic() < deadline:
                time.sleep(2)
                try:
                    code, body = request(port, "/health")
                except (OSError, http.client.HTTPException):
                    if b"Bridge startup stopped" in log.read_bytes():
                        raise SystemExit(log.read_text(errors="replace")[-1400:])
                    continue
                state = json.loads(body)
                if code != 200 or state["system"] != "Bridge-MT custom Linux":
                    raise ValueError("Wrong service")
                if state["broker"] == "Online" and state["gateway"] == "Setup ready":
                    break
            else:
                raise SystemExit(log.read_text(errors="replace")[-1400:])
            if state["address"] != "10.0.2.15" or b"Bridge-MT DHCP eth0 10.0.2.15" not in log.read_bytes():
                raise ValueError("No DHCP lease")
            if args.stock_root:
                marker = f"BRIDGE_STOCK_ROOT build={state['build']} kernel={state['kernel']}"
                if marker.encode() not in log.read_bytes():
                    raise ValueError("Missing stock-root boot marker")
            elif not ram and b"BRIDGE_HARDWARE_TOOLS_PASS" not in log.read_bytes():
                raise ValueError("Missing hardware tools")
            fields = {"system", "build", "kernel", "uptimeSeconds", "interface",
                      "address", "gateway", "broker"}
            if "storage" in state and state["storage"] == "temporary":
                fields.add("storage")
            if set(state) != fields:
                raise ValueError("Unexpected data on LAN")
            if request(port, "/status")[0] != 404 or request(port, "/shutdown", "POST")[0] != 405:
                raise ValueError("Management request accepted on LAN")
            print("Virtual LAN passed", state)
            if args.preview:
                print(f"Virtual RAM preview http://127.0.0.1:{port}/health (30 minutes)", flush=True)
                try:
                    vm.wait(timeout=1800)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            if vm.poll() is None:
                vm.terminate()
                vm.wait(timeout=15)


if __name__ == "__main__":
    main()
