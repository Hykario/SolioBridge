"""Certificate-pinned first-install checks. Only the RAM trial can be claimed."""

from collections.abc import Callable
import http.client as http
import ipaddress
import json
from pathlib import Path
import re
import secrets
import ssl
import time
from urllib.parse import urlencode


class WebError(RuntimeError):
    """Safe for display. Never expose a response, password or session cookie."""


class _Starting(WebError):
    """Only read-only startup probes can be retried."""


def _json(raw):
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):
        raise WebError("Invalid response from the bridge web service.") from None


class _Bridge:
    def __init__(self, ip, access):
        try:
            self.ip = str(ipaddress.IPv4Address(ip))
            self.cert = ssl.PEM_cert_to_DER_cert(
                (access / "cert.pem").read_text("ascii")
            )
        except (ValueError, OSError):
            raise WebError(
                "Check the wired address and the release certificate."
            ) from None
        # DHCP can assign a different address from the one inside cert.pem.
        # Pin the complete DER certificate on each socket before sending HTTP.
        self.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        self.tls.check_hostname = False
        self.tls.verify_mode = ssl.CERT_NONE

    def request(
        self,
        path,
        port=443,
        expected=200,
        *,
        cookie="",
        form=None,
        data=None,
        issue=None,
    ):
        headers = {"Cookie": cookie} if cookie else {}
        payload = None
        if form is not None or data is not None:
            headers["Origin"] = "https://" + self.ip
            if form is not None:
                headers["Content-Type"] = "application/x-www-form-urlencoded"
                payload = urlencode(form)
            else:
                headers["Content-Type"] = "application/json"
                payload = json.dumps(data).encode()
        if port in (80, 8082):
            if headers:
                raise WebError("Refusing to send credentials over HTTP.")
            conn = http.HTTPConnection(self.ip, port, timeout=5)
        else:
            conn = http.HTTPSConnection(self.ip, port, context=self.tls, timeout=15)
        try:
            conn.connect()
            if port not in (80, 8082) and conn.sock.getpeercert(True) != self.cert:
                raise WebError(
                    f"Certificate mismatch on port {port}. Check the bridge identity."
                )
            conn.request("GET" if payload is None else "POST", path, payload, headers)
            reply = conn.getresponse()
            if reply.status == 503:
                raise _Starting(f"The bridge service on port {port} is unavailable.")
            if reply.status != expected:
                raise WebError(
                    f"Bridge check failed on port {port} at {path} (HTTP {reply.status})."
                )
            if port == 80 and reply.getheader("Location") != f"https://{self.ip}/":
                raise WebError(
                    "The bridge did not redirect to its own HTTPS dashboard."
                )
            if issue:
                for key, value in reply.getheaders():
                    token = value.partition(";")[0]
                    if key.lower() == "set-cookie" and re.fullmatch(
                        issue + "=[a-f0-9]{64}", token
                    ):
                        return token
                raise WebError(
                    "No setup cookie received. Check for another browser in setup."
                )
            body = reply.read(1024 * 1024 + 1)
            if len(body) > 1024 * 1024:
                raise WebError("Unexpectedly large bridge web response.")
            return body
        except (OSError, http.HTTPException):
            raise _Starting(
                f"Connection failed on port {port}. Check the Ethernet link."
            ) from None
        finally:
            conn.close()

    def check_startup(self, storage):
        # The health listener can start before both HTTPS listeners are ready.
        deadline = time.monotonic() + 40
        while True:
            try:
                state = _json(self.request("/health", 8082))
                if not isinstance(state, dict) or state.get("storage") != storage:
                    raise WebError(
                        "Unexpected bridge storage mode. Check the boot state."
                    )
                self.request("/", 80, 308)
                self.request("/status", 443, 401)
                self.request("/data", 8080, 401)
                for port in (443, 8080):
                    page = self.request("/", port)
                    if b"One moment" in page:
                        raise _Starting("The password service did not start.")
                    if b'action="/bridge-begin"' not in page:
                        raise WebError(
                            "Expected first setup. Do not start setup in another browser."
                        )
                return
            except _Starting:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(1)


def verify_installed(ip: str, access: Path) -> None:
    """Read-only. Leave the permanent password and physical approval to the owner."""
    _Bridge(ip, access).check_startup("p8")


def verify_trial(ip: str, access: Path, notify: Callable[[str], None]) -> None:
    """Run only after UART has confirmed that p8 is unmounted."""
    bridge = _Bridge(ip, access)
    bridge.check_startup("temporary")
    request = bridge.request
    ticket = request("/bridge-begin", expected=303, form={}, issue="__Host-owner")
    deadline = time.monotonic() + 65
    notify(
        "When the light flashes blue, tap the bridge button once within 60 seconds for the RAM test."
    )
    while time.monotonic() < deadline:
        page = request("/", cookie=ticket)
        if b'action="/bridge-enroll"' in page:
            break
        if b'action="/bridge-cancel"' not in page and b"One moment" not in page:
            raise WebError(
                "RAM setup expired or changed. Restart the trial and tap when prompted."
            )
        time.sleep(1)
    else:
        raise WebError("Button approval timed out. Restart the RAM trial.")

    password = secrets.token_urlsafe(32)
    session = request(
        "/bridge-enroll",
        expected=303,
        cookie=ticket,
        form={"password": password, "confirm": password},
        issue="__Host-bridge",
    )
    try:
        if b'data-tab="network"' not in request("/", cookie=session):
            raise WebError("The SolioBridge dashboard did not load.")
        state = _json(request("/status", cookie=session))
        config = state["config"]
        if (
            state["persistent"] is not False
            or state["phase"] != "Setup ready"
            or state["broker"] != "Online"
            or config["mode"] != "setup"
            or config["local"] is not True
        ):
            raise WebError("The RAM gateway or local broker is not ready.")
        result = _json(
            request("/test", cookie=session, data={**config, "password": ""})
        )
        if result != "Broker accepted the connection.":
            raise WebError("The local MQTT connection test failed.")
        # Inspect the form data only. Never submit the form or start pairing.
        form = _json(request("/data", 8080, cookie=session))
        settings = form["settings"]
        serial, frontend = settings["serial"], settings["frontend"]
        if (
            form["page"] != "form"
            or serial["adapter"] != "ember"
            or serial["port"] != "/dev/ttyS8"
            or serial["baudrate"] != 115200
            or serial["rtscts"] is not False
            or settings["mqtt"]["server"] != "mqtt://127.0.0.1:1883"
            or frontend["enabled"] is not True
            or frontend["host"] != "127.0.0.1"
            or frontend["port"] != 8080
        ):
            raise WebError("Unexpected Zigbee2MQTT settings in the RAM trial.")
    except (KeyError, TypeError):
        raise WebError("The bridge returned incomplete gateway settings.") from None
    finally:
        request("/bridge-logout", expected=303, cookie=session)
    request("/status", 443, 401, cookie=session)
    request("/data", 8080, 401, cookie=session)
