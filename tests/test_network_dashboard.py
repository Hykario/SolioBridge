"""Chromium with every request intercepted. No real network or device."""

import base64
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit

from _dashboard import BOARD_TABS, LAB_TABS, active, check_links, layout, sidebar, visit
from test_dashboard import check_lab


ROOT = Path(__file__).resolve().parents[1] / "linux"

# Synthetic Matter payload MT:Y.K90AFN00KA0648G00, paired with manual code 34970112332.
PAIRING_QR = bin(int("1fc57f82520dd5576e94bb7495d82720ff55fc02c01df5c444ed2a3a"
                     "b217161b8751a005c2ff75b60b00b751ccba65b5d65360b8dffd525", 16))[2:]


def restart(page):
    """Intercept the power control locally, including offline and busy transitions."""
    from playwright.sync_api import expect

    calls = []

    def reboot(route):
        assert route.request.method == "POST" and route.request.post_data_json == {}
        calls.append(route.request.url)
        if len(calls) == 1:
            return route.fulfill(status=409, json="Another operation is in progress")
        return route.fulfill(json="Rebooting")

    page.route("**/reboot", reboot)
    page.route("**/test", lambda r: r.fulfill(json="Broker accepted the connection."))
    page.goto("https://soliobridge.local/")
    button, reason = page.locator("#reboot"), page.locator("#rebootReason")
    expect(button).to_be_enabled()
    expect(button).to_have_accessible_name("Restart bridge")
    expect(button).to_have_css("opacity", "1")
    expect(reason).to_be_hidden()
    expect(page.locator("#ramWarning")).to_be_hidden()
    page.route("**/status", lambda r: r.fulfill(status=503))
    page.evaluate("refresh()")
    expect(button).to_be_disabled()
    expect(reason).to_be_visible()
    expect(button).to_have_accessible_description("Reconnect to restart the bridge.")
    page.unroute("**/status")
    page.evaluate("refresh()")
    expect(button).to_be_enabled()
    # Check immediately when the action settles. Waiting for the next poll
    # would conceal a stale disabled flag left behind by its status refresh.
    assert button.evaluate("""async b => {
        const request = action("test", data());
        const during = b.disabled;
        await request;
        return [during, b.disabled];
    }""") == [True, False]

    confirmations = []

    def confirm(dialog):
        confirmations.append(dialog.message)
        if len(confirmations) == 1:
            dialog.dismiss()
        else:
            dialog.accept()

    page.on("dialog", confirm)
    button.click()
    assert not calls
    expect(button).to_be_enabled()
    button.click()
    expect(page.locator("#message")).to_have_text("Another operation is in progress")
    expect(button).to_be_enabled()
    expect(reason).to_be_hidden()
    button.click()
    expect(reason).to_have_text("Restarting bridge…")
    page.evaluate("refresh()")
    expect(button).to_be_disabled()
    assert confirmations == ["Restart the bridge now? Both web apps will disconnect."] * 3
    assert calls == ["https://soliobridge.local/reboot"] * 2


def navigation(page):
    """Search aliases must work from both the fixed and mobile sidebar."""
    from playwright.sync_api import expect

    active(page, "overview")
    logo = "/soliobridge.png"
    expect(page.locator('link[rel="icon"]')).to_have_attribute("href", logo)
    for selector in (".brand .mark", "header .mark"):
        mark = page.locator(selector)
        expect(mark).to_have_attribute("src", logo)
        assert mark.evaluate("async image => {await image.decode(); return image.naturalWidth}") == 192
    expect(page.locator(".device image")).to_have_attribute("href", logo)
    expect(page.locator("#ipValue")).to_have_text("192.0.2.10")
    expect(page.locator("#hostValue")).to_have_text("soliobridge.local")
    expect(page.locator("#open")).to_have_attribute("href", "https://soliobridge.local:8080/")
    tabs = page.locator("[data-tab]").evaluate_all("nodes => nodes.map(n => n.dataset.tab)")
    assert sorted(tabs) == sorted(BOARD_TABS + LAB_TABS)
    duplicates = page.locator("[id]").evaluate_all(
        "nodes => nodes.map(n => n.id).filter((id, i, all) => all.indexOf(id) !== i)"
    )
    assert not duplicates, duplicates
    for width in (1280, 390):
        page.set_viewport_size(dict(width=width, height=800))
        sidebar(page)
        search = page.locator("#search")
        search.fill("no-such-setting")
        expect(page.locator("#noMatch")).to_be_visible()
        search.press("Escape")
        expect(search).to_have_value("")
        expect(page.locator("#noMatch")).to_be_hidden()
        for alias, wanted, hidden in [("WPA3", "network", "gateway"), ("Zigbee", "gateway", "panel")]:
            search.fill(alias)
            expect(page.locator(f'[data-tab="{wanted}"]')).to_be_visible()
            expect(page.locator(f'[data-tab="{hidden}"]')).to_be_hidden()
        search.fill("WPA3")
        page.click('[data-tab="network"]')
        active(page, "network")
        expect(page.locator("#btEnabled")).to_be_hidden()
        expect(page.locator("#localNetwork")).to_be_hidden()
        expect(page.locator("#save")).to_be_hidden()
        expect(page.locator("#wifiSsid")).to_be_visible()
        visit(page, "overview")
        page.click('#overview [data-go="backup"]')
        active(page, "backup")
        expect(page.locator("#restore")).to_be_enabled()
        files = page.locator("#backupPage details")
        if not files.evaluate("element => element.open"):
            files.locator("summary").click()
        expect(files.locator("dt")).to_have_text(
            ["configuration.yaml", "database.db", "coordinator_backup.json", "state.json"]
        )
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.go_back()
        active(page, "overview")
    # Keyboard shortcuts must also open the compact sidebar.
    page.keyboard.press("Control+k")
    expect(search).to_be_focused()
    search.fill("admin")
    search.press("Enter")
    active(page, "security")
    page.click("#adminBtn")
    page.fill("#credentials [name=current]", "discard this draft")
    page.click("#back")
    active(page, "overview")
    expect(page.locator("#credentials [name=current]")).to_have_value("")


def gateway(page, requests):
    """Editing a different page must keep unsaved fields on the shared form."""
    from playwright.sync_api import expect

    visit(page, "gateway")
    expect(page.locator("#test")).to_be_hidden()
    expect(page.locator("#apply")).to_be_visible()
    page.fill("#settings [name=topic]", "")
    page.click('#gateway [data-go="mqtt"]')
    active(page, "mqtt")
    page.click("#apply")
    active(page, "gateway")
    expect(page.locator("#settings [name=topic]")).to_be_focused()
    assert not requests
    page.fill("#settings [name=topic]", "desk")
    visit(page, "mqtt")
    expect(page.locator("[name=topic]")).to_be_hidden()
    expect(page.locator("#apply")).to_be_visible()
    page.uncheck("#settings [name=local]")
    page.fill("#settings [name=server]", "mqtt://192.0.2.2:1883")
    page.click("#test")
    expect(page.locator("#message")).to_have_text("Broker accepted the connection.")
    visit(page, "gateway")
    expect(page.locator("[name=topic]")).to_have_value("desk")
    page.click("#apply")
    expect(page.locator("#message")).to_have_text("Settings saved.")
    visit(page, "mqtt")
    page.check("#settings [name=local]")
    with page.expect_response("**/apply"):
        page.click("#apply")
    assert [path for path, _ in requests] == ["/test", "/apply", "/apply"]
    for _, data in requests:
        assert data["mode"] == "standalone" and "reopenSetup" not in data
        assert data["topic"] == "desk" and data["server"] == "mqtt://192.0.2.2:1883"
    assert [data["local"] for _, data in requests] == [False, False, True]


def installed_gateway(page, state):
    """A missing configuration must direct the owner to recovery and keep setup unavailable."""
    from playwright.sync_api import expect

    state["phase"] = "Configuration error"
    page.goto("https://soliobridge.local/")
    expect(page.locator("#phase")).to_have_text("Configuration error")
    expect(page.locator("#open")).to_be_hidden()
    expect(page.locator("#gatewayError")).to_contain_text("Activity log")
    visit(page, "gateway")
    expect(page.locator("#gatewayError")).to_contain_text("restore a matching backup")
    expect(page.locator("#detail")).to_be_hidden()
    expect(page.locator("[name=mode]")).to_be_hidden()
    expect(page.locator("[name=mode] option")).to_have_count(1)
    expect(page.locator("[name=mode]")).to_have_value("standalone")
    state["phase"] = "Running"
    page.evaluate("refresh()")
    expect(page.locator("#gatewayError")).to_be_hidden()
    expect(page.locator("#open")).to_be_visible()
    expect(page.locator("#detail")).to_be_visible()
    expect(page.locator("#detail")).to_contain_text("saved network")
    expect(page.locator("#detail")).to_contain_text("only the settings you change")


def matter_list(page, german=False):
    """Search the full inventory by name, translated type and source at both widths."""
    from playwright.sync_api import expect

    labels = (["Schaltbare Leuchte", "Dimmbare Leuchte", "Farbleuchte", "Kontaktsensor",
               "Belegungssensor", "Lichtsensor"] if german else
              ["On/off light", "Dimmable light", "Color light", "Contact sensor",
               "Occupancy sensor", "Light sensor"])
    filters = page.locator("#matterFilters button")
    expect(filters).to_have_text(["Alle 17", "Geteilt 17", "Verfügbar 0"] if german else
                                 ["All 17", "Shared 17", "Available 0"])
    filters.first.click()
    search = page.locator("#matterSearch")
    rows = page.locator("#matterDevices .matter-row")
    search.fill("studio")
    expect(rows).to_have_count(6)
    assert sorted(rows.locator(".matter-type").all_text_contents()) == sorted(labels)
    assert sorted(rows.locator("bdi").all_text_contents()) == [f"Studio {i}" for i in range(3, 9)]
    viewport = page.viewport_size
    for width in (320, 1280):
        page.set_viewport_size(dict(width=width, height=920))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width, labels)
        expect(rows.last.get_by_role("switch")).to_be_visible()
    page.set_viewport_size(viewport)
    search.fill(labels[3])
    expect(rows).to_have_count(1)
    expect(rows.locator("bdi")).to_have_text("Studio 6")
    search.fill("zigbee2mqtt")
    expect(rows).to_have_count(6)
    expect(rows.first).to_contain_text("Zigbee2MQTT")
    search.fill("bthome")
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text("BTHome")
    search.fill("ZG-101ZL")
    expect(rows.locator(".matter-type")).to_have_text("Taster" if german else "Smart button")


def matter_panel(page, state, sensors, device):
    """Share Zigbee devices without Bluetooth, then exercise a mixed inventory and pairing."""
    from playwright.sync_api import expect

    visit(page, "matter")
    status = page.locator("#matterState")
    expect(page.locator("#matter").get_by_text("accepts Matter developer devices")).to_be_visible()
    integration = state["sensors"]
    bt = state["radio"]["bluetooth"].pop("bthome")
    integration.update(available=False, installed=False, options=[],
                       reason="This firmware does not include Matter. Install a system update with Matter.")
    page.evaluate("refresh()")
    expect(status).to_contain_text("system update with Matter")
    expect(page.locator('#matter [data-go="updates"]')).to_be_visible()
    state["config"]["local"] = False
    integration.update(installed=True, reason="Enable “Run Mosquitto on this gateway” in MQTT broker settings and save.")
    page.evaluate("refresh()")
    expect(status).to_contain_text("Run Mosquitto")
    page.click('#matter [data-go="mqtt"]')
    active(page, "mqtt")
    state["config"]["local"] = True
    integration.update(available=True, reason="")
    page.evaluate("refresh()")
    visit(page, "matter")
    expect(status).to_contain_text("No compatible devices")
    expect(page.locator("#matterList")).to_be_hidden()
    expect(page.locator('#matter [data-go="gateway"]')).to_be_visible()
    expect(page.locator('#matter [data-go="bluetooth"]')).to_be_visible()
    button = dict(id="z-0000000000000002-button", type="button", name="ZG-101ZL", source="Zigbee2MQTT")
    integration.update(options=[device, button])
    page.evaluate("refresh()")
    expect(page.locator("#matterList")).to_be_visible()
    search = page.locator("#matterSearch")
    expect(search).to_have_attribute("type", "search")
    filters = page.locator("#matterFilters button")
    expect(filters).to_have_text(["All 2", "Shared 0", "Available 2"])
    expect(filters.first).to_have_attribute("aria-pressed", "true")
    rows = page.locator("#matterDevices .matter-row")

    def switch(item):
        return page.locator(f'#matterDevices input[role=switch][value="{item["id"]}"]')

    expect(switch(device)).not_to_be_checked()
    # A rejected save must not leave the switch on or lose keyboard focus.
    page.route("**/radio", lambda route: route.fulfill(status=409, json="Check the Matter selection."), times=1)
    switch(device).press("Space")
    expect(page.locator("#message")).to_have_text("Check the Matter selection.")
    expect(switch(device)).not_to_be_checked()
    expect(switch(device)).to_be_focused()
    expect(filters.nth(1)).to_have_text("Shared 0")
    # Keep controls locked until the first status response after the save.
    locked = []

    def check_refresh(route):
        if integration["selected"]:
            locked.append(switch(device).is_disabled())
        route.fallback()

    page.route("**/status", check_refresh)
    switch(device).press("Space")
    expect(filters.nth(1)).to_have_text("Shared 1")
    page.unroute("**/status", check_refresh)
    assert locked and locked[0]
    expect(switch(device)).to_be_checked()
    expect(switch(device)).to_be_focused()
    expect(rows.filter(has_text="Test").locator(".matter-type")).to_have_text("Switch")
    # A replacement with the same friendly name must be distinguishable.
    other = dict(device, id="z-00000000000000ff-switch")
    integration["options"].append(other)
    page.evaluate("refresh()")
    expect(switch(device)).to_have_accessible_name("Share Test · 0000000000000001 Switch Zigbee2MQTT")
    expect(switch(other)).to_have_accessible_name("Share Test · 00000000000000ff Switch Zigbee2MQTT")
    integration["options"].remove(other)
    page.evaluate("refresh()")
    switch(button).click()
    expect(filters.nth(1)).to_have_text("Shared 2")
    row = rows.filter(has_text="ZG-101ZL")
    expect(row.locator("bdi")).to_have_text("ZG-101ZL")
    expect(row.locator("small")).to_have_text("Waiting for a button press")
    switch(button).focus()
    for count, (press, label) in enumerate([("single", "Single press"), ("single", "Single press"),
                                            ("double", "Double press"), ("hold", "Long press")], 1):
        integration["selected"][1].update(press=press, count=count)
        page.evaluate("refresh()")
        suffix = "event" if count == 1 else "events"
        expect(row.locator("small")).to_have_text(f"Last action · {label} · {count} {suffix}")
        expect(switch(button)).to_be_focused()
    expect(status).to_contain_text("Starting Matter")
    expect(page.locator("#matterPair")).to_be_hidden()
    state["radio"]["bluetooth"]["bthome"] = bt
    kinds = ["light", "dimmable", "color", "contact", "occupancy", "illuminance"]
    integration["selected"].extend(dict(id=f"z-{i:016x}-{kind}", type=kind, name=f"Studio {i}", source="Zigbee2MQTT")
                                   for i, kind in enumerate(kinds, 3))
    integration["selected"].append(dict(id="b-00005E005355-temperature", type="temperature",
                                        name="BTHome 00005E005355", source="BTHome"))
    integration["selected"].extend(dict(id=f"z-{i:016x}-switch", type="switch", name=f"Test {i}", source="Zigbee2MQTT")
                                   for i in range(10, 17))
    last = dict(id="z-0000000000000011-switch", type="switch", name="Test 17", source="Zigbee2MQTT")
    integration.update(options=[last])
    page.evaluate("refresh()")
    expect(filters).to_have_text(["All 17", "Shared 16", "Available 1"])
    expect(rows).to_have_count(6)
    expect(page.locator("#matterPrev")).to_be_disabled()
    first_page = rows.locator("bdi").all_text_contents()
    page.click("#matterNext")
    expect(rows).to_have_count(6)
    assert not set(first_page).intersection(rows.locator("bdi").all_text_contents())
    page.click("#matterNext")
    expect(rows).to_have_count(5)
    expect(page.locator("#matterRange")).to_contain_text("17")
    expect(page.locator("#matterNext")).to_be_disabled()
    page.click("#matterPrev")
    expect(rows).to_have_count(6)
    filters.nth(1).click()
    expect(filters.nth(1)).to_have_attribute("aria-pressed", "true")
    expect(rows.locator("input:checked")).to_have_count(6)
    filters.last.click()
    expect(filters.last).to_have_attribute("aria-pressed", "true")
    expect(rows).to_have_count(1)
    expect(rows.locator("bdi")).to_have_text("Test 17")
    expect(switch(last)).not_to_be_checked()
    filters.first.click()
    search.fill("Test 17")
    expect(rows).to_have_count(1)
    # A status poll can remove a match while the user is typing.
    integration.update(options=[])
    page.evaluate("refresh()")
    expect(search).to_have_value("Test 17")
    expect(rows).to_have_count(0)
    expect(page.locator("#matterEmpty")).to_be_visible()
    integration.update(options=[last])
    page.evaluate("refresh()")
    expect(page.locator("#matterEmpty")).to_be_hidden()
    switch(last).press("Space")
    expect(filters.nth(1)).to_have_text("Shared 17")
    expect(switch(last)).to_be_checked()
    switch(last).click()
    expect(filters.last).to_have_text("Available 1")
    expect(switch(last)).not_to_be_checked()
    filters.last.click()
    switch(last).press("Space")
    expect(filters.nth(1)).to_have_text("Shared 17")
    expect(page.locator("#matterEmpty")).to_be_visible()
    expect(filters.last).to_be_focused()
    filters.first.click()
    expect(switch(last)).to_be_checked()
    search.fill("")
    expect(rows).to_have_count(6)
    matter_list(page)
    search.fill("")
    integration.update(failed=True)
    page.evaluate("refresh()")
    page.click("#matterRetry")
    expect(status).to_have_text("Ready to pair")
    expect(page.locator("#matterPair")).to_be_visible()
    page.click("#matterPair")
    expect(status).to_contain_text("4:59")
    expect(page.locator("#matterCode")).to_have_text("34970112332")
    qr = page.get_by_role("img", name="Matter pairing QR code")
    expect(qr).to_be_visible()
    pixels = qr.evaluate("""canvas => {
        const ctx = canvas.getContext("2d");
        return Array.from({length:29}, (_, y) => Array.from({length:29}, (_, x) => {
            const [r,g,b,a] = ctx.getImageData(x*8+4, y*8+4, 1, 1).data;
            if (r !== g || g !== b || a !== 255) throw Error("Unexpected QR contrast");
            return r === 0 ? "1" : "0";
        }).join(""));
    }""")
    assert pixels == ["0" * 29] * 4 + ["0000" + PAIRING_QR[i:i+21] + "0000"
                                      for i in range(0, 441, 21)] + ["0" * 29] * 4
    integration.update(qr="")
    page.evaluate("refresh()")
    expect(qr).to_be_hidden()
    expect(page.locator("#matterCode")).to_be_visible()
    expect(status).to_contain_text("Enter the manual code")
    integration.update(qr=PAIRING_QR)
    page.evaluate("refresh()")
    expect(qr).to_be_visible()
    viewport = page.viewport_size
    page.set_viewport_size(dict(width=320, height=800))
    bounds = qr.bounding_box()
    assert 0 <= bounds["x"] and bounds["x"] + bounds["width"] <= 320
    assert bounds["width"] == bounds["height"]
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size(viewport)
    expect(page.locator("#matterPair")).to_be_hidden()
    expect(page.locator("#matterList")).to_be_hidden()
    page.click("#matterCancel")
    expect(page.locator("#matterCode")).to_have_text("")
    expect(qr).to_be_hidden()
    assert page.locator("#matterQr").evaluate(
        'c => c.getContext("2d").getImageData(0,0,c.width,c.height).data.every(x => x === 0)')
    expect(page.locator("#matterCancel")).to_be_hidden()
    expect(page.locator("#matterList")).to_be_visible()
    page.click("#matterPair")
    expect(page.locator("#matterCode")).to_be_visible()
    expect(qr).to_be_visible()
    integration.update(remaining=0, code="", qr="", paired=True)
    page.evaluate("refresh()")
    expect(status).to_have_text("Controller paired")
    expect(qr).to_be_hidden()
    expect(page.locator("#matterCode")).to_have_text("")
    expect(page.locator("#matterPair")).to_be_hidden()
    assert sensors[1:] == [dict(action="matter-add", id=device["id"]), dict(action="matter-add", id=button["id"]),
                           dict(action="matter-add", id=last["id"]), dict(action="matter-remove", id=last["id"]),
                           dict(action="matter-add", id=last["id"]), dict(action="matter-retry"),
                           dict(action="matter-pair"), dict(action="matter-cancel"), dict(action="matter-pair")]


def chip_temperature(page, state):
    """A missing chip reading must not leave the last temperature on screen."""
    from playwright.sync_api import expect

    visit(page, "diagnostics")
    tile = page.locator("#temp")
    expect(tile).to_be_visible()
    expect(tile.locator(".line")).to_have_text("Chip temperature")
    expect(tile.locator("b")).to_have_text("34 °C")
    expect(tile.locator("small")).to_have_text("SigmaStar SSD2355")
    for invalid, next_value in [({"temp": None}, 35), ({}, 36), ({"temp": "34"}, 37), ({"temp": False}, 34)]:
        del state["temp"]
        state.update(invalid)
        page.evaluate("refresh()")
        expect(tile).to_be_visible()
        expect(tile.locator("b")).to_have_text("— Unavailable")
        expect(page.locator("#cpu")).to_be_visible()
        expect(page.locator("#phase")).to_have_text("Running")
        state["temp"] = next_value
        page.evaluate("refresh()")
        expect(tile).to_be_visible()
        expect(tile.locator("b")).to_have_text(f"{next_value} °C")


def restricted_setup(page):
    """Direct hashes and the compact menu must not expose managed settings."""
    from playwright.sync_api import expect

    for width in (1280, 320):
        page.set_viewport_size(dict(width=width, height=720))
        page.goto("https://192.168.4.1/#backup")
        expect(page.locator("#apNotice")).to_be_visible()
        expect(page.locator("#wifiSsid")).to_be_visible()
        for tab in ("security", "activity", "overview"):
            page.evaluate("tab => location.hash = tab", tab)
            page.wait_for_function("location.hash === '#network'")
        expect(page.locator('[data-tab]:not([data-tab="network"]):visible')).to_have_count(0)
        for selector in ("#reboot", "#ramWarning", "#backup", "#credentials", "#btEnabled", "#matter", "#localNetwork",
                         "#wifiForget", "#wiredAddress", "#overview", "#logs", "#apply", "#checkUpdates"):
            expect(page.locator(selector)).to_be_hidden()
        page.select_option("#wifiSsid", index=1)
        expect(page.locator("#wifiPassword")).to_be_visible()
        page.fill("#wifiPassword", "synthetic input")
        with page.expect_request(lambda r: r.url.endswith("/radio") and
                                 r.post_data_json["action"] == "connect") as connect:
            page.click("#wifiConnect")
        assert connect.value.post_data_json == dict(action="connect", ssid="Lab", security="WPA3",
                                                    password="synthetic input")
        expect(page.locator("#wifiPassword")).to_have_value("")
        expect(page.locator("#wifiResult")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def verify():
    from playwright.sync_api import expect, sync_playwright

    links = {
        "eth0": dict(up=True, mac="00:00:5e:00:53:55", ipv4=["192.0.2.10"], ipv6=[]),
        "wlan0": dict(up=True, mac="00:00:5e:00:53:56", ipv4=["192.0.2.11"],
                      ipv6=["2001:db8:0:1:1111:2222:3333:4444", "fe80::a"]),
    }
    settings = dict(name="soliobridge", hostname="soliobridge", links=links, zone="UTC",
                    clock="2025-11-07 17:00:00 GMT", ntp="time.cloudflare.com", mdns=True, synced=False)
    networks = [dict(ssid="Lab", signal=-65, security=kind) for kind in ("WPA3", "WPA2")]
    wifi = dict(connected=True, available=True, enabled=True, security="WPA3", networks=networks,
                ssid="Lab", saved="Lab", ip="192.0.2.11", scanning=False)
    ipv4 = {dev: dict(mode="dhcp", address=info["ipv4"][0], prefix=24, dns="", gateway="")
            for dev, info in links.items()}
    ssh = dict(enabled=False, password=False, keys=[], revision="r0", listening=False)
    state = dict(
        config=dict(mode="standalone", local=True, port="/dev/ttyS8", topic="zigbee2mqtt",
                    server="mqtt://127.0.0.1:1883", network="dhcp", ha=True, user="",
                    address="10.0.2.15", dns="10.0.2.3"),
        radio=dict(lan=True, ssh=ssh, wifi=wifi, ipv4=ipv4, network=settings,
                   bluetooth=dict(devices=[], available=False, enabled=False)),
        uptime=350, board=True, phase="Running", storage=256, free=120, build="test", release="v1.2.0", persistent=True,
        cpu=2, total=512, available=260, temp=34, logs=["08:30:01  Starting"], manager=32, z2m=126, restarts=0,
        address="192.0.2.10", version="2.14.4", broker="Online", network="dhcp",
        panel=dict(light=True, feedback=True, key=True, presses=2, led=True, speaker=True, voice=True,
                   volume=100, color="green", reset="idle"),
    )
    saved, errors, sensors = [], [], []
    sensor = dict(address="00:00:5E:00:53:55", encrypted=True)
    nearby = [sensor, dict(address="00:00:5E:00:53:56", encrypted=False)]
    bthome = dict(nearby=nearby, saved=[])
    state["radio"]["bluetooth"].update(enabled=True, available=True, bthome=bthome)
    matter = dict(id="z-0000000000000001-switch", type="switch", name="Test", source="Zigbee2MQTT")
    state["sensors"] = dict(available=True, installed=True, mqtt=True, online=True, selected=[], options=[matter])
    lab = {k: v for k, v in state.items() if k not in ("panel", "sensors", "radio")}
    lab.update(board=False, fixture=True, slot="A", address="10.0.2.15", phase="Setup ready",
               config=dict(state["config"], mode="setup", local=False, port="/tmp/test-radio"))
    setup = dict(radio=dict(lan=False, wifi=dict(wifi, setup=True, connected=False, ip="",
                                                ssid="", saved="", apName="Solio-Setup")))
    requests, restored = [], []
    exports = {"backup": {"format": "soliobridge-2", "encrypted": "synthetic"},
               "diagnostics": {"format": "soliobridge-diagnostics-1"}}
    expired = False
    update = dict(state="checked", releases=[])
    update_requests, package_requests = [], []
    parts = [b'{"index.html":"test"}', b"base", b"archive", b"system", b"runtime", b"modules"]
    header = dict(format="soliobridge-sbu-2", tag="v1.2.3", z2m="2.15.0",
                  sections=[[len(part), hashlib.sha256(part).hexdigest()] for part in parts])
    signature = "A" * 86 + "=="
    package = dict(**header, signature=signature)
    binary = json.dumps(header).encode() + b"\n" + signature.encode() + b"\n" + b"".join(parts)

    def intercept(route):
        url = urlsplit(route.request.url)
        path = url.path
        assert url.netloc in ("soliobridge.local", "127.0.0.1:28081", "192.168.4.1")
        is_lab, is_setup = url.hostname == "127.0.0.1", url.hostname == "192.168.4.1"
        if is_setup and route.request.method == "POST":
            assert path == "/radio" and route.request.post_data_json["action"] in ("scan", "connect")
        assert path != "/reboot", "Unexpected restart outside the focused fixture"
        if path == "/":
            if expired:
                return route.fulfill(content_type="text/html", body="<h1>Sign in</h1>")
            return route.fulfill(path=ROOT / "index.html", content_type="text/html")
        if path == "/status":
            if expired:
                return route.fulfill(status=401)
            if is_setup or is_lab:
                return route.fulfill(json=setup if is_setup else lab)
            return route.fulfill(json=state, headers={"X-Bridge-Interface": "wlan0"})
        if path == "/soliobridge.png":
            return route.fulfill(path=ROOT.parent / "docs/assets/icon.png", content_type="image/png")
        if path == "/updates":
            data = route.request.post_data_json
            action = data.get("action")
            if action != "check":
                package_requests.append(action)
                if action in ("inspect-package", "begin-package"):
                    if data["package"] != package:
                        return route.fulfill(status=400, json="Invalid update package.")
                    if action == "begin-package":
                        assert data["scope"] == "z2m"
                        return route.fulfill(json=dict(id="transfer"))
                    versions = ((state["release"], package["tag"]) if data["scope"] == "system"
                                else (state["version"], package["z2m"]))
                    return route.fulfill(json=dict(current=versions[0], tag=versions[1], z2m=package["z2m"]))
                if action == "download-package":
                    assert data["signature"] == signature and data["scope"] == "system"
                    return route.fulfill(json=dict(id="transfer"))
                assert data["id"] == "transfer"
                if action == "download-status":
                    return route.fulfill(json=dict(running=False))
                if action == "package-chunk":
                    assert data["offset"] == 0 and base64.b64decode(data["bytes"]) == parts[5]
                    return route.fulfill(json=dict(offset=len(parts[5])))
                assert action == "install-package"
                return route.fulfill(json="Rebooting")
            assert route.request.method == "POST" and data["scope"] in ("system", "z2m")
            update_requests.append(data["scope"])
            return route.fulfill(status=429 if "retryAfter" in update else 200, json=update)
        if path in ["/diagnostics", "/backup"]:
            assert route.request.method == "POST"
            return route.fulfill(json=exports[path[1:]])
        if path == "/restore":
            restored.append(route.request.post_data_json)
            return route.fulfill(json="Backup restored. Gateway restarting.")
        if path in ("/apply", "/test"):
            data = route.request.post_data_json
            requests.append((path, data))
            if path == "/test":
                return route.fulfill(json="Broker accepted the connection.")
            state["config"] = {k: v for k, v in data.items() if k != "password"}
            return route.fulfill(json="Settings saved.")
        if path == "/panel":
            data = route.request.post_data_json
            state["panel"][data["action"]] = data.get("volume", data.get("enabled"))
            return route.fulfill(json="Panel preference saved.")
        if path == "/radio":
            data = route.request.post_data_json
            if data["action"] == "ssh":
                assert data["revision"] == ssh["revision"]
                op = data["operation"]
                if op == "password":
                    assert data["password"] == "synthetic input only"
                    ssh.update(password=True)
                elif op == "add":
                    ssh.update(keys=[dict(name=data["name"], fingerprint="SHA256:public")])
                elif op == "enable":
                    ssh.update(enabled=True, listening=True, fingerprint="SHA256:host")
                elif op == "disable":
                    ssh.update(enabled=False, listening=False)
                else:
                    raise AssertionError(op)
                ssh.update(revision=ssh["revision"] + "x")
            if data["action"] == "network":
                saved.append(data)
                settings.update({key: data[key] for key in ["hostname", "zone", "ntp"]})
                settings.update(name=data["hostname"])
            if data["action"] == "bthome-save":
                sensors.append(data)
                bthome.update(nearby=[], saved=[dict(**sensor, at=1,
                    readings=dict(temperature=dict(value=-0.75, unit="°C")))])
            if data["action"].startswith("matter-"):
                sensors.append(data)
                integration = state["sensors"]
                if data["action"] == "matter-add":
                    chosen = next(option for option in integration["options"] if option["id"] == data["id"])
                    integration["options"].remove(chosen)
                    integration["selected"].append(chosen)
                    integration["ready"] = False
                elif data["action"] == "matter-remove":
                    chosen = next(item for item in integration["selected"] if item["id"] == data["id"])
                    integration["selected"].remove(chosen)
                    integration["options"].append(chosen)
                    integration["ready"] = False
                elif data["action"] == "matter-retry":
                    state["sensors"].update(ready=True, failed=False)
                elif data["action"] == "matter-pair":
                    state["sensors"].update(remaining=299, code="34970112332", qr=PAIRING_QR)
                elif data["action"] == "matter-cancel":
                    state["sensors"].update(remaining=0, code="", qr="")
            return route.fulfill(json="OK")
        if path in ["/network-ui.js", "/language.js", "/sensors.js", "/updates.js", "/ssh.js", "/inter.woff2"]:
            if (is_lab and path in ["/network-ui.js", "/sensors.js", "/updates.js", "/ssh.js"]) or (
                is_setup and path in ["/sensors.js", "/updates.js", "/ssh.js"]
            ):
                return route.fulfill(content_type="text/javascript", body="")
            file = ROOT / path[1:]
            if file.is_file():
                return route.fulfill(path=file)
        route.abort()

    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        def fixture():
            page = browser.new_page(service_workers="block")
            page.set_default_timeout(7000)
            page.route("**/*", intercept)
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            return page

        page = fixture()
        page.goto("http://127.0.0.1:28081/")
        expect(page.locator("#phase")).to_have_text("Setup ready")
        expect(page.locator("#reboot")).to_be_hidden()
        expect(page.locator("#ramWarning")).to_be_hidden()
        check_lab(page)
        visit(page, "gateway")
        expect(page.locator("[name=mode]")).to_be_visible()
        expect(page.locator("[name=mode]")).to_have_value("setup")
        expect(page.locator("[name=mode] option")).to_have_count(3)
        visit(page, "diagnostics")
        assert lab["temp"] == 34
        expect(page.locator("#temp")).to_be_hidden()
        page.close()
        page = fixture()
        restricted_setup(page)
        page.close()
        page = fixture()
        state.update(persistent=False, phase="Setup ready")
        state["sensors"].update(available=False,
            reason="Matter needs persistent storage. Start the bridge from its installed firmware.")
        state["config"]["mode"] = "setup"
        page.goto("https://soliobridge.local/")
        expect(page.locator("#phase")).to_have_text("Setup ready")
        expect(page.locator("#reboot")).to_be_disabled()
        expect(page.locator("#rebootReason")).to_have_text("Restart is unavailable during a RAM trial.")
        expect(page.locator("#ramWarning")).to_be_visible()
        visit(page, "matter")
        expect(page.locator("#matterState")).to_contain_text("persistent storage")
        expect(page.locator("#matterList")).to_be_hidden()
        visit(page, "security")
        expect(page.locator("#ssh")).to_be_hidden()
        visit(page, "updates")
        expect(page.locator("#checkUpdates")).to_be_disabled()
        expect(page.locator("#chooseUpdate")).to_be_hidden()
        visit(page, "gateway")
        expect(page.locator("#updateZigbee")).to_be_hidden()
        expect(page.locator("#detail")).to_contain_text("RAM trial")
        expect(page.locator("#open")).to_be_visible()
        expect(page.locator("#ramWarning")).to_contain_text(
            "Saved Zigbee2MQTT data is unavailable. Leave onboarding untouched. Restart is disabled."
        )
        page.set_viewport_size(dict(width=320, height=720))
        visit(page, "general")
        page.select_option("#language", "de")
        expect(page.locator("#reboot")).to_have_accessible_description("Im RAM-Testbetrieb ist kein Neustart möglich.")
        expect(page.locator("#reboot")).to_be_disabled()
        expect(page.locator("#ramWarning")).to_contain_text("Lass die Ersteinrichtung unverändert.")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        visit(page, "matter")
        expect(page.locator("#matterState")).to_contain_text("dauerhaften Speicher")
        visit(page, "backup")
        for control in ("backup", "restore"):
            expect(page.locator("#" + control)).to_be_disabled()
        page.close()
        state.update(persistent=True, phase="Running")
        state["sensors"].update(available=True, reason="")
        state["config"]["mode"] = "standalone"
        page = fixture()
        page.goto("https://soliobridge.local/#security")
        expect(page.locator("#sshToggle")).not_to_be_checked()
        page.click("#sshToggle")
        expect(page.locator("#enable")).to_be_disabled()
        page.click("#passBtn")
        page.fill("#sshPassword", "synthetic input only")
        page.click("#submit")
        expect(page.locator("#sshError")).to_contain_text("match")
        page.fill("#sshConfirm", "synthetic input only")
        page.click("#submit")
        expect(page.locator("#hasPwd")).to_be_visible()
        expect(page.locator("#sshPassword")).to_have_value("")
        page.click("#keyBtn")
        page.fill("#keyName", "<b>Laptop</b>")
        page.fill("#keyData", "synthetic key")
        page.click("#submit")
        expect(page.locator("#keys b")).to_have_text("<b>Laptop</b>")
        page.click("#enable")
        expect(page.locator("#command")).to_have_text("ssh solio@soliobridge.local")
        expect(page.locator("#sshStatus")).to_have_text("On")
        page.set_viewport_size(dict(width=320, height=720))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click("#sshToggle")
        page.click("#submit")
        expect(page.locator("#panelBody")).to_be_hidden()
        page.close()
        page = fixture()
        restart(page)
        page.close()
        page = fixture()
        installed_gateway(page, state)
        page.close()
        page = fixture()
        page.goto("https://soliobridge.local/")
        expect(page.locator("#phase")).to_have_text("Running")
        expect(page.locator("#lab")).to_contain_text("Wi-Fi")
        navigation(page)
        gateway(page, requests)
        visit(page, "overview")
        # A listener can have a lease while the radio worker is restarting.
        radio = state.pop("radio")
        page.evaluate("refresh()")
        expect(page.locator("#phase")).to_have_text("Running")
        state["radio"] = radio
        page.evaluate("refresh()")
        chip_temperature(page, state)
        layout(page, BOARD_TABS + LAB_TABS, (320, 390, 1280))
        visit(page, "network")
        check_links(page, links, "WPA3")
        page.select_option("#wifiSsid", index=1)
        page.fill("#wifiPassword", "synthetic input")
        wifi["networks"] = []
        page.evaluate("refresh()")
        expect(page.locator("#wifiPassword")).to_have_value("synthetic input")
        expect(page.locator("#wifiSsid")).to_have_value('["Lab","WPA3"]')
        # A temporary session lookup failure must preserve edits in this tab.
        page.route("**/status", lambda route: route.fulfill(status=503))
        page.evaluate("refresh()")
        expect(page.locator("#phase")).to_have_text("Offline")
        page.unroute("**/status")
        page.evaluate("refresh()")
        expect(page.locator("#phase")).to_have_text("Running")
        expect(page.locator("#wifiPassword")).to_have_value("synthetic input")
        visit(page, "general")
        expect(page.locator("#wifiPassword")).to_have_value("")
        expect(page.locator("#localAddress")).to_have_text("soliobridge.local")
        expect(page.locator("#localNtp")).to_have_value("time.cloudflare.com")
        expect(page.locator("#ntpStatus")).to_have_text("Waiting for synchronization")
        page.fill("#localHostname", "Kitchen")
        page.fill("#localNtp", "192.0.2.1")
        page.select_option("#localZone", "Europe/Berlin")
        page.click("#saveNetwork")
        expect(page.locator("#localAddress")).to_have_text("kitchen.local")
        assert saved == [dict(action="network", hostname="kitchen", zone="Europe/Berlin", ntp="192.0.2.1")]
        visit(page, "bluetooth")
        expect(page.locator("#matter")).to_be_hidden()
        page.fill("#btKey", "1" * 32)
        visit(page, "matter")
        expect(page.locator("#btKey")).to_have_value("")
        visit(page, "bluetooth")
        page.fill("#btKey", "1" * 32)
        page.select_option("#btSensor", index=1)
        expect(page.locator("#btKey")).to_be_hidden()
        page.select_option("#btSensor", index=0)
        expect(page.locator("#btKey")).to_have_value("")
        page.fill("#btKey", "2" * 32)
        page.evaluate("refresh()")
        expect(page.locator("#btKey")).to_have_value("2" * 32)
        page.click("#btSave")
        expect(page.locator("#btSaved")).to_contain_text("-0.75 °C")
        expect(page.locator("#btKey")).to_have_value("")
        assert sensors == [dict(action="bthome-save", address=sensor["address"], bindkey="2" * 32)]
        matter_panel(page, state, sensors, matter)
        expect(page.locator("#btSaved")).to_be_hidden()
        page.set_viewport_size(dict(width=320, height=920))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        # Switch through the actual dashboard control. Local addresses and
        # SSIDs that resemble translated labels must retain their exact values.
        wifi["networks"] = [dict(ssid="Network", security="Open", signal=-65)]
        wifi["ssid"] = "Network"
        visit(page, "panel")
        speech = page.get_by_label("Read IP address on tap")
        expect(speech).to_be_checked()
        speech.uncheck()
        expect(page.locator("#message")).to_have_text("Panel preference saved.")
        assert state["panel"]["feedback"] is False
        volume = page.get_by_role("slider", name="Speaker volume")
        expect(volume).to_have_value("100")
        volume.press("Home")
        expect(page.locator("#level")).to_have_text("0 %")
        expect(page.locator("#panelSpeaker")).to_have_text("Muted")
        expect(page.locator("#panelVoice")).to_have_text("Voice prompts muted")
        expect(page.locator("#beep")).to_be_disabled()
        expect(volume).to_be_enabled()
        expect(page.locator("#message")).to_have_text("Panel preference saved.")
        assert state["panel"]["volume"] == 0
        # Back-to-back keyboard adjustments may arrive before the first save
        # completes. The last percentage must survive a fresh status poll.
        volume.evaluate("""slider => {
            for (const value of [61, 62, 63]) {
                slider.value = value;
                slider.dispatchEvent(new Event('input'));
                slider.dispatchEvent(new Event('change'));
            }
        }""")
        page.wait_for_function("!busy && state.panel.volume === 63")
        page.evaluate("refresh()")
        expect(page.locator("#beep")).to_be_enabled()
        expect(page.locator("#level")).to_have_text("63 %")
        assert state["panel"]["volume"] == 63
        for action in ["diagnostics", "backup"]:
            visit(page, action)
            with page.expect_download() as downloaded:
                page.click("#" + action)
            assert json.loads(downloaded.value.path().read_bytes()) == exports[action]
            assert downloaded.value.suggested_filename == f"soliobridge-{action}.json"
        page.once("dialog", lambda dialog: dialog.accept())
        page.set_input_files("#upload", downloaded.value.path())
        expect(page.locator("#message")).to_have_text("Backup restored. Gateway restarting.")
        assert restored == [exports["backup"]]
        visit(page, "updates")
        expect(page.locator("#build")).to_have_text("v1.2.0")
        expect(page.locator("#updateZigbee")).to_be_hidden()
        expect(page.locator("#updates select")).to_have_count(0)
        chooser = page.locator("#chooseUpdate")
        expect(chooser).to_have_text("Choose update package")
        page.set_viewport_size(dict(width=1280, height=800))
        assert chooser.bounding_box()["y"] == page.locator("#checkUpdates").bounding_box()["y"]

        def choose_package(data):
            with page.expect_file_chooser() as picker:
                chooser.click()
            picker.value.set_files(dict(name="offline.sbu", mimeType="application/octet-stream", buffer=data))

        choose_package(b"not a package")
        expect(page.locator("#systemUpdates [data-package]")).to_contain_text("signed .sbu")
        assert not package_requests
        choose_package(binary[:-1] + b"X")
        expect(page.locator("#systemUpdates [data-package]")).to_contain_text("signed .sbu")
        choose_package(binary.replace(b"A" * 86, b"B" * 86))
        expect(page.locator("#systemUpdates [data-package]")).to_contain_text("Package rejected")
        choose_package(binary)
        expect(page.locator("#packageVersions")).to_have_text("v1.2.0 → v1.2.3 · Zigbee2MQTT 2.15.0")
        page.click("#cancelPackage")
        expect(page.locator("#packageReview")).to_be_hidden()
        assert not update_requests and package_requests == ["inspect-package"] * 2
        page.click("#checkUpdates")
        status = page.locator("#systemUpdates [data-release]")
        expect(status).to_contain_text("No newer compatible stable releases found.")
        update.update(state="rejected")
        page.click("#checkUpdates")
        expect(status).to_contain_text("failed signature")
        update = dict(retryAfter=2)
        page.click("#checkUpdates")
        expect(status).to_contain_text("GitHub request limit reached. Try again at ")
        expect(status).to_contain_text("(local time)")
        expect(page.locator("#checkUpdates")).to_be_disabled()
        expect(status).to_have_text("You can check for updates again.")
        expect(page.locator("#checkUpdates")).to_be_enabled()
        assert len(update_requests) == 3, "The dashboard must not retry automatically"
        visit(page, "general")
        page.select_option("#language", "de")
        expect(page.locator("html")).to_have_attribute("lang", "de")
        visit(page, "updates")
        expect(page.locator("#checkUpdates")).to_have_text("GitHub-Releases prüfen")
        expect(chooser).to_have_text("Update-Paket auswählen")
        page.click("#checkUpdates")
        expect(status).to_contain_text("GitHub-Anfragelimit erreicht.")
        expect(status).to_contain_text("Uhr (Ortszeit)")
        expect(page.locator("#checkUpdates")).to_be_disabled()
        visit(page, "gateway")
        toggle = page.get_by_role("button", name="Zigbee2MQTT aktualisieren", exact=True)
        expect(toggle).to_have_attribute("aria-expanded", "false")
        toggle.click()
        expect(page.locator("#chooseUpdate")).to_be_hidden()
        expect(toggle).to_have_attribute("aria-expanded", "true")
        expect(page.locator("#checkZigbeeUpdates")).to_be_disabled()
        expect(status).to_have_text("Du kannst wieder nach Updates suchen.")
        update = dict(state="checked", releases=[package])
        page.click("#checkZigbeeUpdates")
        page.locator("#zigbeeUpdates [data-releases] button").click()
        expect(page.locator("#packageComponent")).to_have_text("Nur Zigbee2MQTT")
        expect(page.locator("#packageVersions")).to_have_text("2.14.4 → 2.15.0")
        page.click("#cancelPackage")
        visit(page, "overview")
        expect(page.locator("#zigbeeUpdates")).to_be_hidden()
        expect(page.locator("#updateZigbee")).to_be_hidden()
        visit(page, "gateway")
        chooser = page.locator("#chooseZigbeeUpdate")
        choose_package(binary)
        expect(page.locator("#packageTitle")).to_have_text("Update installieren?")
        expect(page.locator("#packageComponent")).to_have_text("Nur Zigbee2MQTT")
        expect(page.locator("#packageVersions")).to_have_text("2.14.4 → 2.15.0")
        page.click("#installPackage")
        expect(page.locator("#zigbeeUpdates [data-package]")).to_contain_text("Bridge startet neu")
        assert package_requests == ["inspect-package"] * 4 + ["begin-package", "package-chunk", "install-package"]
        assert update_requests == ["system"] * 4 + ["z2m"]
        visit(page, "diagnostics")
        expect(page.locator("#diagnostics")).to_have_text("Diagnose herunterladen")
        expect(page.locator("#temp")).to_be_visible()
        expect(page.locator("#temp .line")).to_have_text("Chiptemperatur")
        expect(page.locator("#temp b")).to_have_text("34 °C")
        visit(page, "security")
        expect(page.locator("#ssh h2")).to_have_text("SSH-Zugang")
        page.click("#adminBtn")
        expect(page.locator("#credentials button")).to_have_text("Passwort ändern")
        sidebar(page)
        page.fill("#search", "Lautstärke")
        page.press("#search", "Enter")
        active(page, "panel")
        expect(page.get_by_role("slider", name="Lautstärke")).to_have_value("63")
        expect(page.locator("#panelSpeaker")).to_have_text("Lautsprecher bereit")
        expect(page.locator("#panelVoice")).to_have_text("Sprachansagen verfügbar")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.set_viewport_size(dict(width=1280, height=920))
        assert abs(page.locator("#volume").bounding_box()["y"] - page.locator("#beep").bounding_box()["y"]) < 8
        expect(page.get_by_label("IP-Adresse bei kurzem Tastendruck vorlesen")).not_to_be_checked()
        page.locator("#resetHelp summary").click()
        expect(page.locator("#resetHelp")).to_contain_text("15 Sekunden")
        layout(page, BOARD_TABS + LAB_TABS, (320, 390, 1280))
        visit(page, "updates")
        page.reload()
        visit(page, "updates")
        update = dict(state="checked", releases=[package])
        page.click("#checkUpdates")
        prepare = page.get_by_role("button", name="Update prüfen v1.2.3")
        prepare.click()
        expect(page.locator("#packageVersions")).to_contain_text("v1.2.0 → v1.2.3")
        page.click("#cancelPackage")
        expect(page.locator("#packageReview")).to_be_hidden()
        prepare.click()
        page.click("#installPackage")
        expect(page.locator("#systemUpdates [data-package]")).to_contain_text("Bridge startet neu")
        assert package_requests[-3:] == ["download-package", "download-status", "install-package"]
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        visit(page, "general")
        expect(page.locator("#saveNetwork")).to_have_text("Name und Uhrzeit speichern")
        expect(page.locator("#localZone")).to_have_value("Europe/Berlin")
        expect(page.locator("#ntpStatus")).to_have_text("Warten auf Synchronisierung")
        expect(page.locator("#localHostname")).to_have_value("kitchen")
        visit(page, "bluetooth")
        expect(page.locator("#btSaved")).to_contain_text("Temperatur -0.75 °C")
        visit(page, "matter")
        expect(page.locator("#matterHeading")).to_have_text("Lokale Matter-Bridge")
        expect(page.locator("#matter").get_by_text("Matter-Entwicklergeräte unterstützt")).to_be_visible()
        matter_list(page, german=True)
        expect(page.locator("#matterState")).to_have_text("Controller gekoppelt")
        row = page.locator("#matterDevices .matter-row").filter(has_text="ZG-101ZL")
        expect(row.locator("small")).to_have_text("Letzte Aktion · Lange gedrückt · 4 Ereignisse")
        row.get_by_role("switch").focus()
        state["sensors"]["selected"][1].update(press="double", count=5)
        page.evaluate("refresh()")
        expect(row.locator("small")).to_have_text("Letzte Aktion · Zweimal gedrückt · 5 Ereignisse")
        expect(row.get_by_role("switch")).to_be_focused()
        visit(page, "network")
        expect(page.locator("#wifiStatus")).to_have_text("Verbunden")
        expect(page.locator("#lab")).to_contain_text("WLAN")
        expect(page.locator("#wifiName")).to_have_text("Network")
        page.select_option("#wifiSsid", index=1)
        expect(page.locator("#wifiSsid")).to_have_value('["Network","Open"]')
        expect(page.locator("#wifiConnect")).to_be_enabled()
        page.select_option("#wifiSsid", "manual")
        page.select_option("#wifiSecurity", "Open")
        expect(page.locator("#wifiConnect")).to_be_enabled()
        expect(page.locator("#wifiSecret")).to_be_hidden()
        for width in (320, 390, 1280):
            page.set_viewport_size(dict(width=width, height=920))
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        expired = True
        expect(page.get_by_role("heading", name="Sign in")).to_be_visible(timeout=7000)
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    verify()
    print("Lab, setup, RAM and installed sidebar, search, shared settings, dual links, sensors, backup and expiry passed.")
