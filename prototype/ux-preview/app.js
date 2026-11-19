"use strict";

// UX preview: the interface. DEMO ONLY.
//
// Plain DOM, no framework. All state is local to the page (plus localStorage for the
// resume position, queue and favourites). Playback is a simulated clock: no audio is
// played and no request is ever made. See docs/PRODUCT_UX_VISION.md.

(function (globalScope) {
  const Data = globalScope.UxPreviewData;
  const Logic = globalScope.UxPreviewLogic;
  const doc = globalScope.document;

  const DESKTOP_MIN_WIDTH = 900;
  const TICK_MS = 250;
  const DEMO_FAST_SCALE = 30;

  const ROUTES = Object.freeze({
    home: { title: "Главная", icon: "home" },
    practice: { title: "Практика", icon: "practice" },
    lessons: { title: "Мои занятия", icon: "library" },
    player: { title: "Плеер", icon: "player" }
  });

  const ICONS = {
    home: "<path d=\"M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z\"/>",
    practice: "<path d=\"M12 3a7 7 0 0 0-4 12.7V18a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.3A7 7 0 0 0 12 3zM9.5 21h5\"/>",
    library: "<path d=\"M5 4h4v16H5zM10 4h4v16h-4zM15.5 5.5l3.8-1 3 14.6-3.8 1z\"/>",
    player: "<path d=\"M8 5v14l11-7z\"/>",
    play: "<path d=\"M8 5v14l11-7z\"/>",
    pause: "<path d=\"M7 5h4v14H7zM13 5h4v14h-4z\"/>",
    back: "<path d=\"M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z\"/>",
    forward: "<path d=\"M12 5V2l5 4-5 4V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z\"/>",
    prev: "<path d=\"M6 5h2v14H6zM20 5v14L9 12z\"/>",
    next: "<path d=\"M16 5h2v14h-2zM4 5l11 7L4 19z\"/>",
    star: "<path d=\"M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 17l-5.6 3 1.3-6.2L3 9.5l6.3-.7z\"/>"
  };

  function icon(name, extraClass) {
    return "<svg class=\"icon " + (extraClass || "") + "\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\">" + ICONS[name] + "</svg>";
  }

  function esc(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Japanese runs get lang="ja" so they use a Japanese font and a roomier line height.
  const JAPANESE_RUN = /([\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF\u301C]+)/;
  function rich(text) {
    return String(text === undefined || text === null ? "" : text)
      .split(JAPANESE_RUN)
      .map(function (part, index) {
        return index % 2 === 1 ? "<span lang=\"ja\" class=\"jp\">" + esc(part) + "</span>" : esc(part);
      })
      .join("");
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  let storage = null;
  try {
    storage = globalScope.localStorage || null;
  } catch (_error) {
    storage = null;
  }
  const store = Logic.createStore(storage);
  Logic.seedDemoState(store, Data.SEED);
  const player = Logic.createPlayer({ episodes: Data.EPISODES, store: store });

  const ui = {
    deviceMode: "auto",
    route: { name: "home", sub: "" },
    practice: freshPractice(),
    library: { query: "", goal: "all", status: "all", favoritesOnly: false },
    showText: false,
    sheetReturnFocus: null,
    toastTimer: null
  };

  function freshPractice() {
    return {
      lesson: Data.CURRENT.lesson,
      goal: "any",
      selected: new Set(Data.CURRENT.focusTopicIds),
      current: new Set(Data.CURRENT.focusTopicIds),
      review: new Set(Data.CURRENT.reviewTopicIds),
      scenario: "meeting"
    };
  }

  const $ = function (selector, scope) { return (scope || doc).querySelector(selector); };
  const appEl = $("#app");
  const mainEl = $("#main");
  const miniEl = $("#mini");
  const navEl = $("#nav");
  const sheetRoot = $("#sheetRoot");
  const toastEl = $("#toast");

  function isDesktop() {
    return appEl.getAttribute("data-device") === "desktop";
  }

  function applyDevice() {
    const width = globalScope.innerWidth || 0;
    const effective = ui.deviceMode === "auto" ? (width >= DESKTOP_MIN_WIDTH ? "desktop" : "phone") : ui.deviceMode;
    const changed = appEl.getAttribute("data-device") !== effective;
    appEl.setAttribute("data-device", effective);
    return changed;
  }

  function topic(id) { return Data.topicsById[id]; }
  function episodeById(id) { return Data.EPISODES.find(function (episode) { return episode.id === id; }); }

  function snapshot() {
    const state = store.load();
    return { progress: state.positions, completed: state.completed, favorites: state.favorites };
  }

  // ---------------------------------------------------------------------------
  // Small components
  // ---------------------------------------------------------------------------

  const STATUS_LABELS = { new: "Новое", inProgress: "В процессе", done: "Прослушано" };

  function goalBadge(episode) {
    const goal = Data.GOALS[episode.goal];
    return "<span class=\"badge badge-goal goal-" + episode.goal + "\">" + esc(goal.label) + "</span>";
  }

  function topicChips(episode, limit) {
    if (episode.goal === "dialogue") {
      const scenario = Data.SCENARIOS.find(function (entry) { return entry.id === episode.scenario; });
      return scenario ? "<ul class=\"chips\"><li class=\"chip\">" + esc(scenario.title) + "</li></ul>" : "";
    }
    const max = limit || 3;
    const shown = episode.topicIds.slice(0, max).map(function (id) {
      return "<li class=\"chip\">" + rich(topic(id).label) + "</li>";
    });
    const rest = episode.topicIds.length - shown.length;
    if (rest > 0) {
      shown.push("<li class=\"chip chip-more\">ещё " + rest + "</li>");
    }
    return "<ul class=\"chips\" aria-label=\"Темы занятия\">" + shown.join("") + "</ul>";
  }

  function episodeMeta(episode) {
    const snap = snapshot();
    const status = Logic.episodeStatus(episode, snap.progress, snap.completed);
    const position = snap.progress[episode.id] || 0;
    const parts = [Logic.formatMinutesShort(episode.durationSec)];
    if (episode.items) {
      parts.push(episode.items + " " + Logic.pluralRu(episode.items, "фраза", "фразы", "фраз"));
    }
    parts.push(episode.when);
    const statusText = status === "inProgress"
      ? "Прослушано " + Math.round((position / episode.durationSec) * 100) + "%"
      : STATUS_LABELS[status];
    return "<p class=\"meta\"><span class=\"status status-" + status + "\">" + esc(statusText) + "</span> · " + esc(parts.join(" · ")) + "</p>";
  }

  function progressBar(episode) {
    const position = snapshot().progress[episode.id] || 0;
    if (position <= 0) {
      return "";
    }
    const percent = Math.min(100, Math.round((position / episode.durationSec) * 100));
    return "<div class=\"bar\" aria-hidden=\"true\"><span style=\"width:" + percent + "%\"></span></div>";
  }

  // options: note (match explanation), regenerate (desktop only), compact
  function episodeCard(episode, options) {
    const opts = options || {};
    const snap = snapshot();
    const status = Logic.episodeStatus(episode, snap.progress, snap.completed);
    const position = snap.progress[episode.id] || 0;
    const inQueue = player.getState().queue.some(function (entry) { return entry.id === episode.id; });
    const fav = Boolean(snap.favorites[episode.id]);
    const playLabel = status === "inProgress" ? "Продолжить с " + Logic.formatTime(position) : "Слушать";
    return "<article class=\"card ep" + (opts.compact ? " ep-compact" : "") + "\" data-episode=\"" + esc(episode.id) + "\">"
      + "<div class=\"ep-head\">" + goalBadge(episode)
      + (episode.mixed ? "<span class=\"badge badge-mixed\">Повторение</span>" : "")
      + "<span class=\"badge badge-demo\" title=\"Демо-данные\">Демо</span></div>"
      + "<h3 class=\"ep-title\">" + rich(episode.title) + "</h3>"
      + topicChips(episode)
      + episodeMeta(episode)
      + progressBar(episode)
      + (opts.note ? "<p class=\"match-note\">" + opts.note + "</p>" : "")
      + "<div class=\"actions\">"
      + "<button type=\"button\" class=\"btn btn-primary\" data-action=\"play\" data-id=\"" + esc(episode.id) + "\">" + icon("play") + "<span>" + esc(playLabel) + "</span></button>"
      + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"queue-add\" data-id=\"" + esc(episode.id) + "\"" + (inQueue ? " aria-disabled=\"true\"" : "") + ">" + (inQueue ? "В очереди" : "В очередь") + "</button>"
      + "<button type=\"button\" class=\"icon-btn fav" + (fav ? " is-on" : "") + "\" data-action=\"fav\" data-id=\"" + esc(episode.id) + "\" aria-pressed=\"" + fav + "\" aria-label=\"В избранное: " + esc(episode.title) + "\">" + icon("star") + "</button>"
      + (opts.regenerate && isDesktop() ? "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"regenerate\" data-id=\"" + esc(episode.id) + "\">Пересоздать</button>" : "")
      + "</div></article>";
  }

  function phoneNote() {
    return "<p class=\"boundary\">Создание доступно на компьютере. Здесь можно слушать уже готовые занятия.</p>";
  }

  // ---------------------------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------------------------

  function renderNav() {
    const items = ["home", "practice", "lessons"].map(function (name) {
      const active = ui.route.name === name;
      return "<a class=\"nav-link\" href=\"#/" + name + "\"" + (active ? " aria-current=\"page\"" : "") + ">"
        + icon(ROUTES[name].icon) + "<span>" + esc(ROUTES[name].title) + "</span></a>";
    });
    navEl.innerHTML = "<div class=\"brand\"><span class=\"brand-mark\" lang=\"ja\" aria-hidden=\"true\">日</span><span class=\"brand-name\">Мой японский</span></div>"
      + "<div class=\"nav-links\">" + items.join("") + "</div>"
      + "<p class=\"nav-note\">" + esc(Data.COURSE_TITLE) + "<br>Урок " + Data.CURRENT.lesson + " сейчас</p>";
  }

  function parseHash() {
    const parts = String(globalScope.location.hash || "").replace(/^#\/?/, "").split("/").filter(Boolean);
    const name = Object.prototype.hasOwnProperty.call(ROUTES, parts[0]) ? parts[0] : "home";
    return { name: name, sub: parts[1] || "" };
  }

  function go(hash) {
    if (globalScope.location.hash === hash) {
      route(false);
    } else {
      globalScope.location.hash = hash;
    }
  }

  function route(moveFocus) {
    ui.route = parseHash();
    if (ui.route.name === "practice" && !["lesson", "review", "dialogues"].includes(ui.route.sub)) {
      ui.route.sub = "lesson";
    }
    renderNav();
    renderMain();
    renderMini();
    doc.title = ROUTES[ui.route.name].title + " · Мой японский (демо)";
    if (moveFocus) {
      mainEl.focus({ preventScroll: true });
      if (globalScope.scrollTo) {
        try { globalScope.scrollTo(0, 0); } catch (_error) { /* not supported in every test DOM */ }
      }
    }
  }

  function renderMain() {
    const views = { home: viewHome, practice: viewPractice, lessons: viewLessons, player: viewPlayer };
    mainEl.innerHTML = views[ui.route.name]();
    // (route names are validated by parseHash against own keys only)
    mainEl.setAttribute("data-view", ui.route.name);
  }

  // A selector that finds the focused control again after its container is rebuilt.
  function focusSelector() {
    const active = doc.activeElement;
    if (!active || !(mainEl.contains(active) || miniEl.contains(active))) {
      return null;
    }
    if (active.id) {
      return "#" + active.id;
    }
    if (active.getAttribute("data-action")) {
      return "[data-action=\"" + active.getAttribute("data-action") + "\"]"
        + (active.getAttribute("data-id") ? "[data-id=\"" + active.getAttribute("data-id") + "\"]" : "")
        + (active.getAttribute("data-value") ? "[data-value=\"" + active.getAttribute("data-value") + "\"]" : "");
    }
    return null;
  }

  // If the control is gone or disabled (e.g. a removed queue item), focus lands on the page
  // content instead of falling back to <body>.
  function restoreFocus(selector) {
    if (!selector) {
      return;
    }
    const again = $(selector, mainEl) || $(selector, miniEl);
    if (again && !again.disabled) {
      again.focus({ preventScroll: true });
    } else {
      mainEl.focus({ preventScroll: true });
    }
  }

  // Re-render the current view but keep the focused control and the scroll position.
  function rerender() {
    const selector = focusSelector();
    const scroll = globalScope.scrollY || 0;
    renderMain();
    renderMini();
    restoreFocus(selector);
    if (globalScope.scrollTo) {
      try { globalScope.scrollTo(0, scroll); } catch (_error) { /* ignore */ }
    }
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("is-on");
    globalScope.clearTimeout(ui.toastTimer);
    ui.toastTimer = globalScope.setTimeout(function () { toastEl.classList.remove("is-on"); }, 2600);
  }

  // ---------------------------------------------------------------------------
  // Home
  // ---------------------------------------------------------------------------

  function resumeEpisode() {
    const state = player.getState();
    if (state.resumeId) {
      return episodeById(state.resumeId);
    }
    const snap = snapshot();
    return Data.EPISODES.find(function (episode) {
      return Logic.episodeStatus(episode, snap.progress, snap.completed) === "new";
    }) || Data.EPISODES[0];
  }

  function viewHome() {
    const episode = resumeEpisode();
    const snap = snapshot();
    const position = snap.progress[episode.id] || 0;
    const hasPosition = position > 0;
    const focusLabels = Data.CURRENT.focusTopicIds.map(function (id) { return rich(topic(id).label); }).join(", ");
    const queue = player.getState().queue;
    const continueRow = Data.EPISODES.filter(function (entry) {
      return entry.id !== episode.id && Logic.episodeStatus(entry, snap.progress, snap.completed) !== "done";
    }).sort(function (a, b) {
      const rank = function (entry) { return Logic.episodeStatus(entry, snap.progress, snap.completed) === "inProgress" ? 0 : 1; };
      return rank(a) - rank(b) || a.order - b.order;
    }).slice(0, 3);

    const queueMinutes = queue.reduce(function (sum, entry) { return sum + entry.durationSec; }, 0);
    const queueCard = queue.length > 0
      ? "<section class=\"card queue-card\" aria-labelledby=\"home-queue\"><h2 id=\"home-queue\">Очередь на прогулку</h2>"
        + "<p>" + queue.length + " " + Logic.pluralRu(queue.length, "занятие", "занятия", "занятий") + " · " + esc(Logic.formatMinutes(queueMinutes)) + "</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"queue-start\">" + icon("play") + "<span>Слушать очередь</span></button>"
        + "<a class=\"btn btn-quiet\" href=\"#/player\">Открыть очередь</a></div></section>"
      : "<section class=\"card queue-card\" aria-labelledby=\"home-queue\"><h2 id=\"home-queue\">Очередь на прогулку</h2>"
        + "<p>Соберите очередь заранее, до выхода из дома, и слушайте подряд, не заглядывая в телефон. За рулём телефоном не пользуйтесь.</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"queue-suggest\">Собрать из 3 занятий</button></div></section>";

    return "<div class=\"page page-home\">"
      + "<h1 class=\"page-title\">Главная</h1>"
      + "<section class=\"card hero\" aria-labelledby=\"hero-h\">"
      + "<p class=\"eyebrow\">" + (hasPosition ? "Продолжить" : "Начать") + "</p>"
      + "<h2 id=\"hero-h\" class=\"hero-title\">" + rich(episode.title) + "</h2>"
      + topicChips(episode)
      + episodeMeta(episode)
      + progressBar(episode)
      + "<button type=\"button\" class=\"btn btn-hero\" data-action=\"resume\" data-id=\"" + esc(episode.id) + "\">" + icon("play")
      + "<span>" + (hasPosition ? "Продолжить с " + Logic.formatTime(position) : "Слушать") + "</span></button>"
      + (hasPosition ? "<button type=\"button\" class=\"btn btn-link\" data-action=\"restart\" data-id=\"" + esc(episode.id) + "\">С начала</button>" : "")
      + "<p class=\"fine\">Место, где вы остановились, хранится только в этом браузере (демо). Синхронизации между устройствами пока нет.</p>"
      + "</section>"

      + "<section class=\"card lesson-card\" aria-labelledby=\"lesson-h\">"
      + "<p class=\"eyebrow\">Сейчас в учебнике · демо-данные</p>"
      + "<h2 id=\"lesson-h\">Урок " + Data.CURRENT.lesson + ": " + focusLabels + "</h2>"
      + "<p>" + esc(Data.COURSE_TITLE) + ". Пройденные уроки считаются «встречавшимися», а не «выученными».</p>"
      + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"quick\" data-value=\"lesson\">Практиковать урок " + Data.CURRENT.lesson + "</button></div>"
      + "</section>"

      + "<section aria-labelledby=\"quick-h\" class=\"quick\"><h2 id=\"quick-h\">Быстрая практика</h2><div class=\"tiles\">"
      + "<button type=\"button\" class=\"tile\" data-action=\"quick\" data-value=\"lesson\"><strong>Говорю сам</strong><span>Фразы по теме урока " + Data.CURRENT.lesson + "</span></button>"
      + "<button type=\"button\" class=\"tile\" data-action=\"quick\" data-value=\"review\"><strong>Повторение</strong><span>Текущий урок и прошлые темы вперемешку</span></button>"
      + "<button type=\"button\" class=\"tile\" data-action=\"quick\" data-value=\"dialogue\"><strong>Диалог</strong><span>Договориться о встрече</span></button>"
      + "</div></section>"

      + "<section aria-labelledby=\"cont-h\" class=\"continue\"><div class=\"row-head\"><h2 id=\"cont-h\">Продолжить слушать</h2><a class=\"link\" href=\"#/lessons\">Все занятия</a></div>"
      + "<div class=\"scroller\">" + continueRow.map(function (entry) { return episodeCard(entry, { compact: true }); }).join("") + "</div></section>"

      + queueCard
      + (isDesktop() ? "" : phoneNote())
      + "</div>";
  }

  // ---------------------------------------------------------------------------
  // Practice
  // ---------------------------------------------------------------------------

  function practiceTabs() {
    const tabs = [
      ["lesson", "По уроку"],
      ["review", "Повторение"],
      ["dialogues", "Диалоги"]
    ];
    return "<nav class=\"tabs\" aria-label=\"Что практикуем\">" + tabs.map(function (tab) {
      return "<a class=\"tab\" href=\"#/practice/" + tab[0] + "\"" + (ui.route.sub === tab[0] ? " aria-current=\"page\"" : "") + ">" + tab[1] + "</a>";
    }).join("") + "</nav>";
  }

  function topicCheck(entry, group, checked) {
    const tag = entry.kind === "supporting" ? " · слово-помощник" : (entry.kind === "usage_rule" ? " · правило" : "");
    return "<label class=\"check\"><input type=\"checkbox\" data-topic=\"" + esc(entry.id) + "\" data-group=\"" + group + "\"" + (checked ? " checked" : "") + ">"
      + "<span class=\"check-box\" aria-hidden=\"true\"></span>"
      + "<span class=\"check-text\"><span class=\"check-label\">" + rich(entry.label) + "</span>"
      + "<span class=\"check-hint\">" + esc(entry.hint + tag) + "</span></span></label>";
  }

  function topicsOfLesson(lesson) {
    return Data.TOPICS.filter(function (entry) { return entry.lesson === lesson; });
  }

  function goalPills() {
    const options = [["any", "Любое"], ["speak", Data.GOALS.speak.label], ["grammar", Data.GOALS.grammar.label], ["shadow", Data.GOALS.shadow.label]];
    return "<div class=\"pills\" role=\"group\" aria-label=\"Что хочу делать\">" + options.map(function (option) {
      return "<button type=\"button\" class=\"pill\" data-action=\"goal\" data-value=\"" + option[0] + "\" aria-pressed=\"" + (ui.practice.goal === option[0]) + "\">" + esc(option[1]) + "</button>";
    }).join("") + "</div>";
  }

  function viewPractice() {
    const sub = ui.route.sub;
    const p = ui.practice;
    let body = "";
    if (sub === "lesson") {
      body = "<section class=\"card\" aria-labelledby=\"pl-h\"><h2 id=\"pl-h\">1. Урок и темы</h2>"
        + "<p class=\"fine\">В демо есть уроки 21–25 из 50. Темы взяты из каталога учебника.</p>"
        + "<div class=\"pills\" role=\"group\" aria-label=\"Урок\">" + Data.LESSONS_IN_DEMO.map(function (lesson) {
          return "<button type=\"button\" class=\"pill\" data-action=\"lesson\" data-value=\"" + lesson + "\" aria-pressed=\"" + (p.lesson === lesson) + "\">Урок " + lesson
            + (lesson === Data.CURRENT.lesson ? " · сейчас" : "") + "</button>";
        }).join("") + "</div>"
        + "<fieldset class=\"checks\"><legend class=\"sr-only\">Темы урока " + p.lesson + "</legend>"
        + topicsOfLesson(p.lesson).map(function (entry) { return topicCheck(entry, "lesson", p.selected.has(entry.id)); }).join("") + "</fieldset>"
        + "<h3 class=\"small-h\">2. Что хочу делать</h3>" + goalPills()
        + "</section>";
    } else if (sub === "review") {
      const earlier = Data.LESSONS_IN_DEMO.filter(function (lesson) { return lesson < Data.CURRENT.lesson; });
      body = "<section class=\"card\" aria-labelledby=\"pr-h\"><h2 id=\"pr-h\">1. Текущий урок " + Data.CURRENT.lesson + "</h2>"
        + "<fieldset class=\"checks\"><legend class=\"sr-only\">Темы текущего урока</legend>"
        + topicsOfLesson(Data.CURRENT.lesson).map(function (entry) { return topicCheck(entry, "current", p.current.has(entry.id)); }).join("") + "</fieldset>"
        + "<h3 class=\"small-h\">2. Из прошлых уроков</h3>"
        + earlier.map(function (lesson) {
          const list = topicsOfLesson(lesson);
          const count = list.filter(function (entry) { return p.review.has(entry.id); }).length;
          return "<details class=\"lesson-fold\"" + (count > 0 ? " open" : "") + "><summary>Урок " + lesson + (count > 0 ? " · выбрано " + count : "") + "</summary>"
            + "<fieldset class=\"checks\"><legend class=\"sr-only\">Темы урока " + lesson + "</legend>"
            + list.map(function (entry) { return topicCheck(entry, "review", p.review.has(entry.id)); }).join("") + "</fieldset></details>";
        }).join("")
        + "<p class=\"fine\">В обычном занятии на 10 фраз 4 — про текущий урок и 6 — про прошлые темы, в случайном порядке. Слова-помощники и правила идут как контекст, а не как отдельные упражнения.</p>"
        + "</section>";
    } else {
      body = "<section class=\"card\" aria-labelledby=\"pd-h\"><h2 id=\"pd-h\">Какая ситуация?</h2>"
        + "<p class=\"fine\">Диалог — отдельная цель: это разговор двух людей, а не отработка темы урока.</p>"
        + "<div class=\"scenarios\" role=\"radiogroup\" aria-label=\"Ситуация\">" + Data.SCENARIOS.map(function (scenario) {
          return "<button type=\"button\" role=\"radio\" class=\"scenario\" data-action=\"scenario\" data-value=\"" + scenario.id + "\" aria-checked=\"" + (p.scenario === scenario.id) + "\">"
            + "<strong>" + esc(scenario.title) + "</strong><span>" + esc(scenario.hint) + "</span></button>";
        }).join("") + "</div></section>";
    }
    return "<div class=\"page page-practice\"><h1 class=\"page-title\">Практика</h1>" + practiceTabs() + body
      + "<div id=\"results\" class=\"results\">" + resultsHtml() + "</div></div>";
  }

  const NEEDS = {
    topics: "Отметьте хотя бы одну тему, и здесь появятся подходящие занятия.",
    target: "Отметьте грамматическую тему. Слова-помощники и правила сами по себе не тема занятия.",
    current: "Для повторения отметьте хотя бы одну тему текущего урока.",
    review: "Для повторения отметьте ещё хотя бы одну тему из прошлых уроков.",
    both: "Для повторения отметьте тему текущего урока и тему из прошлых уроков."
  };

  function matchNote(entry) {
    if (entry.missing.length === 0) {
      const extra = entry.extras.length > 0 ? " Ещё в занятии: " + entry.extras.map(function (id) { return rich(topic(id).label); }).join(", ") + "." : "";
      return "Есть все выбранные темы." + extra;
    }
    return "Покрыто " + entry.covered.length + " из " + (entry.covered.length + entry.missing.length)
      + ". Нет: " + entry.missing.map(function (id) { return rich(topic(id).label); }).join(", ") + ".";
  }

  function groupHtml(title, explain, entries) {
    return "<section class=\"match-group\"><h3>" + esc(title) + " <span class=\"count\">" + entries.length + "</span></h3><p class=\"fine\">" + esc(explain) + "</p>"
      + "<div class=\"cards\">" + entries.map(function (entry) {
        return episodeCard(entry.episode, { note: matchNote(entry), regenerate: entry.missing.length === 0 });
      }).join("") + "</div></section>";
  }

  function generateSection(kindText) {
    if (!isDesktop()) {
      return "<section class=\"card generate\">" + phoneNote() + "</section>";
    }
    return "<section class=\"card generate\" aria-labelledby=\"gen-h\"><h2 id=\"gen-h\">Нужно что-то новое?</h2>"
      + "<p>Сначала послушайте то, что уже есть. Если не подходит, можно подготовить новое занятие на компьютере.</p>"
      + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-quiet\" data-action=\"generate\">" + esc(kindText) + "</button></div></section>";
  }

  function resultsHtml() {
    const sub = ui.route.sub;
    const p = ui.practice;
    const snapEpisodes = Data.EPISODES;
    let html = "";
    if (sub === "dialogues") {
      const list = Logic.matchDialogues(p.scenario, snapEpisodes);
      const scenario = Data.SCENARIOS.find(function (entry) { return entry.id === p.scenario; });
      const sample = scenario.sample.length > 0
        ? "<div class=\"card sample\"><h3>Пример разговора</h3><p class=\"fine\">Иллюстрация для демо, не текст учебника.</p><ol class=\"dialog\">"
          + scenario.sample.map(function (line) {
            return "<li><span class=\"who\">" + esc(line.who) + "</span><span class=\"lines\"><span lang=\"ja\" class=\"jp jp-lg\">" + esc(line.ja) + "</span><span class=\"ru-gloss\">" + esc(line.ru) + "</span></span></li>";
          }).join("") + "</ol></div>"
        : "";
      html += sample + "<section aria-labelledby=\"ex-h\"><h2 id=\"ex-h\">Уже есть диалоги" + " <span class=\"count\">" + list.length + "</span></h2>"
        + "<p class=\"fine\">Демо-данные.</p>"
        + (list.length > 0
          ? "<div class=\"cards\">" + list.map(function (entry) { return episodeCard(entry, { regenerate: true }); }).join("") + "</div>"
          : "<div class=\"empty\"><p>Диалогов на эту тему пока нет.</p></div>")
        + "</section>" + generateSection("Составить новый диалог (демо)");
      return html;
    }

    const result = sub === "review"
      ? Logic.matchMixedReview(Array.from(p.current), Array.from(p.review), snapEpisodes, Data.topicsById, { goal: "any" })
      : Logic.matchByTopics(Array.from(p.selected), snapEpisodes, Data.topicsById, { goal: p.goal });
    if (result.needs) {
      return "<div class=\"empty\"><p>" + esc(NEEDS[result.needs]) + "</p></div>";
    }
    html += "<section aria-labelledby=\"ex-h\"><h2 id=\"ex-h\">Уже есть подходящее</h2>"
      + "<p class=\"fine\">Демо-данные. Совпадение считается по выбранным грамматическим темам.</p>";
    if (result.exact.length === 0 && result.partial.length === 0) {
      html += "<div class=\"empty\"><p>Подходящих занятий пока нет.</p></div>";
    }
    if (result.exact.length > 0) {
      html += groupHtml("Точное совпадение", "В занятии есть все выбранные темы.", result.exact);
    }
    if (result.partial.length > 0) {
      html += groupHtml("Частичное совпадение", "Есть только часть выбранных тем.", result.partial);
    }
    html += "</section>" + generateSection(sub === "review" ? "Подготовить новое повторение (демо)" : "Подготовить новое занятие (демо)");
    return html;
  }

  function refreshResults() {
    const holder = $("#results", mainEl);
    if (holder) {
      holder.innerHTML = resultsHtml();
    }
  }

  // ---------------------------------------------------------------------------
  // My lessons
  // ---------------------------------------------------------------------------

  function libraryContext() {
    const snap = snapshot();
    return {
      progress: snap.progress,
      completed: snap.completed,
      favorites: snap.favorites,
      topicsById: Data.topicsById,
      goalLabels: Data.goalLabels,
      scenarioTitles: Data.scenarioTitles
    };
  }

  function libraryListHtml() {
    const list = Logic.filterLibrary(Data.EPISODES, ui.library, libraryContext());
    const count = "<p class=\"count-line\" role=\"status\">Найдено: " + list.length + " из " + Data.EPISODES.length + "</p>";
    if (list.length === 0) {
      return count + "<div class=\"empty\"><p>Ничего не найдено. Попробуйте другое слово или сбросьте фильтры.</p>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"lib-reset\">Сбросить фильтры</button></div>";
    }
    return count + Logic.groupByLesson(list).map(function (group) {
      return "<section class=\"group\" aria-labelledby=\"g-" + group.key + "\"><h2 id=\"g-" + group.key + "\" class=\"group-title\">" + esc(group.title) + "</h2>"
        + "<div class=\"cards\">" + group.episodes.map(function (entry) { return episodeCard(entry, {}); }).join("") + "</div></section>";
    }).join("");
  }

  function viewLessons() {
    const l = ui.library;
    const goals = [["all", "Все"], ["speak", Data.GOALS.speak.label], ["grammar", Data.GOALS.grammar.label], ["shadow", Data.GOALS.shadow.label], ["dialogue", Data.GOALS.dialogue.label]];
    return "<div class=\"page page-lessons\"><h1 class=\"page-title\">Мои занятия</h1>"
      + "<p class=\"fine\">Демо-данные: 14 вымышленных занятий.</p>"
      + "<div class=\"search\"><label for=\"libQuery\" class=\"sr-only\">Поиск по занятиям</label>"
      + "<input id=\"libQuery\" type=\"search\" class=\"input\" placeholder=\"Поиск: тема, урок, ситуация\" value=\"" + esc(l.query) + "\" autocomplete=\"off\" enterkeyhint=\"search\"></div>"
      + "<div class=\"pills\" role=\"group\" aria-label=\"Фильтр по цели\">" + goals.map(function (goal) {
        return "<button type=\"button\" class=\"pill\" data-action=\"lib-goal\" data-value=\"" + goal[0] + "\" aria-pressed=\"" + (l.goal === goal[0]) + "\">" + esc(goal[1]) + "</button>";
      }).join("") + "</div>"
      + "<div class=\"filters\"><label class=\"select-label\" for=\"libStatus\">Статус</label>"
      + "<select id=\"libStatus\" class=\"input\"><option value=\"all\"" + (l.status === "all" ? " selected" : "") + ">Любой</option>"
      + "<option value=\"new\"" + (l.status === "new" ? " selected" : "") + ">Новые</option>"
      + "<option value=\"inProgress\"" + (l.status === "inProgress" ? " selected" : "") + ">В процессе</option>"
      + "<option value=\"done\"" + (l.status === "done" ? " selected" : "") + ">Прослушанные</option></select>"
      + "<button type=\"button\" class=\"pill\" data-action=\"lib-fav\" aria-pressed=\"" + l.favoritesOnly + "\">Только избранное</button></div>"
      + "<div id=\"libList\">" + libraryListHtml() + "</div>"
      + (isDesktop() ? "" : phoneNote())
      + "</div>";
  }

  function refreshLibraryList() {
    const holder = $("#libList", mainEl);
    if (holder) {
      holder.innerHTML = libraryListHtml();
    }
  }

  // ---------------------------------------------------------------------------
  // Player
  // ---------------------------------------------------------------------------

  function speedLabel(speed) {
    return String(speed).replace(".", ",") + "×";
  }

  function queueItemHtml(entry, index, total, currentId) {
    const isCurrent = entry.id === currentId;
    return "<li class=\"q-item" + (isCurrent ? " is-current" : "") + "\" data-queue=\"" + esc(entry.id) + "\">"
      + "<span class=\"q-num\" aria-hidden=\"true\">" + (index + 1) + "</span>"
      + "<span class=\"q-text\"><span class=\"q-title\">" + rich(entry.title) + "</span>"
      + "<span class=\"q-meta\">" + esc(Logic.formatMinutesShort(entry.durationSec)) + (isCurrent ? " · сейчас" : "") + "</span></span>"
      + "<span class=\"q-tools\">"
      + "<button type=\"button\" class=\"icon-btn\" data-action=\"queue-up\" data-id=\"" + esc(entry.id) + "\" aria-label=\"Выше: " + esc(entry.title) + "\"" + (index === 0 ? " disabled" : "") + ">↑</button>"
      + "<button type=\"button\" class=\"icon-btn\" data-action=\"queue-down\" data-id=\"" + esc(entry.id) + "\" aria-label=\"Ниже: " + esc(entry.title) + "\"" + (index === total - 1 ? " disabled" : "") + ">↓</button>"
      + "<button type=\"button\" class=\"icon-btn\" data-action=\"queue-remove\" data-id=\"" + esc(entry.id) + "\" aria-label=\"Убрать из очереди: " + esc(entry.title) + "\">×</button>"
      + "</span></li>";
  }

  function viewPlayer() {
    const state = player.getState();
    const episode = state.current;
    const queueHtml = state.queue.length > 0
      ? "<ol class=\"queue-list\">" + state.queue.map(function (entry, index) { return queueItemHtml(entry, index, state.queue.length, episode && episode.id); }).join("") + "</ol>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"queue-start\">" + icon("play") + "<span>Слушать очередь с начала</span></button>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"queue-clear\">Очистить</button></div>"
      : "<p>Очередь пуста. Добавляйте занятия кнопкой «В очередь» или соберите очередь одним нажатием.</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"queue-suggest\">Собрать из 3 занятий</button></div>";

    const queueSection = "<section class=\"card queue\" aria-labelledby=\"q-h\"><h2 id=\"q-h\">Очередь</h2>"
      + "<p class=\"fine\">Соберите очередь заранее, до выхода из дома: занятия пойдут одно за другим. За рулём телефоном не пользуйтесь.</p>"
      + queueHtml
      + "<label class=\"demo-speed\"><input type=\"checkbox\" id=\"timeScale\"" + (state.timeScale > 1 ? " checked" : "") + "><span>Только для демо: ускорить время ×" + DEMO_FAST_SCALE + ", чтобы быстро проверить очередь</span></label>"
      + "</section>";

    if (!episode) {
      return "<div class=\"page page-player\"><h1 class=\"page-title\">Плеер</h1>"
        + "<div class=\"empty\"><p>Ничего не выбрано. Откройте «Мои занятия» и нажмите «Слушать».</p><a class=\"btn btn-primary\" href=\"#/lessons\">Мои занятия</a></div>"
        + queueSection + "</div>";
    }

    const fav = Boolean(snapshot().favorites[episode.id]);
    const lines = Data.transcriptFor(episode);
    const transcript = ui.showText
      ? "<section class=\"card transcript\" aria-labelledby=\"tr-h\"><h2 id=\"tr-h\">Текст</h2><p class=\"fine\">Примеры для демо, не текст настоящего занятия.</p>"
        + (lines.length > 0 ? "<ol class=\"dialog\">" + lines.map(function (line) {
          return "<li>" + (line.who ? "<span class=\"who\">" + esc(line.who) + "</span>" : "") + "<span class=\"lines\"><span lang=\"ja\" class=\"jp jp-lg\">" + esc(line.ja) + "</span><span class=\"ru-gloss\">" + esc(line.ru) + "</span></span></li>";
        }).join("") + "</ol>" : "<p>Для этого занятия в демо нет примеров текста.</p>")
        + "</section>"
      : "";

    return "<div class=\"page page-player\"><h1 class=\"sr-only\">Плеер</h1>"
      + "<section class=\"now card\" aria-labelledby=\"now-h\">"
      + "<div class=\"art\" aria-hidden=\"true\" lang=\"ja\">聞</div>"
      + "<div class=\"ep-head\">" + goalBadge(episode) + "<span class=\"badge badge-demo\">Демо</span></div>"
      + "<h2 id=\"now-h\" class=\"now-title\">" + rich(episode.title) + "</h2>"
      + topicChips(episode, 4)
      + "<p class=\"fine\">Демо: звук не воспроизводится, время идёт понарошку.</p>"
      + "<div class=\"seek\"><label for=\"seek\" class=\"sr-only\">Позиция в занятии</label>"
      + "<input type=\"range\" id=\"seek\" min=\"0\" max=\"" + episode.durationSec + "\" step=\"1\" value=\"" + Math.floor(state.position) + "\" aria-valuetext=\"" + esc(Logic.formatTime(state.position) + " из " + Logic.formatTime(episode.durationSec)) + "\">"
      + "<div class=\"times\"><span id=\"timeNow\">" + Logic.formatTime(state.position) + "</span><span id=\"timeLeft\">−" + Logic.formatTime(episode.durationSec - state.position) + "</span></div></div>"
      + "<div class=\"controls\">"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"prev\" aria-label=\"Предыдущее занятие или сначала\">" + icon("prev") + "</button>"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"skip\" data-value=\"-" + Logic.SKIP_SECONDS + "\" aria-label=\"Назад на " + Logic.SKIP_SECONDS + " секунд\">" + icon("back") + "<span class=\"skip-num\" aria-hidden=\"true\">" + Logic.SKIP_SECONDS + "</span></button>"
      + "<button type=\"button\" class=\"play-btn\" id=\"playBtn\" data-action=\"toggle\" aria-label=\"" + (state.playing ? "Пауза" : "Играть") + "\">" + icon(state.playing ? "pause" : "play") + "</button>"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"skip\" data-value=\"" + Logic.SKIP_SECONDS + "\" aria-label=\"Вперёд на " + Logic.SKIP_SECONDS + " секунд\">" + icon("forward") + "<span class=\"skip-num\" aria-hidden=\"true\">" + Logic.SKIP_SECONDS + "</span></button>"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"next\" aria-label=\"Следующее занятие\"" + (state.queueIndex < 0 || state.queueIndex >= state.queue.length - 1 ? " disabled" : "") + ">" + icon("next") + "</button>"
      + "</div>"
      + "<div class=\"secondary\">"
      + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"speed\" id=\"speedBtn\">Скорость " + speedLabel(state.speed) + "</button>"
      + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"show-text\" aria-pressed=\"" + ui.showText + "\">" + (ui.showText ? "Скрыть текст" : "Показать текст") + "</button>"
      + "<button type=\"button\" class=\"icon-btn fav" + (fav ? " is-on" : "") + "\" data-action=\"fav\" data-id=\"" + esc(episode.id) + "\" aria-pressed=\"" + fav + "\" aria-label=\"В избранное\">" + icon("star") + "</button>"
      + "</div></section>"
      + queueSection + transcript + "</div>";
  }

  // The mini player appears on every screen except the full player.
  function renderMini() {
    const state = player.getState();
    if (!state.current || ui.route.name === "player") {
      miniEl.hidden = true;
      miniEl.innerHTML = "";
      appEl.removeAttribute("data-has-mini");
      return;
    }
    const episode = state.current;
    miniEl.hidden = false;
    appEl.setAttribute("data-has-mini", "true");
    miniEl.innerHTML = "<div class=\"mini-bar\" aria-hidden=\"true\"><span id=\"miniBar\" style=\"width:" + Math.round((state.position / episode.durationSec) * 100) + "%\"></span></div>"
      + "<a class=\"mini-open\" href=\"#/player\" aria-label=\"Открыть плеер: " + esc(episode.title) + "\"><span class=\"mini-title\">" + rich(episode.title) + "</span>"
      + "<span class=\"mini-time\" id=\"miniTime\">" + Logic.formatTime(state.position) + " / " + Logic.formatTime(episode.durationSec) + "</span></a>"
      + "<button type=\"button\" class=\"icon-btn big\" id=\"miniBtn\" data-action=\"toggle\" aria-label=\"" + (state.playing ? "Пауза" : "Играть") + "\">" + icon(state.playing ? "pause" : "play") + "</button>";
  }

  // Cheap per-tick update: no re-render, so focus and sliders are not disturbed.
  let lastRenderedId = null;
  let lastRenderedPlaying = null;
  function syncPlayerDom(state) {
    const id = state.current ? state.current.id : null;
    if (id !== lastRenderedId) {
      const selector = focusSelector();
      lastRenderedId = id;
      lastRenderedPlaying = state.playing;
      if (ui.route.name === "player") {
        renderMain();
      }
      renderMini();
      restoreFocus(selector);
      return;
    }
    if (state.playing !== lastRenderedPlaying) {
      lastRenderedPlaying = state.playing;
      // Update the mini button in place: rebuilding it would drop keyboard focus.
      const miniBtn = $("#miniBtn", miniEl);
      if (miniBtn) {
        miniBtn.innerHTML = icon(state.playing ? "pause" : "play");
        miniBtn.setAttribute("aria-label", state.playing ? "Пауза" : "Играть");
      }
      const playBtn = $("#playBtn", mainEl);
      if (playBtn) {
        playBtn.innerHTML = icon(state.playing ? "pause" : "play");
        playBtn.setAttribute("aria-label", state.playing ? "Пауза" : "Играть");
      }
    }
    if (!state.current) {
      return;
    }
    const duration = state.current.durationSec;
    const bar = $("#miniBar");
    if (bar) {
      bar.style.width = Math.round((state.position / duration) * 100) + "%";
      $("#miniTime").textContent = Logic.formatTime(state.position) + " / " + Logic.formatTime(duration);
    }
    const seek = $("#seek", mainEl);
    if (seek) {
      // Keep the slider in step with playback, except while a pointer drag is in progress.
      if (!ui.seekDragging) {
        seek.value = String(Math.floor(state.position));
      }
      seek.setAttribute("aria-valuetext", Logic.formatTime(state.position) + " из " + Logic.formatTime(duration));
      $("#timeNow", mainEl).textContent = Logic.formatTime(state.position);
      $("#timeLeft", mainEl).textContent = "−" + Logic.formatTime(duration - state.position);
    }
    const speed = $("#speedBtn", mainEl);
    if (speed) {
      speed.textContent = "Скорость " + speedLabel(state.speed);
    }
  }

  // ---------------------------------------------------------------------------
  // Sheets (dialogs) for desktop-only actions and the "about" note
  // ---------------------------------------------------------------------------

  function openSheet(title, bodyHtml) {
    ui.sheetReturnFocus = doc.activeElement;
    ui.sheetReturnSelector = focusSelector();
    sheetRoot.innerHTML = "<div class=\"sheet-backdrop\" data-action=\"sheet-close\"></div>"
      + "<div class=\"sheet\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"sheet-h\" tabindex=\"-1\">"
      + "<h2 id=\"sheet-h\">" + esc(title) + "</h2>" + bodyHtml
      + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"sheet-close\" id=\"sheetClose\">Понятно</button></div></div>";
    const sheet = $(".sheet", sheetRoot);
    sheet.focus();
  }

  function closeSheet() {
    sheetRoot.innerHTML = "";
    const back = ui.sheetReturnFocus;
    const selector = ui.sheetReturnSelector;
    ui.sheetReturnFocus = null;
    ui.sheetReturnSelector = null;
    if (back && back.focus && doc.contains(back)) {
      back.focus();
    } else {
      restoreFocus(selector);
    }
  }

  // Keeps Tab and Shift+Tab inside the open dialog (aria-modal alone does not do this).
  function trapSheetFocus(event) {
    const sheet = $(".sheet", sheetRoot);
    if (!sheet) {
      return;
    }
    const items = Array.prototype.slice.call(
      sheet.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex=\"-1\"])")
    );
    if (items.length === 0) {
      event.preventDefault();
      sheet.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = doc.activeElement;
    if (!sheet.contains(active) || active === sheet) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function draftLines() {
    const p = ui.practice;
    const sub = ui.route.sub;
    const labels = function (ids) { return ids.map(function (id) { return rich(topic(id).label); }).join(", "); };
    if (sub === "dialogues") {
      const scenario = Data.SCENARIOS.find(function (entry) { return entry.id === p.scenario; });
      return ["Цель: Диалоги", "Ситуация: " + scenario.title, "Лексика и грамматика: до урока " + Data.CURRENT.lesson];
    }
    if (sub === "review") {
      return ["Цель: Говорю сам, повторение", "Урок " + Data.CURRENT.lesson + ": " + labels(Array.from(p.current)),
        "Прошлые уроки: " + labels(Array.from(p.review)), "10 фраз: 4 по текущему уроку и 6 по прошлым темам, порядок случайный"];
    }
    const goal = p.goal === "any" ? Data.GOALS.speak : Data.GOALS[p.goal];
    return ["Цель: " + goal.label, "Урок " + p.lesson + ": " + labels(Array.from(p.selected))];
  }

  const SHEET_FOOTNOTE = "<p class=\"fine\">Это демо: сейчас ничего не отправляется и не оплачивается. В настоящем приложении здесь откроется подготовка занятия на компьютере.</p>";

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  function startAndShowMini(id) {
    player.playEpisode(id);
    const episode = episodeById(id);
    toast("Играет: " + episode.title);
  }

  function handleAction(action, target) {
    const id = target.getAttribute("data-id");
    const value = target.getAttribute("data-value");
    switch (action) {
      case "about":
        openSheet("О демо-прототипе",
          "<p>Это проверка идей, а не готовое приложение.</p><ul class=\"plain\">"
          + "<li><strong>Настоящее:</strong> экраны, навигация, подбор занятий по темам, поиск, очередь, место остановки (хранится в этом браузере).</li>"
          + "<li><strong>Понарошку:</strong> звук (его нет, время идёт по таймеру), занятия и их темы (вымышленные), создание новых занятий, синхронизация между телефоном и компьютером.</li>"
          + "<li><strong>Не подключено:</strong> облако, аккаунты, настоящая библиотека занятий и платное создание.</li></ul>"
          + "<p><button type=\"button\" class=\"btn btn-quiet\" data-action=\"reset-demo\">Сбросить демо-состояние</button></p>");
        break;
      case "reset-demo":
        store.clear();
        globalScope.location.reload();
        break;
      case "sheet-close":
        closeSheet();
        break;
      case "play":
        startAndShowMini(id);
        rerender();
        break;
      case "resume":
        player.playEpisode(id);
        go("#/player");
        break;
      case "restart":
        player.playEpisode(id, { fromStart: true });
        go("#/player");
        break;
      case "toggle":
        player.toggle();
        break;
      case "skip":
        player.skip(Number(value));
        break;
      case "next":
        player.next();
        break;
      case "prev":
        player.previous();
        break;
      case "speed": {
        const speed = player.cycleSpeed();
        toast("Скорость " + speedLabel(speed));
        break;
      }
      case "show-text":
        ui.showText = !ui.showText;
        rerender();
        break;
      case "fav": {
        const on = player.toggleFavorite(id);
        toast(on ? "Добавлено в избранное" : "Убрано из избранного");
        rerender();
        break;
      }
      case "queue-add": {
        const result = player.enqueue(id);
        toast(result.already ? "Уже в очереди" : "Добавлено в очередь: " + result.size);
        rerender();
        break;
      }
      case "queue-remove":
        player.dequeue(id);
        rerender();
        break;
      case "queue-up":
        player.move(id, -1);
        rerender();
        break;
      case "queue-down":
        player.move(id, 1);
        rerender();
        break;
      case "queue-clear":
        player.clearQueue();
        rerender();
        break;
      case "queue-start":
        player.startQueue();
        go("#/player");
        rerender();
        break;
      case "queue-suggest": {
        const snap = snapshot();
        const picked = Logic.suggestQueue(Data.EPISODES, snap.progress, snap.completed, 3);
        player.setQueue(picked.map(function (entry) { return entry.id; }));
        toast("Очередь собрана: " + picked.length);
        rerender();
        break;
      }
      case "quick":
        ui.practice = freshPractice();
        go(value === "lesson" ? "#/practice/lesson" : (value === "review" ? "#/practice/review" : "#/practice/dialogues"));
        break;
      case "goal":
        ui.practice.goal = value;
        rerender();
        break;
      case "lesson": {
        ui.practice.lesson = Number(value);
        ui.practice.selected = new Set(Number(value) === Data.CURRENT.lesson ? Data.CURRENT.focusTopicIds : []);
        rerender();
        break;
      }
      case "scenario":
        ui.practice.scenario = value;
        rerender();
        break;
      case "lib-goal":
        ui.library.goal = value;
        rerender();
        break;
      case "lib-fav":
        ui.library.favoritesOnly = !ui.library.favoritesOnly;
        rerender();
        break;
      case "lib-reset":
        ui.library = { query: "", goal: "all", status: "all", favoritesOnly: false };
        rerender();
        break;
      case "generate":
        if (isDesktop()) {
          openSheet("Черновик нового занятия",
            "<ul class=\"plain\">" + draftLines().map(function (line) { return "<li>" + rich(line) + "</li>"; }).join("") + "</ul>" + SHEET_FOOTNOTE);
        }
        break;
      case "regenerate":
        if (isDesktop()) {
          const episode = episodeById(id);
          openSheet("Пересоздать занятие",
            "<p>" + rich(episode.title) + "</p><p>Новая версия заменит текущую, а предыдущую можно будет вернуть один раз.</p>" + SHEET_FOOTNOTE);
        }
        break;
      default:
        break;
    }
  }

  doc.addEventListener("click", function (event) {
    const target = event.target.closest ? event.target.closest("[data-action]") : null;
    if (!target || target.disabled) {
      return;
    }
    if (target.getAttribute("aria-disabled") === "true" && target.getAttribute("data-action") === "queue-add") {
      toast("Уже в очереди");
      return;
    }
    handleAction(target.getAttribute("data-action"), target);
  });

  doc.addEventListener("change", function (event) {
    const t = event.target;
    if (t.matches && t.matches("input[data-topic]")) {
      const set = t.getAttribute("data-group") === "current" ? ui.practice.current
        : (t.getAttribute("data-group") === "review" ? ui.practice.review : ui.practice.selected);
      if (t.checked) {
        set.add(t.getAttribute("data-topic"));
      } else {
        set.delete(t.getAttribute("data-topic"));
      }
      refreshResults();
    } else if (t.id === "libStatus") {
      ui.library.status = t.value;
      refreshLibraryList();
    } else if (t.id === "timeScale") {
      player.setTimeScale(t.checked ? DEMO_FAST_SCALE : 1);
    } else if (t.name === "device") {
      ui.deviceMode = t.value;
      applyDevice();
      rerender();
    }
  });

  doc.addEventListener("input", function (event) {
    const t = event.target;
    if (t.id === "libQuery") {
      ui.library.query = t.value;
      refreshLibraryList();
    } else if (t.id === "seek") {
      player.seek(Number(t.value));
    }
  });

  doc.addEventListener("pointerdown", function (event) {
    if (event.target && event.target.id === "seek") {
      ui.seekDragging = true;
    }
  });
  ["pointerup", "pointercancel"].forEach(function (type) {
    doc.addEventListener(type, function () { ui.seekDragging = false; });
  });

  doc.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && sheetRoot.firstChild) {
      closeSheet();
    } else if (event.key === "Tab" && sheetRoot.firstChild) {
      trapSheetFocus(event);
    }
  });

  globalScope.addEventListener("hashchange", function () { route(true); });
  globalScope.addEventListener("resize", function () {
    if (applyDevice()) {
      rerender();
    }
  });

  player.subscribe(syncPlayerDom);
  const timer = globalScope.setInterval(function () { player.tick(TICK_MS / 1000); }, TICK_MS);

  applyDevice();
  lastRenderedId = player.getState().current ? player.getState().current.id : null;
  route(false);

  globalScope.UxPreviewApp = {
    player: player,
    store: store,
    ui: ui,
    go: go,
    stopTimer: function () { globalScope.clearInterval(timer); }
  };
})(typeof window !== "undefined" ? window : globalThis);
