"""Token administration in the installed dashboard, with a synthetic credential."""

from playwright.sync_api import expect

from _dashboard import display_modes, refresh


def bridge_mqtt(page, state):
    settings = state["bridgeMqtt"]
    before = state["config"].copy()

    def save(route):
        data = route.request.post_data_json
        assert set(data) == {"enabled", "discovery", "control"}
        settings.update(data, connected=data["enabled"])
        return route.fulfill(json="Bridge MQTT settings saved.")

    page.route("**/bridge-mqtt", save)
    page.goto("https://soliobridge.local/#mqtt")
    toggle = page.locator("#bridgePublish")
    options = page.locator("#bridgeMqttOptions")
    for german in (False, True):
        if german:
            page.evaluate("window.setLanguage('de')")
            expect(page.locator("html")).to_have_attribute("lang", "de")
        expect(page.locator("#bridgeMqttTitle")).to_have_text(
            "SolioBridge über MQTT" if german else "SolioBridge on MQTT")
        state["updateTrial"] = True
        refresh(page)
        expect(toggle).to_be_disabled()
        state["updateTrial"] = False
        refresh(page)
        for width, dark in display_modes(page):
            expect(toggle).not_to_be_checked()
            expect(options).to_be_hidden()
            toggle.press("Space")
            expect(options).to_be_visible()
            expect(page.locator("#bridgeTopic")).to_have_text(settings["topic"])
            for name in ("Discovery", "Control"):
                field = page.locator("#bridge" + name)
                expect(field).not_to_be_checked()
                field.press("Space")
                expect(field).to_be_enabled()
                expect(field).to_be_checked()
            assert settings["discovery"] and settings["control"]
            assert page.locator("#bridgeMqtt").evaluate("""card =>
                document.documentElement.scrollWidth <= innerWidth && card.scrollWidth <= card.clientWidth &&
                [...card.querySelectorAll('input')].every(c => c.offsetWidth === 38 && c.offsetHeight === 22 &&
                    c.parentElement.offsetHeight >= 44)
            """), (width, dark, german)
            toggle.press("Space")
            expect(options).to_be_hidden()
            assert not settings["control"] and not settings["discovery"]
            assert state["config"] == before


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
