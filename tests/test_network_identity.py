"""Exercise factory provisioning with a fake console and temporary files."""

import hashlib
import ipaddress
import json
import os
from pathlib import Path
import ssl
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import _bootstrap  # noqa: F401
import bridge_macs
import ethernet_access


STOCK = "a" * 64
VOLUME = "b" * 64
WIRED = "00:00:5e:00:53:ae"
WIFI = "00:00:5e:00:53:bf"
INVALID = ("00:00:00:00:00:00", "01:00:5e:00:53:01", "02:00:5e:00:53:01", "bad")


class Console:
    def __init__(self, wired=WIRED, wifi=WIFI, volume=VOLUME):
        self.fields = {"sta_mac": wired, "sap_mac": wifi}
        self.volume = volume
        self.commands = []

    def shell(self, command):
        self.commands.append(command)
        if command.startswith("dd "):
            return self.volume + "  -"
        if "license_storage -r " in command:
            self.value = self.fields[command.split("-r ")[1].split()[0]]
        if command == "cat /run/read-mac":
            return self.value.upper()
        return ""


class NetworkIdentity(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.stock = Path(tmp.name)
        self.record = self.stock / "factory-macs.json"
        self.target = self.stock / "access"
        (self.stock / "SHA256SUMS").write_text(f"{STOCK}  first.img\n")
        self.enterContext(patch.object(bridge_macs, "identity", return_value=VOLUME))
        self.enterContext(patch.object(bridge_macs.time, "sleep"))

    def test_fresh_identity_has_distinct_factory_addresses_tls_and_no_password(self):
        bridge_macs.save(Console(), self.stock, STOCK)
        self.addCleanup(os.umask, os.umask(0o077))
        ethernet_access.create(
            self.target, ipaddress.IPv4Address("192.0.2.1"), self.stock
        )
        self.assertEqual(
            {p.name for p in self.target.iterdir()},
            {"eth0", "wlan0", "key.pem", "cert.pem", "fingerprint.txt"},
        )
        self.assertEqual((self.target / "eth0").read_text(), WIRED + "\n")
        self.assertEqual((self.target / "wlan0").read_text(), WIFI + "\n")
        cert = self.target / "cert.pem"
        names = subprocess.check_output(
            ["openssl", "x509", "-in", str(cert), "-noout", "-ext", "subjectAltName"],
            text=True,
        )
        self.assertIn("DNS:soliobridge.local", names)
        ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(
            cert, self.target / "key.pem", password=""
        )
        der = ssl.PEM_cert_to_DER_cert(cert.read_text())
        self.assertIn(
            hashlib.sha256(der).digest().hex(":").upper(),
            (self.target / "fingerprint.txt").read_text(),
        )

    def test_wrong_volume_stops_before_mount(self):
        board = Console(volume="c" * 64)
        with self.assertRaisesRegex(ValueError, "different data volume"):
            bridge_macs.save(board, self.stock, STOCK)
        self.assertFalse(any("mount -t " in cmd for cmd in board.commands))
        self.assertFalse(self.record.exists())

    def test_invalid_or_duplicate_reads_release_mounts_without_saving(self):
        for value in (*INVALID, WIRED):
            with self.subTest(value=value):
                board = Console(wifi=value)
                with self.assertRaises(ValueError):
                    bridge_macs.save(board, self.stock, STOCK)
                self.assertFalse(self.record.exists())
                self.assertTrue(board.commands[-2].startswith("umount /data"))
                self.assertEqual(board.commands[-1], "umount /run")

    def test_missing_or_mismatched_archive_fails_before_provisioning(self):
        self.target.mkdir()
        with self.assertRaisesRegex(ValueError, "bridge_macs.py"):
            ethernet_access.provision_network(self.target, self.stock)
        bridge_macs.save(Console(), self.stock, "d" * 64)
        with self.assertRaisesRegex(ValueError, "does not match"):
            ethernet_access.provision_network(self.target, self.stock)
        (self.stock / "SHA256SUMS").write_text("bad  first.img\n")
        with self.assertRaisesRegex(ValueError, "Invalid stock identity"):
            ethernet_access.provision_network(self.target, self.stock)
        self.assertEqual(list(self.target.iterdir()), [])

    def test_invalid_or_duplicate_archive_addresses_never_partially_provision(self):
        self.target.mkdir()
        for value in (*INVALID, WIRED):
            with self.subTest(value=value):
                record = {"stock": STOCK, "eth0": WIRED, "wlan0": value}
                self.record.write_text(json.dumps(record))
                with self.assertRaises(ValueError):
                    ethernet_access.provision_network(self.target, self.stock)
                self.assertEqual(list(self.target.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
