"""Provision one bridge's HTTPS certificate and factory network identities."""

import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import ssl
import subprocess


def provision_network(folder, stock):
    """Only use the two factory addresses recorded for this verified stock archive."""
    digest = (stock / "SHA256SUMS").read_text(encoding="ascii").split()[0]
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise ValueError("Invalid stock identity")
    source = stock / "factory-macs.json"
    if not source.is_file():
        raise ValueError("Read this board's factory addresses with bridge_macs.py first")
    data = json.loads(source.read_text(encoding="ascii"))
    if data.get("stock") != digest or data["eth0"] == data["wlan0"]:
        raise ValueError("Factory network identity does not match the backup")
    for dev in ("eth0", "wlan0"):
        addr = data[dev]
        if not re.fullmatch(r"[a-f0-9][048c](:[a-f0-9]{2}){5}", addr) or not int(addr.replace(":", ""), 16):
            raise ValueError("Invalid factory network identity")
    for dev in ("eth0", "wlan0"):
        (folder / dev).write_text(data[dev] + "\n", encoding="ascii")


def create(folder, ip, stock):
    os.umask(0o077)
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    provision_network(folder, stock)
    subprocess.run([
        "openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
        "-nodes", "-days", "365", "-sha256", "-subj", "/CN=SolioBridge",
        "-addext", f"subjectAltName=IP:{ip},IP:192.168.4.1,DNS:bridge-mt-test,DNS:bridge-mt-test.local",
        "-addext", "basicConstraints=critical,CA:FALSE", "-addext", "extendedKeyUsage=serverAuth",
        "-keyout", "key.pem", "-out", "cert.pem",
    ], cwd=folder, check=True)
    cert = ssl.PEM_cert_to_DER_cert((folder / "cert.pem").read_text())
    fingerprint = hashlib.sha256(cert).digest().hex(":").upper()
    (folder / "fingerprint.txt").write_text("Certificate SHA-256\n" + fingerprint + "\n")
    print("Keep the archive private. Check fingerprint.txt before starting setup.")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("folder", type=Path)
    cli.add_argument("ip", type=ipaddress.IPv4Address)
    cli.add_argument("--stock", type=Path, required=True)
    args = cli.parse_args()
    create(args.folder, args.ip, args.stock)
