"""Exercise the hardware helpers on temporary files without devices or drivers."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from _bootstrap import LINUX


@unittest.skipUnless(os.name == "posix", "Requires a POSIX shell and file modes")
class HardwareScripts(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)

    def hardware(self, action, *, product="8d80", loaded="8d81", kernel="6.1.111-rt42"):
        # No host tools on PATH. The simulated loader changes the USB product
        # ID and never opens a module, socket or hardware device.
        source = (LINUX / "bridge-hardware.sh").read_text()
        source = source.replace("PATH=/sbin:/bin:/usr/sbin:/usr/bin", "PATH=$PWD")
        self.assertIn("PATH=$PWD", source)
        for directory in ("sys", "dev", "etc"):
            source = source.replace(f"/{directory}/", f"./{directory}/")
        stub = """
uname() { echo "$kernel"; }
sleep() { echo wait; }
cat() { read -r line < "$1" && echo "$line"; }
insmod() {
    echo "${1##*/} ${2:-}"
    if [ "${1##*/}" = aic_load_fw.ko ]; then echo "$loaded" >sys/bus/usb/devices/1/idProduct; fi
}
"""
        usb = self.root / "sys/bus/usb/devices/1"
        usb.mkdir(parents=True, exist_ok=True)
        (usb / "idVendor").write_text("a69c\n")
        (usb / "idProduct").write_text(product + "\n")
        web = self.root / "etc/bridge-web"
        web.mkdir(parents=True, exist_ok=True)
        (web / "wlan0").write_text("02:00:00:00:00:01\n")
        return subprocess.run(
            ["/bin/sh", "-s", "--", action],
            input=stub + source,
            cwd=self.root,
            env={"PATH": "", "kernel": kernel, "loaded": loaded},
            text=True,
            timeout=5,
            capture_output=True,
        )

    def test_radio_firmware_transition(self):
        for product in ("8d80", "8d81"):
            result = self.hardware("radios", product=product)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(
                result.stdout.split(),
                [
                    "aic_load_fw.ko",
                    "aic8800_fdrv.ko",
                    "wifi_mac_addr=02:00:00:00:00:01",
                    "aic_btusb.ko",
                ],
            )

    def test_radio_rejects_unexpected_kernel_or_device_and_times_out(self):
        for options, expected in (
            ({"kernel": "wrong"}, []),
            ({"product": "0000"}, ["wait"] * 12),
            ({"loaded": "8d80"}, ["aic_load_fw.ko"] + ["wait"] * 10),
        ):
            with self.subTest(options=options):
                result = self.hardware("radios", **options)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout.split(), expected)

    def test_button_uses_the_named_input_event(self):
        for event, name in (("event0", "other"), ("event3", "gpio-keys")):
            device = self.root / "sys/class/input" / event / "device"
            device.mkdir(parents=True)
            (device / "name").write_text(name + "\n")
        node = self.root / "dev/input/event3"
        node.parent.mkdir(parents=True)
        node.symlink_to("/dev/null")  # Satisfy the character-device check.
        dump = self.root / "hexdump"
        dump.write_text('#!/bin/sh\nfor arg do last=$arg; done\necho "$last"\n')
        dump.chmod(0o755)
        result = self.hardware("button")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "./dev/input/event3")

    def test_dhcp_requires_an_address_only_while_configuring(self):
        source = (LINUX / "hardware-dhcp.sh").read_text().replace("/run/", "./")
        stub = """
flock() { test "$1" = 9; }
ip() { return 0; }
ifconfig() { echo "$*" >>events; }
"""

        def hook(action, **env):
            return subprocess.run(
                ["/bin/sh", "-s", "--", action],
                input=stub + source,
                cwd=self.root,
                env={"PATH": "/usr/bin:/bin", **env},
                text=True,
                timeout=5,
                capture_output=True,
            )

        events = self.root / "events"
        lease = self.root / "lease-eth0"
        self.assertNotEqual(hook("bound").returncode, 0)
        self.assertNotEqual(hook("renew", interface="eth0", ip="").returncode, 0)
        self.assertFalse(events.exists())
        result = hook("bound", interface="eth0", ip="192.0.2.1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(lease.read_text(), "192.0.2.1\n")
        self.assertEqual(hook("deconfig", interface="eth0").returncode, 0)
        self.assertFalse(lease.exists())
        self.assertEqual(events.read_text().splitlines()[-1], "eth0 0.0.0.0")


if __name__ == "__main__":
    unittest.main()
