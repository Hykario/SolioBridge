"use strict";

window.createNavigation = function ({ $, put, session, onChange }) {
  document.querySelector(".skip").onclick = event => {
    // Keep the active tab in the URL while moving keyboard focus past the rail.
    event.preventDefault();
    $("content").focus();
  };

  let tab = "overview";
  const tabs = [...document.querySelectorAll("[data-tab]")];
  const navItems = tabs.filter(button => button.closest("nav"));
  const permitted = button =>
    (session.board || !button.classList.contains("board-only")) &&
    (!session.setupOnly || button.dataset.tab === "network");
  const narrow = matchMedia("(max-width: 1030px)");
  function menu(open) {
    open = open && narrow.matches && !session.setupOnly;
    document.body.classList.toggle("menu-open", open);
    $("menu").setAttribute("aria-expanded", String(open));
    $("content").inert = open;
    if (open) $("closeMenu").focus();
  }
  function filterSettings() {
    const normalize = s => s.toLowerCase().replace(/[-\s‐‑]/g, "");
    const words = $("search").value.trim().split(/\s+/).map(normalize);
    let count = 0;
    for (const b of navItems) {
      const aliases = window.searchTerms?.[b.dataset.tab] || "";
      const text = normalize([b.textContent, b.dataset.tab, b.dataset.terms, aliases].join(" "));
      b.hidden = !permitted(b) || !words.every(w => text.includes(w));
      if (!b.hidden) count++;
    }
    $("noMatch").hidden = count > 0;
  }
  $("menu").onclick = () => menu(true);
  $("closeMenu").onclick = $("scrim").onclick = () => {
    menu(false);
    $("menu").focus();
  };
  narrow.onchange = () => menu(false);
  $("search").oninput = filterSettings;
  $("search").onkeydown = event => {
    if (event.key === "Enter") {
      event.preventDefault();
      navItems.find(b => !b.hidden)?.click();
    }
  };
  document.addEventListener("keydown", event => {
    if (session.setupOnly || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      if ($("search").value) {
        $("search").value = "";
        filterSettings();
      } else if (document.body.classList.contains("menu-open")) $("closeMenu").click();
    }
    if (
      (event.key === "/" && !event.target.matches("input,textarea,select")) ||
      ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k")
    ) {
      event.preventDefault();
      menu(true);
      $("search").focus();
      $("search").select();
    }
  });
  function navigate() {
    const { board, setupOnly } = session;
    $("confirmation").close("cancel");
    if (setupOnly && location.hash !== "#network") history.replaceState(null, "", "#network");
    const selected =
      tabs.find(b => b.dataset.tab === location.hash.slice(1) && permitted(b)) ||
      tabs.find(b => b.dataset.tab === "overview");
    const previousTab = tab;
    tab = selected.dataset.tab;
    menu(false);
    $("search").value = "";
    filterSettings();
    for (const btn of tabs) {
      btn.classList.toggle("selected", btn === selected);
      if (btn === selected) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    }
    const title = selected.textContent.trim();
    put("heading", title);
    document.title = title + " · SolioBridge";
    for (const view of document.querySelectorAll("[data-view]"))
      view.hidden = !view.dataset.view.split(" ").includes(tab);
    $("back").hidden = tab === "overview";
    const editor =
      tab === "network"
        ? !board && $("network").querySelector(".lab-only")
        : ["gateway", "mqtt"].includes(tab) && $(tab);
    $("save").hidden = !editor;
    if (editor) editor.append($("save"));
    $("test").hidden = tab !== "mqtt";
    $("tools").hidden = tab !== "activity";
    $("more").hidden = tab !== "diagnostics";
    put("logtitle", tab === "diagnostics" ? "Recent activity" : "Service events");
    onChange(tab, previousTab);
    window.scrollTo(0, 0);
  }
  for (const btn of document.querySelectorAll("[data-tab],[data-go]")) {
    btn.onclick = () => {
      const target = btn.dataset.tab || btn.dataset.go;
      if (target === tab) navigate();
      else location.hash = target;
    };
  }
  $("more").onclick = () => (location.hash = "activity");
  window.addEventListener("hashchange", navigate);
  window.addEventListener("pageshow", () => window.scrollTo(0, 0));

  return {
    navigate,
    get tab() {
      return tab;
    },
  };
};
