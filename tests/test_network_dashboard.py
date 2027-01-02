"""Chromium with every request intercepted. No real network or device."""

from contextlib import closing

from _dashboard import BOARD_TABS, LAB_TABS, active, check_links, layout, refresh, sidebar, visit
from _dashboard_fixture import Dashboard
from test_dashboard import check_lab


def navigation(page):
    """Check dashboard identity, controls and both desktop and mobile search."""
    from playwright.sync_api import expect

    active(page, "overview")
    before = page.url
    page.locator(".skip").press("Enter")
    expect(page.locator("#content")).to_be_focused()
    assert page.url == before
    logo = "/soliobridge.png"
    expect(page.locator('link[rel="icon"]')).to_have_attribute("href", logo)
    for selector in (".brand .mark", "header .mark"):
        mark = page.locator(selector)
        expect(mark).to_have_attribute("src", logo)
        assert mark.evaluate("async image => {await image.decode(); return image.naturalWidth}") == 192
    expect(page.locator(".device image")).to_have_attribute("href", logo)
    expect(page.locator("#ipValue")).to_have_text("192.0.2.11")
    expect(page.locator("#hostValue")).to_have_text("soliobridge.local")
    expect(page.locator("#open")).to_have_attribute("href", "https://soliobridge.local:8080/")
    tabs = page.locator("[data-tab]").evaluate_all("nodes => nodes.map(n => n.dataset.tab)")
    assert sorted(tabs) == sorted(BOARD_TABS + LAB_TABS)
    duplicates = page.locator("[id]").evaluate_all(
        "nodes => nodes.map(n => n.id).filter((id, i, all) => all.indexOf(id) !== i)"
    )
    assert not duplicates, duplicates
    search = page.locator("#search")
    for width in (1280, 390):
        page.set_viewport_size(dict(width=width, height=800))
        _search(page, search)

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


def _search(page, search):
    from playwright.sync_api import expect

    sidebar(page)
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
    expect(files.locator("dt")).to_have_text(["Included", "Excluded"])
    expect(files.locator("dd").first).to_contain_text("Zigbee network, devices and keys")
    expect(files.locator("dd").last).to_contain_text("retained MQTT messages")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.go_back()
    active(page, "overview")


def lab_profile(page, lab):
    from playwright.sync_api import expect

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


def ram_trial(page, state):
    from playwright.sync_api import expect

    state.update(persistent=False, phase="Setup ready")
    state["sensors"].update(available=False, reason="Matter is available after installation.")
    state["config"]["mode"] = "setup"
    page.goto("https://soliobridge.local/")
    expect(page.locator("#phase")).to_have_text("Setup ready")
    expect(page.locator("#reboot")).to_be_disabled()
    expect(page.locator("#rebootReason")).to_have_text("Restart is unavailable during a RAM trial.")
    expect(page.locator("#ramWarning")).to_be_visible()
    visit(page, "matter")
    expect(page.locator("#matterState")).to_have_text("Matter is available after installation.")
    expect(page.locator("#matterList")).to_be_hidden()
    visit(page, "security")
    expect(page.locator("#ssh")).to_be_hidden()
    visit(page, "updates")
    expect(page.locator("#checkUpdates")).to_be_disabled()
    expect(page.locator("#chooseUpdate")).to_be_hidden()
    expect(page.locator("#systemUpdates form")).to_be_hidden()
    visit(page, "gateway")
    expect(page.locator("#zigbeeUpdates")).to_be_hidden()
    expect(page.locator("#open")).to_be_visible()
    expect(page.locator("#ramWarning")).to_contain_text(
        "Changes expire on restart. Skip Zigbee2MQTT setup."
    )
    page.set_viewport_size(dict(width=320, height=720))
    visit(page, "general")
    expect(page.locator("#cpuPower")).to_be_hidden()
    page.select_option("#language", "de")
    expect(page.locator("#reboot")).to_have_accessible_description("Im RAM-Testbetrieb ist kein Neustart möglich.")
    expect(page.locator("#reboot")).to_be_disabled()
    expect(page.locator("#ramWarning")).to_contain_text("Überspringe die Zigbee2MQTT-Einrichtung.")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    visit(page, "matter")
    expect(page.locator("#matterState")).to_have_text("Matter ist nach der Installation verfügbar.")
    visit(page, "backup")
    for control in ("backup", "restore"):
        expect(page.locator("#" + control)).to_be_disabled()


def network_settings(page, bridge):
    from playwright.sync_api import expect

    radio = bridge.state["radio"]
    links = radio["network"]["links"]
    wifi = radio["wifi"]
    visit(page, "network")
    expect(page.locator("#eth0-mac")).to_be_hidden()
    expect(page.locator("#wlan0-ipv6")).to_be_hidden()
    check_links(page, links, "WPA3")
    page.click("#eth0IPv4 summary")
    expect(page.locator("#eth0-resolver")).to_be_visible()
    page.select_option("#eth0-mode", "static")
    page.fill("#eth0-address", "192.0.2.40")
    expect(page.locator("#eth0-apply")).to_be_enabled()
    page.click("#eth0-cancel")
    expect(page.locator("#eth0-mode")).to_have_value("dhcp")
    page.select_option("#wifiSsid", index=1)
    page.fill("#wifiPassword", "synthetic input")
    wifi["networks"] = []
    refresh(page)
    expect(page.locator("#wifiPassword")).to_have_value("synthetic input")
    expect(page.locator("#wifiSsid")).to_have_value('["Lab","WPA3"]')
    # A temporary session lookup failure must preserve edits in this tab.
    page.route("**/status", lambda route: route.fulfill(status=503))
    refresh(page)
    expect(page.locator("#phase")).to_have_text("Offline")
    page.unroute("**/status")
    refresh(page)
    expect(page.locator("#phase")).to_have_text("Running")
    expect(page.locator("#wifiPassword")).to_have_value("synthetic input")
    visit(page, "general")
    expect(page.locator("#wifiPassword")).to_have_value("")
    expect(page.locator("#localAddress")).to_have_text("soliobridge.local")
    expect(page.locator("#localNtp")).to_have_value("time.cloudflare.com")
    expect(page.locator("#ntpStatus")).to_have_text("Waiting for synchronization")
    expect(page.locator("#localNtp")).to_be_hidden()
    page.click("#localNetwork summary")
    page.fill("#localHostname", "Kitchen")
    expect(page.locator("#renameNotice")).to_be_visible()
    page.fill("#localNtp", "192.0.2.1")
    page.select_option("#localZone", "Europe/Berlin")
    page.click("#saveNetwork")
    expect(page.locator("#localAddress")).to_have_text("kitchen.local")
    assert bridge.network_saves == [dict(action="network", hostname="kitchen", zone="Europe/Berlin", ntp="192.0.2.1")]


def german_local_settings(page):
    from playwright.sync_api import expect

    visit(page, "general")
    expect(page.locator("#saveNetwork")).to_have_text("Speichern")
    expect(page.locator("#localZone")).to_have_value("Europe/Berlin")
    expect(page.locator("#ntpStatus")).to_have_text("Warten auf Synchronisierung")
    expect(page.locator("#localHostname")).to_have_value("kitchen")


def german_network(page):
    from playwright.sync_api import expect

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


def installed_profile(page, bridge):
    from playwright.sync_api import expect

    import _dashboard_sensors as sensors
    import _dashboard_system as system
    import _dashboard_updates as updates
    from _dashboard_gateway import gateway

    state = bridge.state
    page.goto("https://soliobridge.local/")
    expect(page.locator("#phase")).to_have_text("Running")
    expect(page.locator("#lab")).to_contain_text("Wi-Fi")
    navigation(page)
    gateway(page, bridge.gateway_requests)
    visit(page, "overview")
    # A listener can have a lease while the radio worker is restarting.
    radio = state.pop("radio")
    refresh(page)
    expect(page.locator("#phase")).to_have_text("Running")
    state["radio"] = radio
    refresh(page)
    system.chip_temperature(page, state)
    layout(page, BOARD_TABS + LAB_TABS, (320, 390, 1280))
    network_settings(page, bridge)
    sensors.bluetooth_panel(page, bridge)
    sensors.matter_panel(page, bridge)

    # SSIDs that resemble translated labels must retain their exact values.
    radio["wifi"].update(networks=[dict(ssid="Network", security="Open", signal=-65)], ssid="Network")
    system.panel_settings(page, state)
    system.backup_and_restore(page, bridge)
    updates.update_settings(page, bridge)
    system.german_system(page, radio["ssh"])
    updates.system_download(page, bridge.updates)
    german_local_settings(page)
    sensors.german_sensors(page, state)
    german_network(page)
    bridge.expired = True
    expect(page.get_by_role("heading", name="Sign in")).to_be_visible(timeout=7000)


def verify():
    # Keep Playwright optional for offline unittest discovery.
    from playwright.sync_api import sync_playwright

    from _dashboard_api import bridge_mqtt, tokens
    from _dashboard_cpu import cpu_power
    from _dashboard_gateway import installed_gateway, service_and_activity
    from _dashboard_system import restart, ssh_settings

    with sync_playwright() as pw, closing(pw.chromium.launch()) as browser:
        trial = Dashboard()
        with trial.page(browser) as page:
            lab_profile(page, trial.lab)
        with trial.page(browser) as page:
            restricted_setup(page)
        with trial.page(browser) as page:
            ram_trial(page, trial.state)

        power = Dashboard()
        with power.page(browser) as page:
            cpu_power(page, power.state)

        bridge = Dashboard()
        with bridge.page(browser) as page:
            tokens(page, bridge.state)
        with bridge.page(browser) as page:
            bridge_mqtt(page, bridge.state)
        with bridge.page(browser) as page:
            ssh_settings(page, bridge.state["radio"]["ssh"])
        with bridge.page(browser) as page:
            restart(page)
        with bridge.page(browser) as page:
            service_and_activity(page, bridge.state)
        with bridge.page(browser) as page:
            installed_gateway(page, bridge.state)
        with bridge.page(browser) as page:
            installed_profile(page, bridge)


if __name__ == "__main__":
    verify()
    print("Lab, setup, RAM and installed sidebar, search, shared settings, dual links, sensors, backup and expiry passed.")
