"""Use a disposable Git index, small synthetic artifacts and a stand-in for the offline signer."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

if __package__:
    from . import prepare_release as pack, runtime
else:
    import prepare_release as pack
    import runtime


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sign_fixture(tag, folder, key):
    archive = folder / pack.ARCHIVE
    data = dict(tag=tag, archive=archive.name, size=archive.stat().st_size, sha256=checksum(archive))
    (folder / pack.MANIFEST).write_text(json.dumps(data))
    (folder / f"SolioBridge-{tag}.sbu").write_bytes(b"fixture")


class RuntimeRadio(unittest.TestCase):
    def test_only_a_complete_pinned_kernel_and_firmware_set_is_accepted(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        module = "lib/modules/6.1.111-rt42/driver.ko"
        firmware = "lib/firmware/aic8800D80/firmware.bin"
        for name in (module, firmware):
            (root / name).parent.mkdir(parents=True)
            (root / name).write_bytes(name.encode())
        pins = {"common": {module: checksum(root / module)}, "variants": [{firmware: checksum(root / firmware)}]}
        runtime.radio(root, pins)
        (root / firmware).write_bytes(b"other")
        with self.assertRaises(ValueError):
            runtime.radio(root, pins)
        (root / firmware).unlink()
        with self.assertRaises(ValueError):
            runtime.radio(root, pins)


@unittest.skipUnless(shutil.which("git"), "requires Git")
class PrepareRelease(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        dist = root / "dev/distribution"
        dist.mkdir(parents=True)
        self.enterContext(patch.object(pack, "ROOT", root))
        self.enterContext(patch.object(pack, "DIST", dist))
        self.sign = self.enterContext(patch.object(pack, "sign_update", side_effect=sign_fixture))
        self.enterContext(patch.dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
                                     GIT_CONFIG_COUNT="0"))
        for name in ("GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_DIR"):
            os.environ.pop(name, None)
        pack.git("init", "--quiet")
        for name in (*pack.PUBLIC, "docs/guide.md", "tests/README.md", "firmware/root.squashfs", "linux/updates.cjs",
                     "dev/local-backups/stock.img", "ci/release.py", "AGENTS.md", ".gitlab-ci.yml"):
            if name in ("docs", "firmware", "linux", "installer", "licensing", "tests"):
                continue
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_bytes(name.encode())
        with tarfile.open(dist / pack.SOURCES, "w") as archive:
            for name in ("licensing/NOTICE.txt", "licensing/base/FRONTEND-NOTICES.txt",
                         "licensing/matter/NOTICES.txt", "linux/matter/package-lock.json",
                         "installer/Cargo.lock", "linux/package-lock.json",
                         "licensing/alpine/sources.tsv", "licensing/zigbee.tsv"):
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_bytes(name.encode())
                info = tarfile.TarInfo(name)
                info.size = len(name)
                archive.addfile(info, io.BytesIO(name.encode()))
        (root / "installer/Cargo.toml").write_bytes(b'[package]\nversion = "2.0.0"\n')
        (root / "linux/updates.cjs").write_bytes(b'version: "v1.0.0",')
        (root / "linux/update-key.pub").write_bytes(b"test pin")
        (root / "firmware/SHA256SUMS").write_bytes(
            (checksum(root / "firmware/root.squashfs") + "  root.squashfs\n").encode())
        (root / ".gitignore").write_bytes(b"*.pem\n")
        (root / ".gitattributes").write_bytes(b"* text=auto\n")
        (root / "linux/updates.js").write_bytes(b"// Linux source\n")
        pack.git("add", ".")
        pack.git("config", "core.autocrlf", "true")
        (root / "linux/untracked.log").write_bytes(b"private")
        binary = b"MZ test pin licensing/base/FRONTEND-NOTICES.txt licensing/matter/NOTICES.txt"
        (dist / pack.EXE).write_bytes(binary)
        with tarfile.open(dist / pack.LINUX, "w:gz") as linux:
            info = tarfile.TarInfo("SolioBridge-Installer")
            info.size = len(binary)
            linux.addfile(info, io.BytesIO(binary))
        (dist / (pack.LINUX + ".sha256")).write_bytes(
            f"{checksum(dist / pack.LINUX)}  {pack.LINUX}\n".encode())
        (dist / pack.SUMS).write_bytes(b"".join(
            f"{checksum(dist / name)}  {name}\n".encode() for name in (pack.EXE, pack.SOURCES)))

    def test_only_selected_git_inputs_ship_with_all_hashes_and_no_overwrite(self):
        dest = pack.prepare("v1.0.0", "-", index=True)
        names = [pack.EXE, pack.SOURCES, pack.LINUX, pack.ARCHIVE, pack.MANIFEST, "SolioBridge-v1.0.0.sbu"]
        self.assertEqual({p.name for p in dest.iterdir()}, {*names, pack.SUMS})
        sums = (dest / pack.SUMS).read_bytes()
        self.assertEqual(sums, b"".join(f"{checksum(dest / n)}  {n}\n".encode() for n in names))
        with tarfile.open(dest / pack.ARCHIVE) as update:
            self.assertIn("SolioBridge/linux/updates.cjs", update.getnames())
            self.assertEqual(update.extractfile("SolioBridge/linux/updates.js").read(), b"// Linux source\n")
            self.assertIn("SolioBridge/CHANGELOG.md", update.getnames())
            self.assertIn("SolioBridge/tests/README.md", update.getnames())
            self.assertIn("SolioBridge/.gitignore", update.getnames())
            private = (".log", "AGENTS.md", "/ci/release.py", ".gitlab-ci.yml")
            self.assertFalse(any("dev/" in name or name.endswith(private) for name in update.getnames()))
        with self.assertRaisesRegex(pack.ReleaseError, "never replaced"):
            pack.prepare("v1.0.0", "-", index=True)
        dest.rename(dest.with_name("first"))
        self.assertEqual((pack.prepare("v1.0.0", "-", index=True) / pack.SUMS).read_bytes(), sums)

    def test_stale_matter_sources_rejected_before_signing(self):
        (pack.ROOT / "linux/matter/package-lock.json").write_bytes(b"changed")
        pack.git("add", "linux/matter/package-lock.json")
        with self.assertRaisesRegex(pack.ReleaseError, "third-party sources"):
            pack.prepare("v1.0.0", "-", index=True)
        self.sign.assert_not_called()

    def test_damaged_desktop_build_rejected_before_signing(self):
        (pack.DIST / pack.LINUX).write_bytes(b"changed")
        with self.assertRaisesRegex(pack.ReleaseError, "checksum"):
            pack.prepare("v1.0.0", "-", index=True)
        self.sign.assert_not_called()

    def test_staged_changes_need_opt_in_and_private_files_cannot_be_forced(self):
        with self.assertRaisesRegex(pack.ReleaseError, "staged"):
            pack.prepare("v1.0.0", "-")
        (pack.ROOT / "linux/private.pem").write_bytes(b"private")
        pack.git("add", "-f", "linux/private.pem")
        with self.assertRaisesRegex(pack.ReleaseError, "ignored"):
            pack.prepare("v1.0.0", "-", index=True)
        self.sign.assert_not_called()

    def test_changed_inputs_and_wrong_versions_do_not_reach_the_signer(self):
        for tag in ("v1.0.0-rc.1", "v1.0.1", "../private"):
            with self.assertRaises(pack.ReleaseError):
                pack.prepare(tag, "-", index=True)
        (pack.ROOT / "linux/updates.cjs").write_bytes(b"changed")
        with self.assertRaisesRegex(pack.ReleaseError, "staged"):
            pack.prepare("v1.0.0", "-", index=True)
        pack.git("add", "linux/updates.cjs")
        with self.assertRaisesRegex(pack.ReleaseError, "policy"):
            pack.prepare("v1.0.0", "-", index=True)
        (pack.DIST / pack.EXE).write_bytes(b"MZ changed")
        with self.assertRaisesRegex(pack.ReleaseError, "checksum"):
            pack.prepare("v1.0.0", "-", index=True)
        self.sign.assert_not_called()
        self.assertFalse((pack.DIST.parent / "release/v1.0.0").exists())
