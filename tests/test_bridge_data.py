"""Only synthetic regular files. Never open a serial port or hardware device."""

import hashlib
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import Mock, patch

import _bootstrap  # noqa: F401
import bridge_data as data
import bridge_flash as flash
from test_bridge_flash import Fixture, END, SIZE, PREVIOUS, P6, CUSTOM, digest


class DataPlan(Fixture):
    def setUp(self):
        super().setUp()
        self.start = END + 127
        self.length = 6080
        self.saved = self.folder / "data.img"
        self.live = b"l" * self.length
        self.saved.write_bytes(self.live)
        self.old = (
            self.old[: self.start] + self.live + self.old[self.start + self.length :]
        )
        self.new = (
            self.new[: self.start] + self.live + self.new[self.start + self.length :]
        )

    def test_hash_live_sectors_and_keep_factory_target(self):
        previous = self.previous_archive()
        with (
            patch.object(flash, "SIZE", SIZE),
            patch.object(flash, "check_layout"),
            patch.multiple(data, START=self.start, LENGTH=self.length),
            patch.object(data, "persistent", return_value=True),
        ):
            original = (self.folder / "first.img").read_bytes()
            for prev in [None, previous]:
                job = flash.plan(self.folder, prev, current_data=self.saved)
                old = (
                    self.old
                    if not prev
                    else self.old[:P6] + PREVIOUS + self.old[P6 + len(PREVIOUS) :]
                )
                for blob in (old, self.new, original, self.old[:P6] + self.old[END:]):
                    self.assertIn(digest(blob).encode(), job.script)
                self.assertEqual(job.custom, CUSTOM)
                with self.assertRaisesRegex(ValueError, "Restore p8 first"):
                    flash.execute(Mock(), job, "restore")
            self.saved.write_bytes(self.live[:-1])
            with self.assertRaisesRegex(ValueError, "complete data"):
                flash.plan(self.folder, current_data=self.saved)

    def test_transfer_changed_chunks_including_partial_last(self):
        stock = self.folder / "first.img"
        current = bytearray(stock.read_bytes()[self.start : self.start + self.length])
        for pos in (1, -1):
            current[pos] ^= 0xA5
        self.saved.write_bytes(current)
        with patch.multiple(
            data, START=self.start, LENGTH=self.length, SIZE=SIZE, EXTENT=2048
        ):
            blocks = list(data.changes(stock, self.saved))
        self.assertEqual([x[0] for x in blocks], [0, 2])
        for index, before, payload in blocks:
            offset = index * 2048
            self.assertEqual(before, digest(current[offset : offset + 2048]))
            current[offset : offset + len(payload)] = payload
        self.assertEqual(
            current, stock.read_bytes()[self.start : self.start + self.length]
        )

    def test_recovery_checks_before_any_write(self):
        for action in ("restore", "check-restore", "install", "check"):
            board, job, live = Mock(), Mock(), Mock()
            events = []
            with (
                patch.object(data, "persistent", return_value=True),
                patch.object(data, "snapshot", return_value=self.saved),
                patch.object(data, "identity", return_value="identity"),
                patch.object(
                    data,
                    "recover",
                    side_effect=lambda *a, **kw: events.append(
                        ("p8", kw.get("write", False))
                    ),
                ),
                patch.object(flash, "plan", return_value=live),
                patch.object(
                    flash, "execute", side_effect=lambda b, j, m: events.append((m, j))
                ),
            ):
                flash.run_staged(board, "ip", self.folder, self.folder, job, action)
            if action in ("restore", "check-restore"):
                expected = [("check-restore", live), ("p8", False)]
                if action == "restore":
                    expected.extend([("p8", True), ("restore", job)])
                self.assertEqual(events, expected)
            else:
                self.assertEqual(events, [(action, live)])

    def test_disk_mismatch_blocks_data_writes(self):
        with (
            patch.object(data, "persistent", return_value=True),
            patch.object(data, "snapshot", return_value=self.saved),
            patch.object(data, "recover") as writes,
            patch.object(flash, "plan"),
            patch.object(flash, "execute", side_effect=ValueError("disk mismatch")),
        ):
            with self.assertRaisesRegex(ValueError, "mismatch"):
                flash.run_staged(Mock(), "ip", self.folder, None, Mock(), "restore")
            writes.assert_not_called()


class Volume(unittest.TestCase):
    def test_ext4_fingerprint_requires_correct_geometry(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "volume.img"
            header = bytearray(1024)
            header[56:58] = b"\x53\xef"
            header[104:120] = bytes(range(16))
            struct.pack_into("<I", header, 96, 0x40)
            struct.pack_into("<I", header, 4, 304636)
            path.write_bytes(bytes(1024) + header)
            self.assertEqual(
                data.identity(path), hashlib.sha256(bytes(range(16))).hexdigest()
            )
            for offset in (56, 96, 24, 4):
                bad = header.copy()
                bad[offset] ^= 0x40
                path.write_bytes(bytes(1024) + bad)
                with self.assertRaises(ValueError):
                    data.identity(path)


if __name__ == "__main__":
    unittest.main()
