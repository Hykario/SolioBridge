"""Offline release checks. No device, developer cache or network needed."""
import hashlib
from pathlib import Path
import tarfile
import tempfile
import unittest

from licensing import sources


class LicensingTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()

    def test_locked_packages_have_reviewed_public_inputs(self):
        inputs = sources.plan()
        self.assertEqual(len(sources.alpine_packages()), 50)
        self.assertEqual(len(list(sources.crates())), 197)
        self.assertEqual(len(list(sources.zigbee_sources())), 4)
        self.assertEqual(len(inputs), 308)
        self.assertIn(sources.BOOTSTRAP_SOURCE, inputs)
        self.assertTrue(all(i.url.startswith("https://") for i in inputs))
        self.assertTrue(all(n.startswith(("licensing/", "installer/licenses/"))
                            or n in {"LICENSE", "installer/Cargo.lock", "linux/package-lock.json",
                                     "linux/Inter-LICENSE.txt"} for n in sources.PUBLIC))

    def test_cache_rejects_missing_changed_or_unsafe_files(self):
        for name in ("../private", "/other", "x\\y", "x/./a", "C:/file"):
            with self.assertRaises(ValueError):
                sources.Source(name, "f" * 64, "")
        source = sources.Source("public", hashlib.sha256(b"good").hexdigest(), "")
        with self.assertRaisesRegex(ValueError, "Missing cached"):
            sources.obtain(source, self.folder, True)
        (self.folder / "public").write_bytes(b"good")
        sources.obtain(source, self.folder, True)
        (self.folder / "public").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Source mismatch"):
            sources.obtain(source, self.folder, True)

    def test_release_manifest_and_reproducibility(self):
        exe = self.folder / sources.EXE
        manifest = self.folder / "SHA256SUMS"
        tar = self.folder / sources.BUNDLE
        exe.write_bytes(b"MZ sample")
        first = f"{sources.digest(exe)}  {sources.EXE}\n".encode()
        manifest.write_bytes(first)
        (self.folder / "unrelated.img").write_bytes(b"do not include")
        files = [(n, sources.ROOT / n) for n in sources.PUBLIC[:2]]
        sources.prepare(self.folder, files, True)
        expected = first + f"{sources.digest(tar)}  {sources.BUNDLE}\n".encode()
        self.assertEqual(manifest.read_bytes(), expected)
        with tarfile.open(tar) as archive:
            self.assertEqual(archive.getnames(), ["licensing/NOTICE.txt", "LICENSE"])
            self.assertTrue(all(m.mtime == 0 and not m.uname and m.isfile() for m in archive))
        sources.prepare(self.folder, files, True)
        self.assertEqual(manifest.read_bytes(), expected)
        exe.write_bytes(b"MZ altered")
        with self.assertRaisesRegex(ValueError, "Incorrect Windows installer checksum"):
            sources.prepare(self.folder, files, True)
        self.assertEqual(manifest.read_bytes(), expected)
