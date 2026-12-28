"""Synthetic tests for the two offline inventory utilities."""

import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile, BadZipFile

import _bootstrap  # noqa: F401
from check_sdk import inspect
from verify_backup import verify


class Offline(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_backup(self):
        a, b = self.root / "a.img", self.root / "b.img"
        raw = bytes(range(256)) * 5000
        a.write_bytes(raw)
        b.write_bytes(raw)
        self.assertEqual(verify(a, b, len(raw)), hashlib.sha256(raw).hexdigest())
        with self.assertRaises(ValueError):
            verify(a, a, len(raw))
        with self.assertRaises(ValueError):
            verify(a, b, 512)
        b.write_bytes(raw[:-1] + b"x")
        with self.assertRaises(ValueError):
            verify(a, b, len(raw))
        for p in (a, b):
            p.write_bytes(bytes(512))
        with self.assertRaises(ValueError):
            verify(a, b, 512)

    def test_zip(self):
        p = self.root / "sdk.zip"
        with ZipFile(p, "w") as z:
            z.writestr("Pcupid/kernel-6.1.zip", b"opaque")
            z.writestr("../escape", b"")
            z.writestr("board/pcupid.dtsi", b"")
        out = inspect(p)
        self.assertEqual(out["kernel_archives"], ["Pcupid/kernel-6.1.zip"])
        self.assertEqual(out["unsafe_zip_names"], ["../escape"])
        self.assertEqual(out["pcupid_soc"], ["board/pcupid.dtsi"])
        p.write_bytes(b"partial")
        with self.assertRaises(BadZipFile):
            inspect(p)

    def test_tree(self):
        p = self.root / "pcupid-example.dts"
        p.write_text("model=Bridge-MT; serial8 = &uart8; mmc@1; bluetooth;")
        (self.root / "unrelated.dts").write_text("uart8; bluetooth;")
        out = inspect(self.root)
        for key in (
            "board_examples",
            "uart8_references",
            "bridge_mt_candidates",
            "storage_references",
            "bluetooth_references",
        ):
            self.assertEqual(out[key], [p.name])


if __name__ == "__main__":
    unittest.main()
