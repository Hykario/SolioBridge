"""Installer web checks with a scripted transport. No browser, board or network."""

import json
from pathlib import Path
import ssl
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs

import _bootstrap  # noqa: F401
import installer_web as web


IP = "192.0.2.18"
CERT = b"fixture-certificate"
OWNER = "__Host-owner=" + "a" * 64
SESSION = "__Host-bridge=" + "b" * 64


def startup(storage="temporary"):
    return [
        (8082, "/health", 200, {"storage": storage}),
        (80, "/", 308, ""),
        (443, "/status", 401, ""),
        (8080, "/data", 401, ""),
        (443, "/", 200, '<form action="/bridge-begin">'),
        (8080, "/", 200, '<form action="/bridge-begin">'),
    ]


CLAIM = [
    (443, "/bridge-begin", 303, OWNER),
    (443, "/", 200, '<form action="/bridge-cancel">'),
    (443, "/", 200, '<form action="/bridge-enroll">'),
    (443, "/bridge-enroll", 303, SESSION),
    (443, "/", 200, '<button data-tab="network">'),
]
LOGOUT = (443, "/bridge-logout", 303, "")


class InstallerWebTests(unittest.TestCase):
    def setUp(self):
        self.access = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (self.access / "cert.pem").write_text(ssl.DER_cert_to_PEM_cert(CERT))
        self.replies = []
        self.calls = []
        self.notify = Mock()
        self.enterContext(patch.object(web.time, "sleep"))
        for transport in ("HTTPConnection", "HTTPSConnection"):
            self.enterContext(patch.object(web.http, transport, self.connect))

    def connect(self, ip, port, **kwargs):
        self.assertEqual(ip, IP)
        self.assertEqual("context" in kwargs, port in (443, 8080))
        conn = Mock()
        conn.sock.getpeercert.return_value = CERT

        def request(method, path, body, headers):
            if port in (443, 8080):
                conn.sock.getpeercert.assert_called_once_with(True)
            self.calls.append((path, method, body, headers))
            listen, route, status, value = self.replies.pop(0)
            self.assertEqual((port, path), (listen, route))
            reply = conn.getresponse.return_value
            reply.status = status
            reply.getheader.return_value = f"https://{IP}/"
            reply.getheaders.return_value = (
                [("Set-Cookie", value + "; Secure")] if status == 303 else []
            )
            reply.read.return_value = (
                value if isinstance(value, str) else json.dumps(value)
            ).encode()

        conn.request.side_effect = request
        return conn

    def trial(self):
        web.verify_trial(IP, self.access, self.notify)

    def test_trial_uses_physical_approval_and_never_submits_zigbee(self):
        state = {
            "persistent": False,
            "broker": "Online",
            "phase": "Setup ready",
            "config": {"local": True, "mode": "setup"},
        }
        settings = {
            "serial": {
                "adapter": "ember",
                "port": "/dev/ttyS8",
                "baudrate": 115200,
                "rtscts": False,
            },
            "frontend": {"enabled": True, "port": 8080, "host": "127.0.0.1"},
            "mqtt": {"server": "mqtt://127.0.0.1:1883"},
        }
        self.replies = (
            startup()
            + CLAIM
            + [
                (443, "/status", 200, state),
                (443, "/test", 200, '"Broker accepted the connection."'),
                (8080, "/data", 200, {"page": "form", "settings": settings}),
                LOGOUT,
                (443, "/status", 401, ""),
                (8080, "/data", 401, ""),
            ]
        )
        self.trial()
        self.assertFalse(self.replies)
        self.notify.assert_called_once()
        posts = [call for call in self.calls if call[1] == "POST"]
        self.assertEqual(
            [p[0] for p in posts], ["/bridge-begin", "/bridge-enroll", "/test"]
        )
        self.assertEqual(posts[1][3]["Cookie"], OWNER)
        self.assertEqual(posts[2][3]["Cookie"], SESSION)
        self.assertEqual(self.calls[-1][3]["Cookie"], SESSION)
        form = parse_qs(posts[1][2])
        self.assertEqual(form["password"], form["confirm"])
        self.assertGreaterEqual(len(form["password"][0]), 15)
        self.assertEqual(list(self.access.iterdir()), [self.access / "cert.pem"])

    def test_installed_is_read_only_even_during_startup_retries(self):
        self.replies = (
            startup("p8")[:4] + [(443, "/", 200, "One moment")] + startup("p8")
        )
        web.verify_installed(IP, self.access)
        self.assertFalse(self.replies)
        self.assertTrue(all(call[1:] == ("GET", None, {}) for call in self.calls))

    def test_no_enrollment_on_persistent_boot_or_unprotected_service(self):
        for bad in [startup("p8"), startup()[:3] + [(8080, "/data", 200, "private")]]:
            self.replies = bad
            with self.assertRaises(web.WebError):
                self.trial()
        self.notify.assert_not_called()
        self.assertTrue(all(call[1] == "GET" for call in self.calls))

    def test_certificate_change_stops_before_sending_cookie(self):
        client = web._Bridge(IP, self.access)
        conn = self.connect(IP, 443, context=client.tls)
        conn.sock.getpeercert.return_value = b"another bridge"
        with patch.object(web.http, "HTTPSConnection", return_value=conn):
            with self.assertRaisesRegex(web.WebError, "Certificate mismatch"):
                client.request("/status", cookie=SESSION)
        conn.request.assert_not_called()

    def test_missing_approval_expires_without_sending_password(self):
        self.replies = startup() + CLAIM[:2]
        with patch.object(web.time, "monotonic", side_effect=[0, 0, 0, 70]):
            with self.assertRaisesRegex(web.WebError, "timed out"):
                self.trial()
        self.assertFalse(self.replies)

    def test_unexpected_settings_revoke_session_without_leaking_data(self):
        self.replies = startup() + CLAIM + [(443, "/status", 200, "private"), LOGOUT]
        with self.assertRaises(web.WebError) as error:
            self.trial()
        self.assertFalse(self.replies)
        self.assertNotIn("private", str(error.exception))


if __name__ == "__main__":
    unittest.main()
