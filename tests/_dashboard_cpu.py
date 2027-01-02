"""Check CPU mode changes through the installed dashboard."""

from _dashboard import display_modes, refresh, visit


def cpu_power(page, state: dict) -> None:
    from playwright.sync_api import expect

    cpu = state["radio"]["cpu"]
    page.goto("https://soliobridge.local/")
    visit(page, "general")
    mode, rate = page.locator("#cpuMode"), page.locator("#cpuRate")
    expect(mode).to_have_value("performance")
    expect(rate).to_be_hidden()
    expect(page.locator("#cpuCurrent")).to_have_text("1500 MHz")
    expect(page.locator("#powerChart #cpuChart")).to_be_visible()
    expect(page.locator("#cpuAverage")).to_have_text("1500 MHz")
    mode.select_option("balanced")
    expect(page.locator("#cpuRange")).to_contain_text("600–1500 MHz")
    page.click("#saveCpu")
    expect(page.locator("#message")).to_have_text("CPU settings saved.")
    expect(mode).to_be_enabled()
    mode.select_option("manual")
    mode.press("Tab")
    expect(rate).to_be_focused()
    assert rate.locator("option").all_text_contents() == [f"{mhz} MHz" for mhz in cpu["rates"]]
    rate.select_option("1200")
    cpu["current"] = 600
    refresh(page)
    expect(rate).to_have_value("1200")
    expect(page.locator("#cpuCurrent")).to_have_text("600 MHz")
    rate.press("Tab")
    expect(page.locator("#saveCpu")).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.locator("#cpuCurrent")).to_have_text("1200 MHz")
    cpu.update(running=False, current=1500)
    refresh(page)
    expect(page.locator("#cpuStartup")).to_be_visible()
    expect(page.locator("#cpuCurrent")).to_have_text("1500 MHz")
    for language in ("en", "de"):
        if language == "de":
            page.select_option("#language", language)
            expect(page.locator("#cpuHeading")).to_have_text("CPU-Leistung")
            expect(mode.locator("option:checked")).to_have_text("Manuell")
        for width, dark in display_modes(page):
            expect(page.locator(".clock-key")).to_have_text(
                "Average frequency" if language == "en" else "Mittlere Frequenz")
            assert page.locator("#cpuChart").evaluate("""chart =>
                chart.scrollWidth <= chart.clientWidth && chart.querySelector('svg').clientWidth > 150
            """), (width, dark)
            expect(rate).to_have_value("1200")
            expect(page.locator("#cpuStartup")).to_contain_text(
                "until the gateway is running" if language == "en" else "bis das Gateway bereit ist")
            assert page.evaluate("""() => {
                const controls = [...document.querySelectorAll('#cpuPower select, #saveCpu')];
                const height = c => document.querySelector(c.matches("select") ? "#localZone" : "#saveNetwork").offsetHeight;
                return controls.every(c => c.offsetHeight === height(c) && c.scrollWidth <= c.clientWidth &&
                    c.getBoundingClientRect().right <= innerWidth);
            }"""), (width, dark)
    cpu.update(running=True, current=1200)
    refresh(page)
    expect(page.locator("#cpuStartup")).to_be_hidden()
    expect(page.locator("#cpuCurrent")).to_have_text("1200 MHz")
    mode.select_option("saving")
    expect(rate).to_be_hidden()
    expect(page.locator("#cpuRange")).to_contain_text("200–1000 MHz")
    page.click("#saveCpu")
    expect(page.locator("#cpuCurrent")).to_have_text("1000 MHz")
    page.route("**/radio", lambda route: route.fulfill(status=503, json="Could not apply CPU settings."))
    mode.select_option("performance")
    page.click("#saveCpu")
    expect(mode).to_have_value("saving")
    expect(page.locator("#message")).to_have_text("CPU-Einstellungen konnten nicht übernommen werden.")
    cpu_history(page)
    state["radio"].pop("cpu")
    refresh(page)
    expect(page.locator("#cpuPower")).to_be_hidden()
    expect(page.locator("#cpuChart")).to_be_hidden()


def cpu_history(page) -> None:
    from playwright.sync_api import expect

    sample = dict(current=1000, temp=44, samples=[[60000, 0, 200], [59000, 3, 400],
                                                 [2000, 9, None], [1000, 20, 200], [0, 17.3, 280]])
    page.route("**/cpu-live", lambda route: route.fulfill(json=sample))
    visit(page, "diagnostics")
    expect(page.locator("#resourceChart #cpuChart")).to_be_visible()
    expect(page.locator("#cpuAverage")).to_have_text("280 MHz")
    expect(page.locator("#cpuCurrent")).to_have_text("1000 MHz")
    expect(page.locator("#cpuLoad")).to_have_text("17,3%")
    expect(page.locator("#cpu b")).to_have_text("17,3%")
    expect(page.locator("#temp b")).to_have_text("44 °C")
    assert page.locator("#clockLine").get_attribute("d").count("M") == 2
    assert page.locator("#clockArea").get_attribute("d").count("Z") == 2
    assert page.locator("#loadLine").get_attribute("d").count("M") == 1
    refresh(page)
    expect(page.locator("#cpu b")).to_have_text("17,3%")
    page.route("**/cpu-live", lambda route: route.fulfill(status=503))
    expect(page.locator("#cpuAverage")).to_have_text("—")
    expect(page.locator("#clockLine")).to_have_attribute("d", "")
    expect(page.locator("#clockArea")).to_have_attribute("d", "")
    page.unroute("**/cpu-live")
    expect(page.locator("#cpuAverage")).to_have_text("1000 MHz")
    visit(page, "overview")
    expect(page.locator("#cpuChart")).to_be_hidden()
    visit(page, "general")
    expect(page.locator("#powerChart #cpuChart")).to_be_visible()
