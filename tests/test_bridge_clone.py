"""Use synthetic, deliberately unbootable data to exercise the offline clone builder."""

import hashlib
import os
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
import zlib

import _bootstrap  # noqa: F401
import bridge_backup as backup
import bridge_clone as clone


SIZE = 480 * 1024**2
P5 = 39417 * 512
P6 = 60559 * 512


def uimage(payload, cpu, address, codec):
    head = bytearray(64)
    struct.pack_into(
        ">7I4B",
        head,
        0,
        0x27051956,
        0,
        0,
        len(payload),
        address,
        address,
        zlib.crc32(payload),
        5,
        cpu,
        2,
        codec,
    )
    struct.pack_into(">I", head, 4, zlib.crc32(head))
    return head + payload


def superblock(inodes, used, codec=4):
    head = bytearray(96)
    struct.pack_into("<4sIIIIHH", head, 0, b"hsqs", inodes, 0, 131072, 0, codec, 17)
    struct.pack_into("<HH", head, 28, 4, 0)
    struct.pack_into("<Q", head, 40, used)
    return head


def stock(path):
    tables = {
        0: [
            (6, 8649, 8649),
            (0x83, 17298, 961),
            (0x83, 18259, 21142),
            (5, 39401, 942741),
        ],
        39401: [(0x83, 16, 21126), (5, 21142, 262353)],
        60543: [(0x83, 16, 262337), (5, 283495, 49972)],
        322896: [(0x83, 16, 49956), (5, 333467, 609290)],
        372868: [(0x83, 16, 609274)],
    }
    with path.open("xb") as disk:
        for sector, rows in tables.items():
            disk.seek(sector * 512 + 446)
            for entry in rows:
                disk.write(struct.pack("<4xB3xII", *entry))
            disk.seek(sector * 512 + 510)
            disk.write(b"\x55\xaa")
        disk.seek(P5)
        kernel = uimage(b"\xfd7zXZ\0" + bytes(3854750), 22, 0x20200000, 3)
        disk.write(uimage(kernel + b"SSTARSBT" + bytes(280), 2, 0, 0))
        disk.seek(P6 - 1)
        disk.write(b"!" + superblock(6180, 81089774) + b"x" * 8192)
        disk.seek(SIZE - 1)
        disk.write(b"$")


class Clone(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.a, self.b, self.out = (
            self.folder / name for name in ("a.img", "b.img", "out.raw")
        )
        self.root = self.folder / "root.squashfs"
        self.manifest = self.folder / "SHA256SUMS"
        self.payload = superblock(77, 4094) + b"z" * 3998 + bytes(2)
        self.save_root(self.payload)

    def save_root(self, data):
        self.root.write_bytes(data)
        self.manifest.write_text(f"{hashlib.sha256(data).hexdigest()}  root.squashfs\n")

    def test_only_payload_changed(self):
        stock(self.a)
        stock(self.b)
        digest = clone.build(self.a, self.b, self.out, self.root)
        self.assertEqual(self.out.stat().st_size, SIZE)
        check = hashlib.sha256()
        with self.a.open("rb") as a, self.b.open("rb") as b, self.out.open("rb") as out:
            for offset in range(0, SIZE, 1024**2):
                source = a.read(1024**2)
                self.assertEqual(source, b.read(1024**2))
                expected = bytearray(source)
                if offset <= P6 < offset + len(source):
                    expected[P6 - offset : P6 - offset + len(self.payload)] = (
                        self.payload
                    )
                self.assertEqual(out.read(1024**2), expected)
                check.update(expected)
        self.assertEqual(digest, check.hexdigest())

    def test_disagreeing_images_or_aliases(self):
        stock(self.a)
        os.link(self.a, self.b)
        with self.assertRaisesRegex(ValueError, "different files"):
            clone.build(self.a, self.b, self.out, self.root)
        self.b.unlink()
        self.b.write_bytes(b"short")
        with self.assertRaisesRegex(ValueError, "capacity"):
            clone.build(self.a, self.b, self.out, self.root)
        with self.b.open("r+b") as disk:
            disk.truncate(SIZE)
        with self.assertRaisesRegex(ValueError, "mismatch"):
            clone.build(self.a, self.b, self.out, self.root)
        self.assertFalse(self.out.exists())

    def test_no_overwrite_or_device(self):
        self.a.write_bytes(b"original")
        with self.assertRaises(FileExistsError):
            clone.build(self.a, self.b, self.a, self.root)
        self.assertEqual(self.a.read_bytes(), b"original")
        for name in (r"\\.\PhysicalDrive0", "CON", "disk.raw:stream"):
            with self.assertRaisesRegex(ValueError, "local disk image"):
                clone.build(self.a, self.b, Path(name), self.root)

    def test_bad_layout_and_headers(self):
        stock(self.a)
        with self.a.open("r+b") as disk:
            for offset, check in (
                (510, clone.check_layout),
                (446 + 8, clone.check_layout),
                (39401 * 512 + 462 + 8, clone.check_layout),
                (60543 * 512 + 446 + 12, clone.check_layout),
                (322896 * 512 + 510, clone.check_layout),
                (372868 * 512 + 462 + 4, clone.check_layout),
                (P5 + 4, clone.check_kernel),
                (P5 + 68, clone.check_kernel),
                (P5 + 256, clone.check_kernel),
            ):
                with self.subTest(offset=offset):
                    disk.seek(offset)
                    original = disk.read(1)
                    disk.seek(offset)
                    disk.write(bytes([original[0] ^ 1]))
                    with self.assertRaises(ValueError):
                        check(disk)
                    disk.seek(offset)
                    disk.write(original)

    def test_stock_labels_are_literal_and_never_used_as_authority(self):
        for version in ("1.1.0", "1.2.0", "23.45.678"):
            profile = f"export OTHER=1.2.3\nexport CUBE_VERSION='{version}'\r\n"
            self.assertEqual(clone.stock_version(profile), f"V{version}")
        for value in ("", "../test", "$(id)", "1.2.0\nexport CUBE_VERSION=1.1.0"):
            self.assertEqual(clone.stock_version("export CUBE_VERSION=" + value), "unknown")
        clone.save_version(self.folder, "V1.2.0", "a" * 64)
        self.assertIn("V1.2.0", (self.folder / "stock-version.txt").read_text())
        with self.assertRaises(FileExistsError):
            clone.save_version(self.folder, "unknown", "b" * 64)

    def test_variable_stock_sizes_must_fit_the_boot_read_and_partition(self):
        for used in (81089774, 83620390, 90000000):
            self.assertEqual(clone.stock_size(superblock(6466, used)), used)
        for used in (0, 96, clone.LIMIT + 1):
            with self.assertRaises(ValueError):
                clone.stock_size(superblock(1, used))
        stock(self.a)
        with self.a.open("r+b") as disk:
            inner = uimage(b"\xfd7zXZ\0payload", 22, 0x20200000, 3)
            disk.seek(P5)
            disk.write(uimage(inner + b"SSTARSBT" + bytes(280), 2, 0, 0))
            clone.check_kernel(disk)
            disk.seek(P5)
            disk.write(uimage(inner + bytes(288), 2, 0, 0))
            with self.assertRaises(ValueError):
                clone.check_kernel(disk)
            disk.seek(P5 + 12)
            disk.write(struct.pack(">I", 0x5000 * 512))
            with self.assertRaises(ValueError):
                clone.check_kernel(disk)

    def test_manual_backup_labels_the_mounted_stock_version(self):
        board = Mock()
        board.shell.side_effect = [
            "/dev/root / squashfs ro,x\n/dev/zram0 /tmp/trial squashfs ro,x\n"
            "tmpfs /tmp/trial/run tmpfs x",
            "inet 192.168.1.10/24",
            "",
            "export CUBE_VERSION=1.3.0",
        ]
        def receive(_board, _ip, path, **kwargs):
            stock(path)

        with (
            patch.object(backup, "PRIVATE", self.folder),
            patch.object(backup.ssl, "HAS_PSK", True, create=True),
            patch.object(backup, "stage_helper"),
            patch.object(backup, "receive", receive),
            patch.object(backup, "verify", return_value="1" * 64),
            patch("bridge_trial.load_image", return_value=b"trial"),
            patch("builtins.print"),
        ):
            saved = backup.capture(board, "192.168.1.10")
        self.assertTrue(saved.name.endswith("_SONOFF-V1.3.0"))
        self.assertIn("V1.3.0", (saved / "stock-version.txt").read_text())
        self.assertIn("1" * 64, (saved / "stock-version.txt").read_text())
        self.assertIn("test ! -e /etc/bridge-stock-root", board.shell.call_args_list[2].args[0])

    def test_bad_stock_root(self):
        for image in self.a, self.b:
            stock(image)
            with image.open("r+b") as disk:
                disk.seek(P6 + 4)
                disk.write(bytes(4))
        with self.assertRaisesRegex(ValueError, "stock p6"):
            clone.build(self.a, self.b, self.out, self.root)
        self.assertFalse(self.out.exists())

    def test_bad_replacement(self):
        self.root.write_bytes(b"!" * 4096)
        with self.assertRaisesRegex(ValueError, "checksum"):
            clone.replacement(self.root)
        for data in (
            superblock(4, 512, codec=1) + bytes(416),
            superblock(4, 513) + bytes(416),
            self.payload[:-1],
            self.payload[:-1] + b"!",
        ):
            self.save_root(data)
            with self.assertRaises(ValueError):
                clone.replacement(self.root)
        with self.root.open("r+b") as disk:
            disk.truncate(262337 * 512 + 1)
        with self.assertRaisesRegex(ValueError, "outside p6"):
            clone.replacement(self.root)


if __name__ == "__main__":
    unittest.main()
