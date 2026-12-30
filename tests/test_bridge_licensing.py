"""Offline release checks. No device, developer cache or network needed."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
from threading import Event
import unittest
from unittest.mock import patch

from licensing import sources


class LicensingTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()

    def test_locked_packages_have_reviewed_public_inputs(self):
        inputs = sources.plan()
        self.assertEqual(len(sources.alpine_packages()), 50)
        self.assertEqual(len(list(sources.crates())), 323)
        self.assertEqual(len(list(sources.zigbee_sources())), 4)
        self.assertEqual(len(inputs), 446)
        self.assertIn(sources.BOOTSTRAP_SOURCE, inputs)
        self.assertTrue(all(i.url.startswith("https://") for i in inputs))
        self.assertTrue(all(n.startswith(("licensing/", "installer/licenses/"))
                            or n in {"LICENSE", "installer/Cargo.lock", "linux/package-lock.json",
                                     "linux/matter/package-lock.json", "linux/Inter-LICENSE.txt"}
                            for n in sources.PUBLIC))

    def test_matter_sources_match_the_worker_including_nested_dependencies(self):
        packages = list(sources.matter_sources())
        self.assertEqual(len(packages), 12)
        self.assertTrue(all(len(item.checksum) == 128 for item in packages))
        names = {item.name for item in packages}
        self.assertIn("matter/noble-hashes-2.4.0.tgz", names)
        self.assertIn("matter/noble-hashes-2.5.1.tgz", names)
        self.assertFalse(any("esbuild" in name or "ciphers" in name for name in names))
        self.assertIn("licensing/matter/NOTICES.txt", sources.PUBLIC)
        self.assertIn("linux/matter/package-lock.json", sources.PUBLIC)

    def test_matter_rejects_changed_locks_and_untrusted_sources(self):
        lock_path = "linux/matter/package-lock.json"
        notice_path = "licensing/matter/NOTICES.txt"
        for path in (lock_path, notice_path):
            (self.folder / path).parent.mkdir(parents=True)
            (self.folder / path).write_bytes((sources.ROOT / path).read_bytes())
        locked = json.loads((self.folder / lock_path).read_bytes())
        main = locked["packages"]["node_modules/@matter/main"]
        with patch.object(sources, "ROOT", self.folder):
            notice = self.folder / notice_path
            complete = notice.read_text(encoding="utf-8")
            notice.write_text(complete.split("\n", 1)[1], encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Incomplete Matter notices"):
                list(sources.matter_sources())
            notice.write_text(complete, encoding="utf-8")
            for key, changed in (("version", "9.0.0"), ("resolved", "https://example.org/package.tgz"),
                                 ("integrity", "sha512-YQ=="), ("license", "MIT")):
                with self.subTest(key=key), patch.dict(main, {key: changed}):
                    (self.folder / lock_path).write_text(json.dumps(locked))
                    with self.assertRaisesRegex(ValueError, "Matter"):
                        list(sources.matter_sources())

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

    def test_notice_scans_preserve_manifest_order_and_reject_corruption(self):
        here = self.folder / "alpine"
        here.mkdir()
        (self.folder / "base").mkdir()
        (self.folder / "base/alpine.tsv").write_text("origin\nzeta\nalpha\n")
        rows = ["path\tsha512"]
        for origin in ("zeta", "alpha"):
            rel = f"{origin}/src.tar.gz"
            path = self.folder / "aports" / rel
            path.parent.mkdir(parents=True)
            with tarfile.open(path, "w:gz") as archive:
                info = tarfile.TarInfo(f"{origin}/LICENSE")
                info.size = 4
                archive.addfile(info, io.BytesIO(b"same"))
            rows.append(f"{rel}\t{sources.digest(path, 'sha512')}")
        (here / "sources.tsv").write_text("\n".join(rows))
        with patch.object(sources.notices, "HERE", here):
            output = sources.notices.generate(self.folder)
            self.assertLess(output.index(b"zeta/src"), output.index(b"alpha/src"))
            self.assertEqual(output.count(b"\nsame\n"), 1)
            path.write_bytes(b"bad")
            with self.assertRaisesRegex(ValueError, "Unverified distfile"):
                sources.notices.generate(self.folder)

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

    def test_build_overlaps_verification_and_publishes_only_checked_outputs(self):
        started = Event()
        built = Event()

        def verify(inputs, cache, offline):
            self.assertEqual((inputs, cache, offline), ([], self.folder, True))
            started.set()
            self.assertTrue(built.wait(5))
            return [(sources.PUBLIC[0], sources.ROOT / sources.PUBLIC[0])]

        def package(command, *, cwd, env, check):
            self.assertTrue(started.wait(5))
            self.assertEqual(env["CARGO_NET_OFFLINE"], "true")
            stage = Path(command[command.index("-Distribution") + 1])
            self.assertEqual(stage.parent, self.folder)
            exe = stage / sources.EXE
            exe.write_bytes(b"MZ test")
            (stage / "SHA256SUMS").write_bytes(f"{sources.digest(exe)}  {sources.EXE}\n".encode())
            built.set()

        with patch.object(sources, "verified_files", side_effect=verify), \
                patch.object(subprocess, "run", side_effect=package):
            sources.build_windows(self.folder, [], self.folder, True)
        expected = "".join(f"{sources.digest(self.folder / n)}  {n}\n"
                           for n in (sources.EXE, sources.BUNDLE))
        self.assertEqual((self.folder / "SHA256SUMS").read_bytes(), expected.encode())

    def test_failed_build_or_source_check_keeps_last_distribution(self):
        previous = {name: name.encode() for name in (sources.EXE, sources.BUNDLE, "SHA256SUMS")}
        for name, data in previous.items():
            (self.folder / name).write_bytes(data)
        for build_error, source_error in [(subprocess.CalledProcessError(1, "pwsh"), None),
                                          (None, ValueError("invalid input"))]:
            with patch.object(subprocess, "run", side_effect=build_error), \
                    patch.object(sources, "verified_files", side_effect=source_error):
                with self.assertRaises(type(build_error or source_error)):
                    sources.build_windows(self.folder, [], self.folder, True)
            self.assertEqual({p.name: p.read_bytes() for p in self.folder.iterdir()}, previous)
