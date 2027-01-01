"""Verify RAM staging and TLS cleanup without a serial port or network."""

import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch

import _bootstrap  # noqa: F401
import bridge_transfer as transfer


IP = "192.0.2.10"
REMOVE_KEY = f"rm -f {transfer.RUN}/once"


class Transfer(unittest.TestCase):
    def setUp(self):
        self.board = Mock(spec=transfer.MaintenanceConsole)
        self.board.shell.return_value = "ready"
        self.connect = self.enterContext(patch.object(transfer.socket, "create_connection"))
        context = self.enterContext(patch.object(transfer.ssl, "SSLContext")).return_value
        self.tls = context.wrap_socket.return_value.__enter__.return_value
        self.enterContext(patch.object(transfer.time, "sleep"))

    def test_only_known_ram_scripts_are_staged_and_checked(self):
        for path in ("/dev/mmcblk0", "/tmp/unexpected", "/tmp/p6.sh; echo unexpected"):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "RAM staging"):
                transfer.stage_file(self.board, b"script", path)
        self.board.shell.assert_not_called()
        transfer.stage_file(self.board, b"script", "/tmp/p8.sh")
        self.board.verify_digest.assert_called_once_with("/tmp/p8.sh", hashlib.sha256(b"script").hexdigest())

    def test_mounts_and_helper_precede_private_upload(self):
        transfer.start_staging(self.board, IP, b"payload")
        commands = [args[0] for args, _ in self.board.shell.call_args_list]
        self.assertEqual(commands[:4], [
            "mount -t proc none /tmp/trial/proc",
            "mount -t sysfs none /tmp/trial/sys",
            "mount -t devtmpfs none /tmp/trial/dev",
            "mount -t tmpfs -o size=140m,mode=700 none /tmp/trial/run",
        ])
        self.board.verify_digest.assert_called_once()
        self.assertEqual(commands[-2:], ["wait $exporter", REMOVE_KEY])
        self.tls.sendall.assert_called_once_with(b"payload")
        self.tls.unwrap.return_value.close.assert_called_once()

    def test_failed_launch_still_removes_the_one_time_key(self):
        self.board.shell.side_effect = ["", ValueError("launch failed"), ""]
        with self.assertRaisesRegex(ValueError, "launch failed"):
            transfer.stage_payload(self.board, IP, b"payload")
        self.assertEqual(self.board.shell.call_args, call(REMOVE_KEY))
        self.connect.assert_not_called()

    def test_partial_readiness_message_never_opens_a_socket(self):
        self.board.shell.side_effect = ["", "", "not ready", "stopped", "", ""]
        with self.assertRaisesRegex(RuntimeError, "exited before listening"):
            transfer.stage_payload(self.board, IP, b"payload")
        self.connect.assert_not_called()
        self.assertIn('kill "$exporter"', self.board.shell.call_args_list[-2].args[0])
        self.assertEqual(self.board.shell.call_args, call(REMOVE_KEY))

    def test_capture_requires_exact_length_and_never_replaces_files(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        path = root / "data.img"
        self.tls.recv.side_effect = [b"abc", b"d", b""]
        progress = Mock()
        transfer.receive(self.board, IP, path, mode="data", size=4, progress=progress)
        self.assertEqual(progress.call_args_list, [call(3, 4), call(4, 4)])
        with self.assertRaises(FileExistsError):
            transfer.receive(self.board, IP, path, mode="data", size=4)
        self.assertEqual(path.read_bytes(), b"abcd")
        for size, message in [(3, "Excess bytes"), (5, "Short disk read")]:
            self.tls.recv.side_effect = [b"abcd", b""]
            with self.subTest(size=size), self.assertRaisesRegex(ValueError, message):
                transfer.receive(self.board, IP, root / f"{size}.img", size=size)
            self.assertEqual(self.board.shell.call_args, call(REMOVE_KEY))


if __name__ == "__main__":
    unittest.main()
