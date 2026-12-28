"""Check builder selection, invocation and error handling without live archives or WSL."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import _bootstrap  # noqa: F401
import installer_build as build


def response(output=b"", code=0):
    return subprocess.CompletedProcess([], code, output, b"private stderr")


class BuilderTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(TemporaryDirectory())
        self.root = Path(tmp).resolve() / "SolioBridge workspace"
        self.stock = self.root / "dev/local-backups" / "stock $test; capture"
        self.release = self.stock.with_name("new release")
        self.stock.mkdir(parents=True)
        self.run = self.enterContext(patch.object(subprocess, "run"))
        self.enterContext(patch.object(build.sys, "platform", "win32"))

    def test_windows_discovery(self):
        for encoding in ("utf-16-le", "utf-8"):
            self.run.return_value = response(
                "Distro One\r\nUbuntu\r\n".encode(encoding)
            )
            self.assertEqual(build.builder_options(), ["Distro One", "Ubuntu"])
        self.run.return_value = response(b"private stdout", 1)
        self.assertEqual(build.builder_options(), [])
        self.run.side_effect = FileNotFoundError("no WSL")
        self.assertEqual(build.builder_options(), [])

    def test_wsl_explicit_user_and_paths_as_arguments(self):
        self.run.side_effect = [
            response(b"Distro One\n"),
            response(b"regular\n"),
            response(),
        ]
        build.prepare(
            "Distro One", self.root, self.stock, self.release, "192.168.10.11"
        )
        command = self.run.call_args.args[0]
        self.assertEqual(
            command[:8],
            [
                "wsl.exe",
                "--distribution",
                "Distro One",
                "--cd",
                str(self.root),
                "--user",
                "regular",
                "--exec",
            ],
        )
        self.assertEqual(
            command[-3:],
            [
                "dev/local-backups/stock $test; capture",
                "dev/local-backups/new release",
                "192.168.10.11",
            ],
        )
        self.assertNotIn(b"$test", self.run.call_args.kwargs["input"])
        self.assertFalse(self.run.call_args.kwargs.get("shell"))

    def test_nonroot_required_before_running_builder(self):
        self.run.side_effect = [response(b"Ubuntu\n"), response(code=1)]
        with self.assertRaisesRegex(build.BuildError, "regular Linux account"):
            build.preflight("Ubuntu", self.root)
        self.assertEqual(self.run.call_count, 2)

    def test_linux_preflight_and_sanitized_errors(self):
        with patch.object(build.sys, "platform", "linux"):
            self.assertEqual(build.builder_options(), ["Linux"])
            for code in (20, 21, 22, 23, 24, 25, 26, 27, 28, 255):
                self.run.return_value = response(b"private stdout", code)
                with self.assertRaises(build.BuildError) as exc:
                    build.preflight("Linux", self.root)
                self.assertNotIn("private", str(exc.exception))
            self.assertEqual(self.run.call_args.args[0][0], "/bin/bash")
            self.assertEqual(self.run.call_args.kwargs["cwd"], self.root)
            self.run.side_effect = subprocess.TimeoutExpired("private", 3)
            with self.assertRaisesRegex(build.BuildError, "timed out"):
                build.preflight("Linux", self.root)

    def test_reject_reuse_outside_paths_and_invalid_ip_before_build(self):
        for release in (
            self.stock,
            self.root / "outside",
            self.stock / ".." / ".." / "outside",
        ):
            with self.assertRaises(build.BuildError):
                build.prepare("Ubuntu", self.root, self.stock, release, "192.168.10.11")
        for address in (
            "127.0.0.1",
            "0.0.0.0",
            "1.1.1.1",
            "169.254.0.2",
            "10.0.0.20; echo",
        ):
            with self.assertRaises(build.BuildError):
                build.prepare("Ubuntu", self.root, self.stock, self.release, address)
        self.run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
