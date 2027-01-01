"""Identify a single Bridge-MT on a trusted LAN without changing its state."""
import argparse
import http.client
import ipaddress
import json
import re
import socket
import time


def get(host, port, path):
    conn = http.client.HTTPConnection(host, port, timeout=3)
    try:
        conn.request("GET", path, headers={"Cache-Control": "no-cache"})
        reply = conn.getresponse()
        if reply.status == 200:
            return reply.read(16384)
    except (OSError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    return b""


def check(ip, port=8082):
    samples = []
    for _ in range(2):
        data = get(ip, port, "/health")
        if not data:
            break
        state = json.loads(data)
        if (not isinstance(state, dict) or state.get("system") != "Bridge-MT custom Linux"
                or not re.fullmatch(r"bridge-mt-[0-9a-f]{12}", str(state.get("build")))
                or state.get("interface") not in ("eth0", "eth1")
                or state.get("address") != ip or type(state.get("uptimeSeconds")) is not int):
            raise ValueError("Unexpected health response")
        samples.append(state)
        if len(samples) == 1:
            time.sleep(1.2)
    if samples:
        if (len(samples) != 2 or samples[0]["build"] != samples[1]["build"]
                or samples[0]["uptimeSeconds"] >= samples[1]["uptimeSeconds"]):
            raise ValueError("Could not confirm increasing uptime on the same build")
        return "custom", samples[1]["build"]
    home = get(ip, 80, "/")
    version = re.search(rb"version:\s*([0-9.]+);", home)
    if b"bridgeType: Bridge-MT;" in home and version:
        return "stock web console", version[1].decode()
    raise ValueError("Neither known service responded")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", nargs="?", default="bridgemt.local")
    args = parser.parse_args()
    try:
        address = str(ipaddress.IPv4Address(socket.gethostbyname(args.host)))
        kind, version = check(address)
    except (OSError, ValueError) as error:
        raise SystemExit(f"Unconfirmed: {error}") from None
    print(address, kind, version)
