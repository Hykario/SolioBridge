"""Use headless Chromium against the isolated lab only."""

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
        for width in (320, 390, 710, 931, 1280):
            page.set_viewport_size({"width": width, "height": 960})
            for tab in ("gateway", "network", "system", "activity", "overview"):
                page.click(f'[data-tab="{tab}"]')
                expect(page.locator(f'[data-tab="{tab}"]')).to_have_attribute(
                    "aria-current", "page"
                )
                assert page.evaluate(
                    "document.documentElement.scrollWidth <= innerWidth"
                ), (width, tab)
        page.click("#more")
        page.fill("#filter", "nonmatching-message-8931")
        expect(page.locator("#logs")).to_have_text("No matching events")
        page.fill("#filter", "System")
        expect(page.locator("#logs")).to_contain_text("System")
        page.go_back()
        expect(page.locator("#overview")).to_be_visible()
        page.click("#theme")
        page.reload()
        expect(page.locator("html")).to_have_class("dark")
        page.click("#theme")
        page.click('[data-tab="network"]')
        page.select_option("[name=network]", "static")
        expect(page.locator("[name=address]")).to_be_visible()
        page.click('[data-tab="system"]')
        with page.expect_download() as dl:
            page.click("#backup")
        page.on("dialog", lambda d: d.accept())
        page.set_input_files("#upload", dl.value.path())
        expect(page.locator("#message")).to_contain_text("Settings saved", timeout=30000)
        page.click('[data-tab="gateway"]')
        expect(page.locator('[name="port"]')).to_have_value(state["config"]["port"])
        page.click('[data-tab="activity"]')
        page.click("#pause")
        expect(page.locator("#pause")).to_have_text("Resume")
        page.click("#pause")
        assert not errors, errors
        assert call()["config"] == state["config"]
        print("Dashboard layout, theme, backup download, restore and pause passed")
        browser.close()
