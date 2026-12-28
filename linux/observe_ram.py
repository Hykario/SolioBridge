"""Receive-only Bridge-MT UART observer. Never initiates a boot or transfer."""
import argparse
import ipaddress
from pathlib import Path
import re
import time


def observe(stream, deadline=None):
    pending = b""
    while deadline is None or time.monotonic() < deadline:
        chunk = stream.read(4096)
        if not chunk and deadline is None:
            break
        lines = (pending + chunk).split(b"\n")
        pending = lines.pop()[-4096:]
        for line in lines:
            if b"Starting kernel" in line:
                print("Kernel handoff observed, identity unknown", flush=True)
            if b"Kernel panic" in line or b"Bridge startup stopped" in line:
                raise SystemExit("Boot failure observed")
            match = re.search(rb"Bridge-MT DHCP (eth[01]) ([0-9.]+)\s*$", line)
            if match:
                address = ipaddress.IPv4Address(match[2].decode())
                print(f"Custom DHCP marker on {match[1].decode()}. Check http://{address}:8082/health")
                return
    raise SystemExit("No custom Ethernet DHCP marker observed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--replay", type=Path)
    source.add_argument("--port", help="CH340 UART device")
    args = parser.parse_args()
    if args.replay:
        print("Offline replay only")
        with args.replay.open("rb") as stream:
            observe(stream)
    else:
        import serial
        from serial.tools.list_ports import comports

        if not any(p.device == args.port and (p.vid, p.pid) == (0x1A86, 0x7523)
                   for p in comports()):
            raise SystemExit("Expected CH340 adapter missing")
        receiver = serial.Serial(None, 115200, timeout=0.25)
        receiver.port = args.port
        receiver.dtr = receiver.rts = False
        with receiver:
            print("Listening for five minutes", flush=True)
            observe(receiver, time.monotonic() + 300)
