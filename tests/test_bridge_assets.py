"""Verify the bundled installer payload without extracting or executing files."""

from array import array
import hashlib
from importlib import import_module
import io
from pathlib import Path
import stat
import struct
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import wave

from _bootstrap import LINUX
import overlay

ASSETS = Path(__file__).resolve().parents[1] / "installer/assets"


class PublicAssets(unittest.TestCase):
    def test_dashboard_logo_matches_the_project_png(self):
        logo = (LINUX.parent / "docs/assets/icon.png").read_bytes()
        self.assertEqual(logo[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(struct.unpack_from(">II", logo, 16), (192, 192))
        entries = []

        def add(name, mode, data=None):
            if name == "opt/soliobridge.png":
                entries.append((mode, data))

        for portable in (False, True):
            with self.subTest(portable=portable), tempfile.TemporaryDirectory() as work:
                entries.clear()
                # Exercise the actual overlay without fetching npm, APKs or a kernel.
                with patch.object(overlay.subprocess, "run"), patch.object(overlay, "json") as manifest:
                    manifest.loads.return_value = {}
                    overlay.populate(add, Path(work), LINUX, None, portable=portable, builtin=not portable)
                self.assertEqual(entries, [(stat.S_IFREG | 0o644, logo)])

    def test_only_public_tools_and_fixed_prompts(self):
        blob = (ASSETS / "public.tar.gz").read_bytes()
        self.assertEqual(
            (ASSETS / "SHA256SUMS").read_bytes(),
            f"{hashlib.sha256(blob).hexdigest()}  public.tar.gz\n".encode("ascii"),
        )
        tools = {"usr/sbin/hostapd", "usr/bin/hostapd_cli", "usr/sbin/dnsmasq",
                 "usr/sbin/dropbear", "usr/bin/dropbearkey", "usr/lib/libutmps.so.0.1", "usr/lib/libskarnet.so.2.15"}
        voice = import_module("panel-voice")
        prompts = {f"usr/lib/bridge/voice/{name}.wav" for name in voice.PROMPTS}
        self.assertEqual(len(prompts), 21)
        staged = Path(self.enterContext(tempfile.TemporaryDirectory())) / "voice"
        voice.render_prompts(staged)
        durations = {}
        with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
            self.assertEqual(tar.getnames(), sorted(tools | prompts))
            for entry in tar:
                with self.subTest(path=entry.name):
                    self.assertTrue(entry.isfile())
                    self.assertEqual((entry.uid, entry.gid, entry.mtime), (0, 0, 0))
                    data = tar.extractfile(entry).read()
                    if entry.name in tools:
                        self.assertEqual(entry.mode, 0o755)
                        self.assertEqual(data[:6], b"\x7fELF\x02\x01")
                        self.assertEqual(int.from_bytes(data[18:20], "little"), 183)
                    else:
                        self.assertEqual(entry.mode, 0o644)
                        self.assertEqual(data, (staged / Path(entry.name).name).read_bytes())
                        self.assertEqual(data[36:40], b"data")
                        self.assertEqual(struct.unpack_from("<I", data, 40)[0], len(data) - 44)
                        with wave.open(io.BytesIO(data)) as wav:
                            self.assertEqual(wav.getparams()[:3], (2, 2, 48000))
                            durations[Path(entry.name).stem] = wav.getnframes() / 48000
                            self.assertTrue(4800 < wav.getnframes() < 192000)
                            pcm = array("h", wav.readframes(wav.getnframes()))
                            if sys.byteorder == "big":
                                pcm.byteswap()
                            self.assertEqual(pcm[::2], pcm[1::2])
                            self.assertTrue(10000 < max(map(abs, pcm)) <= 28000)
        longest = max(durations[str(i)] for i in range(10))
        self.assertLess(durations["address"] + 12 * longest + 3 * (durations["dot"] + .2), 14)


if __name__ == "__main__":
    unittest.main()
