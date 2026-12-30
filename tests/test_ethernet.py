"""Verify the Bridge-MT setup or running gateway in isolated Chromium."""

import argparse
import getpass
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import time
from urllib.parse import urlsplit
import warnings

import _bootstrap  # noqa: F401
from _dashboard import active, check_links, visit
from check_lan_boot import check


COOKIE = "__Host-bridge"
REDIRECT_STATUS = 308


def read_password(path):
    """Keep passwords out of command arguments and preserve spaces."""
    try:
        if path is not None:
            password = path.read_text(encoding="utf-8").removesuffix("\n")
        else:
            # Fail closed if getpass would fall back to echoing input.
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                password = getpass.getpass("SolioBridge password: ")
    except (OSError, EOFError, UnicodeError, getpass.GetPassWarning):
        raise SystemExit(
            "Cannot read the password securely. Use a terminal or --password-file PATH."
        ) from None
    if not password or any(ord(char) < 32 or ord(char) == 127 for char in password):
        raise SystemExit("Supply a single nonempty password without control characters.")
    return password


def spki(cert):
    # Use Node's X.509 parser from the existing project toolchain.
    code = """
        const {X509Certificate, createHash} = require("node:crypto");
        const key = new X509Certificate(require("node:fs").readFileSync(0)).publicKey;
        const der = key.export({type: "spki", format: "der"});
        process.stdout.write(createHash("sha256").update(der).digest("base64"));
    """
    return subprocess.check_output(
        ["node", "-e", code], input=cert, stderr=subprocess.DEVNULL, timeout=10
    ).decode("ascii")


def probe(ip, port, cert, path, expected, session=None, timeout=10):
    # DHCP can change the address recorded in the self-signed certificate.
    # Compare the exact DER bytes on this socket before sending any HTTP data.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    conn = http.client.HTTPSConnection(ip, port, context=context, timeout=timeout)
    try:
        conn.connect()
        if conn.sock.getpeercert(binary_form=True) != cert:
            raise SystemExit(
                f"Certificate mismatch on port {port}. No credentials sent on this connection."
            )
        headers = {"Cookie": f"{COOKIE}={session}"} if session else {}
        if path != "/test":
            conn.request("GET", path, headers=headers)
        else:
            conn.request(
                "POST",
                path,
                b"{}",
                {
                    **headers,
                    "Origin": "https://foreign.invalid",
                    "Content-Type": "application/json",
                },
            )
        status = conn.getresponse().status
        if status != expected:
            raise SystemExit(f"{path} expected HTTP {expected}, received {status}")
    finally:
        conn.close()


def check_redirect(ip):
    """Port 80 must never accept credentials or serve the login form."""
    for method, path in (("GET", "/"), ("HEAD", "/"), ("POST", "/bridge-login")):
        conn = http.client.HTTPConnection(ip, 80, timeout=10)
        try:
            conn.request(method, path)
            reply = conn.getresponse()
            if reply.getheader("Set-Cookie") or reply.read(1):
                raise SystemExit("Port 80 returned a response body or cookie")
            if method == "POST":
                if reply.status != 405 or reply.getheader("Location"):
                    raise SystemExit("Plain HTTP accepted or redirected a login request")
            elif reply.status != REDIRECT_STATUS or reply.getheader("Location") != f"https://{ip}/":
                raise SystemExit(f"Unexpected HTTP {method} redirect")
        finally:
            conn.close()


def screenshot(page, folder, name):
    if folder is None:
        return
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    # The onboarding page displays network keys in ordinary text fields.
    mask = page.locator(
        "input:visible, textarea:visible, select:visible, [role=alert]:visible, "
        "#facts dd:visible, #logs:visible, #message:visible, #network dd:visible, #radios:visible, "
        "#ipv4Pending:visible, #localAddress:visible, #build:visible, #ipValue:visible, "
        "#hostValue:visible, #localName:visible, #zoneValue:visible, #clock:visible"
    )
    page.screenshot(path=folder / f"{name}.png", mask=[mask], mask_color="#64748b")


def persistence_check(page, dashboard, before):
    """Only alter the dashboard topic on a fresh setup. Never submit the native form."""
    from playwright.sync_api import expect

    first, second = "zigbee2mqtt", "bridge_persistence_test"
    expected, replacement = (first, second) if before else (second, first)
    visit(page, "diagnostics")
    expect(page.locator("#diskLabel")).to_have_text("Persistent data")
    visit(page, "mqtt")
    expect(page.locator("#settings [name=local]")).to_be_checked()
    visit(page, "gateway")
    expect(page.locator("#saveStorage")).to_contain_text("survive reboot")
    expect(page.locator("[name=mode]")).to_have_value("setup")
    expect(page.locator("[name=topic]")).to_have_value(expected)
    page.locator("[name=topic]").fill(replacement)
    with page.expect_response(dashboard + "/apply") as response:
        page.locator("#apply").click()
    if response.value.status != 200:
        raise SystemExit("Saving the temporary gateway topic failed")
    page.reload()
    expect(page.locator("[name=topic]")).to_have_value(replacement)
    visit(page, "overview")
    expect(page.locator("#phase")).to_have_text("Setup ready", timeout=60000)
    if before:
        def confirm_restart(dialog):
            if dialog.type == "confirm" and dialog.message == "Restart the bridge now? Both web apps will disconnect.":
                dialog.accept()
            else:
                dialog.dismiss()

        page.once("dialog", confirm_restart)
        with page.expect_response(dashboard + "/reboot") as restart:
            page.get_by_role("button", name="Restart bridge", exact=True).click()
        if restart.value.status != 200:
            raise SystemExit("Orderly reboot request failed")


def check_settings(settings):
    serial = settings["serial"]
    frontend = settings["frontend"]
    if (
        serial.get("adapter") != "ember"
        or serial.get("port") != "/dev/ttyS8"
        or serial.get("baudrate") != 115200
        or serial.get("rtscts") is not False
        or settings["mqtt"].get("server") != "mqtt://127.0.0.1:1883"
        or frontend.get("enabled") is not True
        or frontend.get("host") != "127.0.0.1"
        or frontend.get("port") != 8080
    ):
        raise SystemExit("Unexpected coordinator, broker or frontend settings")


def running_frontend(context, link, z2m, version):
    """Observe retained messages on Windfront's own authenticated socket."""
    from playwright.sync_api import expect

    messages = {}
    topics = {"bridge/state", "bridge/info", "bridge/devices"}

    def observe(socket):
        url = urlsplit(socket.url)
        if (url.scheme, url.netloc, url.path) != ("wss", urlsplit(z2m).netloc, "/api"):
            socket.close()
            return
        server = socket.connect_to_server()
        # A frontend command would publish to MQTT. This test is read-only.
        socket.on_message(lambda _: None)

        def receive(frame):
            try:
                message = json.loads(frame)
                if message.get("topic") in topics:
                    messages[message["topic"]] = message["payload"]
            except (ValueError, KeyError, AttributeError, TypeError):
                messages["invalid"] = True
            socket.send(frame)

        server.on_message(receive)

    context.route_web_socket("**/*", observe)
    with context.expect_page() as popup:
        link.click()
    frontend = popup.value
    expect(frontend).to_have_url(re.compile(re.escape(z2m) + r"/(?:#.*)?$"))
    expect(frontend.locator("#root")).to_be_visible(timeout=45000)
    deadline = time.monotonic() + 40
    while not topics.issubset(messages) and time.monotonic() < deadline:
        frontend.wait_for_timeout(100)
    if not topics.issubset(messages) or "invalid" in messages:
        raise SystemExit("Authenticated WebSocket did not deliver the expected bridge messages")
    if messages["bridge/state"].get("state") != "online":
        raise SystemExit("Zigbee2MQTT is offline")
    info = messages["bridge/info"]
    if info.get("permit_join") is not False:
        raise SystemExit("Expected a closed Zigbee pairing window")
    if info.get("version") != version or info["coordinator"]["type"] != "EmberZNet":
        raise SystemExit("Unexpected Zigbee2MQTT version or coordinator")
    coordinator = [d for d in messages["bridge/devices"] if d.get("type") == "Coordinator"]
    if len(coordinator) != 1 or coordinator[0]["ieee_address"] != info["coordinator"]["ieee_address"]:
        raise SystemExit("Zigbee coordinator missing or inconsistent")
    config = info["config"]
    check_settings(config)
    if (
        "network_key" in config["advanced"]
        or "password" in config["mqtt"]
        or "auth_token" in config["frontend"]
    ):
        raise SystemExit("Sensitive fields in bridge information")
    devices = frontend.locator('#root a[href="#/devices"]:visible').first
    expect(devices).to_be_visible()
    devices.click()
    expect(frontend).to_have_url(z2m + "/#/devices")
    frontend.locator('#root a[href="#/"]:visible').first.click()
    expect(frontend).to_have_url(z2m + "/#/")
    # Never save the live frontend or frame contents. They identify devices.
    frontend.close()
    return frozenset((d.get("type"), d.get("ieee_address")) for d in messages["bridge/devices"])


def browse(pw, ip, cert, password, screenshots, persistence=None, running=False, wifi=False, observe=None):
    from playwright.sync_api import expect

    dashboard = f"https://{ip}"
    entry = f"http://{ip}/"
    z2m = f"https://{ip}:8080"
    browser = pw.chromium.launch(
        headless=True,
        args=[
            "--ignore-certificate-errors-spki-list=" + spki(cert),
            "--no-proxy-server",
        ],
    )
    context = browser.new_context(
        service_workers="block",
        accept_downloads=False,
        viewport={"width": 1280, "height": 960},
    )
    context.set_default_timeout(20000)
    posts = {"/bridge-login", "/test"}
    if persistence:
        posts.add("/apply")
    if persistence == "before":
        posts.add("/reboot")

    def allow(route):
        req = route.request
        url = urlsplit(req.url)
        origin = f"{url.scheme}://{url.netloc}"
        if req.method == "GET" and (origin in (dashboard, z2m) or req.url == entry):
            route.continue_()
        elif (
            req.method == "POST"
            and origin == dashboard
            and (
                url.path in posts
                or (url.path == "/radio" and req.post_data == '{"action":"scan"}')
            )
        ):
            route.continue_()
        else:
            route.abort()

    context.route("**/*", allow)
    page = context.new_page()
    errors = []
    context.on("weberror", lambda _: errors.append(True))
    stage = "dashboard navigation"
    logged_in = False
    try:
        response = page.goto(entry)
        expect(page).to_have_url(dashboard + "/")
        if not response or response.status != 200:
            raise SystemExit("Dashboard login page unavailable")
        source = response.request.redirected_from
        if (
            source is None or source.url != entry or source.redirected_from is not None
            or source.response().status != REDIRECT_STATUS
        ):
            raise SystemExit("Browser did not follow the HTTP redirect to the dashboard")
        stage = "dashboard login"
        login = page.locator('form[action="/bridge-login"]')
        # A listener can have a lease before the password service is ready.
        # Let the built-in wait page finish without resubmitting credentials.
        if page.locator('meta[http-equiv="refresh"]').count():
            stage = "password service startup"
            expect(login).to_be_visible(timeout=30000)
            stage = "dashboard login"
        if not login.count():
            raise SystemExit("Sign-in form unavailable. Complete physical owner enrollment first.")
        login.locator("input[name=password]").fill(password)
        login.locator("button[type=submit]").click()
        logged_in = True
        expect(page.locator("#phase")).to_have_text(
            "Running" if running else "Setup ready", timeout=30000
        )
        active(page, "overview")
        expect(page.locator("#lab")).to_contain_text("Wi-Fi" if wifi else "Ethernet")
        version = page.evaluate("""async () => (await (await fetch('/status')).json()).version""")
        if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
            raise SystemExit("Invalid Zigbee2MQTT version")
        expect(page.locator("#version")).to_contain_text("Zigbee2MQTT " + version)
        expect(page.locator('link[rel="icon"]')).to_have_attribute("href", "/soliobridge.png")
        expect(page.locator("header .mark")).to_have_attribute("src", "/soliobridge.png")
        stage = "restart availability"
        persistent = page.evaluate("""async () => (await (await fetch('/status')).json()).persistent""")
        if not isinstance(persistent, bool) or ((running or persistence) and not persistent):
            raise SystemExit("Unexpected gateway storage")
        restart = page.get_by_role("button", name="Restart bridge", exact=True)
        expect(restart).to_be_enabled(enabled=persistent)
        expect(page.locator("#ramWarning")).to_be_visible(visible=not persistent)
        stage = "shared session and foreign-origin protection"
        cookies = [c for c in context.cookies(dashboard) if c["name"] == COOKIE]
        if (
            len(cookies) != 1
            or not cookies[0]["secure"]
            or not cookies[0]["httpOnly"]
            or cookies[0] not in context.cookies(z2m)
            or cookies[0] in context.cookies(entry)
        ):
            raise SystemExit("Expected one Secure HttpOnly session shared across HTTPS ports")
        probe(ip, 443, cert, "/test", 403, cookies[0]["value"])
        probe(ip, 443, cert, "/status", 200, cookies[0]["value"])
        if observe:
            stage = "authenticated network status"
            sample = page.evaluate("""async () => {
                const reply = await fetch('/status', {cache:'no-store'});
                const { build, persistent, uptime, radio } = await reply.json();
                const { connected, security, ip, setup } = radio.wifi;
                return { build, persistent, uptime, connected, security, ip, setup,
                  device:reply.headers.get('X-Bridge-Interface'), links:radio.network.links, ipv4:radio.ipv4 };
            }""")
            sample["boot"] = time.monotonic() - sample["uptime"]

        for tab in ("network", "general", "bluetooth", "panel", "security", "backup", "diagnostics",
                    "activity", "updates", "gateway", "mqtt", "overview"):
            stage = f"dashboard {tab} tab"
            visit(page, tab)
            if tab == "network":
                expect(page.locator("#wifiIP" if wifi else "#wiredAddress")).to_have_text(ip)
                if page.locator("#radios").is_visible():
                    for control in ("wifiEnabled", "wifiStatus"):
                        expect(page.locator("#" + control)).to_be_visible()
                    expect(page.locator("#apNotice")).to_be_hidden()
                expect(page.locator("#btEnabled")).to_be_hidden()
                expect(page.locator("#save")).to_be_hidden()
                if observe:
                    check_links(page, sample["links"], sample["security"])
            if tab == "general":
                expect(page.locator("#localNetwork")).to_be_visible()
            if tab == "bluetooth":
                expect(page.locator("#btStatus")).to_be_visible()
            if tab == "updates":
                expect(page.locator("#updateZigbee")).to_be_hidden()
                expect(page.locator("#build")).to_have_text(re.compile(r"^v[0-9]+[.][0-9]+[.][0-9]+$"))
            if tab == "diagnostics":
                if running:
                    expect(page.locator("#diskLabel")).to_have_text("Persistent data")
                stage = "Bridge-MT chip temperature"
                expect(page.locator("#temp")).to_be_visible(timeout=10000)
                expect(page.locator("#temp .line")).to_have_text("Chip temperature")
                expect(page.locator("#temp b")).to_have_text(re.compile(r"^-?\d{1,3} °C$"))
                expect(page.locator("#temp small")).to_have_text("SigmaStar SSD2355")
            if running and tab == "backup":
                expect(page.locator("#restore")).to_be_enabled()
            if running and tab == "panel":
                stage = "light, button and speaker readiness"
                expect(page.locator("#panel")).to_be_visible()
                expect(page.locator("#panelCount")).to_have_text(re.compile(r"^\d+$"))
                for control in ("cycle", "light", "feedback", "volume"):
                    expect(page.locator("#" + control)).to_be_enabled(timeout=10000)
                level = int(page.locator("#volume").input_value())
                assert 0 <= level <= 100
                expect(page.locator("#level")).to_have_text(f"{level} %")
                expect(page.locator("#panelSpeaker")).to_have_text("Speaker ready" if level else "Muted")
                expect(page.locator("#beep")).to_be_enabled(enabled=level > 0)
                light = page.locator("#light").is_checked()
                expect(page.locator("#panelLed")).to_have_text(
                    "Green · Running" if light else "Off"
                )
            if tab == "gateway":
                expect(page.locator("#updateZigbee")).to_be_visible(visible=persistent)
                # Completing native onboarding can leave the manager in setup
                # mode while the live frontend reports a running coordinator.
                expect(page.locator("[name=mode]")).to_have_value(
                    re.compile(r"^(standalone|setup)$") if running else "setup"
                )
                if running:
                    expect(page.locator("[name=mode] option:checked")).to_have_text(
                        re.compile(r"^(Standalone Zigbee2MQTT|Saved Zigbee2MQTT configuration)$")
                    )
                expect(page.locator("#test")).to_be_hidden()
            if tab == "mqtt":
                stage = "local MQTT test"
                expect(page.locator("[name=local]")).to_be_checked()
                with page.expect_response(dashboard + "/test") as result:
                    page.locator("#test").click()
                if result.value.status != 200:
                    raise SystemExit("Local MQTT test failed")
                expect(page.locator("#message")).to_have_text(
                    "Broker accepted the connection."
                )
                expect(restart).to_be_enabled(enabled=persistent)
        screenshot(page, screenshots, "dashboard")

        stage = "Zigbee2MQTT frontend" if running else "Zigbee2MQTT onboarding"
        link = page.locator("#open")
        expect(link).to_have_attribute("href", z2m + "/")
        if running:
            devices = running_frontend(context, link, z2m, version)
            if observe:
                observe(sample, devices)
        else:
            with context.expect_event("response", lambda r: r.url == z2m + "/data") as data:
                with context.expect_page() as popup:
                    link.click()
            setup = popup.value
            expect(setup).to_have_url(z2m + "/")
            if data.value.status != 200:
                raise SystemExit("Authenticated onboarding data unavailable")
            form = data.value.json()
            if form.get("page") != "form":
                raise SystemExit("Expected the onboarding setup form")
            check_settings(form["settings"])
            expect(
                setup.get_by_role("heading", name="Zigbee2MQTT Onboarding")
            ).to_be_visible()
            expect(setup.get_by_role("heading", name="Coordinator/Adapter")).to_be_visible()
            expect(setup.locator("select").first).to_be_visible()
            screenshot(setup, screenshots, "onboarding")
            setup.close()
        if errors:
            raise SystemExit("Browser reported a script error")

        if persistence:
            stage = "persistent gateway settings " + persistence + " reboot"
            persistence_check(page, dashboard, persistence == "before")
            if persistence == "before":
                logged_in = False  # The bridge is restarting. Its sessions are in RAM.
                return

        stage = "sign out"
        page.locator('a[href="/bridge-logout"]').click()
        expect(page.locator("input[name=password]")).to_be_visible()
        if any(c["name"] == COOKIE for c in context.cookies([dashboard, z2m])):
            raise SystemExit("Session cookie remained after sign out")
        logged_in = False
        # Also require server-side revocation, independent of browser deletion.
        probe(ip, 443, cert, "/status", 401, cookies[0]["value"])
        probe(ip, 8080, cert, "/data", 401, cookies[0]["value"])
    except Exception as exc:
        # Playwright call logs can include passwords or page contents.
        raise SystemExit(f"Failed during {stage} ({type(exc).__name__})") from None
    finally:
        if logged_in:
            try:
                page.goto(dashboard + "/bridge-logout", timeout=5000)
            except Exception:
                pass
        browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ip", type=ipaddress.IPv4Address)
    parser.add_argument(
        "--access",
        type=Path,
        required=True,
        help="folder containing the pinned bridge cert.pem",
    )
    parser.add_argument(
        "--screenshots", type=Path, help="optional masked dashboard and setup images"
    )
    parser.add_argument(
        "--password-file", type=Path, metavar="PATH",
        help="read the enrolled password from a private UTF-8 file instead of prompting",
    )
    parser.add_argument(
        "--wifi", action="store_true",
        help="test a connected station IP, which does not expose wired boot status",
    )
    trial = parser.add_mutually_exclusive_group()
    trial.add_argument(
        "--running", action="store_true",
        help="check the live Zigbee2MQTT frontend and panel without changing settings",
    )
    trial.add_argument(
        "--before-reboot", action="store_const", const="before", dest="persistence",
        help="on a fresh persistent setup, save a test topic and request a clean reboot",
    )
    trial.add_argument(
        "--after-reboot", action="store_const", const="after", dest="persistence",
        help="verify the test topic after reboot and restore the original default",
    )
    args = parser.parse_args()
    from playwright.sync_api import sync_playwright

    ip = str(args.ip)
    cert = ssl.PEM_cert_to_DER_cert(
        (args.access / "cert.pem").read_text(encoding="ascii")
    )
    probe(ip, 443, cert, "/status", 401)
    check_redirect(ip)
    probe(ip, 8080, cert, "/data", 401)
    if not args.wifi:
        kind, _ = check(ip)  # two matching health samples with increasing uptime
        if kind != "custom":
            raise SystemExit("Custom boot unconfirmed")
        print("Two wired health samples passed.", flush=True)
    print("Certificate pins and anonymous access checks passed.", flush=True)
    os.environ.pop("DEBUG", None)
    password = read_password(args.password_file)
    with sync_playwright() as pw:
        browse(pw, ip, cert, password, args.screenshots, args.persistence, args.running, args.wifi)
    print("HTTP redirect and shared login on HTTPS 443 and 8080 passed.")
    if args.running:
        print(
            "Dashboard, panel readiness, local MQTT, Zigbee2MQTT WebSocket, "
            "Ember coordinator, closed pairing and sign out passed."
        )
        return
    if args.persistence == "before":
        print("Test topic saved. Reboot requested. Wait for startup, then run with --after-reboot.")
        return
    if args.persistence == "after":
        print("Test topic persisted. Default topic restored.")
    print(
        "Dashboard login, navigation, origin check, local MQTT, Zigbee2MQTT setup and sign out passed."
    )


if __name__ == "__main__":
    main()
