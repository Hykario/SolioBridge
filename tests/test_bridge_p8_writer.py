"""Exercise the p8 recovery writer with synthetic extents and no device I/O."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest

from _bootstrap import LINUX


SHELL = shutil.which("sh")
if not SHELL and os.name == "nt":
    git_sh = Path(os.environ["ProgramFiles"]) / "Git/usr/bin/sh.exe"
    if git_sh.is_file():
        SHELL = str(git_sh)

READY = "BRIDGE_P8_READY"
CHECKED = "BRIDGE_P8_CHECKED"
VERIFIED = "BRIDGE_P8_VERIFIED"
MOUNTS = "proc/self/mountinfo"
SYS = "sys/class/block/mmcblk0"
ROOT = "32 1 179:7 / / ro,relatime - squashfs ./dev/root ro\n"

# Model just the extent selected by the test. Refuse any other offset, length,
# block size, device, flush target, or invocation of the simulated utilities.
SHIMS = r"""
fake_stat() {
    case "$*" in
        '-c %t:%T ./dev/mmcblk0p8')
            if test "$fault" = wrong_node; then echo b3:6; else echo 103:0; fi ;;
        '-c %s '*) stat "$@" ;;
        *) exit 3 ;;
    esac
}
fake_blockdev() {
    case "$1 $2" in
        '--getsize64 ./dev/mmcblk0p8') echo 311948288 ;;
        '--getss ./dev/mmcblk0p8') echo 512 ;;
        '--getro ./dev/mmcblk0p8')
            if test "$fault" = locked; then echo 1; else echo 0; fi ;;
        '--flushbufs ./dev/mmcblk0p8'|'--flushbufs ./dev/mmcblk0')
            echo "flush $2" >>events
            test "$fault" != flush ;;
        *) exit 4 ;;
    esac
}
fake_sync() { echo sync >>events; }
fake_dd() {
    case "$*" in
        "if=./dev/mmcblk0p8 bs=512 skip=$offset count=$sectors")
            echo read >>events
            if test "$fault" = short; then
                head -c 512 ./dev/mmcblk0p8
                return
            fi
            cat ./dev/mmcblk0p8
            if test "$fault" = remount; then
                echo '33 1 259:0 / /data rw,relatime - ext4 data rw' >>proc/self/mountinfo
            fi
            test "$fault" != read_error ;;
        "if=./tmp/trial/run/original of=./dev/mmcblk0p8 bs=512 seek=$offset count=$sectors conv=notrunc,fsync")
            echo write >>events
            case "$fault" in
                lost) return 0 ;;
                interrupt)
                    { head -c 512 ./tmp/trial/run/original
                      tail -c +513 ./dev/mmcblk0p8
                    } >partial
                    mv partial ./dev/mmcblk0p8
                    return 1 ;;
            esac
            cp ./tmp/trial/run/original ./dev/mmcblk0p8 ;;
        *) exit 5 ;;
    esac
}
"""


def digest(data):
    return hashlib.sha256(data).hexdigest()


@unittest.skipUnless(SHELL, "Requires a POSIX shell and coreutils")
class Writer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = (LINUX / "p8-write.sh").read_text(encoding="ascii")
        source = re.sub(r"/(dev|proc|sys|tmp)(?=/|\s)", r"./\1", source)
        source = re.sub(r"\b(dd|sync|blockdev|stat)\b", r"fake_\1", source)
        source = source.replace('test -b "$target"', 'test -f "$target"')
        if re.search(r"(?<![\w.])/(dev|proc|sys|tmp)\b|\b(dd|sync|blockdev|stat)\b", source):
            raise AssertionError("Unsafe fixture path or utility")
        cls.script = SHIMS + source

    def setUp(self):
        work = LINUX.parent / "dev/work/linux"
        tmp = TemporaryDirectory(dir=work if work.is_dir() else None)
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        for name, value in {
            "proc/1/comm": "sh",
            MOUNTS: ROOT,
            "proc/mounts": "tmpfs ./tmp tmpfs rw,relatime 0 0\n",
            "proc/swaps": "Filename Type Size Used Priority\n",
            SYS + "/dev": "179:0",
            SYS + "/size": "983040",
            SYS + "p6/dev": "179:6",
            SYS + "p6/start": "60559",
            SYS + "p6/size": "262337",
            SYS + "p8/dev": "259:0",
            SYS + "p8/start": "372884",
            SYS + "p8/size": "609274",
        }.items():
            path = self.folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(value.encode())
        for part in (6, 8):
            (self.folder / f"{SYS}p{part}/holders").mkdir()
        self.target = self.folder / "dev/mmcblk0p8"
        self.target.parent.mkdir()
        self.target.touch()
        self.input = self.folder / "tmp/trial/run/original"
        self.input.parent.mkdir(parents=True)
        self.log = self.folder / "events"
        self.offset = self.sectors = 0

    def extent(self, index):
        self.offset = index * 32768
        self.sectors = 19450 if index == 18 else 32768
        self.old = b"L" * (self.sectors * 512)
        self.new = b"S" * (self.sectors * 512)
        self.target.write_bytes(self.old)
        self.input.write_bytes(self.new)
        return str(index), digest(self.old), digest(self.new)

    def simulate(self, *args, marker=None, fault="none"):
        self.log.unlink(missing_ok=True)
        env = dict(
            os.environ,
            PATH=str(Path(SHELL).parent) + os.pathsep + os.environ["PATH"],
            TMPDIR=str(self.folder),
            offset=str(self.offset),
            sectors=str(self.sectors),
            fault=fault,
        )
        result = subprocess.run(
            [SHELL, "-s", "--", *args],
            input=self.script,
            cwd=self.folder,
            text=True,
            capture_output=True,
            timeout=30,
            env=env,
        )
        self.assertEqual(result.returncode == 0, marker is not None, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [marker] if marker else [])
        self.assertEqual(list((self.folder / "tmp").glob("p8-*")), [])
        return self.log.read_text().splitlines() if self.log.exists() else []

    def test_guard_does_not_need_a_staged_file(self):
        self.assertEqual(self.simulate("guard", marker=READY), [])
        self.assertEqual(self.simulate("guard", "extra"), [])
        for fault in ("wrong_node", "locked"):
            self.assertEqual(self.simulate("guard", fault=fault), [])

    def test_guard_rejects_unsafe_storage_or_boot(self):
        for name, value in [
            ("proc/1/comm", "init"),
            (MOUNTS, ROOT.replace("ro,", "rw,")),
            (MOUNTS, ROOT.replace("179:7", "179:6")),
            (MOUNTS, ROOT + "33 1 179:6 / /other ro,relatime\n"),
            (MOUNTS, ROOT + "33 1 259:0 / /data rw,relatime\n"),
            ("proc/swaps", "header\nactive swap\n"),
            (SYS + "/size", "983041"),
            (SYS + "p6/start", "60560"),
            (SYS + "p8/dev", "179:6"),
            (SYS + "p8/start", "372885"),
            (SYS + "p8/size", "609258"),
        ]:
            with self.subTest(name=name, value=value):
                path = self.folder / name
                original = path.read_bytes()
                path.write_bytes(value.encode())
                self.assertEqual(self.simulate("guard"), [])
                path.write_bytes(original)
        for part in (6, 8):
            holder = self.folder / f"{SYS}p{part}/holders/dm-0"
            holder.touch()
            self.assertEqual(self.simulate("guard"), [])
            holder.unlink()

    def test_rejects_malformed_requests_before_io(self):
        h = "a" * 64
        for args in [
            (),
            ("install", "0", h, h),
            ("check", "1", h),
            ("restore", "1", h, h, "extra"),
            ("restore", "1", h[:-1], h),
            ("restore", "1", h, h[:-1] + "z"),
            *(("restore", n, h, h) for n in ("-1", "08", "19", "0+1", "100")),
        ]:
            with self.subTest(args=args):
                self.assertEqual(self.simulate(*args), [])

    def test_dry_run_and_exact_restore_including_short_final_extent(self):
        for index in (0, 17, 18):
            with self.subTest(index=index):
                args = self.extent(index)
                self.assertEqual(self.simulate("check", *args, marker=CHECKED), ["read"])
                self.assertEqual(self.target.read_bytes(), self.old)
                self.assertEqual(
                    self.simulate("restore", *args, marker=VERIFIED),
                    ["read", "write", "sync", "flush ./dev/mmcblk0p8", "flush ./dev/mmcblk0", "read"],
                )
                self.assertEqual(self.target.read_bytes(), self.new)
                self.assertEqual(self.simulate("restore", *args), ["read"])

    def test_wrong_input_live_hash_or_read_error_refuses_write(self):
        index, old, new = self.extent(18)
        self.assertEqual(self.simulate("check", index, old, old), [])
        self.assertEqual(self.simulate("restore", index, new, new), ["read"])
        for fault in ("read_error", "remount"):
            self.assertEqual(self.simulate("restore", index, old, new, fault=fault), ["read"])
            (self.folder / MOUNTS).write_bytes(ROOT.encode())
        short = digest(self.old[:512])
        self.assertEqual(self.simulate("restore", index, short, new, fault="short"), ["read"])
        self.input.write_bytes(self.new[:-512])
        self.assertEqual(self.simulate("restore", index, old, digest(self.new[:-512])), [])
        self.assertEqual(self.target.read_bytes(), self.old)

    def test_failed_flush_lost_write_and_partial_retry(self):
        index, old, new = self.extent(18)
        self.assertIn("write", self.simulate("restore", index, old, new, fault="flush"))
        self.target.write_bytes(self.old)
        self.assertIn("write", self.simulate("restore", index, old, new, fault="lost"))
        self.assertEqual(self.target.read_bytes(), self.old)
        self.assertEqual(
            self.simulate("restore", index, old, new, fault="interrupt"), ["read", "write"]
        )
        partial = self.new[:512] + self.old[512:]
        self.assertEqual(self.target.read_bytes(), partial)
        self.assertEqual(self.simulate("restore", index, old, new), ["read"])
        self.simulate("restore", index, digest(partial), new, marker=VERIFIED)
        self.assertEqual(self.target.read_bytes(), self.new)


if __name__ == "__main__":
    unittest.main()
