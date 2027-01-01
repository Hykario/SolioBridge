"""Rehearse the p6 installer offline with synthetic files and simulated I/O."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import DEFAULT, Mock, patch

import _bootstrap  # noqa: F401
import bridge_flash as flash
from test_bridge_clone import P5, P6, superblock, uimage


BUILD = "bridge-mt-0123456789ab"
READY = "BRIDGE_P6_READY"
DONE = "BRIDGE_DISK_VERIFIED"
CUSTOM = superblock(17, 8192) + b"x" * (8192 - 96)
PREVIOUS = superblock(12, 4096) + b"a" * (4096 - 96)
# Keep the actual sector numbers and both p5 CRCs. The short fixture has no
# partition tables. The separate clone tests exercise the full disk layout.
END = P6 + len(CUSTOM)
SIZE = END + 8192


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Fixture(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        first = self.folder / "first.img"
        with first.open("xb") as image:
            image.seek(P5)
            kernel = uimage(b"\xfd7zXZ\0" + bytes(3854750), 22, 0x20200000, 3)
            image.write(uimage(kernel + b"SSTARSBT" + bytes(280), 2, 0, 0))
            image.seek(P6)
            image.write(superblock(6466, 83620390) + b"z" * (len(CUSTOM) - 96))
            image.write(b"unchanged tail")
            image.truncate(SIZE)
        self.old = first.read_bytes()
        (self.folder / "second.img").write_bytes(self.old)
        (self.folder / "SHA256SUMS").write_text(
            "".join(f"{digest(self.old)}  {name}.img\n" for name in ("first", "second"))
        )
        release = self.folder / "release"
        release.mkdir()
        (release / "root.squashfs").write_bytes(CUSTOM)
        (release / "SHA256SUMS").write_text(f"{digest(CUSTOM)}  root.squashfs\n")
        self.new = self.old[:P6] + CUSTOM + self.old[END:]

    def previous_archive(self, payload=PREVIOUS):
        previous = self.folder / "previous"
        release = previous / "release"
        release.mkdir(parents=True)
        for name in ("first.img", "second.img", "SHA256SUMS"):
            shutil.copyfile(self.folder / name, previous / name)
        (release / "root.squashfs").write_bytes(payload)
        (release / "SHA256SUMS").write_text(f"{digest(payload)}  root.squashfs\n")
        return previous

    def plan(self, previous=None):
        with (
            patch.object(flash, "SIZE", SIZE),
            patch.object(flash, "check_layout") as layout,
        ):
            plan = flash.plan(self.folder, previous=previous)
            layout.assert_called_once()
            return plan


class Plan(Fixture):
    def test_incomplete_private_archive_stops_before_flash(self):
        for marker in ("access", "release/PRIVATE"):
            with self.subTest(marker=marker):
                path = self.folder / marker
                path.touch()
                with self.assertRaisesRegex(ValueError, "public transfer"):
                    flash.plan(self.folder)
                path.unlink()

    def test_equal_size_update_keeps_stock_as_the_restore_target(self):
        earlier = CUSTOM[:-1] + b"y"
        previous = self.previous_archive(earlier)
        job = self.plan(previous)
        self.assertEqual(job.custom, CUSTOM)
        self.assertEqual(job.original, self.old[P6:END])
        current = self.old[:P6] + earlier + self.old[END:]
        self.assertIn(f'check {digest(current)} "$disk"'.encode(), job.script)
        self.assertIn(f"expected={digest(self.new)}\n".encode(), job.script)
        self.assertIn(f"expected={digest(self.old)}\n".encode(), job.script)

    def test_zero_padded_build_covers_the_previous_write_and_restores_stock(self):
        previous = self.previous_archive(CUSTOM)
        root = self.folder / "release/root.squashfs"
        manifest = root.with_name("SHA256SUMS")
        padded = PREVIOUS.ljust(len(CUSTOM), b"\0")
        root.write_bytes(padded)
        manifest.write_text(f"{digest(padded)}  root.squashfs\n")
        upgrade = self.plan(previous)
        restored = self.plan()
        self.assertEqual(upgrade.custom, padded)
        self.assertIn(f'check {digest(self.new)} "$disk"'.encode(), upgrade.script)
        after = self.old[:P6] + padded + self.old[END:]
        self.assertIn(f"expected={digest(after)}\n".encode(), upgrade.script)
        self.assertEqual(after[:P6] + restored.original + after[END:], self.old)
        invalid = padded[:-1] + b"!"
        root.write_bytes(invalid)
        manifest.write_text(f"{digest(invalid)}  root.squashfs\n")
        with self.assertRaisesRegex(ValueError, "padding"):
            self.plan(previous)

    def test_reject_shorter_or_repeated_release(self):
        larger = superblock(18, 12288) + b"L" * (12288 - 96)
        with self.assertRaisesRegex(ValueError, "shorter release"):
            self.plan(self.previous_archive(larger))
        with self.assertRaisesRegex(ValueError, "identical"):
            self.plan(self.folder)

    def test_validate_previous_release_and_both_backup_copies(self):
        previous = self.previous_archive()
        with (previous / "release/root.squashfs").open("r+b") as image:
            image.write(b"!")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.plan(previous)
        (previous / "release/root.squashfs").write_bytes(PREVIOUS)
        changed = self.old[:-1] + b"!"
        (previous / "second.img").write_bytes(changed)
        with self.assertRaisesRegex(ValueError, "mismatch"):
            self.plan(previous)
        (previous / "first.img").write_bytes(changed)
        with self.assertRaisesRegex(ValueError, "manifest"):
            self.plan(previous)
        (previous / "SHA256SUMS").write_text(
            "".join(f"{digest(changed)}  {name}.img\n" for name in ("first", "second"))
        )
        with self.assertRaisesRegex(ValueError, "same stock"):
            self.plan(previous)

    def test_hashes_include_every_byte_outside_the_exact_prefix(self):
        plan = self.plan()
        self.assertEqual(plan.original, self.old[P6:END])
        self.assertEqual(plan.custom, CUSTOM)
        self.assertNotIn(b"@", plan.script)
        self.assertIn(b"blocks=2\n", plan.script)
        for data in (
            plan.original,
            CUSTOM,
            self.old,
            self.new,
            self.old[:P6] + self.old[END:],
        ):
            self.assertIn(digest(data).encode(), plan.script)

    def test_bad_release_manifest_or_backup_stops_before_staging(self):
        path = self.folder / "release/SHA256SUMS"
        path.write_text("")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.plan()
        (self.folder / "SHA256SUMS").write_text("")
        with self.assertRaisesRegex(ValueError, "manifest"):
            self.plan()
        with (self.folder / "second.img").open("r+b") as image:
            image.seek(END)
            image.write(b"!")
        with self.assertRaisesRegex(ValueError, "mismatch"):
            self.plan()


@patch("builtins.print")
class Host(unittest.TestCase):
    def test_cli_passes_previous_and_loads_archived_transport_before_staging(
        self, output
    ):
        with (
            TemporaryDirectory() as tmp,
            patch.object(
                sys, "argv", ["test", "--port", "FAKE", tmp, "--previous", "initial"]
            ),
            patch.multiple(
                flash,
                open_port=DEFAULT,
                Console=DEFAULT,
                plan=DEFAULT,
                stage=DEFAULT,
                execute=DEFAULT,
                restart=DEFAULT,
            ) as calls,
        ):
            transport = Path(tmp) / "transport"
            transport.mkdir()
            (transport / "root.squashfs").write_bytes(PREVIOUS)
            sums = transport / "SHA256SUMS"
            sums.write_text("corrupt")
            with self.assertRaisesRegex(ValueError, "checksum"):
                flash.main()
            calls["stage"].assert_not_called()
            calls["execute"].assert_not_called()
            sums.write_text(f"{digest(PREVIOUS)}  root.squashfs\n")
            with self.assertRaisesRegex(ValueError, "reviewed public"):
                flash.main()
            calls["open_port"].assert_not_called()
            with patch("bridge_trial.PUBLIC_SHA256", digest(PREVIOUS)):
                flash.main()
            calls["plan"].assert_called_with(Path(tmp), previous=Path("initial"))
            board = calls["Console"].return_value
            calls["Console"].assert_called_once_with(
                calls["open_port"].return_value.__enter__.return_value, bootstrap=PREVIOUS
            )
            calls["execute"].assert_called_once_with(
                board, calls["plan"].return_value, "check"
            )
            calls["restart"].assert_not_called()

    def test_actions_always_boot_recovery_and_only_reboot_after_success(self, output):
        for mode in ("check", "install", "restore", "check-restore", "failed"):
            flags = (
                []
                if mode == "check"
                else ["--install" if mode == "failed" else "--" + mode]
            )
            with (
                self.subTest(mode=mode),
                patch.object(
                    sys, "argv", ["test", "--port", "FAKE", "fixture", *flags]
                ),
                patch.multiple(
                    flash,
                    open_port=DEFAULT,
                    Console=DEFAULT,
                    plan=DEFAULT,
                    stage=DEFAULT,
                    execute=DEFAULT,
                    restart=DEFAULT,
                ) as calls,
            ):
                board = calls["Console"].return_value
                calls["stage"].return_value = BUILD
                if mode == "failed":
                    calls["execute"].side_effect = TimeoutError("interrupted write")
                    with self.assertRaises(TimeoutError):
                        flash.main()
                else:
                    flash.main()
                    calls["execute"].assert_called_once_with(
                        board, calls["plan"].return_value, mode
                    )
                board.boot.assert_called_once_with(recovery=True)
                if mode in ("install", "restore"):
                    calls["restart"].assert_called_once_with(
                        board, BUILD if mode == "install" else None
                    )
                else:
                    calls["restart"].assert_not_called()

    def test_missing_or_incomplete_readback_is_an_error(self, output):
        board = Mock()
        with patch.object(flash, "stage_file") as stage:
            with self.assertRaisesRegex(ValueError, "Unknown action"):
                flash.execute(board, Mock(), "other")
            stage.assert_not_called()
            for marker in (DONE, READY, READY + "\n" + DONE + "_partial"):
                board.shell.return_value = marker
                with self.assertRaises(ValueError):
                    flash.execute(board, Mock(), "install")
            board.shell.return_value = READY + "\n" + DONE
            flash.execute(board, Mock(live_data=False), "restore")

    def test_normal_boot_requires_authenticated_kernel_and_matching_build(self, output):
        auth = b"[U-Boot] Authenticate pass!\nStarting kernel ...\n"
        state = (
            f"BRIDGE_STOCK_ROOT build={BUILD} kernel=6.1.111-rt42\n"
            "Bridge-MT DHCP eth0 192.168.10.44\n"
        ).encode()
        uart = Mock(in_waiting=256)
        uart.write.side_effect = len
        board = flash.Console(uart)
        with patch.object(flash, "health") as health:
            uart.read.side_effect = [
                b"Starting kernel ...",
                auth,
                state,
                auth,
                auth,
                state,
            ]
            with self.assertRaisesRegex(ValueError, "authentication"):
                flash.restart(board, BUILD)
            with self.assertRaisesRegex(ValueError, "marker"):
                flash.restart(board, "different")
            flash.restart(board)  # Factory root has no custom health service.
            health.assert_not_called()
            flash.restart(board, BUILD)
            health.assert_called_once_with("192.168.10.44", BUILD)

    def test_short_reboot_write_stops_before_reading_uart(self, output):
        uart = Mock()
        uart.write.return_value = 1
        with self.assertRaisesRegex(OSError, "Short UART write"):
            flash.restart(flash.Console(uart), BUILD)
        uart.read.assert_not_called()


# The script under test only sees files under TemporaryDirectory. Rewrite all
# absolute paths and replace device operations with fixture functions. The
# shell never invokes dd, blockdev or sync. Model a two-block write and faults.
SHIMS = r"""
fake_blockdev() {
    case "$1 $2" in
        '--getsize64 ./dev/mmcblk0p6') echo 134316544 ;;
        '--getss ./dev/mmcblk0p6') echo 512 ;;
        '--getro ./dev/mmcblk0p6') echo 0 ;;
        '--flushbufs ./dev/mmcblk0'|'--flushbufs ./dev/mmcblk0p6') : ;;
        *) exit 4 ;;
    esac
}
fake_sync() { :; }
fake_dd() {
    case "$*" in
        'if=./dev/mmcblk0 bs=512 skip=60575')
            tail -c +31014401 ./dev/mmcblk0
            return ;;
        'if=./tmp/bridge.sq of=./dev/mmcblk0p6 bs=4096 count=2 conv=notrunc,fsync')
            source=./tmp/bridge.sq ;;
        'if=./tmp/trial/run/original of=./dev/mmcblk0p6 bs=4096 count=2 conv=notrunc,fsync')
            source=./tmp/trial/run/original ;;
        *) exit 5 ;;
    esac
    echo write >>writes
    if test "$fault" = lost; then return 0; fi
    n=8192
    if test "$fault" = interrupt; then n=4096; fi
    { head -c 31006208 ./dev/mmcblk0
      head -c "$n" "$source"
      tail -c +$((31006209+n)) ./dev/mmcblk0
    } >next
    mv next ./dev/mmcblk0
    test "$fault" != interrupt
}
"""

SHELL = shutil.which("sh")
if not SHELL and os.name == "nt":
    git_sh = Path(os.environ["ProgramFiles"]) / "Git/usr/bin/sh.exe"
    if git_sh.is_file():
        SHELL = str(git_sh)


@unittest.skipUnless(SHELL, "Requires a POSIX shell and GNU coreutils")
class Script(Fixture):
    def use_script(self, plan):
        source = plan.script.decode("ascii")
        source = re.sub(r"/(dev|proc|sys|tmp)/", r"./\1/", source)
        source = re.sub(r"\b(dd|sync|blockdev)\b", r"fake_\1", source)
        source = source.replace("sha256sum -cs -", "sha256sum --status -c -")
        self.assertNotRegex(
            source, r"(?<!\.)/(dev|proc|sys|tmp)/|\b(dd|sync|blockdev)\b"
        )
        self.script = SHIMS + source

    def setUp(self):
        super().setUp()
        plan = self.plan()
        self.use_script(plan)
        self.disk = self.folder / "dev/mmcblk0"
        self.mounts = self.folder / "proc/self/mountinfo"
        self.writes = self.folder / "writes"
        for name, data in {
            "dev/mmcblk0": self.old,
            "tmp/bridge.sq": CUSTOM,
            "tmp/trial/run/original": plan.original,
            "proc/1/comm": b"sh\n",
            "proc/swaps": b"Filename Type Size Used Priority\n",
            "proc/self/mountinfo": b"32 1 179:7 / / ro,relatime - squashfs ./dev/root ro\n",
            "sys/class/block/mmcblk0/size": b"983040",
            "sys/class/block/mmcblk0p6/dev": b"179:6",
            "sys/class/block/mmcblk0p6/start": b"60559",
            "sys/class/block/mmcblk0p6/size": b"262337",
        }.items():
            path = self.folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        (self.folder / "sys/class/block/mmcblk0p6/holders").mkdir()

    def simulate(self, action, success, fault="none"):
        env = dict(
            os.environ,
            fault=fault,
            PATH=str(Path(SHELL).parent) + os.pathsep + os.environ["PATH"],
        )
        result = subprocess.run(
            [SHELL, "-s", "--", action],
            input=self.script,
            cwd=self.folder,
            text=True,
            capture_output=True,
            timeout=30,
            env=env,
        )
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        write = success and action in ("install", "restore")
        self.assertEqual(DONE in result.stdout, write)
        if success:
            self.assertIn(READY, result.stdout)

    def test_dry_runs_and_complete_round_trip(self):
        self.simulate("check", True)
        self.assertFalse(self.writes.exists())
        self.simulate("install", True)
        self.assertEqual(self.disk.read_bytes(), self.new)
        self.simulate("check-restore", True)
        self.assertEqual(self.writes.read_text().splitlines(), ["write"])
        self.simulate("restore", True)
        self.assertEqual(self.disk.read_bytes(), self.old)

    def test_update_requires_exact_previous_disk_and_restores_stock(self):
        previous = self.previous_archive()
        self.use_script(self.plan(previous))
        current = self.old[:P6] + PREVIOUS + self.old[P6 + len(PREVIOUS) :]
        self.simulate("check", False)  # Still on stock.
        for pos in (P6 - 1, P6, P6 + len(PREVIOUS), END):
            with self.subTest(pos=pos):
                self.disk.write_bytes(
                    current[:pos] + bytes([current[pos] ^ 1]) + current[pos + 1 :]
                )
                self.simulate("install", False)
        self.disk.write_bytes(current)
        self.simulate("check", True)
        self.assertFalse(self.writes.exists())
        self.simulate("install", True)
        self.assertEqual(self.disk.read_bytes(), self.new)
        self.simulate("install", False)  # Prevent replay.
        self.simulate("check-restore", True)
        self.simulate("restore", True)
        self.assertEqual(self.disk.read_bytes(), self.old)
        self.assertEqual(self.writes.read_text().splitlines(), ["write", "write"])

    def test_interrupted_update_restores_from_latest_archive_alone(self):
        self.use_script(self.plan(self.previous_archive()))
        self.disk.write_bytes(self.old[:P6] + PREVIOUS + self.old[P6 + len(PREVIOUS) :])
        self.simulate("install", False, "interrupt")
        self.assertEqual(
            self.disk.read_bytes(), self.new[: P6 + 4096] + self.old[P6 + 4096 :]
        )
        self.simulate("install", False)
        self.use_script(self.plan())
        self.simulate("check-restore", True)
        self.simulate("restore", True)
        self.assertEqual(self.disk.read_bytes(), self.old)

    def test_failed_or_partial_write_and_guarded_recovery(self):
        self.simulate("install", False, "lost")
        self.assertEqual(self.disk.read_bytes(), self.old)
        self.simulate("install", False, "interrupt")
        midpoint = P6 + 4096
        partial = self.new[:midpoint] + self.old[midpoint:]
        self.assertEqual(self.disk.read_bytes(), partial)
        self.simulate("install", False)
        self.simulate("check-restore", True)
        self.assertEqual(self.disk.read_bytes(), partial)
        self.simulate("restore", True)
        self.assertEqual(self.disk.read_bytes(), self.old)

    def test_reject_outside_changes_and_unsafe_mounts(self):
        for pos in (P6 - 1, END):
            with self.disk.open("r+b") as disk:
                disk.seek(pos)
                disk.write(bytes([self.old[pos] ^ 1]))
            self.simulate("restore", False)
            self.disk.write_bytes(self.old)
        mounts = self.mounts.read_bytes()
        self.mounts.write_bytes(mounts.replace(b"179:7", b"179:6"))
        self.simulate("install", False)
        self.mounts.write_bytes(mounts + b"33 1 179:6 / /other ro,relatime\n")
        self.simulate("restore", False)
        self.assertFalse(self.writes.exists())


if __name__ == "__main__":
    unittest.main()
