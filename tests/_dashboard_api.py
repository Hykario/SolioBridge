"""Bridge integrations in the installed dashboard, using synthetic data."""

from playwright.sync_api import expect

from _dashboard import display_modes, refresh


def bridge_mqtt(page, state):
    settings = state["bridgeMqtt"]
    before = state["config"].copy()

    renames = []

    def save(route):
        data = route.request.post_data_json
        if set(data) == {"friendlyName", "updateEntityIds"}:
            if settings["enabled"] and not settings["connected"]:
                return route.fulfill(status=409, json="Reconnect to the broker before renaming.")
            renames.append(data)
            settings["topic"] = data["friendlyName"]
            return route.fulfill(json="Bridge MQTT settings saved.")
        assert set(data) == {"enabled", "discovery", "control", "maintenance"}
        settings.update(data, connected=data["enabled"])
        return route.fulfill(json="Bridge MQTT settings saved.")

    page.route("**/bridge-mqtt", save)
    page.goto("https://soliobridge.local/#mqtt")
    toggle = page.locator("#bridgePublish")
    options = page.locator("#bridgeMqttOptions")
    name = page.locator("#bridgeName")
    rename = page.locator("#renameBridge")
    ids = page.locator("#renameIds")
    dialog = page.locator("#renameDialog")
    saved = page.locator("#bridgeFriendlyName")
    status = page.locator("#bridgeMqttStatus")
    for german in (False, True):
        if german:
            page.evaluate("window.setLanguage('de')")
            expect(page.locator("html")).to_have_attribute("lang", "de")
        expect(page.locator("#bridgeMqttTitle")).to_have_text(
            "SolioBridge über MQTT" if german else "SolioBridge on MQTT")
        state["updateTrial"] = True
        refresh(page)
        expect(toggle).to_be_disabled()
        expect(rename).to_be_disabled()
        state["updateTrial"] = False
        refresh(page)
        for width, dark in display_modes(page):
            expect(toggle).not_to_be_checked()
            expect(options).to_be_hidden()
            toggle.press("Space")
            expect(options).to_be_visible()
            connected = "Verbunden" if german else "Connected"
            disconnected = "Nicht verbunden" if german else "Not connected"
            expect(status).to_have_text(connected)
            expect(page.locator("#mqttStatus")).to_have_text(connected)
            expect(saved).to_have_text(settings["topic"])
            expect(rename).to_have_text("Umbenennen" if german else "Rename")
            rename.press("Enter")
            expect(ids).to_be_hidden()
            expect(name).to_have_value(settings["topic"])
            name.fill("Discard")
            name.press("Escape")
            expect(dialog).to_be_hidden()
            expect(rename).to_be_focused()
            expect(page.locator("#bridgeMaintenance").locator("..")).to_have_text(
                "Neustarts und Updates erlauben" if german else "Allow restarts and updates")
            for option in ("Discovery", "Control", "Maintenance"):
                field = page.locator("#bridge" + option)
                expect(field).not_to_be_checked()
                field.press("Space")
                expect(field).to_be_enabled()
                expect(field).to_be_checked()
            assert settings["discovery"] and settings["control"] and settings["maintenance"]
            rename.press("Enter")
            expect(name).to_have_value(settings["topic"])
            expect(ids).not_to_be_checked()
            expect(ids).to_be_visible()
            name.fill("   ")
            name.press("Enter")
            expect(page.locator("#renameError")).to_be_visible()
            new_name = f"Hall {width} {dark} {german}"
            name.fill(new_name)
            ids.press("Space")
            warning = page.locator("#renameWarning")
            expect(warning).to_be_visible()
            assert dialog.evaluate("""d =>
                document.documentElement.scrollWidth <= innerWidth && d.scrollWidth <= d.clientWidth &&
                [...d.querySelectorAll('button,input:not([type=checkbox])')].every(c => c.offsetHeight >= 44) &&
                d.querySelector('[role=switch]').offsetWidth === 38 &&
                d.querySelector('[role=switch]').offsetHeight === 22 &&
                d.querySelector('[role=switch]').parentElement.offsetHeight >= 44
            """), (width, dark, german)
            if not dark:
                ids.press("Space")
                expect(warning).to_be_hidden()
            settings.update(connected=False, failed=True)
            refresh(page)
            expect(status).to_have_text(disconnected)
            expect(page.locator("#mqttStatus")).to_have_text(connected)
            expect(name).to_have_value(new_name)
            name.press("Enter")
            expect(page.locator("#renameError")).to_contain_text("Broker" if german else "broker")
            assert settings["topic"] != new_name
            settings.update(connected=True, failed=False)
            state["zigbeeMqtt"] = "Not connected"
            refresh(page)
            expect(status).to_have_text(connected)
            expect(page.locator("#mqttStatus")).to_have_text(disconnected)
            state["zigbeeMqtt"] = "Connected"
            page.locator("#confirmRename").press("Enter")
            expect(dialog).to_be_hidden()
            assert renames[-1] == {"friendlyName": new_name, "updateEntityIds": dark}
            expect(saved).to_have_text(new_name)
            rename.press("Enter")
            expect(ids).not_to_be_checked()
            expect(warning).to_be_hidden()
            name.fill("Unsaved")
            page.locator("#cancelRename").press("Space")
            expect(saved).to_have_text(new_name)
            assert page.locator("#bridgeMqtt").evaluate("""card =>
                document.documentElement.scrollWidth <= innerWidth && card.scrollWidth <= card.clientWidth &&
                [...card.querySelectorAll('input[type=checkbox]:not(dialog input)')].every(c =>
                    c.offsetWidth === 38 && c.offsetHeight === 22 && c.parentElement.offsetHeight >= 44)
            """), (width, dark, german)
            toggle.press("Space")
            expect(options).to_be_hidden()
            assert not settings["control"] and not settings["discovery"] and not settings["maintenance"]
            assert state["config"] == before
    page.route("**/status", lambda route: route.abort())
    refresh(page)
    expect(page.locator("#mqttStatus")).to_have_text("Offline")
    expect(status).to_have_text("Offline")
    expect(rename).to_be_disabled()


def tokens(page, state):
    entries = state["apiTokens"]
    name = "X" * 48
    secret = "sb_" + "Z" * 43

    def change(route):
        data = route.request.post_data_json
        if data["action"] == "create":
            assert data["name"] == name and data["scope"] == "bridge"
            entries.append(dict(id="test", name=name, scope="bridge"))
            return route.fulfill(status=201, json={"token": secret})
        assert data == dict(action="revoke", id="test")
        entries.clear()
        return route.fulfill(json="Token revoked.")

    page.route("**/api-tokens", change)
    page.goto("https://soliobridge.local/#security")
    for german in (False, True):
        if german:
            page.evaluate("window.setLanguage('de')")
            expect(page.locator("html")).to_have_attribute("lang", "de")
        page.evaluate("navigator.clipboard.writeText = async value => { window.copied = value; }")
        new = page.locator("#newToken")
        expect(new).to_have_text("Token erstellen" if german else "Create token")
        page.locator("#copyUrl").press("Enter")
        assert page.evaluate("window.copied") == "https://soliobridge.local/api/v1"
        state["updateTrial"] = True
        refresh(page)
        expect(new).to_be_disabled()
        state["updateTrial"] = False
        refresh(page)
        for width, dark in display_modes(page):
            new.press("Enter")
            expect(page.locator("#tokenName")).to_be_focused()
            expect(page.locator("#tokenControl")).not_to_be_checked()
            assert page.locator("#tokenDialog").evaluate("""dialog => {
                const control = dialog.querySelector('[role=switch]');
                return dialog.scrollWidth <= dialog.clientWidth && control.offsetWidth === 38 &&
                    control.offsetHeight === 22 && control.parentElement.offsetHeight >= 44 &&
                    dialog.querySelector('#createToken').offsetHeight === 44;
            }"""), (width, dark, german)
            page.fill("#tokenName", name)
            page.locator("#tokenControl").press("Space")
            page.locator("#createToken").press("Enter")
            value = page.locator("#tokenValue")
            expect(value).to_have_value(secret)
            page.locator("#copyToken").press("Enter")
            assert page.evaluate("window.copied") == secret
            page.keyboard.press("Escape")
            expect(value).to_have_value("")
            expect(page.locator("#apiList b")).to_have_text(name)
            expect(page.locator("#apiList p")).to_have_text("Bridge-Steuerung" if german else "Bridge control")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            revoke = page.locator("#apiList button")
            revoke.press("Enter")
            page.keyboard.press("Escape")
            page.wait_for_function("document.getElementById('confirmation').onclose === null")
            expect(revoke).to_be_visible()
            revoke.press("Enter")
            page.locator("#confirmAction").press("Enter")
            expect(page.locator("#apiList")).to_be_hidden()
