"""Exercise the Linux image builder's file selection without a device or private data."""

import json
import os
from pathlib import Path
import tempfile
import unittest

import _bootstrap
import board_assets


class BoardAssets(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.repo = Path(work.name)
        self.root = self.repo / "root"
        self.manifest = self.repo / "installer/firmware.json"
        self.manifest.parent.mkdir()
        self.manifest.write_bytes(
            (_bootstrap.LINUX.parent / "installer/firmware.json").read_bytes()
        )

    def test_private_and_lab_inputs(self):
        for private in (True, False):
            with self.subTest(private=private):
                paths = board_assets.components(self.repo, private=private)
                self.assertEqual("board-selftest.sh" in paths, not private)
                self.assertEqual("matter.mjs" in paths, private)
                root = self.root / ("private" if private else "lab")
                for name, relative in paths.items():
                    source = {
                        "matter.mjs": "dev/work/linux/matter/matter.mjs",
                        "soliobridge.png": "docs/assets/icon.png",
                    }.get(name, f"linux/{name}")
                    if name != "matter.mjs":
                        self.assertTrue(
                            (_bootstrap.LINUX.parent / source).is_file(), source
                        )
                    src = self.repo / source
                    src.parent.mkdir(parents=True, exist_ok=True)
                    src.write_bytes(name.encode())
                    (root / relative).parent.mkdir(parents=True, exist_ok=True)
                digest = board_assets.install(self.repo, root, private=private)
                for name, relative in paths.items():
                    dest = root / relative
                    self.assertEqual(dest.read_bytes(), name.encode())
                    if os.name == "posix":
                        executable = name == "board-init" or name.endswith(".sh")
                        self.assertEqual(
                            dest.stat().st_mode & 0o777, 0o755 if executable else 0o644
                        )
                self.assertEqual(
                    board_assets.install(self.repo, root, private=private), digest
                )
                (self.repo / "linux/manager.cjs").write_bytes(b"changed")
                self.assertNotEqual(
                    board_assets.install(self.repo, root, private=private), digest
                )

    def test_reject_redirected_destinations(self):
        self.root.mkdir()
        (self.repo / "linux").mkdir()
        (self.repo / "linux/test.cjs").write_bytes(b"runtime")
        for invalid in ("../outside", str(self.repo / "outside")):
            with self.subTest(invalid=invalid):
                self.manifest.write_text(json.dumps({"test.cjs": invalid}))
                with self.assertRaises(ValueError):
                    board_assets.install(self.repo, self.root, private=True)
                self.assertFalse((self.repo / "outside").exists())


if __name__ == "__main__":
    unittest.main()
