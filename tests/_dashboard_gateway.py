"""Zigbee2MQTT service, shared MQTT settings and configuration recovery."""

from urllib.parse import urlsplit

from playwright.sync_api import expect

from _dashboard import active, refresh, visit


def service_and_activity(page, state):
    """Service switches use the existing commands. Live affects only the log view."""
    calls = []

    def command(route):
        assert route.request.method == "POST" and route.request.post_data_json == {}
        path = urlsplit(route.request.url).path
        calls.append(path)
        if len(calls) == 1:
            return route.fulfill(status=409, json="Another operation is in progress")
        state["phase"] = "Stopped" if path == "/stop" else "Running"
        return route.fulfill(json=state["phase"])

    page.route("**/stop", command)
    page.route("**/restart", command)
    page.goto("https://soliobridge.local/")
    service = page.get_by_role("switch", name="Zigbee2MQTT", exact=True)
    expect(service).to_be_checked()
    service.press("Space")
    expect(service).to_be_enabled()
    expect(service).to_be_checked()
    service.uncheck()
    expect(page.locator("#phase")).to_have_text("Stopped")
    expect(page.locator("#restart")).to_be_hidden()
    expect(page.locator("#open")).to_be_hidden()
    visit(page, "gateway")
    service.check()
    expect(page.locator("#phase")).to_have_text("Running")
    expect(page.locator("#open")).to_be_visible()
    page.click("#restart")
    expect(service).to_be_enabled()
    assert calls == ["/stop", "/stop", "/restart", "/restart"]

    visit(page, "activity")
    live = page.get_by_role("switch", name="Live")
    live.uncheck()
    state["logs"].append("08:31:00  Test event")
    refresh(page)
    expect(page.locator("#logs")).not_to_contain_text("Test event")
    live.check()
    expect(page.locator("#logs")).to_contain_text("Test event")
    state["logs"].pop()
    visit(page, "network")
    page.click("#wifiForget")
    expect(page.locator("#confirmation")).to_have_accessible_name("Forget network?")
    page.click("#cancelAction")
    expect(page.locator("#wifiForget")).to_be_focused()


def gateway(page, requests):
    """Editing a different page must keep unsaved fields on the shared form."""
    visit(page, "gateway")
    expect(page.locator("#test")).to_be_hidden()
    expect(page.locator("#apply")).to_be_visible()
    assert page.locator("#apply").bounding_box()["width"] == page.locator("#restart").bounding_box()["width"]
    expect(page.locator("#gateway [name=port]")).to_be_hidden()
    discovery = page.get_by_role("switch", name="Home Assistant discovery")
    expect(discovery).to_be_checked()
    discovery.press("Space")
    page.click("#gateway summary")
    page.fill("#settings [name=topic]", "")
    page.click("#gateway summary")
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
    page.get_by_role("switch", name="Local broker").uncheck()
    clear = page.get_by_role("switch", name="Clear saved password")
    clear.check()
    expect(page.locator("#settings [name=password]")).to_be_disabled()
    clear.uncheck()
    expect(page.locator("#settings [name=password]")).to_be_enabled()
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
        assert data["ha"] is False
        assert data["password"] is None
        assert data["topic"] == "desk" and data["server"] == "mqtt://192.0.2.2:1883"
    assert [data["local"] for _, data in requests] == [False, False, True]


def installed_gateway(page, state):
    """A missing configuration must direct the owner to recovery and keep setup unavailable."""
    state["phase"] = "Configuration error"
    page.goto("https://soliobridge.local/")
    expect(page.locator("#phase")).to_have_text("Configuration error")
    expect(page.locator("#open")).to_be_hidden()
    expect(page.locator("#gatewayError")).to_contain_text("Activity log")
    visit(page, "gateway")
    expect(page.locator("#gatewayError")).to_contain_text("restore a matching backup")
    expect(page.locator("#service")).not_to_be_checked()
    expect(page.locator("[name=mode]")).to_be_hidden()
    expect(page.locator("[name=mode] option")).to_have_count(1)
    expect(page.locator("[name=mode]")).to_have_value("standalone")
    for language, phase, guidance, identity, error in [
        ("en", "Configuration error", "restore a matching backup", "this bridge only", "Invalid JSON backup."),
        ("de", "Konfigurationsfehler", "passende Sicherung", "nur auf dieser Bridge", "Ungültige JSON-Sicherung."),
    ]:
        visit(page, "general")
        page.select_option("#language", language)
        expect(page.locator("#phase")).to_have_text(phase)
        for width in (320, 1280):
            page.set_viewport_size(dict(width=width, height=800))
            visit(page, "gateway")
            expect(page.locator("#gatewayError")).to_be_visible()
            expect(page.locator("#gatewayError")).to_contain_text(guidance)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            visit(page, "backup")
            expect(page.locator("#backupPage")).to_contain_text(identity)
            page.set_input_files("#upload", dict(name="bad.json", mimeType="application/json", buffer=b"{"))
            expect(page.locator("#message")).to_have_text(error)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    visit(page, "general")
    page.select_option("#language", "en")
    visit(page, "gateway")
    state["phase"] = "Running"
    refresh(page)
    expect(page.locator("#gatewayError")).to_be_hidden()
    expect(page.locator("#open")).to_be_visible()
    expect(page.locator("#service")).to_be_checked()
    expect(page.locator("#gateway [name=port]")).to_be_hidden()
    for tab in ("gateway", "mqtt", "backup"):
        visit(page, tab)
        assert "partition 8" not in page.locator("main").inner_text().lower()
