"""Use synthetic file listings. No device, Linux tools or stock firmware required."""

import hashlib
import runpy
import unittest
from unittest.mock import patch

from _bootstrap import LINUX


read_stock = runpy.run_path(str(LINUX / "radio-pack.py"))["read_stock"]
DRIVER = "lib/modules/6.1.111-rt42/driver.ko"
PATCH = "lib/firmware/aic8800D80/patch.bin"
EXTRA = "lib/firmware/aic8800D80/ext1.bin"


def pins(files):
    return {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}


class StockRadio(unittest.TestCase):
    def extract(self, files):
        manifest = {
            "common": pins({DRIVER: b"module"}),
            "variants": [pins({PATCH: b"old"}), pins({PATCH: b"new", EXTRA: b"extra"})],
        }

        def unsquashfs(command, **options):
            if "-lln" in command:
                return "".join(f"-rw-r--r-- squashfs-root/{path}\n" for path in files)
            return files[command[-1]]

        with patch("subprocess.check_output", side_effect=unsquashfs):
            return read_stock("p6.sqfs", manifest)

    def test_version_is_independent_of_radio_files(self):
        for variant in [{PATCH: b"old"}, {PATCH: b"new", EXTRA: b"extra"}]:
            radio = {DRIVER: b"module", **variant}
            profile = {"etc/profile": b"export CUBE_VERSION=7.8.9\n"}
            self.assertEqual(self.extract(radio | profile), ("V7.8.9", radio))
            self.assertEqual(self.extract(radio), ("unknown", radio))

    def test_mixed_incomplete_and_changed_files_stop_the_build(self):
        for files in [
            {DRIVER: b"module", PATCH: b"old", EXTRA: b"extra"},
            {DRIVER: b"module", PATCH: b"new"},
            {DRIVER: b"modified", PATCH: b"old"},
            {PATCH: b"old"},
        ]:
            with self.assertRaisesRegex(ValueError, "Unrecognized"):
                self.extract(files)


if __name__ == "__main__":
    unittest.main()
