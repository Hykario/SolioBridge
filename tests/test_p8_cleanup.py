"""Use only synthetic snapshots and a simulated maintenance shell."""

import gzip
import hashlib
import io
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch

import _bootstrap  # noqa: F401
import p8_cleanup as cleanup
from test_bridge_clone import superblock


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


class VendorPackage(unittest.TestCase):
    def test_only_reviewed_sizes_are_accepted_by_both_guards(self):
        sizes = set(cleanup.CACHE_LAYOUT)
        self.assertEqual(sizes, {98_022_215, 100_906_980})
        for size in sizes:
            self.assertIn(f"0:1:{size}", cleanup.CLEANER.read_text())
        with self.assertRaisesRegex(ValueError, "package or p3"):
            cleanup.verify_package(b"unknown", bytes(655_360))

    def test_single_member_and_expected_partition_images_required(self):
        root_size = 8192
        misc = b"M" * 655_360
        total = len(misc) + root_size + 14_331_904
        core = bytearray(128 + 3 * 1640 + total)
        struct.pack_into("<III", core, 32, 1, 6, 3)
        struct.pack_into("<Q", core, 48, total)
        offset = 128
        for name, part, mask, length in [
            (b"misc.fwfs", b"p3", 1, len(misc)),
            (b"rootfs.sqfs", b"p6", 1, root_size),
            (b"rootfs_recovery.sqfs", b"p7", 2, 14_331_904),
        ]:
            struct.pack_into("<Q", core, offset + 16, length)
            core[offset + 24:offset + 24 + len(name)] = name
            core[offset + 548:offset + 550] = part
            struct.pack_into("<I", core, offset + 1572, mask)
            offset += 1640
            body = misc if part == b"p3" else superblock(17, 96)
            core[offset:offset + len(body)] = body
            offset += length

        def verify(extra=False, p3=misc):
            packed = gzip.compress(core, compresslevel=1)
            data = io.BytesIO()
            with tarfile.open(fileobj=data, mode="w") as archive:
                member = tarfile.TarInfo("SStarOta_core.bin.gz")
                member.size = len(packed)
                archive.addfile(member, io.BytesIO(packed))
                if extra:
                    archive.addfile(tarfile.TarInfo("extra"))
            payload = gzip.compress(data.getvalue())
            with patch.dict(cleanup.CACHE_LAYOUT, {len(payload): (len(packed), root_size)}):
                self.assertEqual(cleanup.verify_package(payload, p3), digest(payload))

        verify()
        with self.assertRaisesRegex(ValueError, "misc image"):
            verify(p3=bytes(len(misc)))
        with self.assertRaisesRegex(ValueError, "tar contents"):
            verify(extra=True)
        core[128 + 548] = ord("x")
        with self.assertRaisesRegex(ValueError, "image record"):
            verify()


class Maintenance(unittest.TestCase):
    def test_installer_folder_and_direct_private_archive_select_the_same_images(self):
        with tempfile.TemporaryDirectory() as work:
            installer = Path(work)
            release = installer / "release"
            (release / "release").mkdir(parents=True)
            (release / "first.img").touch()
            (release / "release/PERSISTENT").touch()
            with self.assertRaisesRegex(ValueError, "private release"):
                cleanup.archive_path(installer)
            (release / "release/PRIVATE").touch()
            self.assertEqual(cleanup.archive_path(installer), release)
            self.assertEqual(cleanup.archive_path(release), release)
            with self.assertRaisesRegex(ValueError, "private release"):
                cleanup.archive_path(installer / "stock")

    def test_requires_fresh_snapshot_current_p6_review_and_explicit_deletion(self):
        image = b"A" * 4096
        job = Mock(custom=image)
        for fault in ("no capture", "bad trees", "wrong p6", "dry run", "changed archive",
                      "no second capture", "same capture", "changed p6", "changed trees",
                      "still cached", "success"):
            with self.subTest(fault=fault):
                board = Mock()
                board.shell.side_effect = [
                    ("bad" if fault == "wrong p6" else digest(image)) + "  -", "BRIDGE_CACHE_REMOVED",
                    ("bad" if fault == "changed p6" else digest(image)) + "  -",
                ]
                after = {"same capture": "new", "no second capture": None}.get(fault, "after")
                with (
                    patch.object(cleanup.flash, "rehearse_restore",
                                 side_effect=[None if fault == "no capture" else "new", after]) as rehearse,
                    patch.object(cleanup.flash, "plan", return_value=None if fault == "changed archive" else job),
                    patch.object(cleanup, "review", return_value=("d" * 64, b"trees"),
                                 side_effect=ValueError if fault == "bad trees" else None),
                    patch.object(cleanup.data, "guard"),
                    patch.object(cleanup, "stage_file") as stage,
                    patch.object(cleanup, "snapshot", return_value=("digest", b"" if fault == "changed trees" else b"trees")),
                    patch.object(cleanup, "inspect", return_value=b"/SStarOta.bin.gz/" if fault == "still cached" else b""),
                    patch("builtins.print"),
                ):
                    args = board, "ip", "folder", job, "uuid", "e" * 64, fault != "dry run"
                    if fault in ("dry run", "success"):
                        cleanup.maintenance(*args)
                    else:
                        with self.assertRaises(ValueError):
                            cleanup.maintenance(*args)
                    if fault in ("success", "changed trees", "changed p6", "still cached",
                                 "no second capture", "same capture"):
                        stage.assert_called_once()
                        self.assertTrue(board.shell.call_args_list[1].args[0].startswith("sh /tmp/cleanup.sh "))
                        self.assertEqual(rehearse.call_count, 2)
                    else:
                        stage.assert_not_called()
                        self.assertEqual(rehearse.call_count, 1)


@unittest.skipUnless(os.name == "posix" and all(shutil.which(x) for x in ("mkfs.ext4", "e2fsck", "debugfs")),
                     "Requires Linux and e2fsprogs")
class Ext4(unittest.TestCase):
    def test_offline_review_and_protected_normalization(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            source = root / "files"
            for name in (".bridge/ota/downloaded", ".bridge-cube/data", "bridgemax/app", "tee/fs"):
                (source / name).mkdir(parents=True)
            for name in ("coordinator_backup.json", "nodeDatabase.db"):
                (source / ".bridge-cube/data" / name).write_bytes(b"synthetic pairing")
            (source / "bridgemax/volume").write_bytes(b"bridge-mt-v1\n")
            (source / "bridgemax/app/settings").write_bytes(b"settings")
            (source / "tee/fs/test").write_bytes(b"hardware test")
            cache = source / cleanup.CACHE.lstrip("/")
            with cache.open("wb") as file:
                file.write(b"synthetic")
                file.truncate(min(cleanup.CACHE_LAYOUT))
            image = root / "data.img"
            with image.open("xb") as file:
                file.truncate(cleanup.data.LENGTH)
            subprocess.run(["mkfs.ext4", "-F", "-q", "-b", "1024", "-d", source, image, "304636"], check=True)

            def edit(command):
                subprocess.run(["debugfs", "-w", "-R", command, image], check=True, capture_output=True)

            edit("set_inode_field " + cleanup.CACHE + " uid 0")
            identity = cleanup.data.identity(image)
            with image.open("rb") as file:
                checksum = hashlib.file_digest(file, "sha256").hexdigest()
            manifest = root / "SHA256SUMS"
            manifest.write_text(f"{checksum}  data.img\n")
            with cache.open("rb") as file:
                expected = hashlib.file_digest(file, "sha256").hexdigest()
            before, protected = cleanup.review(image, identity, expected)
            self.assertEqual(before, checksum)
            with self.assertRaisesRegex(ValueError, "original stock"):
                cleanup.review(image, identity, "0" * 64)
            with self.assertRaisesRegex(ValueError, "from this bridge"):
                cleanup.review(image, "other", expected)
            edit("rm " + cleanup.CACHE)
            self.assertEqual(protected, cleanup.protected(image))
            with self.assertRaisesRegex(ValueError, "snapshot changed"):
                cleanup.review(image, identity, expected)
            edit("rm /tee/fs/test")
            self.assertNotEqual(protected, cleanup.protected(image))

    def test_shell_refuses_wrong_snapshot_modified_cache_and_alias(self):
        source = cleanup.CLEANER.read_text(encoding="ascii")
        for path in ("/dev/mmcblk0p8", "/proc/self/mountinfo", "/proc/mounts", "/tmp"):
            source = source.replace(path, "." + path)
        source = source.replace("sha256sum -cs -", "sha256sum --status -c -")
        for size, test_size in zip(sorted(cleanup.CACHE_LAYOUT), (4, 5), strict=True):
            source = source.replace(f"0:1:{size}", f"{os.getuid()}:1:{test_size}")
        script = """
mount() { cp -a tree/. ./tmp/cleanup/; }
umount() { :; }
rmdir() { :; }
sync() { :; }
""" + source
        for fault in ("wrong snapshot", "modified", "alias", "unlisted", "older", "newer"):
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as work:
                accepted = fault in ("older", "newer")
                expected = {"newer": b"file2", "unlisted": b"file33"}.get(fault, b"file")
                root = Path(work)
                for name in ("tmp", "dev", "proc/self", "tree/.bridge/ota/downloaded"):
                    (root / name).mkdir(parents=True)
                (root / "tmp/p8.sh").write_text("exit 0\n")
                (root / "dev/mmcblk0p8").write_bytes(b"test")
                (root / "proc/mounts").write_text("tmpfs ./tmp tmpfs rw,relatime\n")
                (root / "proc/self/mountinfo").write_text("32 1 259:0 / ./tmp/cleanup rw,relatime - ext4 data rw\n")
                target = root / "tree" / cleanup.CACHE.lstrip("/")
                target.write_bytes(b"oops" if fault == "modified" else expected)
                other = root / "tree/keep"
                if fault == "alias":
                    os.link(target, other)
                else:
                    other.write_bytes(b"keep")
                result = subprocess.run(
                    ["sh", "-c", script, "cleanup", digest(b"bad" if fault == "wrong snapshot" else b"test"),
                     digest(expected)], cwd=root, capture_output=True,
                )
                self.assertEqual(result.returncode == 0, accepted, result.stderr)
                if fault != "wrong snapshot":
                    copy = root / "tmp/cleanup"
                    self.assertEqual((copy / "keep").read_bytes(), other.read_bytes())
                    self.assertEqual((copy / cleanup.CACHE.lstrip("/")).exists(), not accepted)


if __name__ == "__main__":
    unittest.main()
