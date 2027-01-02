"""Power, SSH, front panel, backup and diagnostics checks."""

import json

from playwright.sync_api import expect

from _dashboard import BOARD_TABS, LAB_TABS, active, display_modes, layout, refresh, sidebar, visit


def restart(page):
    """Intercept the power control locally, including offline and busy transitions."""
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
    refresh(page)
    expect(button).to_be_disabled()
    expect(reason).to_be_visible()
    expect(button).to_have_accessible_description("Reconnect to restart the bridge.")
    page.unroute("**/status")
    refresh(page)
    expect(button).to_be_enabled()
    visit(page, "mqtt")
    # Check immediately when the action settles. Waiting for the next poll
    # would conceal a stale disabled flag left behind by its status refresh.
    assert button.evaluate("""async b => {
        const request = document.getElementById("test").onclick();
        const during = b.disabled;
        await request;
        return [during, b.disabled];
    }""") == [True, False]
    visit(page, "overview")

    dialog = page.get_by_role("dialog", name="Restart bridge?")
    button.click()
    expect(dialog).to_have_accessible_description("Both web apps will disconnect.")
    expect(page.locator("#cancelAction")).to_be_focused()
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    assert not calls
    expect(button).to_be_enabled()
    button.click()
    dialog.get_by_role("button", name="Restart").click()
    expect(page.locator("#message")).to_have_text("Another operation is in progress")
    expect(button).to_be_enabled()
    expect(reason).to_be_hidden()
    button.click()
    dialog.get_by_role("button", name="Restart").click()
    expect(reason).to_have_text("Restarting bridge…")
    refresh(page)
    expect(button).to_be_disabled()
    assert calls == ["https://soliobridge.local/reboot"] * 2


def chip_temperature(page, state):
    """A missing chip reading must not leave the last temperature on screen."""
    visit(page, "diagnostics")
    tile = page.locator("#temp")
    expect(tile).to_be_visible()
    expect(tile.locator(".line")).to_have_text("Chip temperature")
    expect(tile.locator("b")).to_have_text("34 °C")
    for invalid, next_value in [({"temp": None}, 35), ({}, 36), ({"temp": "34"}, 37), ({"temp": False}, 34)]:
        del state["temp"]
        state.update(invalid)
        refresh(page)
        expect(tile).to_be_visible()
        expect(tile.locator("b")).to_have_text("— Unavailable")
        expect(page.locator("#cpu")).to_be_visible()
        expect(page.locator("#phase")).to_have_text("Running")
        state["temp"] = next_value
        refresh(page)
        expect(tile).to_be_visible()
        expect(tile.locator("b")).to_have_text(f"{next_value} °C")


def root_login(page, ssh, german=False):
    """Root login uses the existing credentials and changes independently of SSH."""
    switch = page.get_by_role("switch", name="Root-Anmeldung erlauben" if german else "Allow root login")
    root = page.locator("#rootCommand")
    expect(switch).to_have_accessible_description(
        "Alle mit SSH-Zugang erhalten volle Kontrolle über die Bridge." if german else
        "Anyone with SSH access gets full control of the bridge.")
    expect(switch).not_to_be_checked()
    expect(root).to_be_hidden()
    expect(page.locator("#command")).to_have_text("ssh solio@soliobridge.local")
    page.route("**/radio", lambda r: r.fulfill(status=409, json="SSH settings changed. Try again."), times=1)
    switch.press("Space")
    expect(page.locator("#message")).to_contain_text("SSH-Einstellungen" if german else "SSH settings changed")
    expect(switch).not_to_be_checked()
    expect(root).to_be_hidden()
    revision = ssh["revision"]
    with page.expect_request("**/radio") as request:
        switch.press("Space")
    assert request.value.post_data_json == dict(action="ssh", operation="root", revision=revision, enabled=True)
    expect(page.locator("#message")).to_have_text("Root-Anmeldung aktiviert." if german else "Root login enabled.")
    expect(root).to_be_visible()
    expect(page.locator("#modal")).to_be_hidden()
    page.reload()
    expect(switch).to_be_checked()
    expect(root.locator("code")).to_have_text("ssh root@soliobridge.local")
    page.evaluate("navigator.clipboard.writeText = async value => { window.copied = value; }")
    for user in ("solio", "root"):
        copy = page.get_by_role("button", name=f"Befehl für {user} kopieren" if german else f"Copy {user} command")
        copy.press("Enter")
        assert page.evaluate("window.copied") == f"ssh {user}@soliobridge.local"
    for width, dark in display_modes(page):
        assert switch.evaluate("""control => {
            const other = document.getElementById("sshToggle");
            const label = control.closest(".radio-toggle");
            const rows = [...document.querySelectorAll("#connect .copy-line")];
            return control.offsetWidth === other.offsetWidth && control.offsetHeight === other.offsetHeight &&
                label.offsetHeight >= 44 && label.offsetLeft > document.getElementById("sshRootTitle").offsetLeft &&
                rows.length === 2 && rows.every(row => row.scrollWidth <= row.clientWidth &&
                    row.querySelector("button").offsetHeight === 44);
        }"""), (width, dark)
    switch.press("Space")
    expect(page.locator("#message")).to_have_text("Root-Anmeldung deaktiviert." if german else "Root login disabled.")
    expect(switch).not_to_be_checked()
    expect(root).to_be_hidden()
    expect(page.locator("#command")).to_be_visible()
    assert ssh["enabled"] and ssh["password"] and ssh["keys"] and not ssh["root"]


def ssh_settings(page, ssh):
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
    expect(page.locator("#keyData")).to_have_accessible_name("Public key (Ed25519 or ECDSA P-384)")
    page.fill("#keyName", "<b>Laptop</b>")
    page.fill("#keyData", "synthetic key")
    page.click("#submit")
    expect(page.locator("#keys b")).to_have_text("<b>Laptop</b>")
    page.click("#enable")
    expect(page.locator("#command")).to_have_text("ssh solio@soliobridge.local")
    expect(page.locator("#sshStatus")).to_have_text("On")
    root_login(page, ssh)
    page.set_viewport_size(dict(width=320, height=720))
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.click("#sshToggle")
    page.click("#submit")
    expect(page.locator("#panelBody")).to_be_hidden()


def panel_settings(page, state):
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
    expect(page.locator("#panelVoice")).to_have_text("Muted")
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
    expect(page.locator("#volumeValue")).to_have_text("63%")
    refresh(page)
    expect(page.locator("#beep")).to_be_enabled()
    expect(page.locator("#level")).to_have_text("63 %")
    assert state["panel"]["volume"] == 63


def backup_and_restore(page, bridge):
    downloads = {}
    for action in ["diagnostics", "backup"]:
        visit(page, action)
        with page.expect_download() as downloaded:
            page.click("#" + action)
        downloads[action] = downloaded.value.path()
        assert json.loads(downloads[action].read_bytes()) == bridge.exports[action]
        assert downloaded.value.suggested_filename == f"soliobridge-{action}.json"
    page.set_input_files("#upload", downloads["backup"])
    expect(page.locator("#confirmation")).to_have_accessible_name("Restore backup?")
    page.click("#cancelAction")
    assert not bridge.restored
    page.set_input_files("#upload", downloads["backup"])
    page.click("#confirmAction")
    expect(page.locator("#message")).to_have_text("Backup restored. Gateway restarting.")
    assert bridge.restored == [bridge.exports["backup"]]


def german_system(page, ssh):
    visit(page, "diagnostics")
    expect(page.locator("#diagnostics")).to_have_text("Diagnose herunterladen")
    expect(page.locator("#temp")).to_be_visible()
    expect(page.locator("#temp .line")).to_have_text("Chiptemperatur")
    expect(page.locator("#temp b")).to_have_text("34 °C")
    visit(page, "security")
    expect(page.locator("#ssh h2")).to_have_text("SSH-Zugang")
    page.click("#sshToggle")
    page.click("#keyBtn")
    expect(page.locator("#keyData")).to_have_accessible_name("Öffentlicher Schlüssel (Ed25519 oder ECDSA P-384)")
    page.click("#close")
    page.click("#enable")
    expect(page.locator("#sshStatus")).to_have_text("Ein")
    root_login(page, ssh, german=True)
    page.click("#sshToggle")
    page.click("#submit")
    expect(page.locator("#panelBody")).to_be_hidden()
    page.click("#adminBtn")
    expect(page.locator("#credentials button")).to_have_text("Passwort ändern")
    sidebar(page)
    page.fill("#search", "Lautstärke")
    page.press("#search", "Enter")
    active(page, "panel")
    expect(page.get_by_role("slider", name="Lautstärke")).to_have_value("63")
    expect(page.locator("#panelSpeaker")).to_be_hidden()
    expect(page.locator("#voiceLabel")).to_be_hidden()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size(dict(width=1280, height=920))
    assert abs(page.locator("#volume").bounding_box()["y"] - page.locator("#beep").bounding_box()["y"]) < 8
    expect(page.get_by_label("IP-Adresse bei kurzem Tastendruck vorlesen")).not_to_be_checked()
    page.locator("#resetHelp summary").click()
    expect(page.locator("#resetHelp")).to_contain_text("15 Sekunden")
    page.locator("#theme").check()
    expect(page.locator("html.dark")).to_have_count(1)
    layout(page, BOARD_TABS + LAB_TABS, (320, 390, 1280))
    page.set_viewport_size(dict(width=320, height=800))
    visit(page, "gateway")
    for selector in ("#heading", "#phase"):
        assert page.locator(selector).evaluate("element => element.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(element).lineHeight))")
    page.set_viewport_size(dict(width=1280, height=920))
