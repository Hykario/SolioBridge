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
    "gateway": "#gateway summary",
    "mqtt": "#settings [name=local]",
    "backup": "#backup",
    "diagnostics": "#stats",
    "updates": "#build",
    "activity": "#activity",
    "panel": '[data-view="panel"]',
    "security": "#adminBtn",
    "bluetooth": "#btEnabled",
    "matter": '[data-view="matter"]',
}


def refresh(page):
    """Wait for the same status request as the periodic dashboard poll."""
    page.evaluate("window.dashboard.refresh()")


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
        details = page.locator(f"#{device}IPv4")
        if not details.evaluate("node => node.open"):
            details.locator("summary").click()
        link = links[device]
        expect(page.locator(f"#{device}-mac")).to_be_visible()
        expect(page.locator(f"#{device}-mac")).to_have_text(link["mac"] or "—")
        expect(page.locator(f"#{device}-ipv6")).to_have_text(" · ".join(link["ipv6"]) or "—")
        details.locator("summary").click()


def layout(page, tabs, widths):
    for width in widths:
        page.set_viewport_size({"width": width, "height": 920})
        for tab in tabs:
            visit(page, tab)
            problems = page.evaluate("""() => {
                const problems = [];
                if (document.documentElement.scrollWidth > innerWidth) problems.push("page overflow");
                for (const control of document.querySelectorAll('input[type="checkbox"]')) {
                    if (!control.matches('.radio-toggle input[role="switch"]'))
                        problems.push("unstyled switch " + (control.id || control.name));
                    if (control.offsetWidth && (control.offsetWidth !== 38 || control.offsetHeight !== 22 ||
                            control.parentElement.offsetHeight < 44))
                        problems.push("switch size " + (control.id || control.name));
                }
                for (const action of document.querySelectorAll("main button, #open")) {
                    if (!action.offsetWidth || action.matches("header button, .quick, .simple, #clock, #matterFilters button"))
                        continue;
                    const icon = action.matches("#reboot, .matter-pages button");
                    if (action.offsetHeight !== 44 || action.scrollWidth > action.clientWidth ||
                        (icon ? action.offsetWidth !== 44 : innerWidth > 560 && action.offsetWidth !== 176))
                        problems.push([action.id, action.offsetWidth, action.offsetHeight]);
                }
                return problems;
            }""")
            assert not problems, (width, tab, problems)


def display_modes(page):
    """Exercise desktop and mobile layouts in both themes, then restore the view."""
    viewport = page.viewport_size
    theme = page.locator("#theme")
    previous = theme.is_checked()
    for dark in (True, False):
        page.set_viewport_size(dict(width=1280, height=800))
        theme.set_checked(dark)
        assert page.locator("html").evaluate("el => el.classList.contains('dark')") == dark
        for width in (1280, 320):
            page.set_viewport_size(dict(width=width, height=800))
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            yield width, dark
    page.set_viewport_size(dict(width=1280, height=800))
    theme.set_checked(previous)
    page.set_viewport_size(viewport)
