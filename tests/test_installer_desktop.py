"""Exercise the desktop restore gate without a serial port or a real archive."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import _bootstrap  # noqa: F401
import installer as app


class DesktopRestore(unittest.TestCase):
    def setUp(self):
        def fake(module, name, **options):
            return self.enterContext(patch.object(module, name, **options))

        self.folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.snapshot = self.folder / "p8-test/data.img"
        self.order = []
        self.job = app.Restore("TEST", self.folder, self.progress)
        self.decision = "confirm"
        fake(app, "check_transport")
        fake(app, "recovery_archive", return_value=(self.folder, b"public", "job"))
        fake(app.trial, "open_port")
        self.board = fake(app.trial, "Console").return_value
        self.board.prepare.return_value = "192.168.10.44"
        self.board.shell.return_value = "same  -"
        fake(app.data, "identity", return_value="same")
        self.stage = fake(app.flash, "stage")
        self.rehearse = fake(app.flash, "rehearse_restore", return_value=self.snapshot)
        self.write = fake(app.flash, "finish_restore")
        self.restart = fake(app.flash, "restart")
        fake(app.build, "builder_options", side_effect=AssertionError("WSL accessed"))
        fake(app.build, "prepare", side_effect=AssertionError("unexpected rebuild"))

    def progress(self, stage):
        self.order.append(stage.step)
        if stage.step == 5:
            self.assertTrue(stage.action)
            self.rehearse.assert_called_once()
            self.write.assert_not_called()
            self.assertEqual(self.job.snapshot, self.snapshot)
            if self.decision == "confirm":
                self.assertTrue(self.job.confirm())
            elif self.decision == "cancel":
                self.assertTrue(self.job.cancel())
                self.assertFalse(self.job.confirm())
        if stage.step >= 6:
            self.assertFalse(self.job.cancel())

    def test_explicit_approval_required_then_verified_restart(self):
        self.assertFalse(self.job.confirm())
        result = self.job.run()
        self.assertEqual(result.snapshot, self.snapshot)
        self.assertEqual(self.order, list(range(8)))
        self.board.boot.assert_called_once_with(recovery=True, waiting=self.job.checkpoint)
        self.write.assert_called_once_with(
            self.board, "192.168.10.44", self.folder, "job", self.snapshot
        )
        self.restart.assert_called_once_with(self.board)
        self.assertTrue(self.job.verified)

    def test_cancel_after_rehearsal_never_writes_or_reboots(self):
        self.decision = "cancel"
        with self.assertRaises(app.Cancelled):
            self.job.run()
        self.write.assert_not_called()
        self.restart.assert_not_called()

    def test_timeout_never_writes(self):
        self.decision = "timeout"
        with (
            patch.object(app.time, "monotonic", side_effect=[0, 601]),
            self.assertRaises(app.Cancelled),
        ):
            self.job.run()
        self.write.assert_not_called()
        self.restart.assert_not_called()

    def test_wrong_device_stops_before_transfer(self):
        self.board.shell.return_value = "different  -"
        with self.assertRaisesRegex(ValueError, "different data volume"):
            self.job.run()
        self.stage.assert_not_called()
        self.rehearse.assert_not_called()
        self.write.assert_not_called()

    def test_missing_snapshot_blocks_confirmation(self):
        self.rehearse.return_value = None
        with self.assertRaises(app.Stop):
            self.job.run()
        self.assertFalse(self.job.confirm())
        self.write.assert_not_called()

    def test_uncertain_write_never_reboots(self):
        self.write.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            self.job.run()
        self.assertTrue(self.job.locked)
        self.assertFalse(self.job.verified)
        self.restart.assert_not_called()


class Archive(unittest.TestCase):
    def test_run_or_private_release_only(self):
        run = Path(self.enterContext(TemporaryDirectory())).resolve()
        release = run / "release"
        (release / "release").mkdir(parents=True)
        (release / "first.img").touch()
        with self.assertRaises(app.Stop):
            app.recovery_archive(run)
        (release / "release/PRIVATE").touch()
        with (
            patch.object(app.data, "persistent", return_value=True),
            patch.object(app.flash, "plan", return_value="job"),
            patch.object(app.trial, "load_public", return_value=b"pinned"),
            patch.object(app.shutil, "disk_usage") as space,
        ):
            space.return_value.free = app.data.LENGTH
            with self.assertRaisesRegex(app.Stop, "362 MiB"):
                app.recovery_archive(run)
            space.return_value.free += 64 * 1024**2
            for selection in (run, release):
                self.assertEqual(app.recovery_archive(selection), (release, b"pinned", "job"))


class Screens(unittest.TestCase):
    def test_restore_button_only_appears_after_rehearsal(self):
        try:
            import tkinter as tk
            import installer_ui as ui
        except ImportError:
            self.skipTest("Tk is not installed")
        try:
            window = tk.Tk()
        except tk.TclError:
            self.skipTest("No desktop display")
        self.addCleanup(window.destroy)
        window.withdraw()
        view = ui.App(window, scan=False)
        view.detected(["ONE", "TWO"], ["Linux"])
        view.ready.set(True)
        self.assertFalse(view.enable())
        view.port.set("ONE")
        self.assertTrue(view.enable())
        view.restoring = True
        view.setup(scan=False)
        view.detected(["ONE"], [])
        self.assertFalse(view.enable())
        view.archive = Path("test-archive")
        self.assertTrue(view.enable())
        with patch.object(ui.threading.Thread, "start"):
            view.start()
        self.assertIsInstance(view.job, app.Restore)
        self.assertFalse(view.approve.winfo_manager())
        view.job.step = 5
        view.job.snapshot = view.archive / "p8-test/data.img"
        view.update(app.Progress(5, "Confirm", "Erase data"))
        self.assertEqual(view.approve.winfo_manager(), "pack")
        view.confirm()
        self.assertTrue(view.job.approved.is_set())
        self.assertFalse(view.approve.winfo_manager())
        view.job.lock_for_write()
        view.close()
        self.assertTrue(window.winfo_exists())
        self.assertEqual(str(view.cancel["state"]), "disabled")
        view.finish(app.Restored(view.job.snapshot))
        self.assertIsNone(view.job)


if __name__ == "__main__":
    unittest.main()
