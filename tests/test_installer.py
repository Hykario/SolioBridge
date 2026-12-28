"""Rehearse the stock installer with temporary files and simulated boots."""

import hashlib
import os
from pathlib import Path
import ssl
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

import _bootstrap  # noqa: F401
import installer as app


PORT = "FAKE-CH340"
PAIR = {"eth0": "00:00:5e:00:53:11", "wlan0": "00:00:5e:00:53:12"}
WIRED = "192.168.10.22"
RECOVERY = "192.168.10.23"
INSTALLED = "192.168.10.24"
BUILD = "bridge-mt-0123456789ab"
CERT = b"synthetic certificate"
FINGERPRINT = hashlib.sha256(CERT).digest().hex(":").upper()
JOB = app.flash.Plan(b"personalized", b"factory", b"checked plan")


class Preflight(unittest.TestCase):
    def test_portable_workspace_only_extracts_public_inputs_and_preserves_backups(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        source = root / "resources"
        for name in app.bundle.INPUTS:
            path = source / name
            self.assertNotIn("dev", path.relative_to(source).parts)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"fixture")
        archive = Path("dev/local-backups/stock/first.img")
        (source / archive).parent.mkdir(parents=True)
        (source / archive).write_bytes(b"not a public input")
        with (
            patch.object(app.sys, "frozen", True, create=True),
            patch.object(app.sys, "_MEIPASS", source, create=True),
            patch.dict(os.environ, LOCALAPPDATA=str(root)),
        ):
            workspace = app.bundle.workspace()
            self.assertEqual(workspace.parent, root / "SolioBridge")
            self.assertTrue((workspace / "docs/hardware/unshielded-pins.png").is_file())
            self.assertFalse((workspace / "dev").exists())
            (workspace / archive).parent.mkdir(parents=True)
            (workspace / archive).write_bytes(b"local only")
            self.assertEqual(app.bundle.workspace(), workspace)
            self.assertEqual((workspace / archive).read_bytes(), b"local only")

    def test_require_complete_bundle_free_space_and_valid_base_before_builder(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        image = root / "firmware/root.squashfs"
        with (
            patch.object(app.bundle, "INPUTS", ["firmware/root.squashfs"]),
            patch.object(app.sys, "version_info", (3, 13)),
            patch.object(app.ssl, "HAS_PSK", True, create=True),
            patch.object(app.ssl, "SSLContext"),
            patch.object(app.shutil, "disk_usage") as disk,
            patch.object(app.trial, "load_public") as public,
            patch.object(app.build, "preflight") as builder,
        ):
            with self.assertRaisesRegex(app.Stop, "Missing installer files"):
                app.preflight(root, "test")
            image.parent.mkdir()
            image.touch()
            disk.return_value.free = 3 * 1024**3 - 1
            with self.assertRaisesRegex(app.Stop, "3 GiB"):
                app.preflight(root, "test")
            public.assert_not_called()
            disk.return_value.free += 1
            public.side_effect = [ValueError("invalid base"), b"verified"]
            with self.assertRaisesRegex(ValueError, "invalid base"):
                app.preflight(root, "test")
            builder.assert_not_called()
            self.assertEqual(app.preflight(root, "test"), b"verified")
            builder.assert_called_once_with("test", root)
            self.assertTrue((root / "dev/local-backups").is_dir())
            self.assertFalse((root / "local-backups").exists())


class FirstInstall(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        (self.root / "dev/local-backups").mkdir(parents=True)
        self.events = []
        self.progress = []
        self.fault = self.cancel_at = ""
        self.live = dict(address=INSTALLED, storage="p8", broker="Online", gateway="Running")

        def fake(module, name, **kwargs):
            return self.enterContext(patch.object(module, name, **kwargs))

        fake(app.bundle, "workspace", return_value=self.root)
        fake(app, "preflight", return_value=b"public")
        self.adapters = fake(app.trial, "adapters", return_value=[PORT])
        self.port = fake(app.trial, "open_port")
        fake(app.trial, "Console", side_effect=self.console)
        fake(app.trial, "load_public", return_value=b"public")
        fake(app.backup, "capture", side_effect=self.capture)
        fake(app.flash, "stock_hash", side_effect=self.digest)
        fake(app.flash, "plan", side_effect=self.plan)
        fake(app.data, "identity", side_effect=lambda *_: self.record("volume"))
        fake(app.macs, "save", side_effect=self.save)
        fake(app.build, "prepare", side_effect=self.build)
        fake(app.data, "persistent", side_effect=lambda _: self.fault != "persistent")
        fake(app.bundle, "save_tools", side_effect=lambda *_: self.record("save tools"))
        fake(app.web, "verify_trial", side_effect=self.web_trial)
        fake(app.flash, "stage", side_effect=self.stage)
        fake(app.data, "guard", side_effect=lambda _: self.record("guard"))
        fake(app.flash, "execute", side_effect=self.execute)
        self.restart = fake(app.flash, "restart", return_value=self.live)
        self.verify = fake(app.web, "verify_installed")
        # A first installation must never enter the persistent-upgrade or restore path.
        fake(app.data, "snapshot", side_effect=AssertionError("unexpected snapshot"))
        fake(app.data, "recover", side_effect=AssertionError("unexpected p8 recovery"))

    def record(self, action):
        self.events.append(action)
        if self.cancel_at == action:
            self.cancel_result = self.install.cancel()
        if action == self.fault:
            raise ValueError("simulated failure")

    def console(self, uart):
        self.assertIs(uart, self.port.return_value.__enter__.return_value)
        board = MagicMock(uart=uart, bootstrap=None)
        board.shell.side_effect = self.shell
        board._send.side_effect = lambda cmd: self.assertEqual(cmd, b"reboot -f\r")
        board.boot.side_effect = self.boot
        board.prepare.return_value = RECOVERY
        board.lease.side_effect = self.lease
        board.start_trial.side_effect = self.trial
        return board

    def boot(self, recovery=False, waiting=None, **kwargs):
        self.record("p7" if recovery else "p6")
        if waiting:
            waiting()

    def shell(self, line):
        if "/etc/bridge-stock-root" in line:
            return "installed" if self.fault == "custom" else "stock"
        if "/proc/1/comm" in line:
            self.assertIn("259:0", line)
            self.record("read-only reboot")
        elif "/tmp/trial/data tmpfs" in line:
            self.assertIn("259:0", line)
            self.record("temporary data")
        elif line.startswith("cat /sys/class/net/"):
            return "wrong" if self.fault == "live MAC" else PAIR[line.split("/")[-2]]
        else:
            self.fail(line)

    def trial(self, ip, image):
        public = image == b"public"
        self.assertEqual(ip, RECOVERY if public else WIRED)
        self.assertEqual(image, b"public" if public else JOB.custom)
        self.record("public" if public else "private")
        if public:
            return dict(
                build="wrong" if self.fault == "public build" else "bridge-mt-c405809beee0",
                gateway="Setup ready", broker="Online",
            )
        return dict(
            build=BUILD, storage="p8" if self.fault == "private p8" else "temporary",
            address=RECOVERY if self.fault == "changed lease" else ip,
            gateway="Setup ready", broker="Online",
        )

    def capture(self, board, ip, image, *, folder, progress):
        self.assertEqual(image, self.root / "firmware/root.squashfs")
        self.assertEqual(ip, RECOVERY)
        folder.mkdir()
        for n in (1, 2):
            self.record(f"backup {n}")
            for done in (500, 501, 1000):
                progress(n, done, 1000)

    def digest(self, folder):
        return "mismatch" if folder.name == "release" and self.fault == "digest" else "stock"

    def plan(self, folder):
        if folder.name == "stock":
            self.record("stock plan")
        elif "check" in self.events:
            self.record("recheck")
            if self.fault == "changed plan":
                return app.flash.Plan(b"changed", JOB.original, JOB.script)
        else:
            self.record("release plan")
        return JOB

    def save(self, board, stock, digest, *, first_install):
        self.assertTrue(first_install)
        self.assertEqual(digest, "stock")
        self.record("factory MACs")
        return PAIR

    def lease(self, *, factory_mac):
        self.assertEqual(factory_mac, PAIR["eth0"])
        self.record("factory DHCP")
        return WIRED

    def build(self, builder, root, stock, release, ip):
        self.assertEqual((builder, root, ip), ("test", self.root, WIRED))
        self.assertEqual(stock, self.install.folder / "stock")
        self.assertEqual(release, self.install.folder / "release")
        self.record("build")
        access = release / "access"
        access.mkdir(parents=True)
        (release / "release").mkdir()
        if self.fault != "marker":
            (release / "release/PRIVATE").touch()
        if self.fault == "password":
            (access / "password.txt").touch()
        for dev, value in PAIR.items():
            (access / dev).write_text("wrong" if self.fault == "archive MAC" else value)
        (access / "cert.pem").write_text(ssl.DER_cert_to_PEM_cert(CERT))
        digest = "wrong" if self.fault == "fingerprint" else FINGERPRINT
        (access / "fingerprint.txt").write_text(f"Certificate SHA-256\n{digest}\n")

    def web_trial(self, ip, access, notify):
        self.assertEqual(ip, WIRED)
        notify("Tap once")
        self.record("web trial")

    def stage(self, board, ip, job):
        self.assertEqual(board.bootstrap, b"public")
        self.assertEqual(ip, RECOVERY)
        self.assertIs(job, JOB)
        self.record("stage")
        return "wrong" if self.fault == "staged build" else BUILD

    def execute(self, board, job, action):
        self.assertIs(job, JOB)
        self.assertEqual(self.install.locked, action == "install")
        self.record(action)

    def start(self):
        self.events.clear()
        self.progress.clear()
        self.restart.reset_mock()
        self.verify.reset_mock()
        self.install = app.Install(PORT, "test", self.progress.append)
        return self.install.run()

    def test_guard_order_and_new_lease_after_reboot(self):
        result = self.start()
        self.assertEqual(self.install.folder.parent, self.root / "dev/local-backups")
        self.assertEqual(result, app.Result(INSTALLED, "Running", FINGERPRINT))
        self.assertEqual(self.events, [
            "p6", "public", "backup 1", "backup 2", "stock plan", "volume",
            "read-only reboot", "p7", "factory MACs", "factory DHCP", "build",
            "release plan", "save tools", "private", "temporary data", "web trial",
            "read-only reboot", "p7", "stage", "guard", "check-restore", "guard",
            "check", "recheck", "guard", "install",
        ])
        self.assertEqual([p.percent for p in self.progress if p.percent is not None],
                         [50, 100, 50, 100])
        self.assertEqual([p.step for p in self.progress if p.action], [1, 4])
        self.assertTrue(self.install.verified)
        self.assertEqual(self.restart.call_args.args[1], BUILD)
        self.verify.assert_called_once_with(INSTALLED, self.install.folder / "release/access")
        self.port.return_value.__exit__.assert_called_once()

    def test_missing_adapter_never_opens_port(self):
        self.adapters.return_value = []
        with self.assertRaisesRegex(app.Stop, "CH340"):
            self.start()
        self.port.assert_not_called()

    def test_prewrite_failures_stop_without_flash_or_restart(self):
        for fault in (
            "custom", "public build", "backup 2", "stock plan", "volume",
            "read-only reboot", "factory MACs", "factory DHCP", "build", "marker",
            "persistent", "digest", "password", "archive MAC", "fingerprint",
            "save tools", "private p8", "changed lease", "temporary data", "live MAC",
            "web trial", "staged build", "guard", "check-restore", "check", "changed plan",
        ):
            with self.subTest(fault=fault):
                self.fault = fault
                with self.assertRaises((app.Stop, ValueError)):
                    self.start()
                self.assertNotIn("install", self.events)
                self.assertFalse(self.install.locked)
                self.restart.assert_not_called()
                self.verify.assert_not_called()

    def test_cancellation_through_final_checkpoint(self):
        for action in ("p6", "backup 1", "web trial", "check", "recheck"):
            with self.subTest(action=action):
                self.cancel_at = action
                with self.assertRaises(app.Cancelled):
                    self.start()
                self.assertTrue(self.cancel_result)
                self.assertNotIn("install", self.events)
                self.assertFalse(self.install.locked)
                self.restart.assert_not_called()

    def test_write_locks_cancellation_and_requires_verified_readback(self):
        self.fault = self.cancel_at = "install"
        with self.assertRaisesRegex(ValueError, "simulated failure"):
            self.start()
        self.assertFalse(self.cancel_result)
        self.assertTrue(self.install.locked)
        self.assertFalse(self.install.verified)
        self.restart.assert_not_called()
        self.assertEqual(self.events.count("install"), 1)

    def test_post_boot_web_failure_never_retries_the_write(self):
        self.verify.side_effect = app.web.WebError("certificate mismatch")
        with self.assertRaisesRegex(app.web.WebError, "certificate mismatch"):
            self.start()
        self.assertTrue(self.install.verified)
        self.assertEqual(self.events.count("install"), 1)

    def test_verified_disk_is_not_success_without_installed_services(self):
        for change in (dict(storage="temporary"), dict(broker="Off"), dict(gateway="Stopped")):
            with self.subTest(change=change):
                self.restart.return_value = {**self.live, **change}
                with self.assertRaisesRegex(app.Stop, "Disk verified"):
                    self.start()
                self.assertTrue(self.install.verified)
                self.verify.assert_not_called()
                self.assertEqual(self.events.count("install"), 1)


if __name__ == "__main__":
    unittest.main()
