"""Bluetooth, Matter selection, pairing and translated device status."""

from playwright.sync_api import expect

from _dashboard import active, refresh, visit
from _dashboard_fixture import PAIRING_QR


def bluetooth_panel(page, bridge):
    state = bridge.state
    bthome = state["radio"]["bluetooth"]["bthome"]
    sensor = bthome["nearby"][0]
    visit(page, "bluetooth")
    expect(page.locator("#matter")).to_be_hidden()
    bluetooth = state["radio"]["bluetooth"]
    bluetooth["devices"] = [
        dict(address="00:00:5E:00:53:55", name="Kitchen", rssi=-42),
        dict(address="00:00:5E:00:53:56", name="Desk", rssi=-34),
        dict(address="00:00:5E:00:53:57", name="Desk", rssi=-64),
    ]
    refresh(page)
    expect(page.locator("#btDevices li")).to_have_text(
        ["Desk · 00:00:5E:00:53:56", "Kitchen", "Desk · 00:00:5E:00:53:57"]
    )
    expect(page.locator("#btStatus")).to_have_text("3 devices")
    expect(page.get_by_label("Nearby sensor")).to_have_value(sensor["address"])
    expect(page.locator("#btSave")).to_have_accessible_description("Sends readings and the sensor address via MQTT.")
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
    refresh(page)
    expect(page.locator("#btKey")).to_have_value("2" * 32)
    page.click("#btSave")
    expect(page.locator("#btSaved")).to_contain_text("Temperature -0.75 °C")
    expect(page.locator("#btSaved button")).to_have_accessible_name("Remove " + sensor["address"])
    expect(page.locator("#btAdd")).to_be_hidden()
    expect(page.locator("#btMqtt")).to_be_hidden()
    bthome["saved"][0]["readings"].update(pm2_5=dict(value=5, unit="µg/m³"),
                                         temperature_2=dict(value=20, unit="°C"),
                                         battery_low=dict(value=False, unit=""))
    state["sensors"]["mqtt"] = False
    refresh(page)
    expect(page.locator("#btSaved")).to_contain_text("PM2.5 5 µg/m³ · Temperature (2) 20 °C · Battery low No")
    expect(page.locator("#btMqtt")).to_be_visible()
    expect(page.locator("#btMqtt")).to_have_text("Waiting for MQTT")
    state["sensors"]["mqtt"] = True
    refresh(page)
    expect(page.locator("#btMqtt")).to_be_hidden()
    expect(page.locator("#btKey")).to_have_value("")
    assert bridge.sensor_requests == [dict(action="bthome-save", address=sensor["address"], bindkey="2" * 32)]


def matter_list(page, german=False):
    """Search the full inventory by name, translated type and source at both widths."""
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
    expect(page.locator("#matterNext")).to_be_hidden()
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


def _requirements(page, state):
    visit(page, "matter")
    status = page.locator("#matterState")
    hint = page.locator("#matterHint")
    expect(hint).to_be_hidden()
    integration = state["sensors"]
    integration.update(available=False, installed=False, options=[],
                       reason="Install a system update to use Matter.")
    refresh(page)
    expect(page.locator("#bthome")).to_have_count(0)
    expect(status).to_have_text("Install a system update to use Matter.")
    expect(page.locator('#matter [data-go="updates"]')).to_be_visible()
    state["config"]["local"] = False
    integration.update(installed=True, reason="Turn on “Local broker” and save.")
    refresh(page)
    expect(status).to_have_text("Turn on “Local broker” and save.")
    page.click('#matter [data-go="mqtt"]')
    active(page, "mqtt")
    state["config"]["local"] = True
    integration.update(available=True, reason="")
    refresh(page)
    visit(page, "matter")
    expect(status).to_contain_text("No compatible devices")
    expect(page.locator("#matterList")).to_be_hidden()
    expect(page.locator('#matter [data-go="gateway"]')).to_be_visible()
    expect(page.locator('#matter [data-go="bluetooth"]')).to_be_visible()


def _switch(page, item):
    return page.locator(f'#matterDevices input[role=switch][value="{item["id"]}"]')


def _share_device(page, integration, device, button):
    integration.update(options=[device, button])
    refresh(page)
    expect(page.locator("#matterList")).to_be_visible()
    search = page.locator("#matterSearch")
    expect(search).to_have_attribute("type", "search")
    filters = page.locator("#matterFilters button")
    expect(filters).to_have_text(["All 2", "Shared 0", "Available 2"])
    expect(filters.first).to_have_attribute("aria-pressed", "true")
    rows = page.locator("#matterDevices .matter-row")
    expect(_switch(page, device)).not_to_be_checked()
    # A rejected save must not leave the switch on or lose keyboard focus.
    page.route("**/radio", lambda route: route.fulfill(status=409, json="Check the Matter selection."), times=1)
    _switch(page, device).press("Space")
    expect(page.locator("#message")).to_have_text("Check the Matter selection.")
    expect(_switch(page, device)).not_to_be_checked()
    expect(_switch(page, device)).to_be_focused()
    expect(filters.nth(1)).to_have_text("Shared 0")
    # Keep controls locked until the first status response after the save.
    locked = []

    def check_refresh(route):
        if integration["selected"]:
            locked.append(_switch(page, device).is_disabled())
        route.fallback()

    page.route("**/status", check_refresh)
    _switch(page, device).press("Space")
    expect(filters.nth(1)).to_have_text("Shared 1")
    page.unroute("**/status", check_refresh)
    assert locked and locked[0]
    expect(_switch(page, device)).to_be_checked()
    expect(_switch(page, device)).to_be_focused()
    expect(rows.filter(has_text="Test").locator(".matter-type")).to_have_text("Switch")
    # A replacement with the same friendly name must be distinguishable.
    other = dict(device, id="z-00000000000000ff-switch")
    integration["options"].append(other)
    refresh(page)
    expect(_switch(page, device)).to_have_accessible_name("Share Test · 0000000000000001 Switch Zigbee2MQTT")
    expect(_switch(page, other)).to_have_accessible_name("Share Test · 00000000000000ff Switch Zigbee2MQTT")
    integration["options"].remove(other)
    refresh(page)


def _button_events(page, integration, button):
    filters = page.locator("#matterFilters button")
    rows = page.locator("#matterDevices .matter-row")
    _switch(page, button).click()
    expect(filters.nth(1)).to_have_text("Shared 2")
    row = rows.filter(has_text="ZG-101ZL")
    expect(row.locator("bdi")).to_have_text("ZG-101ZL")
    expect(row.locator("small")).to_have_text("No presses yet")
    _switch(page, button).focus()
    for count, (press, label) in enumerate([("single", "Single press"), ("single", "Single press"),
                                            ("double", "Double press"), ("hold", "Long press")], 1):
        integration["selected"][1].update(press=press, count=count)
        refresh(page)
        suffix = "event" if count == 1 else "events"
        expect(row.locator("small")).to_have_text(f"{label} · {count} {suffix}")
        expect(_switch(page, button)).to_be_focused()
    expect(page.locator("#matterState")).to_contain_text("Starting Matter")
    expect(page.locator("#matterPair")).to_be_hidden()


def _inventory(page, integration):
    filters = page.locator("#matterFilters button")
    rows = page.locator("#matterDevices .matter-row")
    kinds = ["light", "dimmable", "color", "contact", "occupancy", "illuminance"]
    integration["selected"].extend(dict(id=f"z-{i:016x}-{kind}", type=kind, name=f"Studio {i}", source="Zigbee2MQTT")
                                   for i, kind in enumerate(kinds, 3))
    integration["selected"].append(dict(id="b-00005E005355-temperature", type="temperature",
                                        name="BTHome 00005E005355", source="BTHome"))
    integration["selected"].extend(dict(id=f"z-{i:016x}-switch", type="switch", name=f"Test {i}", source="Zigbee2MQTT")
                                   for i in range(10, 17))
    last = dict(id="z-0000000000000011-switch", type="switch", name="Test 17", source="Zigbee2MQTT")
    integration.update(options=[last])
    refresh(page)
    expect(filters).to_have_text(["All 17", "Shared 16", "Available 1"])
    expect(rows).to_have_count(6)
    expect(page.locator("#matterNext")).to_be_visible()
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
    expect(_switch(page, last)).not_to_be_checked()
    return last


def _search_and_toggle(page, integration, last):
    filters = page.locator("#matterFilters button")
    rows = page.locator("#matterDevices .matter-row")
    search = page.locator("#matterSearch")
    filters.first.click()
    search.fill("Test 17")
    expect(rows).to_have_count(1)
    # A status poll can remove a match while the user is typing.
    integration.update(options=[])
    refresh(page)
    expect(search).to_have_value("Test 17")
    expect(rows).to_have_count(0)
    expect(page.locator("#matterEmpty")).to_be_visible()
    integration.update(options=[last])
    refresh(page)
    expect(page.locator("#matterEmpty")).to_be_hidden()
    _switch(page, last).press("Space")
    expect(filters.nth(1)).to_have_text("Shared 17")
    expect(_switch(page, last)).to_be_checked()
    _switch(page, last).click()
    expect(filters.last).to_have_text("Available 1")
    expect(_switch(page, last)).not_to_be_checked()
    filters.last.click()
    _switch(page, last).press("Space")
    expect(filters.nth(1)).to_have_text("Shared 17")
    expect(page.locator("#matterEmpty")).to_be_visible()
    expect(filters.last).to_be_focused()
    filters.first.click()
    expect(_switch(page, last)).to_be_checked()
    search.fill("")
    expect(rows).to_have_count(6)
    matter_list(page)
    search.fill("")


def _pairing_qr(page, integration, status):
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
    refresh(page)
    expect(qr).to_be_hidden()
    expect(page.locator("#matterCode")).to_be_visible()
    expect(status).to_contain_text("Enter the manual code")
    integration.update(qr=PAIRING_QR)
    refresh(page)
    expect(qr).to_be_visible()
    viewport = page.viewport_size
    page.set_viewport_size(dict(width=320, height=800))
    bounds = qr.bounding_box()
    assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= 320
    assert bounds["width"] == bounds["height"]
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size(viewport)
    return qr


def _pairing(page, integration):
    hint = page.locator("#matterHint")
    status = page.locator("#matterState")
    integration.update(failed=True)
    refresh(page)
    expect(status).to_have_text("Matter stopped unexpectedly.")
    expect(hint).to_be_hidden()
    page.click("#matterRetry")
    expect(status).to_have_text("Ready to pair")
    expect(hint).to_be_visible()
    expect(hint).to_contain_text("Matter developer devices")
    expect(page.locator("#matterPair")).to_be_visible()
    page.click("#matterPair")
    expect(status).to_have_text("Scan or enter the code · 4:59")
    expect(hint).to_be_visible()
    expect(page.locator("#matterCode")).to_have_text("34970112332")
    qr = _pairing_qr(page, integration, status)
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
    refresh(page)
    expect(status).to_have_text("Controller paired")
    expect(hint).to_be_hidden()
    expect(qr).to_be_hidden()
    expect(page.locator("#matterCode")).to_have_text("")
    expect(page.locator("#matterPair")).to_be_hidden()


def matter_panel(page, bridge):
    """Share Zigbee devices without Bluetooth, then exercise a mixed inventory and pairing."""
    state = bridge.state
    integration = state["sensors"]
    device = integration["options"][0]
    button = dict(id="z-0000000000000002-button", type="button", name="ZG-101ZL", source="Zigbee2MQTT")
    bluetooth = state["radio"]["bluetooth"]
    bt = bluetooth.pop("bthome")
    _requirements(page, state)
    _share_device(page, integration, device, button)
    _button_events(page, integration, button)
    bluetooth["bthome"] = bt
    last = _inventory(page, integration)
    _search_and_toggle(page, integration, last)
    _pairing(page, integration)
    sensors = bridge.sensor_requests
    assert sensors[1:] == [dict(action="matter-add", id=device["id"]), dict(action="matter-add", id=button["id"]),
                           dict(action="matter-add", id=last["id"]), dict(action="matter-remove", id=last["id"]),
                           dict(action="matter-add", id=last["id"]), dict(action="matter-retry"),
                           dict(action="matter-pair"), dict(action="matter-cancel"), dict(action="matter-pair")]
    expect(page.locator("#btSaved")).to_be_hidden()
    page.set_viewport_size(dict(width=320, height=920))
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def german_sensors(page, state):
    visit(page, "bluetooth")
    expect(page.locator("#btSaved")).to_contain_text("Temperatur -0.75 °C")
    expect(page.locator("#btSaved")).to_contain_text("PM2.5 5 µg/m³ · Temperatur (2) 20 °C · Batterie schwach Nein")
    visit(page, "matter")
    expect(page.locator("#matterHeading")).to_have_text("Lokale Matter-Bridge")
    expect(page.locator("#matterHint")).to_be_hidden()
    expect(page.locator("#matterHint")).to_contain_text("Matter-Entwicklergeräte")
    matter_list(page, german=True)
    expect(page.locator("#matterState")).to_have_text("Controller gekoppelt")
    row = page.locator("#matterDevices .matter-row").filter(has_text="ZG-101ZL")
    expect(row.locator("small")).to_have_text("Lange gedrückt · 4 Ereignisse")
    row.get_by_role("switch").focus()
    state["sensors"]["selected"][1].update(press="double", count=5)
    refresh(page)
    expect(row.locator("small")).to_have_text("Zweimal gedrückt · 5 Ereignisse")
    expect(row.get_by_role("switch")).to_be_focused()
