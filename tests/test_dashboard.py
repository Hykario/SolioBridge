"""Exercise the lab profile. The standalone run requires the isolated QEMU fixture."""

import re

from _dashboard import BOARD_TABS, LAB_TABS, active, layout, sidebar, visit


def check_lab(page):
    """Run on both an intercepted response and the real virtual guest."""
    from playwright.sync_api import expect

    active(page, "overview")
    sidebar(page)
    for tab in BOARD_TABS:
        expect(page.locator(f'[data-tab="{tab}"]')).to_be_hidden()
    layout(page, LAB_TABS, (320, 390, 710, 931, 1280))
    visit(page, "diagnostics")
    expect(page.locator("#diagnostics")).to_be_hidden()
    page.click("#more")
    active(page, "activity")
    page.fill("#filter", "nonmatching-message-8931")
    expect(page.locator("#logs")).to_have_text("No matching events")
    page.fill("#filter", "System")
    expect(page.locator("#logs")).to_contain_text("System")
    page.go_back()
    active(page, "diagnostics")
    page.get_by_role("switch", name="Dark mode").check()
    page.reload()
    expect(page.locator("html")).to_have_class(re.compile(r"\bdark\b"))
    active(page, "diagnostics")
    visit(page, "overview")

    def tile_colors():
        return page.locator("#overview .quick .tile:visible").evaluate_all("""tiles => tiles.map(tile => {
            const {color, backgroundColor} = getComputedStyle(tile);
            return [color, backgroundColor];
        })""")

    dark = tile_colors()
    assert dark
    page.get_by_role("switch", name="Dark mode").uncheck()
    for (icon, background), (light_icon, light_background) in zip(dark, tile_colors(), strict=True):
        assert icon != light_icon and background != light_background, (icon, background)
    visit(page, "updates")
    expect(page.locator("#shutdown")).to_be_visible()
    expect(page.locator("#checkUpdates")).to_be_hidden()
    visit(page, "general")
    expect(page.locator("#localNetwork")).to_be_hidden()
    visit(page, "network")
    expect(page.locator("#wifiEnabled")).to_be_hidden()
    page.select_option("[name=network]", "static")
    expect(page.locator("[name=address]")).to_be_visible()
    expect(page.locator("#apply")).to_be_visible()
    visit(page, "backup")


if __name__ == "__main__":
    from playwright.sync_api import sync_playwright, expect
    from test_gateway import url, wait, call

    state = wait(lambda s: s["fixture"])
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 980})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url)
        expect(page.locator("#phase")).not_to_have_text("Connecting")
        assert page.request.post(url + "/backup", data={}).status == 403
        assert page.evaluate(
            "document.fonts.ready.then(() => document.fonts.check('14px Inter'))"
        )
        check_lab(page)
        with page.expect_download() as dl:
            page.click("#backup")
        page.set_input_files("#upload", dl.value.path())
        page.click("#confirmAction")
        expect(page.locator("#message")).to_contain_text("Settings saved", timeout=30000)
        visit(page, "gateway")
        expect(page.locator('[name="port"]')).to_have_value(state["config"]["port"])
        visit(page, "activity")
        live = page.get_by_role("switch", name="Live")
        live.uncheck()
        expect(live).not_to_be_checked()
        live.check()
        assert not errors, errors
        assert call()["config"] == state["config"]
        print("Dashboard layout, theme, backup download, restore and pause passed")
        browser.close()
