(function (globalScope) {
  "use strict";

  // The frame every desktop page shares: the icon set and the sidebar (brand, sections, footer note).
  // The Learning App (/app/) and the local pages (/create, /library, /episodes/:id) both render their
  // sidebar from here, so the navigation cannot drift apart. Pure functions: they return markup and read
  // nothing from the page.

  const ICONS = {
    home: "<path d=\"M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z\"/>",
    practice: "<path d=\"M12 3a7 7 0 0 0-4 12.7V18a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.3A7 7 0 0 0 12 3zM9.5 21h5\"/>",
    library: "<path d=\"M5 4h4v16H5zM10 4h4v16h-4zM15.5 5.5l3.8-1 3 14.6-3.8 1z\"/>",
    table: "<path d=\"M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14\"/>",
    player: "<path d=\"M8 5v14l11-7z\"/>",
    create: "<path d=\"M12 5v14M5 12h14\"/>",
    play: "<path d=\"M8 5v14l11-7z\"/>",
    pause: "<path d=\"M7 5h4v14H7zM13 5h4v14h-4z\"/>",
    back: "<path d=\"M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z\"/>",
    forward: "<path d=\"M12 5V2l5 4-5 4V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z\"/>",
    prev: "<path d=\"M6 5h2v14H6zM20 5v14L9 12z\"/>",
    next: "<path d=\"M16 5h2v14h-2zM4 5l11 7L4 19z\"/>",
    star: "<path d=\"M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 17l-5.6 3 1.3-6.2L3 9.5l6.3-.7z\"/>",
    close: "<path d=\"M6 6l12 12M18 6 6 18\"/>"
  };

  // Icons drawn only with lines have no area to fill, so a container that just fills its icons shows nothing at all.
  // They carry their own class and are stroked wherever they are used (see .icon-line in shell.css).
  const LINE_ICONS = Object.freeze(["create", "close"]);

  function icon(name) {
    return "<svg class=\"icon" + (LINE_ICONS.includes(name) ? " icon-line" : "") + "\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\">" + ICONS[name] + "</svg>";
  }

  function esc(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // The sections of the application, in sidebar order. `hash` sections are screens of the Learning App;
  // `path` sections are the local desktop pages and are offered on a desktop-sized window only.
  const NAV_ITEMS = Object.freeze([
    Object.freeze({ id: "home", title: "Главная", icon: "home", hash: "#/home" }),
    Object.freeze({ id: "practice", title: "Практика", icon: "practice", hash: "#/practice" }),
    Object.freeze({ id: "lessons", title: "Мои занятия", icon: "library", hash: "#/lessons" }),
    Object.freeze({ id: "create", title: "Создать занятие", icon: "create", path: "/create" }),
    Object.freeze({ id: "table", title: "Таблица занятий", icon: "table", path: "/library" })
  ]);

  // Which sidebar section a local page belongs to. The episode page is a player, like the app's own
  // player screen, and marks no section.
  function sectionForPath(pathname) {
    const path = String(pathname || "");
    if (path === "/create") {
      return "create";
    }
    return /^\/episodes\//.test(path) ? "" : "table";
  }

  // options.current  the id of the section being shown ("" for none)
  // options.inApp    true inside the Learning App: its screens are linked by hash alone, without a reload
  // options.desktop  false on a phone-sized window, where the local desktop pages are not offered
  // options.lesson   the current lesson number, when known
  // options.runtime  { appMode, label, warning } as resolved by the server, when known
  function navHtml(options) {
    const settings = options || {};
    const appRoot = settings.inApp ? "" : "/";
    const links = NAV_ITEMS
      .filter(function (item) { return item.hash || settings.desktop !== false; })
      .map(function (item) {
        return "<a class=\"nav-link\" data-nav=\"" + item.id + "\" href=\"" + (item.hash ? appRoot + item.hash : item.path) + "\""
          + (settings.current === item.id ? " aria-current=\"page\"" : "") + ">"
          + icon(item.icon) + "<span>" + esc(item.title) + "</span></a>";
      });
    const lesson = Number(settings.lesson);
    const runtime = settings.runtime;
    // The one resolved mode (APP_MODE). Shown so a demo recording is never mistaken for a real one.
    const mode = runtime && runtime.label
      ? "<br><span class=\"mode-badge\" data-mode=\"" + esc(runtime.appMode) + "\""
        + (runtime.warning ? " title=\"" + esc(runtime.warning) + "\"" : "") + ">Сейчас: " + esc(runtime.label) + "</span>"
      : "";
    // The brand is the way Home: one link holding the logo tile and the app's name.
    return "<a class=\"brand\" href=\"" + appRoot + "#/home\" title=\"На главную\"><span class=\"brand-mark\" lang=\"ja\" aria-hidden=\"true\">日</span><span class=\"brand-name\">Мой японский</span></a>"
      + "<div class=\"nav-links\">" + links.join("") + "</div>"
      + "<p class=\"nav-note\">Minna no Nihongo, 2-е издание" + (Number.isInteger(lesson) && lesson > 0 ? "<br>Урок " + lesson + " сейчас" : "") + mode + "</p>";
  }

  const api = { ICONS: ICONS, LINE_ICONS: LINE_ICONS, NAV_ITEMS: NAV_ITEMS, icon: icon, navHtml: navHtml, sectionForPath: sectionForPath };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  globalScope.AppShell = api;
})(typeof window !== "undefined" ? window : globalThis);
