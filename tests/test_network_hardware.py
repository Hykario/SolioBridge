"""Opt-in paired LAN checks. The operator controls the reboot or router interruption."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import http.client
import ipaddress
import os
from pathlib import Path
import ssl
import time
import unittest

from test_ethernet import browse, check_redirect, probe, read_password


def verify(sample, devices, dev, expected, macs, security, static, previous=None, watch=None):
    """Keep the live identifiers in memory only. Failures never include raw samples."""
    if not sample["persistent"] or sample["device"] != dev or sample["ipv4"]["pending"]:
        raise ValueError("Expected the installed image with confirmed address settings.")
    if not sample["connected"] or sample["setup"] or sample["ip"] != expected["wlan0"]:
        raise ValueError("The station is disconnected or running setup.")
    if sample["security"] != security:
        raise ValueError("Wi-Fi did not negotiate the requested security mode.")
    if "eth0" not in expected and sample["links"]["eth0"]["up"]:
        raise ValueError("Disconnect Ethernet for the Wi-Fi-only test.")
    for link, mac in macs.items():
        if sample["links"][link]["mac"].lower() != mac:
            raise ValueError("Factory MAC mismatch.")
    for link, address in expected.items():
        current = sample["links"][link]
        profile = sample["ipv4"][link]
        if not current["up"] or address not in current["ipv4"] or profile["address"] != address:
            raise ValueError("Expected both the live address and the confirmed profile.")
        if static and (profile["mode"] != "static" or profile.get("fallback")):
            raise ValueError("Expected a confirmed static profile without DHCP fallback.")
    if not any(kind in ("Router", "EndDevice") and ieee for kind, ieee in devices):
        raise ValueError("Expected a paired test network.")
    if previous:
        if previous["build"] != sample["build"] or previous["devices"] != devices:
            raise ValueError("The build, coordinator or paired device list changed.")
        # Host monotonic time minus bridge uptime estimates the boot instant,
        # even when the new uptime exceeds the pre-reboot sample.
        delta = sample["boot"] - previous["boot"]
        if watch == "reboot" and delta < 5:
            raise ValueError("No new bridge boot confirmed.")
        if watch != "reboot" and abs(delta) > 5:
            raise ValueError("Unexpected bridge reboot or timing uncertainty.")
    return {"build": sample["build"], "devices": devices, "boot": sample["boot"]}


def wait_recovery(targets, cert, seconds, check=probe, sleep=time.sleep, now=time.monotonic):
    """Require a measured outage, then two good rounds on both pinned HTTPS ports."""
    deadline = now() + seconds
    missed = {ip: 0 for ip in targets}
    interrupted = set()
    ready = 0

    def available(ip):
        try:
            check(ip, 443, cert, "/status", 401, timeout=3)
            check(ip, 8080, cert, "/data", 401, timeout=3)
        except (OSError, http.client.HTTPException):
            return False
        return True

    with ThreadPoolExecutor(max_workers=2) as pool:
        while now() < deadline:
            for ip, online in zip(targets, pool.map(available, targets), strict=True):
                missed[ip] = 0 if online else missed[ip] + 1
                if missed[ip] >= 2:
                    interrupted.add(ip)
            if len(interrupted) == len(targets) and not any(missed.values()):
                ready += 1
                if ready == 2:
                    return
            else:
                ready = 0
            sleep(2)
    raise SystemExit("Could not verify an interruption and recovery on every requested link.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--access", type=Path, required=True, help="Private certificate and factory MAC folder")
    parser.add_argument("--password-file", type=Path, help="Private UTF-8 file or omit to prompt")
    parser.add_argument("--wifi", type=ipaddress.IPv4Address, required=True)
    wired = parser.add_mutually_exclusive_group(required=True)
    wired.add_argument("--ethernet", type=ipaddress.IPv4Address)
    wired.add_argument("--wifi-only", action="store_true", help="Require a disconnected Ethernet cable")
    parser.add_argument("--security", choices=["WPA2", "WPA3"], required=True)
    parser.add_argument("--static", action="store_true", help="Require static addressing on each tested interface")
    parser.add_argument("--watch", choices=["reboot", "router"], help="Wait for a manual interruption and repeat")
    parser.add_argument("--timeout", type=int, default=300, help="Recovery window in seconds")
    args = parser.parse_args()
    if args.wifi == args.ethernet:
        parser.error("Use two distinct interface addresses.")
    if not 30 <= args.timeout <= 3600:
        parser.error("Use a timeout from 30 to 3600 seconds.")
    os.environ.pop("DEBUG", None)
    from playwright.sync_api import sync_playwright

    addresses = {"wlan0": str(args.wifi)}
    if args.ethernet:
        addresses["eth0"] = str(args.ethernet)
    cert = ssl.PEM_cert_to_DER_cert((args.access / "cert.pem").read_text(encoding="ascii"))
    macs = {dev: (args.access / dev).read_text(encoding="ascii").strip().lower() for dev in ("eth0", "wlan0")}
    password = read_password(args.password_file)
    previous = None
    with sync_playwright() as pw:
        for repeat in range(2 if args.watch else 1):
            if repeat:
                action = "Restart only the test router" if args.watch == "router" else "Reboot the test bridge"
                print(action + " now. Waiting for the pinned services to disappear and return.", flush=True)
                wait_recovery(addresses.values(), cert, args.timeout)
            for dev, ip in addresses.items():
                probe(ip, 443, cert, "/status", 401)
                probe(ip, 8080, cert, "/data", 401)
                check_redirect(ip)

                def observe(sample, devices, *, link=dev, after_outage=repeat):
                    nonlocal previous
                    try:
                        watch = args.watch if after_outage and link == "wlan0" else None
                        previous = verify(sample, devices, link, addresses, macs, args.security,
                                          args.static, previous, watch)
                    except ValueError as exc:
                        raise SystemExit(str(exc)) from None

                browse(pw, ip, cert, password, None, running=True, wifi=dev == "wlan0", observe=observe)
                print(f"{dev} passed pinned dashboard, navigation and paired Zigbee2MQTT checks.", flush=True)
    print(args.security + " confirmed." + (" Static profiles confirmed." if args.static else ""))
    if args.watch:
        print("Observed outage and recovery. Bridge restart " +
              ("confirmed." if args.watch == "reboot" else "excluded by uptime."))


class EvidenceTests(unittest.TestCase):
    """Synthetic evidence only. Discovery never opens a socket or reads an archive."""

    def test_require_link_and_pairing_evidence(self):
        macs = {"eth0": "00:00:5e:00:53:55", "wlan0": "00:00:5e:00:53:56"}
        addresses = {"eth0": "192.0.2.10", "wlan0": "192.0.2.11"}
        sample = dict(persistent=True, device="wlan0", build="fixture", boot=200, security="WPA3",
                      connected=True, setup=False, ip=addresses["wlan0"], links={}, ipv4={"pending": None})
        for link, ip in addresses.items():
            sample["links"][link] = dict(mac=macs[link], ipv4=[ip], up=True)
            sample["ipv4"][link] = dict(mode="static", address=ip)
        devices = frozenset({("Coordinator", "test1"), ("EndDevice", "test2")})
        args = (devices, "wlan0", addresses, macs, "WPA3", True)
        baseline = verify(sample, *args)
        after = dict(sample, boot=220)
        verify(after, *args, baseline, "reboot")
        for bad in [dict(sample, security="WPA2"), dict(sample, persistent=False), dict(sample, setup=True)]:
            with self.assertRaises(ValueError):
                verify(bad, *args)
        with self.assertRaises(ValueError):
            verify(sample, *args, baseline, "reboot")
        with self.assertRaises(ValueError):
            verify(after, *args, baseline, "router")
        with self.assertRaises(ValueError):
            verify(sample, *args, dict(baseline, devices=set()))
        with self.assertRaises(ValueError):
            verify(sample, devices, "wlan0", {"wlan0": addresses["wlan0"]}, macs, "WPA3", True)
        sample["ipv4"]["eth0"]["fallback"] = True
        with self.assertRaises(ValueError):
            verify(sample, *args)

    def test_watch_needs_an_outage_and_must_stop_on_pin_mismatch(self):
        tick = [0]

        def check(ip, *_, **kwargs):
            if tick[0] in (1, 2):
                raise TimeoutError()

        def wait(check):
            tick[0] = 0
            wait_recovery(["eth", "wifi"], b"test", 7, check,
                          lambda _: tick.__setitem__(0, tick[0] + 1), lambda: tick[0])

        wait(check)
        self.assertEqual(tick[0], 4)
        with self.assertRaisesRegex(SystemExit, "interruption"):
            wait(lambda *_, **kwargs: None)

        def mismatch(*_, **kwargs):
            raise SystemExit("Certificate mismatch")

        with self.assertRaisesRegex(SystemExit, "Certificate mismatch"):
            wait(mismatch)


if __name__ == "__main__":
    main()
