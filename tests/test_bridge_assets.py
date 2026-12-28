"""Verify the bundled installer payload without extracting or executing files."""

import hashlib
from importlib import import_module
import io
from pathlib import Path
import tarfile
import unittest
import wave

import _bootstrap  # noqa: F401

ASSETS = Path(__file__).resolve().parents[1] / "installer/assets"


class PublicAssets(unittest.TestCase):
    def test_only_public_tools_and_fixed_prompts(self):
        blob = (ASSETS / "public.tar.gz").read_bytes()
        self.assertEqual(
            (ASSETS / "SHA256SUMS").read_bytes(),
            f"{hashlib.sha256(blob).hexdigest()}  public.tar.gz\n".encode("ascii"),
        )
        tools = {"usr/sbin/hostapd", "usr/bin/hostapd_cli", "usr/sbin/dnsmasq"}
        prompts = {
            f"usr/lib/bridge/voice/{name}.wav"
            for name in import_module("panel-voice").PROMPTS
        }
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
                        with wave.open(io.BytesIO(data)) as wav:
                            self.assertEqual(wav.getparams()[:3], (2, 2, 48000))
                            self.assertTrue(24000 < wav.getnframes() < 192000)


if __name__ == "__main__":
    unittest.main()
