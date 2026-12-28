"""Offline tests of the read-only rehearsal and confirmed SONOFF restore."""

from pathlib import Path
import unittest
from unittest.mock import Mock, call, patch

import _bootstrap  # noqa: F401
import bridge_flash as flash


IP = "192.168.10.20"
ARCHIVE = Path("fake-release")
SAVED = ARCHIVE / "p8-test/data.img"
STOCK = flash.Plan(b"custom", b"original", b"stock disk")
LIVE = flash.Plan(STOCK.custom, STOCK.original, b"live disk", live_data=True)


class Restore(unittest.TestCase):
    def setUp(self):
        self.board = Mock()
        self.args = (self.board, IP, ARCHIVE, STOCK)
        self.events = Mock()

        def fake(module, name, **kwargs):
            method = self.enterContext(patch.object(module, name, **kwargs))
            self.events.attach_mock(method, name)
            return method

        self.persistent = fake(flash.data, "persistent", return_value=True)
        self.snapshot = fake(flash.data, "snapshot", return_value=SAVED)
        self.identity = fake(flash.data, "identity", return_value="same volume")
        self.guard = fake(flash.data, "guard")
        self.recover = fake(flash.data, "recover")
        self.execute = fake(flash, "execute")
        self.plan = fake(
            flash, "plan",
            side_effect=lambda folder, *, current_data=None: LIVE if current_data else STOCK,
        )

    def test_confirmation_splits_dry_run_from_guarded_restore(self):
        saved = flash.rehearse_restore(*self.args)
        self.assertEqual(saved, SAVED)
        checks = [
            call.plan(ARCHIVE, current_data=SAVED),
            call.execute(self.board, LIVE, "check-restore"),
            call.identity(SAVED),
            call.identity(ARCHIVE / "first.img", flash.data.START),
        ]
        self.assertEqual(self.events.mock_calls, [
            call.persistent(ARCHIVE),
            call.snapshot(self.board, IP, ARCHIVE),
            *checks,
            call.recover(self.board, IP, ARCHIVE, SAVED),
        ])
        self.events.reset_mock()
        flash.finish_restore(*self.args, saved)
        self.assertEqual(self.events.mock_calls, [
            call.persistent(ARCHIVE),
            call.plan(ARCHIVE),
            call.guard(self.board),
            *checks,
            call.recover(self.board, IP, ARCHIVE, SAVED, write=True),
            call.execute(self.board, STOCK, "restore"),
        ])

    def test_different_volume_blocks_rehearsal_and_cli_restore(self):
        self.identity.side_effect = ["other", "expected"] * 2
        with self.assertRaisesRegex(ValueError, "volume"):
            flash.rehearse_restore(*self.args)
        with self.assertRaisesRegex(ValueError, "volume"):
            flash.run_staged(self.board, IP, ARCHIVE, None, STOCK, "restore")
        self.recover.assert_not_called()
        self.assertEqual(self.execute.call_args_list, [
            call(self.board, LIVE, "check-restore"),
            call(self.board, LIVE, "check-restore"),
        ])

    def test_extent_rehearsal_failure_blocks_cli_restore(self):
        self.recover.side_effect = ValueError("unverified extent")
        with self.assertRaisesRegex(ValueError, "extent"):
            flash.run_staged(self.board, IP, ARCHIVE, None, STOCK, "restore")
        self.recover.assert_called_once_with(self.board, IP, ARCHIVE, SAVED)
        self.execute.assert_called_once_with(self.board, LIVE, "check-restore")

    def test_missing_snapshot_or_modified_archive_cannot_trigger_writes(self):
        with self.assertRaisesRegex(ValueError, "archive"):
            flash.finish_restore(*self.args, None)
        self.persistent.return_value = False
        with self.assertRaisesRegex(ValueError, "archive"):
            flash.finish_restore(*self.args, SAVED)
        self.persistent.return_value = True
        self.plan.side_effect = [flash.Plan(b"changed", STOCK.original, STOCK.script)]
        with self.assertRaisesRegex(ValueError, "archive"):
            flash.finish_restore(*self.args, SAVED)
        self.execute.assert_not_called()
        self.recover.assert_not_called()

    def test_device_changes_during_confirmation_stop_before_writes(self):
        saved = flash.rehearse_restore(*self.args)
        self.events.reset_mock()
        self.guard.side_effect = ValueError("unsafe mount")
        with self.assertRaisesRegex(ValueError, "unsafe mount"):
            flash.finish_restore(*self.args, saved)
        self.execute.assert_not_called()
        self.guard.side_effect = None
        self.execute.side_effect = ValueError("protected region")
        with self.assertRaisesRegex(ValueError, "protected region"):
            flash.finish_restore(*self.args, saved)
        self.execute.side_effect = None
        self.identity.side_effect = ["other", "expected"]
        with self.assertRaisesRegex(ValueError, "volume"):
            flash.finish_restore(*self.args, saved)
        self.assertEqual(self.execute.call_args_list, [
            call(self.board, LIVE, "check-restore"),
            call(self.board, LIVE, "check-restore"),
        ])
        self.recover.assert_not_called()

    def test_failed_data_write_never_replaces_p6(self):
        saved = flash.rehearse_restore(*self.args)
        self.events.reset_mock()
        self.recover.side_effect = ValueError("p8 readback")
        with self.assertRaisesRegex(ValueError, "p8 readback"):
            flash.finish_restore(*self.args, saved)
        self.recover.assert_called_once_with(self.board, IP, ARCHIVE, saved, write=True)
        self.execute.assert_called_once_with(self.board, LIVE, "check-restore")

    def test_nonpersistent_release_checks_full_outside_and_never_touches_p8(self):
        self.persistent.return_value = False
        saved = flash.rehearse_restore(*self.args)
        self.assertIsNone(saved)
        self.execute.assert_called_once_with(self.board, STOCK, "check-restore")
        flash.finish_restore(*self.args, saved)
        self.assertEqual(self.execute.call_args_list, [
            call(self.board, STOCK, "check-restore"),
            call(self.board, STOCK, "check-restore"),
            call(self.board, STOCK, "restore"),
        ])
        self.snapshot.assert_not_called()
        self.recover.assert_not_called()


if __name__ == "__main__":
    unittest.main()
