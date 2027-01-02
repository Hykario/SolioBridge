"""Automatic schedules and manual updates from files and releases."""

from playwright.sync_api import Page, Route, expect

from _dashboard import display_modes, refresh, visit


def schedule_layout(page, panel):
    """Compare both update forms with the shared switch and action sizes."""
    for width, dark in display_modes(page):
        sizes = panel.locator("button").evaluate_all(
            "buttons => buttons.map(b => [b.offsetWidth, b.offsetHeight])")
        assert sizes == [sizes[0]] * 3 and sizes[0][1] == 44, (width, sizes)
        assert panel.evaluate("""panel => {
            const toggle = panel.querySelector('.radio-toggle input[role=switch]');
            const time = panel.querySelector('input[type=time]');
            const save = panel.querySelector('form button');
            return toggle.offsetWidth === 38 && toggle.offsetHeight === 22 &&
                toggle.parentElement.offsetHeight >= 44 && time.offsetHeight === save.offsetHeight &&
                (innerWidth > 560 ? time.offsetTop === save.offsetTop :
                    time.offsetTop + time.offsetHeight <= save.offsetTop);
        }"""), (width, dark)


def _system_schedule(page, system, timer):
    enabled = system.get_by_role("switch", name="Automatic updates")
    time = system.get_by_label("Daily check")
    save = system.get_by_role("button", name="Save", exact=True)
    notice = system.locator("[data-notice]")
    expect(enabled).not_to_be_checked()
    expect(enabled).to_have_accessible_description("Updates the system and Zigbee2MQTT, then restarts the bridge.")
    expect(time).to_have_value("03:00")
    expect(time).to_be_disabled()
    expect(save).to_be_disabled()
    expect(time).to_have_accessible_description("Europe/Berlin")
    enabled.press("Space")
    enabled.press("Tab")
    expect(time).to_be_focused()
    expect(system.locator("[data-sync]")).to_contain_text("time server in General")
    time.fill("04:35")
    schedule_layout(page, system)
    refresh(page)
    expect(time).to_have_value("04:35")
    expect(notice).to_have_text("Unsaved changes.")
    for status, error in [(400, "valid update time"), (409, "Bridge busy"), (507, "free storage")]:
        page.route("**/updates", lambda r, *, code=status: r.fulfill(status=code), times=1)
        save.click()
        expect(notice).to_contain_text(error)
        expect(time).to_have_value("04:35")
        assert not timer["enabled"]
    with page.expect_request("**/updates") as request:
        save.press("Enter")
    assert request.value.post_data_json == dict(action="schedule", scope="system", enabled=True, time="04:35")
    expect(notice).to_have_text("Schedule saved.")
    expect(save).to_be_disabled()


def _zigbee_schedule(page, zigbee):
    visit(page, "gateway")
    expect(page.locator("#zigbeeVersion")).to_be_visible()
    expect(page.locator("#zigbeeVersion")).to_have_text("2.14.4")
    expect(page.locator("#systemUpdates")).to_be_hidden()
    auto = zigbee.get_by_role("switch", name="Automatic updates")
    daily = zigbee.get_by_label("Daily check")
    apply = zigbee.get_by_role("button", name="Save", exact=True)
    expect(auto).not_to_be_checked()
    expect(auto).to_have_accessible_description("Updates Zigbee2MQTT and its driver, then restarts the bridge.")
    expect(daily).to_have_value("03:00")
    expect(daily).to_be_disabled()
    expect(daily).to_have_accessible_description("Europe/Berlin")
    auto.press("Space")
    auto.press("Tab")
    expect(daily).to_be_focused()
    daily.fill("04:35")
    expect(zigbee.locator("[data-priority]")).to_be_visible()
    schedule_layout(page, zigbee)
    daily.fill("05:10")
    expect(zigbee.locator("[data-priority]")).to_be_hidden()
    refresh(page)
    expect(daily).to_have_value("05:10")
    with page.expect_request("**/updates") as request:
        apply.press("Enter")
    assert request.value.post_data_json == dict(action="schedule", scope="z2m", enabled=True, time="05:10")
    expect(zigbee.locator("[data-notice]")).to_have_text("Schedule saved.")
    expect(apply).to_be_disabled()


def scheduled_updates(page, state):
    schedules = state["updateSchedule"]
    timer = schedules["system"]
    system = page.locator("#systemUpdates")
    zigbee = page.locator("#zigbeeUpdates")
    _system_schedule(page, system, timer)
    _zigbee_schedule(page, zigbee)
    assert timer == dict(enabled=True, time="04:35", running=False)
    state["radio"]["network"]["synced"] = True
    for scope, panel in [("system", system), ("z2m", zigbee)]:
        schedules[scope]["running"] = True
        refresh(page)
        expect(panel.locator("[data-result]")).to_have_text("Automatic update in progress.")
        for group in (system, zigbee):
            expect(group.locator("[data-sync]")).to_be_hidden()
            for control in group.locator("button, form input").all():
                expect(control).to_be_disabled()
        schedules[scope]["running"] = False
    visit(page, "updates")
    state["radio"]["network"]["synced"] = False
    state["updateTrial"] = True
    refresh(page)
    expect(system.locator("form")).to_be_hidden()
    expect(zigbee.locator("[data-options]")).to_have_attribute("hidden", "")
    state["updateTrial"] = False
    result = system.locator("[data-result]")
    for key, text in [("skipped", "skipped"), ("current", "No updates available"), ("failed", "failed"),
                      ("installing", "started"), ("updated", "installed")]:
        timer["last"] = dict(date="2026-03-20", result=key)
        refresh(page)
        expect(result).to_contain_text("2026-03-20")
        expect(result).to_contain_text(text)
        expect(zigbee.locator("[data-result]")).to_be_empty()


def _choose_package(page, chooser, data):
    with page.expect_file_chooser() as picker:
        chooser.click()
    picker.value.set_files(dict(name="offline.sbu", mimeType="application/octet-stream", buffer=data))


def _system_packages(page, updates, chooser):
    binary = updates.binary
    _choose_package(page, chooser, b"not a package")
    expect(page.locator("#systemUpdates [data-package]")).to_contain_text("valid .sbu")
    assert not updates.transfers
    _choose_package(page, chooser, binary[:-1] + b"X")
    expect(page.locator("#systemUpdates [data-package]")).to_contain_text("valid .sbu")
    _choose_package(page, chooser, binary.replace(b"A" * 86, b"B" * 86))
    expect(page.locator("#systemUpdates [data-package]")).to_contain_text("Update rejected")
    _choose_package(page, chooser, binary)
    expect(page.locator("#packageVersions")).to_have_text("v1.2.0 → v1.2.3")
    expect(page.locator("#packageZigbee")).to_have_text("2.15.0")
    expect(page.locator("#packageZigbee")).to_be_visible()
    expect(page.locator("#packageName")).to_have_text("offline.sbu")
    expect(page.locator("#packageReview")).to_have_accessible_description(
        "The bridge will restart. Keep power connected.")
    expect(page.locator("#installPackage")).to_have_text("Install")
    page.click("#cancelPackage")
    expect(page.locator("#packageReview")).to_be_hidden()
    assert not updates.checks and updates.transfers == ["inspect-package"] * 2
    page.click("#checkUpdates")
    status = page.locator("#systemUpdates [data-release]")
    expect(status).to_have_text("No updates available.")
    updates.response.update(state="rejected")
    page.click("#checkUpdates")
    expect(status).to_have_text("Could not verify an update.")
    updates.response = dict(retryAfter=2)
    page.click("#checkUpdates")
    expect(status).to_contain_text("Too many checks. Try again at ")
    expect(status).to_contain_text("(local time)")
    expect(page.locator("#checkUpdates")).to_be_disabled()
    expect(status).to_have_text("You can check for updates again.")
    expect(page.locator("#checkUpdates")).to_be_enabled()
    assert len(updates.checks) == 3, "The dashboard must not retry automatically"


def _german_system_schedule(page, state):
    chooser = page.locator("#chooseUpdate")
    visit(page, "general")
    page.select_option("#language", "de")
    expect(page.locator("html")).to_have_attribute("lang", "de")
    visit(page, "mqtt")
    page.route("**/test", lambda r: r.fulfill(status=409, json="Validating the update."), times=1)
    page.click("#test")
    expect(page.locator("#message")).to_have_text("Das Update wird geprüft.")
    visit(page, "updates")
    expect(page.locator("#checkUpdates")).to_have_text("Updates suchen")
    expect(chooser).to_have_text("Datei wählen")
    page.set_viewport_size(dict(width=320, height=800))
    system = page.locator("#systemUpdates")
    automatic = system.get_by_role("switch", name="Automatische Updates")
    expect(automatic).to_be_checked()
    expect(automatic).to_have_accessible_description(
        "Aktualisiert das System und Zigbee2MQTT und startet die Bridge neu.")
    save = system.get_by_role("button", name="Speichern")
    expect(system.get_by_label("Tägliche Prüfung")).to_have_value("04:35")
    expect(system.locator("[data-result]")).to_contain_text("Automatisches Update installiert.")
    expect(system.locator("[data-sync]")).to_contain_text("Zeitserver unter „Allgemein“")
    schedule_layout(page, system)
    automatic.uncheck()
    save.click()
    expect(system.locator("[data-notice]")).to_have_text("Zeitplan gespeichert.")
    assert not state["updateSchedule"]["system"]["enabled"] and state["updateSchedule"]["z2m"]["enabled"]
    state["updateSchedule"]["system"]["last"] = dict(date="2026-03-21", result="rollback")
    refresh(page)
    outcome = system.locator("[data-result]")
    expect(outcome).to_contain_text("Dieser Zeitplan ist aus.")
    automatic.check()
    save.click()
    expect(system.locator("[data-notice]")).to_have_text("Zeitplan gespeichert.")
    refresh(page)
    expect(outcome).to_have_text("2026-03-21 · Vorherige Version wiederhergestellt.")
    page.set_viewport_size(dict(width=1280, height=800))


def _german_zigbee_schedule(page):
    status = page.locator("#systemUpdates [data-release]")
    page.click("#checkUpdates")
    expect(status).to_contain_text("Zu viele Anfragen.")
    expect(status).to_contain_text("Uhr (Ortszeit)")
    expect(page.locator("#checkUpdates")).to_be_disabled()
    visit(page, "gateway")
    expect(page.get_by_role("heading", name="Zigbee2MQTT-Updates")).to_be_visible()
    expect(page.locator("#chooseUpdate")).to_be_hidden()
    expect(page.locator("#checkZigbeeUpdates")).to_be_disabled()
    expect(status).to_have_text("Du kannst wieder nach Updates suchen.")
    zigbee = page.locator("#zigbeeUpdates")
    auto = zigbee.get_by_role("switch", name="Automatische Updates")
    expect(auto).to_be_checked()
    expect(auto).to_have_accessible_description("Aktualisiert Zigbee2MQTT und den Treiber und startet die Bridge neu.")
    daily = zigbee.get_by_label("Tägliche Prüfung")
    expect(daily).to_have_value("05:10")
    daily.fill("04:35")
    expect(zigbee.locator("[data-priority]")).to_contain_text("Systemupdates haben Vorrang.")
    schedule_layout(page, zigbee)
    daily.fill("05:10")
    expect(zigbee.get_by_role("button", name="Speichern")).to_be_disabled()


def _zigbee_packages(page, updates):
    binary = updates.binary
    result = page.locator("#zigbeeUpdates [data-releases]")
    updates.response = dict(state="checked", releases=[], upstream="2.15.0")
    page.locator("#checkZigbeeUpdates").press("Enter")
    expect(result).to_contain_text("Zigbee2MQTT 2.15.0")
    expect(result).to_contain_text("signiertes SolioBridge-Paket")
    expect(result.locator("button, a")).to_have_count(0)
    updates.response = dict(state="checked", releases=[updates.package])
    page.click("#checkZigbeeUpdates")
    review = page.locator("#zigbeeUpdates [data-releases] button")
    expect(review).to_have_text("Ansehen")
    expect(review).to_have_accessible_description("Zigbee2MQTT 2.15.0")
    review.click()
    expect(page.locator("#packageName")).to_be_hidden()
    expect(page.locator("#packageZigbee")).to_be_hidden()
    expect(page.locator("#packageComponent")).to_have_text("Zigbee2MQTT")
    expect(page.locator("#packageDriver")).to_have_text("11.3.0 → 11.4.3")
    expect(page.locator("#packageVersions")).to_have_text("2.14.4 → 2.15.0")
    page.click("#cancelPackage")
    visit(page, "overview")
    expect(page.locator("#zigbeeUpdates")).to_be_hidden()
    expect(page.locator("#zigbeeFirmware")).to_be_hidden()
    visit(page, "gateway")
    chooser = page.locator("#chooseZigbeeUpdate")
    _choose_package(page, chooser, binary)
    expect(page.locator("#packageTitle")).to_have_text("Update installieren?")
    expect(page.locator("#packageReview")).to_have_accessible_description(
        "Die Bridge startet neu. Trenne sie nicht vom Strom.")
    expect(page.locator("#installPackage")).to_have_text("Installieren")
    expect(page.locator("#packageComponent")).to_have_text("Zigbee2MQTT")
    expect(page.locator("#packageDriver")).to_have_text("11.3.0 → 11.4.3")
    expect(page.locator("#packageVersions")).to_have_text("2.14.4 → 2.15.0")
    pending: list[Route] = []

    def hold_install(route: Route) -> None:
        if route.request.post_data_json["action"] == "install-package":
            pending.append(route)
        else:
            route.fallback()

    page.route("**/updates", hold_install)
    with page.expect_request(lambda r: r.url.endswith("/updates") and r.post_data_json["action"] == "install-package"):
        page.click("#installPackage")
    meter = page.get_by_role("progressbar", name="Update wird gespeichert…")
    expect(meter).to_have_attribute("aria-valuenow", "100")
    expect(meter).to_have_accessible_description("Zigbee2MQTT 2.15.0")
    expect(chooser).to_be_hidden()
    pending.pop().fallback()
    page.unroute("**/updates", hold_install)
    expect(page.locator("#zigbeeUpdates [data-package]")).to_contain_text("Bridge startet neu")
    expect(meter).to_be_hidden()
    assert updates.transfers == ["inspect-package"] * 4 + ["begin-package", "package-chunk", "install-package"]
    assert updates.checks == ["system"] * 4 + ["z2m"] * 2


def update_settings(page, bridge):
    visit(page, "updates")
    expect(page.locator("#build")).to_have_text("v1.2.0")
    expect(page.locator("#zigbeeFirmware")).to_be_hidden()
    expect(page.locator("#updates select")).to_have_count(0)
    chooser = page.locator("#chooseUpdate")
    expect(chooser).to_have_text("Choose file")
    expect(page.locator("#checkUpdates")).to_have_text("Check for updates")
    page.set_viewport_size(dict(width=1280, height=800))
    assert chooser.bounding_box()["y"] == page.locator("#checkUpdates").bounding_box()["y"]
    scheduled_updates(page, bridge.state)
    _system_packages(page, bridge.updates, chooser)
    _german_system_schedule(page, bridge.state)
    _german_zigbee_schedule(page)
    _zigbee_packages(page, bridge.updates)


def _interrupted_download(page: Page) -> None:
    progress = dict(running=True, offset=21, length=25)

    def download(route: Route) -> None:
        if route.request.post_data_json["action"] == "download-status":
            route.fulfill(json=progress)
        else:
            route.fallback()

    page.route("**/updates", download)
    install = page.locator("#installPackage")
    expect(install).to_be_visible()
    expect(install).to_be_enabled()
    install.press("Enter")
    meter = page.get_by_role("progressbar", name="Update wird heruntergeladen…")
    expect(meter).to_have_attribute("aria-valuenow", "84")
    expect(meter).to_have_accessible_description("v1.2.3 · Zigbee2MQTT 2.15.0")
    expect(page.locator("#checkUpdates")).to_be_hidden()
    expect(page.locator("#systemUpdates [data-releases]")).to_be_hidden()
    expect(page.locator("#systemUpdates [role=switch]")).to_be_disabled()
    for width, dark in display_modes(page):
        expect(page.get_by_text("84%", exact=True)).to_be_visible()
        fraction = meter.evaluate("el => el.firstElementChild.offsetWidth / el.offsetWidth")
        assert abs(fraction - 0.84) < 0.01, (width, dark, fraction)
    progress.update(running=False, failed=True)
    expect(page.locator("#systemUpdates [data-package]")).to_contain_text("Update-Status unbekannt")
    expect(meter).to_be_hidden()
    expect(page.locator("#checkUpdates")).to_be_enabled()
    page.unroute("**/updates", download)


def system_download(page, updates):
    visit(page, "updates")
    page.reload()
    visit(page, "updates")
    updates.response = dict(state="checked", releases=[updates.package])
    page.click("#checkUpdates")
    prepare = page.get_by_role("button", name="Ansehen", exact=True)
    expect(prepare).to_have_accessible_description("v1.2.3 · Zigbee2MQTT 2.15.0")
    prepare.click()
    expect(page.locator("#packageVersions")).to_contain_text("v1.2.0 → v1.2.3")
    page.click("#cancelPackage")
    expect(page.locator("#packageReview")).to_be_hidden()
    prepare.press("Enter")
    _interrupted_download(page)
    prepare.click()
    page.click("#installPackage")
    expect(page.locator("#systemUpdates [data-package]")).to_contain_text("Bridge startet neu")
    assert updates.transfers[-3:] == ["download-package", "download-status", "install-package"]
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
