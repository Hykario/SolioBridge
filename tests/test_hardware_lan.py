"""Use a private QEMU DHCP network and reach the board root from the host."""
import argparse
from contextlib import suppress
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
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
    parser.add_argument("--private-release", type=Path,
                        help="boot an existing private release read-only on a restricted virtual LAN")
    args = parser.parse_args()
    if args.private_release:
        args.stock_root = True
    ram = args.ram or args.preview
    if args.stock_root and ram:
        parser.error("--stock-root requires a disk and cannot be used with --ram or --preview")
    cache = Path(__file__).resolve().parents[1] / "dev/work/linux"
    out = cache / ("out/stock-root" if args.stock_root else "out/hardware")
    if args.private_release:
        out = args.private_release.resolve() / "release"
        if not (out / "PRIVATE").is_file() or not (out.parent / "access/cert.pem").is_file():
            parser.error("Expected the archive containing release/PRIVATE and access/cert.pem")
    kernel = args.kernel or cache / "out/root-test/Image"
    root = out / "root.squashfs"
    manifest = (out / "SHA256SUMS").read_text().splitlines()
    if args.private_release and manifest != [hashlib.sha256(root.read_bytes()).hexdigest() + "  root.squashfs"]:
        raise SystemExit("Private root digest mismatch")
    for line in manifest:
        digest, name = line.split()
        if hashlib.sha256((out / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f"Checksum mismatch: {name}")
    qemu = os.getenv("QEMU") or shutil.which("qemu-system-aarch64") or str(
        cache / "qemu/qemu-system-aarch64.exe"
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    forwards = f"user,id=lan,restrict=on,hostfwd=tcp:127.0.0.1:{port}-:8082"
    web = {}
    if args.private_release:
        for guest in (443, 8080):
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                web[guest] = sock.getsockname()[1]
                forwards += f",hostfwd=tcp:127.0.0.1:{web[guest]}-:{guest}"
    log = out / (f"lan-preview-{port}.log" if args.preview else
                 "lan-ram-test.log" if ram else "lan-test.log")
    if args.private_release:
        log = cache / "out" / f"private-lan-{port}.log"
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
        "-netdev", forwards,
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
                        if args.private_release:
                            raise SystemExit("Private virtual startup stopped") from None
                        raise SystemExit(log.read_text(errors="replace")[-1400:]) from None
                    continue
                state = json.loads(body)
                if code != 200 or state["system"] != "Bridge-MT custom Linux":
                    raise ValueError("Wrong service")
                if state["broker"] == "Online" and state["gateway"] == "Setup ready":
                    break
            else:
                if args.private_release:
                    raise SystemExit("Private virtual startup did not reach gateway readiness")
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
            if args.private_release:
                pin = ssl.PEM_cert_to_DER_cert((out.parent / "access/cert.pem").read_text())
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                context.check_hostname = False
                context.verify_mode = ssl.CERT_NONE
                for guest, local in web.items():
                    client = http.client.HTTPSConnection("127.0.0.1", local, context=context, timeout=15)
                    try:
                        client.connect()
                        if client.sock.getpeercert(binary_form=True) != pin:
                            raise ValueError("Wrong virtual bridge certificate")
                        host = "10.0.2.15" + (":8080" if guest == 8080 else "")
                        client.request("GET", "/", headers={"Host": host})
                        reply = client.getresponse()
                        if reply.status != 200 or b"/bridge-begin" not in reply.read():
                            raise ValueError("Virtual setup unavailable")
                    finally:
                        client.close()
                print("Private virtual LAN, MQTT, Zigbee2MQTT setup and both HTTPS pins passed")
            else:
                print("Virtual LAN passed", state)
            if args.preview:
                print(f"Virtual RAM preview http://127.0.0.1:{port}/health (30 minutes)", flush=True)
                with suppress(subprocess.TimeoutExpired):
                    vm.wait(timeout=1800)
        finally:
            if vm.poll() is None:
                vm.terminate()
                vm.wait(timeout=15)


if __name__ == "__main__":
    main()
