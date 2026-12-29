"""Use the dashboard's visible navigation in Playwright tests."""

LAB_TABS = ("general", "network", "gateway", "mqtt", "backup", "diagnostics",
            "updates", "activity", "overview")
BOARD_TABS = ("panel", "security", "bluetooth", "matter")

# Assert the actual controls as well as the navigation state. Several pages
# use a different ID for the view because the old ID identifies a button.
ANCHORS = {
    "overview": "#overview",
    "general": "#language",
    "network": "#network",
    "gateway": "#settings [name=mode]",
    "mqtt": "#settings [name=local]",
    "backup": "#backup",
    "diagnostics": "#facts",
    "updates": "#build",
    "activity": "#activity",
    "panel": '[data-view="panel"]',
    "security": "#credentials",
    "bluetooth": "#btEnabled",
    "matter": '[data-view="matter"]',
}


def sidebar(page):
    from playwright.sync_api import expect

    if page.locator("#menu").is_visible():
        page.click("#menu")
    expect(page.locator("#search")).to_be_visible()


def active(page, name):
    from playwright.sync_api import expect

    expect(page.locator(f'[data-tab="{name}"]')).to_have_attribute("aria-current", "page")
    expect(page.locator(ANCHORS[name])).to_be_visible()


def visit(page, name):
    if name != "activity":
        sidebar(page)
    page.click(f'[data-tab="{name}"]')
    active(page, name)


def check_links(page, links, security):
    from playwright.sync_api import expect

    expect(page.locator("#wlan0-security")).to_have_text(security)
    for device in ("eth0", "wlan0"):
        link = links[device]
        expect(page.locator(f"#{device}-mac")).to_have_text(link["mac"] or "—")
        expect(page.locator(f"#{device}-ipv6")).to_have_text(" · ".join(link["ipv6"]) or "—")


def layout(page, tabs, widths):
    for width in widths:
        page.set_viewport_size({"width": width, "height": 920})
        for tab in tabs:
            visit(page, tab)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width, tab)
