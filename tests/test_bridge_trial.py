"""Offline RAM trial tests. No serial device, network or firmware is required."""

import hashlib
import json
from pathlib import Path
import shlex
import shutil
import socket
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import _bootstrap  # noqa: F401
import bridge_trial as trial


IP = "192.168.10.44"
BUILD = "bridge-mt-0123456789ab"
READY = dict(
    system="Bridge-MT custom Linux",
    build=BUILD,
    interface="eth0",
    address=IP,
    gateway="Setup ready",
    broker="Online",
)


class UART:
    """Split the simulated boot, terminal echoes and prompts across reads."""

    def __init__(self):
        self.pending = b""
        self.sent = []
        self.args = trial.BOOTARGS
        self.cmd = trial.BOOTCMD
        self.version = b"U-Boot 2021.10 (Sep 23 2026 - 03:13:58 +0000), Build: jenkins-Bridge-MT-SDK-197"
        self.auth = "[U-Boot] Authenticate pass!"
        self.root = 6
        self.change = False
        self.status = 0

    def reset_input_buffer(self):
        self.pending = self.version + b"\r\nIn:    serial"

    @property
    def in_waiting(self):
        return min(19, len(self.pending))

    def read(self, n):
        if not self.pending:
            raise AssertionError("Unexpected extra read")
        data, self.pending = self.pending[:n], self.pending[n:]
        return data

    def write(self, data):
        self.sent.append(data)
        if data == b" ":
            self.pending = b"\r\nHit any key to stop autoboot:  0\r\nSigmaStar # "
        elif data == b"printenv bootargs bootcmd\r":
            self.pending = (
                data
                + f"\nbootargs={self.args}\r\nbootcmd={self.cmd}\r\nSigmaStar # ".encode()
            )
        elif data.startswith(b"setenv bootargs "):
            self.args = data.decode().strip().split(" ", 2)[2]
            if self.change:
                self.cmd += " changed"
            self.pending = data + b"\nSigmaStar # "
        elif data == b"run bootcmd\r":
            self.pending = (
                f"{self.auth}\r\nStarting kernel ...\r\nKernel command line: {self.args}\r\n"
                f"VFS: Mounted root (squashfs filesystem) readonly on device 179:{self.root}.\r\n"
                "devtmpfs: mounted\r\nRun /bin/sh as init process\r\n/ # "
            ).encode()
        else:
            echo = b"\r\n".join(data[i : i + 77] for i in range(0, len(data), 77))
            self.pending = (
                echo
                + f"\nBMTBEGIN\r\nresult\r\n\r\nBMTEND={self.status}\r\n/ # ".encode()
            )
        return len(data)


class Boot(unittest.TestCase):
    @unittest.skipUnless(shutil.which("sh"), "Requires a POSIX shell")
    def test_installer_password_only_in_fresh_ram_chroot(self):
        # Exercise the provisioning block with simulated mounts and no privileges.
        init = (_bootstrap.LINUX / "board-init").read_text()
        start = init.index('if [ "${1:-}" = installer-trial ]')
        block = init[start:init.index("cd /opt", start)]
        block = block.replace("/data/app/", "./").replace("/run/", "./")
        block = block.replace("/proc/mounts", "mounts").replace("$$", "$pid")
        record = '{"version":1,"salt":"test","hash":"test"}'
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            admin = root / "admin.json"

            def boot(*args, pid=42, volume="", fs="tmpfs"):
                (root / "mounts").write_text(f"{fs} /data {fs} rw,relatime 0 0\n")
                script = (
                    f"set -eu\npid={pid}\nvolume={volume}\n"
                    'chown() { test "$1" = nobody; }\n'
                    f"set -- {shlex.join(args)}\n" + block
                )
                return subprocess.run(["sh"], input=script.encode(), cwd=root).returncode

            self.assertEqual(boot(), 0)
            self.assertNotEqual(boot("installer-trial"), 0)
            for options in ({"pid": 1}, {"volume": "bridge-p8"}, {"fs": "ext4"}):
                self.assertNotEqual(boot("installer-trial", record, **options), 0)
            marker = root / "bridge-persistent"
            marker.touch()
            self.assertNotEqual(boot("installer-trial", record), 0)
            marker.unlink()
            self.assertFalse(admin.exists())
            self.assertEqual(boot("installer-trial", record), 0)
            self.assertNotEqual(boot("installer-trial", "replacement"), 0)
            self.assertEqual(admin.read_text(), record + "\n")

    def test_interrupted_initial_frame_requires_fresh_read_only_proof(self):
        board = trial.Console(None)
        with patch.object(board, "shell", side_effect=[TimeoutError(), "CHECKED"]) as run:
            board.quiet_console()
            self.assertEqual(run.call_count, 2)
            self.assertNotIn("mount -t", run.call_args.args[0])
            self.assertIn("259:0", run.call_args.args[0])
        with patch.object(board, "shell", side_effect=[ValueError(), ""]):
            with self.assertRaisesRegex(ValueError, "Unconfirmed"):
                board.quiet_console()

    def test_normal_and_recovery(self):
        for root in (6, 7):
            uart = UART()
            uart.root = root
            trial.Console(uart).boot(recovery=root == 7)
            self.assertEqual(uart.sent.count(b" "), 1)
            self.assertEqual(uart.sent[-1], b"run bootcmd\r")
            self.assertEqual(uart.sent.count(b"printenv bootargs bootcmd\r"), 2)
            self.assertEqual(uart.cmd, trial.BOOTCMD)
            self.assertIn(
                f"root=/dev/mmcblk0p{root} rootwait rootfstype=squashfs ro", uart.args
            )
            self.assertIn("init=/bin/sh", uart.args)
            self.assertNotIn(b"saveenv", b"".join(uart.sent))

    def test_later_bridge_sdk_uses_the_same_checks(self):
        uart = UART()
        uart.version = uart.version.replace(b"Sep 23", b"Dec  2").replace(b"197", b"209")
        trial.Console(uart).boot()
        self.assertIn(b"run bootcmd\r", uart.sent)
        for bad in (uart.version + b"-other", uart.version.replace(b"Bridge-MT", b"Other")):
            wrong = UART()
            wrong.version = bad
            with self.assertRaises(ValueError):
                trial.Console(wrong).boot()
            self.assertEqual(wrong.sent, [])

    def test_unexpected_identity_or_environment_stops_before_boot(self):
        for name, value in (
            ("version", b"other"),
            ("args", "changed"),
            ("cmd", "changed"),
            ("change", True),
        ):
            with self.subTest(name=name):
                uart = UART()
                setattr(uart, name, value)
                with self.assertRaises(ValueError):
                    trial.Console(uart).boot()
                self.assertNotIn(b"run bootcmd\r", uart.sent)

    def test_missing_authentication_or_wrong_partition(self):
        for name, value in (("auth", "failed"), ("root", 7)):
            uart = UART()
            setattr(uart, name, value)
            with self.assertRaisesRegex(ValueError, "authentication"):
                trial.Console(uart).boot()
            self.assertEqual(uart.sent[-1], b"run bootcmd\r")

    def test_existing_prompt_and_wrapped_echo(self):
        uart = UART()
        board = trial.Console(uart)
        self.assertEqual(board.shell("echo " + "x" * 155), "result")
        uart.status = 1
        with self.assertRaisesRegex(ValueError, "Maintenance"):
            board.shell("false")
        with self.assertRaisesRegex(ValueError, "ASCII"):
            board.shell("echo one\recho two")
        self.assertEqual(len(uart.sent), 2)


class Trial(unittest.TestCase):
    def setUp(self):
        self.board = trial.Console(None)
        self.data = bytes(4096)
        self.digest = hashlib.sha256(self.data).hexdigest()
        public = patch.object(trial, "PUBLIC_SHA256", self.digest)
        public.start()
        self.addCleanup(public.stop)

    def test_manifest_header_and_page_alignment(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "root.squashfs"
            for size, codec, error in (
                (4096, 4, ""),
                (512, 4, "aligned"),
                (4096, 1, "XZ"),
            ):
                image = bytearray(size)
                struct.pack_into(
                    "<4sI4xI4xHH4xHH8xQ",
                    image,
                    0,
                    b"hsqs",
                    1,
                    131072,
                    codec,
                    17,
                    4,
                    0,
                    100,
                )
                path.write_bytes(image)
                path.with_name("SHA256SUMS").write_text(
                    f"{hashlib.sha256(image).hexdigest()}  root.squashfs\n"
                )
                if error:
                    with self.assertRaisesRegex(ValueError, error):
                        trial.load_image(path)
                else:
                    self.assertEqual(trial.load_image(path), image)
            path.write_bytes(self.data)
            with self.assertRaisesRegex(ValueError, "checksum"):
                trial.load_image(path)

    def test_geometry_and_zram_before_network(self):
        for offset in range(6):
            values = ["6.1.111-rt42", "983040", "60559", "262337", "0"]
            if offset < 5:
                values[offset] = "unexpected"
            with patch.object(
                self.board, "shell", side_effect=["", "CHECKED", "", ""] + values + [""] * 5 + [IP]
            ) as run:
                if offset < 5:
                    with self.assertRaises(ValueError):
                        self.board.prepare()
                    self.assertNotIn("udhcpc", str(run.call_args_list))
                else:
                    self.assertEqual(self.board.prepare(), IP)
                    self.assertIn("udhcpc -i eth0", str(run.call_args_list))

    @patch("bridge_trial.socket.create_connection")
    def test_unknown_image_never_opens_plain_connection(self, connect):
        private = b"private" + self.data
        with self.assertRaisesRegex(ValueError, "plain TCP"):
            trial.send_image(IP, 54321, private)
        connect.assert_not_called()
        with (
            patch.object(trial, "load_public", return_value=self.data),
            patch.object(self.board, "_private_upload", return_value="digest") as upload,
            patch.object(self.board, "_mount_received", return_value=BUILD),
        ):
            self.assertEqual(self.board.mount_image(IP, private), BUILD)
            self.assertEqual(self.board.bootstrap, self.data)
            upload.assert_called_once_with(IP, private)

    @patch("bridge_trial.socket.create_connection")
    def test_archived_transport_is_allowed_only_as_a_reviewed_helper(self, connect):
        archived = b"archived helper"
        with (
            patch.object(trial, "load_image", return_value=archived),
            patch.object(trial, "ARCHIVED_SHA256", hashlib.sha256(archived).hexdigest()),
        ):
            with self.assertRaisesRegex(ValueError, "reviewed public"):
                trial.load_public()
            data = trial.load_transport(Path("transport/root.squashfs"))
            self.assertEqual(data, archived)
            trial.send_image(IP, 54321, data)
            connect.return_value.sendall.assert_called_once_with(archived)

    @patch("bridge_trial.socket.create_connection")
    def test_send_all_then_half_close(self, connect):
        trial.send_image(IP, 54321, self.data)
        sock = connect.return_value
        sock.sendall.assert_called_once_with(self.data)
        sock.shutdown.assert_called_once_with(socket.SHUT_WR)

    @patch("bridge_trial.time.sleep")
    @patch("bridge_trial.send_image")
    @patch("bridge_trial.get")
    def test_transfer_waits_for_complete_file_and_listener_exit(self, get, send, sleep):
        results = [
            "",
            "",
            "512",
            "yes",
            "4096",
            "yes",
            "4096",
            "no",
            self.digest + "  /tmp/bridge.sq",
            "",
            "",
            self.digest + "  /dev/zram0",
            "",
            "",
            BUILD,
            "",
        ]
        get.side_effect = [
            json.dumps(dict(READY, broker="Starting")),
            json.dumps(READY),
        ]
        with patch.object(self.board, "shell", side_effect=results) as run:
            self.assertEqual(self.board.start_trial(IP, self.data), READY)
        self.assertEqual(send.call_args.args[2], self.data)
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual(commands.count("wc -c </tmp/bridge.sq"), 3)
        self.assertIn("of=/dev/zram0", commands[10])
        self.assertIn("chroot /tmp/trial", commands[-1])
        self.assertFalse(any("mmcblk" in c for c in commands))
        self.assertEqual(get.call_count, 2)

    @patch("bridge_trial.send_image")
    def test_bad_checksum_never_mounts(self, send):
        for disk in (False, True):
            replies = ["", "", "4096", "no"]
            if disk:
                replies += [self.digest + "  /tmp/bridge.sq", "", ""]
            with patch.object(
                self.board, "shell", side_effect=replies + ["wrong"]
            ) as run:
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    self.board.start_trial(IP, self.data)
                self.assertNotIn("mount -t", str(run.call_args_list))

    @patch("bridge_trial.get", return_value=json.dumps(READY))
    def test_stale_health(self, get):
        with self.assertRaisesRegex(ValueError, "Health"):
            trial.health(IP, "bridge-mt-different")

    @patch("bridge_trial.time.sleep")
    @patch("bridge_trial.get")
    def test_installed_health_waits_for_running_gateway(self, get, sleep):
        for broker in ("Online", "External"):
            with self.subTest(broker=broker):
                setup = dict(READY, storage="p8", broker=broker)
                running = dict(setup, gateway="Running")
                get.side_effect = [json.dumps(setup), json.dumps(running)]
                self.assertEqual(trial.health(IP, BUILD), running)

    def test_trial_follows_new_ethernet_lease(self):
        self.board.bootstrap = b"public"
        with (
            patch.object(self.board, "mount_image", return_value=BUILD),
            patch.object(self.board, "shell", side_effect=["", IP]),
            patch.object(trial, "health", return_value=READY) as check,
        ):
            self.board.start_trial("192.168.10.8", b"private")
            check.assert_called_once_with(IP, BUILD)

    def test_trial_shares_console_with_board_init(self):
        self.board.bootstrap = b"public"
        notice = f"BRIDGE_STOCK_ROOT build={BUILD} kernel=6.1.111-rt42\n"
        with (
            patch.object(self.board, "mount_image", return_value=BUILD),
            patch.object(self.board, "shell", side_effect=[
                "", notice + IP + f"\nBridge-MT DHCP eth0 {IP}", "", IP + "\n192.168.10.42"
            ]),
            patch.object(trial, "health", return_value=READY) as check,
        ):
            self.board.start_trial("192.168.10.8", b"private")
            with self.assertRaisesRegex(ValueError, "Ambiguous"):
                self.board.start_trial("192.168.10.8", b"private")
            check.assert_called_once_with(IP, BUILD)


if __name__ == "__main__":
    unittest.main()
