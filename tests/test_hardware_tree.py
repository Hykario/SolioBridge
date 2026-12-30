"""Exercise the V1.1 hardware checks without a private image or device tree."""

import runpy
import shutil
import struct
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from _bootstrap import LINUX
from check_ram_tree import check_board_io, check_optee


TREE = """/dts-v1/;
/ {
    soc {
        gic@16000000 { phandle = <3>; };
    };
    firmware {
        optee {
            compatible = "linaro,optee-tz";
            method = "smc";
            interrupt-parent = <3>;
            interrupts = <0 31 1>;
        };
    };
};
"""


class LoadWindow(unittest.TestCase):
    def test_bounds(self):
        check = runpy.run_path(str(LINUX / "dlc173-check.py"))["check_load_window"]
        limit = 10 * 1024**2 - 64 - 288
        image = bytearray(64)
        struct.pack_into("<QQ", image, 8, 0, 0xe00000)
        check(image, limit)
        for offset, extent, size in (
            (0, 0xe00000, limit + 1), (0, 0xe00001, limit), (0, 0x4330000, limit),
            (0, 63, limit), (0x80000, 0x100000, limit), (0, 0xe00000, 0),
        ):
            struct.pack_into("<QQ", image, 8, offset, extent)
            with self.subTest(offset=offset, extent=extent, size=size), self.assertRaises(ValueError):
                check(image, size)


@unittest.skipUnless(shutil.which("dtc") and shutil.which("fdtget"), "needs device-tree-compiler")
class HardwareTree(unittest.TestCase):
    def compile_tree(self, source):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        tree = Path(folder.name) / "test.dtb"
        subprocess.run(["dtc", "-q", "-I", "dts", "-O", "dtb", "-o", tree],
                       input=source, text=True, check=True)
        return tree

    def test_optee(self):
        check_optee(self.compile_tree(TREE))
        for original, wrong in (
            ("firmware {", "other {"),
            ("optee {", 'optee { status = "disabled";'),
            ("linaro,optee-tz", "other,tee"),
            ('"smc"', '"hvc"'),
            ("interrupt-parent = <3>", "interrupt-parent = <4>"),
            ("0 31 1", "0 30 1"),
        ):
            with self.subTest(original=original), self.assertRaises(ValueError):
                check_optee(self.compile_tree(TREE.replace(original, wrong)))

    def test_ram_pads_and_pwm_numbering(self):
        channels = "".join(f'pwm@{i} {{ status = "okay"; channel = <{i}>; }};' for i in range(9))
        source = """/dts-v1/;
        / { soc {
            pad_init { status = "okay"; schematic = <23 1 0 3 3>; };
            padmux { status = "okay"; schematic = <17 0 65540>; };
            riu-timeout { status = "okay"; };
        """ + channels + "}; };"
        pins = "".join(f"{n} 1 2 " for n in (9, 10, 11, 12, 13, 14, 16, 15))
        ref = self.compile_tree(source.replace("<17 ", "<" + pins + "17 "))
        check_board_io(ref, ref, diskless=False)
        check_board_io(self.compile_tree(source), ref, diskless=True)
        for old, new in (
            ("<17 ", "<9 "), ("<23 ", "<16 "), ("<17 ", "<18 "), ("<23 ", "<24 "),
            ("65540>", "65540 5>"), ("channel = <6>", "channel = <0>"),
            ('pwm@0 { status = "okay"', 'pwm@0 { status = "disabled"'),
            ('riu-timeout { status = "okay"', 'riu-timeout { status = "disabled"'),
        ):
            with self.subTest(old=old, new=new), self.assertRaises(ValueError):
                check_board_io(self.compile_tree(source.replace(old, new)), ref, diskless=True)


if __name__ == "__main__":
    unittest.main()
