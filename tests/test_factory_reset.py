"""Exercise the boot-time reset and radio staging routines on synthetic files."""

import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from _bootstrap import LINUX


SOURCE = LINUX / "bridge-storage.sh"
PROFILES = ("wireless.json", "wireless.json.tmp", "ipv4.json", "ipv4.json.tmp",
            "ssh.json", "ssh.json.tmp", "ssh.host", "ssh.host.tmp")

# No tools on PATH. Only permit the expected operations inside this fixture.
# Simulate root/nobody ownership, mountinfo, and a power cut before the final
# data sync. Never mount, change file ownership, or sync the host.
SHIMS = r"""
set -eu
root=$PWD/p8
space=$root/bridgemax
readonly root space
stat() {
    case "$*" in
        "-c %u:%a $space") printf '0:%s\n' "$(/usr/bin/stat -c %a "$space")" ;;
        "-c %u:%h $space/reset-pending")
            printf '%s:%s\n' "$uid" "$(/usr/bin/stat -c %h "$space/reset-pending")" ;;
        *) exit 91 ;;
    esac
}
grep() {
    test "$3" = /proc/self/mountinfo || exit 92
    /usr/bin/grep "$1" "$2" mountinfo
}
cat() {
    test "$*" = "$space/volume" || exit 93
    /usr/bin/cat "$@"
}
rm() {
    for arg in "$@"; do
        case "$arg" in
            -rf|-f|"$space/app"|"$space/reset-pending"|"$space/wireless.json"|\
            "$space/wireless.json.tmp"|"$space/ipv4.json"|"$space/ipv4.json.tmp"|\
            "$space/ssh.json"|"$space/ssh.json.tmp"|"$space/ssh.host"|"$space/ssh.host.tmp") ;;
            *) exit 94 ;;
        esac
    done
    /usr/bin/rm "$@"
}
mkdir() {
    test "$*" = "-m 700 $space/app" || exit 95
    /usr/bin/mkdir "$@"
}
chown() {
    test "$*" = "nobody $space/app" || exit 96
    echo chown >>events
    prepared=yes
}
sync() {
    if test -e "$space/reset-pending"; then
        echo pending >>events
        if test "$interrupt" = yes && test "${prepared:-}" = yes; then exit 77; fi
    else
        echo complete >>events
    fi
}
"""


@unittest.skipUnless(
    sys.platform == "linux" and os.geteuid() != 0, "Requires unprivileged Linux"
)
class FactoryReset(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix="bridge-reset-", dir="/tmp")
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.assertEqual(self.folder.resolve(strict=True), self.folder)
        self.assertRegex(str(self.folder), r"^/tmp/bridge-reset-[a-z0-9_]+$")
        self.assertEqual(self.folder.stat().st_uid, os.geteuid())
        self.assertEqual(self.folder.stat().st_mode & 0o777, 0o700)
        self.root = self.folder / "p8"
        self.space = self.root / "bridgemax"
        self.app = self.space / "app"
        self.factory = self.root / ".bridge-cube/data"
        self.factory.mkdir(parents=True)
        self.space.mkdir(mode=0o700)
        self.app.mkdir(mode=0o700)
        self.marker = self.space / "reset-pending"
        self.marker.touch()
        self.stock = self.factory / "coordinator_backup.json"
        self.volume = self.space / "volume"
        self.stock.write_bytes(b"synthetic stock radio")
        self.volume.write_bytes(b"bridge-mt-v1\n")
        for path in [
            "admin.json",
            "gateway.json",
            "panel.json",
            "z2m/configuration.yaml",
            "z2m/database.db",
            "mosquitto/mosquitto.db",
            ".hidden",
        ]:
            target = self.app / path
            target.parent.mkdir(exist_ok=True)
            target.write_bytes(b"synthetic app state")
        for name in PROFILES:
            (self.space / name).write_bytes(b"synthetic profile")
        self.mount = f"32 1 259:0 / {self.root} rw,noexec - ext4 fake rw\n"
        self.mountinfo = self.folder / "mountinfo"
        self.mountinfo.write_text(self.mount)
        self.events = self.folder / "events"

        # Extract just the reset function and its actual startup guards.
        # Neither the startup mounts nor the reboot watcher can execute.
        source = SOURCE.read_text(encoding="ascii")
        body = re.search(r"^finish_reset\(\) \{.*?^\}", source, re.M | re.S)
        mounted = re.search(
            r'^ +grep -q " 259:0 / \$root rw," /proc/self/mountinfo$', source, re.M
        )
        guards = re.search(
            r'^        test -d "\$space" &&.*?then finish_reset; fi$',
            source,
            re.M | re.S,
        )
        self.assertIsNotNone(body)
        self.assertIsNotNone(mounted)
        self.assertIsNotNone(guards)
        self.script = (
            SHIMS
            + body[0].replace("/run/private/p8", str(self.root))
            + "\n"
            + mounted[0]
            + "\n"
            + guards[0]
        )

    def simulate(self, *, interrupt=False, uid=0, expected=0):
        self.events.write_text("")
        result = subprocess.run(
            ["/bin/sh", "-s"],
            cwd=self.folder,
            input=self.script,
            timeout=5,
            text=True,
            capture_output=True,
            env={
                "PATH": str(self.folder / "empty"),
                "uid": str(uid),
                "interrupt": "yes" if interrupt else "no",
            },
        )
        self.assertEqual(result.returncode, expected, result.stderr)
        self.assertEqual(self.volume.read_bytes(), b"bridge-mt-v1\n")
        self.assertEqual(self.stock.read_bytes(), b"synthetic stock radio")
        return self.events.read_text().splitlines()

    def assert_clean(self):
        self.assertFalse(self.marker.exists())
        self.assertEqual(
            sorted(p.name for p in self.space.iterdir()), ["app", "volume"]
        )
        self.assertEqual(self.app.stat().st_mode & 0o777, 0o700)
        self.assertEqual(list(self.app.iterdir()), [])

    def test_reset_removes_only_custom_data_and_does_not_repeat(self):
        (self.app / "stock-link").symlink_to(self.factory)
        (self.space / "wireless.json").unlink()
        (self.space / "wireless.json").symlink_to(self.stock)
        self.assertEqual(self.simulate()[-3:], ["chown", "pending", "complete"])
        self.assert_clean()
        new = self.app / "admin.json"
        new.write_bytes(b"new setup")
        self.assertEqual(self.simulate(), [])
        self.assertEqual(new.read_bytes(), b"new setup")

    def test_interrupted_reset_replays_until_marker_is_removed(self):
        self.assertEqual(
            self.simulate(interrupt=True, expected=77)[-2:], ["chown", "pending"]
        )
        self.assertTrue(self.marker.is_file())
        self.app.rmdir()  # Also model a restart between deletion and recreation.
        self.simulate()
        self.assert_clean()

    def test_refuses_missing_readonly_wrong_or_multiply_mounted_volume(self):
        for mounts in (
            "",
            self.mount.replace("rw,", "ro,"),
            self.mount.replace(str(self.root), "/other"),
            self.mount + "33 1 259:0 /bridgemax/app /data/app rw - ext4 fake rw\n",
        ):
            self.mountinfo.write_text(mounts)
            self.assertEqual(self.simulate(expected=1), [])
            self.assertTrue(self.marker.exists())
            self.assertTrue((self.app / "admin.json").exists())

    def test_refuses_linked_or_untrusted_request(self):
        self.assertEqual(self.simulate(uid=65534, expected=1), [])
        self.marker.unlink()
        self.marker.hardlink_to(self.stock)
        self.assertEqual(self.simulate(expected=1), [])
        self.marker.unlink()
        self.marker.symlink_to(self.stock)
        self.assertEqual(self.simulate(expected=1), [])
        self.assertTrue((self.app / "admin.json").exists())

    def test_refuses_linked_app_or_volume_marker(self):
        for path in (self.app, self.volume):
            original = self.folder / "original"
            path.rename(original)
            path.symlink_to(original)
            self.assertEqual(self.simulate(expected=1), [])
            path.unlink()
            original.rename(path)
        self.assertTrue(self.marker.exists())
        self.assertTrue((self.app / "admin.json").exists())


@unittest.skipUnless(
    sys.platform == "linux" and os.geteuid() != 0, "Requires unprivileged Linux"
)
class RadioStaging(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix="bridge-radio-", dir="/tmp")
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.factory = self.folder / ".bridge-cube/data"
        self.factory.mkdir(parents=True)
        self.app = self.folder / "app"
        (self.app / "z2m").mkdir(parents=True)
        self.target = self.folder / "bridge-radio"
        (self.factory / "coordinator_backup.json").write_bytes(b"synthetic backup")
        (self.factory / "private").write_bytes(b"unrelated factory data")
        self.db = self.factory / "nodeDatabase.db"
        self.db.touch()

        # Run only stage_radio, with private paths and simulated ownership.
        source = SOURCE.read_text(encoding="ascii")
        body = re.search(r"^stage_radio\(\) \{.*?^\}", source, re.M | re.S)
        self.assertIsNotNone(body)
        shims = r"""
set -eu
root=$PWD
mkdir() {
    test "$*" = "-m 700 $PWD/bridge-radio" || exit 90
    /usr/bin/mkdir "$@"
}
cp() {
    test "$*" = "$stock/coordinator_backup.json $stock/nodeDatabase.db $target/" || exit 93
    /usr/bin/cp "$@"
}
chmod() { /usr/bin/chmod "$@"; }
stat() {
    test "$1 $2" = "-c %u:%h" || exit 91
    printf '%s:%s\n' "$uid" "$(/usr/bin/stat -c %h "$3")"
}
chown() {
    test "$*" = "root:nobody $target $target/coordinator_backup.json $target/nodeDatabase.db" || exit 92
    echo staged
}
"""
        stage = body[0].replace("/tmp/bridge-radio", "$PWD/bridge-radio")
        self.script = shims + stage.replace("/data/app", "$PWD/app") + "\nstage_radio\n"

    def stage(self, *, uid=0):
        result = subprocess.run(
            ["/bin/sh", "-s"], cwd=self.folder, input=self.script, timeout=5,
            text=True, capture_output=True, env={"PATH": str(self.folder / "empty"), "uid": str(uid)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "staged\n" if self.target.exists() else "")

    def test_stages_only_radio_files_including_empty_and_large_databases(self):
        for data in (b"", b'{"type":"EndDevice"}\n' * 4096):
            self.db.write_bytes(data)
            self.stage()
            self.assertEqual(self.target.stat().st_mode & 0o777, 0o750)
            self.assertFalse((self.target / "private").exists())
            for name in ("coordinator_backup.json", "nodeDatabase.db"):
                copy = self.target / name
                self.assertEqual(copy.stat().st_mode & 0o777, 0o640)
                self.assertEqual(copy.read_bytes(), (self.factory / name).read_bytes())
            self.assertEqual(self.db.read_bytes(), data)
            self.target.rename(self.folder / f"staged-{len(data)}")

    def test_skips_existing_data_and_untrusted_radio_files(self):
        for name in ("coordinator.ieee", "z2m/database.db", "z2m/coordinator_backup.json"):
            existing = self.app / name
            existing.write_bytes(b"paired")
            self.stage()
            self.assertFalse(self.target.exists())
            self.assertEqual(existing.read_bytes(), b"paired")
            existing.unlink()
        self.stage(uid=65534)
        self.assertFalse(self.target.exists())
        alias = self.folder / "alias"
        alias.hardlink_to(self.db)
        self.stage()
        self.assertFalse(self.target.exists())
        self.db.unlink()
        self.db.symlink_to(alias)
        self.stage()
        self.assertFalse(self.target.exists())


if __name__ == "__main__":
    unittest.main()
