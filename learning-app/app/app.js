"use strict";

// Learning app (/app/): Home, Practice, My lessons and the player, on REAL data.
//
// - Episodes, topics and matches come from the server APIs (see learning-api.js). The
//   server already validated every match; this file only displays the result.
// - Playback uses the page's real <audio> element through learning-player.js.
// - Browser-local only: resume position, listened marks and the queue (localStorage).
//   Nothing is synchronised between devices.
// - Nothing here starts a generation. "Создать занятие" opens the existing generator page.
//
// Plain DOM, no framework. All visible text is Russian; Japanese is learning content.

(function (globalScope) {
  const F = globalScope.LearningFormat;
  const Api = globalScope.LearningApi;
  const Pl = globalScope.LearningPlayer;
  const Tp = globalScope.TranscriptPlayer;
  const Cover = globalScope.EpisodeCover;
  const doc = globalScope.document;
  const esc = F.esc;

  doc.addEventListener("error", function (event) {
    const image = event.target;
    if (image && image.matches && image.matches(".episode-cover, .art")) Cover.markUnavailable(image);
  }, true);

  const DESKTOP_MIN_WIDTH = 900;
  const MAX_CHIPS = 3;
  const PLAYER_MODE_KEY = "learningApp.playerMode";
  const AUTOPLAY_ON_OPEN_KEY = "jsg.playback.autoplayOnOpen";
  // How far the ? buttons and keys jump: a podcast-sized step for listening, a phrase-sized one while reading along.
  const SKIP_TEXT_SECONDS = 5;

  const ROUTES = Object.freeze({
    home: { title: "Главная" },
    practice: { title: "Практика" },
    lessons: { title: "Мои занятия" },
    player: { title: "Плеер" }
  });

  // The icon set and the sidebar are shared with the local desktop pages (scripts/app-shell.js).
  const shell = globalScope.AppShell;
  const icon = shell.icon;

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

  function readStoredFlag(key) {
    try {
      if (!storage) {
        return false;
      }
      const raw = String(storage.getItem(key) || "").trim().toLowerCase();
      return raw === "1" || raw === "true" || raw === "on";
    } catch (_error) {
      return false;
    }
  }

  function writeStoredFlag(key, value) {
    try {
      if (storage) {
        storage.setItem(key, value ? "1" : "0");
      }
    } catch (_error) {
      // Best effort: the setting remains active until the page is closed.
    }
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

  // fetch is looked up on every call, so the page (and tests) can swap it.
  const api = Api.createApi(function () { return globalScope.fetch.apply(globalScope, arguments); });
  const audioEl = doc.getElementById("audio");

  const data = {
    records: new Map(),     // library id -> lean record (every kind of recording)
    loaded: false,
    loadError: false,
    studyContext: null,
    studyContextIsSeed: false, // the Study Context is still the starter value, never saved by the owner
    catalogLoaded: false,      // false when /api/minna-catalog failed (different from a lesson without topics)
    runtime: null,          // { appMode, label, warning } from /api/runtime-modes, or null
    topics: new Map(),      // catalog topic id -> { ...topic, lessonNumber }
    lessons: []             // [{ lessonNumber, topics }] only lessons that list topics
  };

  const ui = {
    route: { name: "home", sub: "" },
    showTest: false,        // developer view: recordings that are not study-ready
    practice: { lesson: null, selected: new Set(), current: new Set(), review: new Set(), result: null, seq: 0 },
    library: {
      query: "", goal: "all", status: "all", favoritesOnly: false, sort: "new",
      view: "list", tableSort: "created", tableDirection: "desc", selectedIds: new Set(), bulkBusy: false
    },
    seekDragging: false,
    toastTimer: null,
    // "audio" («Слушать») or "text" («Слушать с текстом»): what the player screen draws. Both use the same audio element,
    // position and queue. Remembered in this browser; the text exists on a desktop-width window only.
    playerMode: readPlayerMode(),
    autoplayOnOpen: readStoredFlag(AUTOPLAY_ON_OPEN_KEY)
  };

  const player = Pl.createPlayer({
    audio: audioEl,
    storage: storage,
    audioUrl: Api.audioUrl,
    getEpisode: function (id) { return data.records.get(id) || null; }
  });

  const $ = function (selector, scope) { return (scope || doc).querySelector(selector); };

  // The synchronized text (scripts/transcript-core.js and app/transcript-player.js). It reads the player; it plays nothing itself.
  const transcript = Tp && globalScope.TranscriptCore && globalScope.LessonViewModel && globalScope.ShadowingSync
    ? Tp.create({ doc: doc, win: globalScope, core: globalScope.TranscriptCore, lessonModel: globalScope.LessonViewModel, api: api, player: player, audio: audioEl, storage: storage })
    : null;
  // One voice at a time across Learning App tabs.
  if (globalScope.PlaybackLock) {
    globalScope.PlaybackLock.create({ audio: audioEl, win: globalScope });
  }
  const appEl = $("#app");
  const mainEl = $("#main");
  const miniEl = $("#mini");
  const navEl = $("#nav");
  const toastEl = $("#toast");

  function isDesktop() {
    return appEl.getAttribute("data-device") === "desktop";
  }

  function readPlayerMode() {
    try {
      return storage && storage.getItem(PLAYER_MODE_KEY) === "text" ? "text" : "audio";
    } catch (_error) {
      return "audio";
    }
  }

  function writePlayerMode(mode) {
    try {
      if (storage) {
        storage.setItem(PLAYER_MODE_KEY, mode);
      }
    } catch (_error) {
      // Best effort: the mode then lasts until the page is closed.
    }
  }

  // The synchronized text needs the local transcript route, so it is a desktop-width feature.
  function textModeOn() {
    return Boolean(transcript) && isDesktop() && ui.playerMode === "text";
  }

  function skipSeconds() {
    return textModeOn() ? SKIP_TEXT_SECONDS : Pl.SKIP_SECONDS;
  }

  // «Опубликовать на iPhone»: a dialog from publish-panel.js. Only on the desktop, only for real-speech episodes.
  const cloud = globalScope.CloudLibrary
    ? globalScope.CloudLibrary.create({
      fetchImpl: function () { return globalScope.fetch.apply(globalScope, arguments); },
      onChange: function () { cloudChanged(); }
    })
    : null;
  let cloudStarted = false;
  let wasCloudSignedIn = false;
  const cloudVerificationUnknown = new Set();

  const publishPanel = globalScope.PublishPanel && cloud
    ? globalScope.PublishPanel.create({
      doc: doc,
      appEl: appEl,
      esc: esc,
      cloud: cloud,
      topicLabel: function (id) { const topic = data.topics.get(id); return (topic && F.topicLabel(topic)) || id; },
      goalLabels: F.GOAL_LABELS,
      onVerification: function (id, verified, quick) {
        if (verified) cloudVerificationUnknown.delete(id);
        else if (quick) cloudVerificationUnknown.add(id);
        refreshLibraryList();
      }
    })
    : null;

  // Cloud status of one episode as a compact badge (desktop, publishing set up). A result that is not from a live
  // check of the current sign-in is labelled with the time of that check.
  function cloudBadge(record) {
    if (record.cloudOwned) return "<span class=\"badge\">Облачная библиотека</span>";
    if (!cloud || !isDesktop() || !cloud.state.configured) {
      return "";
    }
    const cloudStatus = cloud.describe(record.id);
    const hasCloudCopy = cloudStatus && (cloudStatus.state === "published" || cloudStatus.state === "different");
    const d = !record.studyReady || !record.playable
      ? (hasCloudCopy ? cloudStatus : cloud.describe(record.id, false))
      : cloudStatus;
    if (cloudVerificationUnknown.has(record.id)) {
      return "<span class=\"badge cloud-badge cloud-unknown\" data-cloud=\"unknown\" title=\"После последнего действия не удалось подтвердить звук и текст в облаке. Повторите проверку.\">Проверка не завершена</span>";
    }
    return d ? "<span class=\"badge cloud-badge cloud-" + d.state + (d.historical ? " is-stale" : "") + "\" data-cloud=\"" + d.state + "\""
      + (d.title ? " title=\"" + esc(d.title) + "\"" : "") + ">" + esc(d.text) + "</span>" : "";
  }

  function cloudBarHtml() {
    if (!cloud || !isDesktop() || !cloud.state.loaded) {
      return "";
    }
    const s = cloud.state;
    const who = cloud.signedIn() ? "вы вошли как <strong>" + esc(s.session.email) + "</strong>"
      : s.session.restoreUnavailable ? "сохранённый вход не проверен" : "вход не выполнен";
    const status = s.working === "refresh" ? "Проверяем облако…"
      : s.session.restoreUnavailable ? "Нет связи с Supabase; сохранённый вход не удалён."
        : s.canonicalOnly ? "Единая библиотека занятий." : cloud.summary();
    let cloudLibraryHtml = "";
    if (s.cloudLibrary && s.cloudLibrary.enabled) {
      cloudLibraryHtml = s.cloudLibrary.consentAccepted || s.cloudLibrary.localGrantActive
        ? "<span class=\"cloud-line\"><strong>Облачная библиотека:</strong> " + (s.cloudLibrary.consentAccepted ? "согласие принято." : "локальное согласие сохранено, облако его не подтвердило.") + " <button type=\"button\" class=\"btn btn-quiet btn-small\" data-action=\"cloud-library-revoke\">Отозвать согласие</button></span>"
        : s.cloudLibrary.pendingRevoke || s.cloudLibrary.unavailable ? ""
        : "<span class=\"cloud-line\"><strong>Облачная библиотека:</strong> согласие не принято. Будут переданы звук, исходный текст и картинки, сценарий, синхронизация, настройки и диагностика. "
          + "<button type=\"button\" class=\"btn btn-quiet btn-small\" data-action=\"cloud-library-consent\">Принять согласие</button></span>";
      const pending = (s.cloudLibrary.pendingOperations || []).filter(function (operation) {
        return operation && operation.state !== "committed";
      });
      if (pending.length) {
        cloudLibraryHtml += "<span class=\"cloud-line\"><strong>Ожидают загрузки:</strong> "
          + pending.map(function (operation) {
            if (operation.state === "conflict") return "Конфликт версий. Новая версия не заменила текущую; локальный пакет сохранён.";
            return (operation.state === "failed" ? "Не завершено. " : "Ожидает подтверждения. ")
              + "<button type=\"button\" class=\"btn btn-quiet btn-small\" data-action=\"cloud-library-retry\" data-operation=\"" + esc(operation.operationId) + "\""
              + (!s.cloudLibrary.consentAccepted || !cloud.signedIn() ? " disabled" : "") + ">Повторить</button>";
          }).join(" ")
          + "</span>";
      }
      if (s.cloudLibrary.pendingRevoke) cloudLibraryHtml += "<span role=\"status\">Передача остановлена. Облако ещё не подтвердило отзыв согласия.</span>";
      if (s.cloudLibrary.pendingIntentCount) cloudLibraryHtml += "<span role=\"status\">Ожидают подготовки: " + esc(s.cloudLibrary.pendingIntentCount) + ".</span>";
      if (s.cloudLibrary.corruptQueueCount) cloudLibraryHtml += "<span role=\"alert\">Повреждённые записи очереди: " + esc(s.cloudLibrary.corruptQueueCount) + ". Не удаляйте их. Остановите приложение и сохраните копию очереди для восстановления.</span>";
    }
    if (!s.configured) return s.cloudLibrary?.localGrantActive || s.cloudLibrary?.pendingRevoke ? cloudLibraryHtml : "";
    return "<span class=\"cloud-line\"><strong>Облако iPhone:</strong> " + who + ". <span class=\"cloud-sum" + (cloud.fresh() ? "" : " is-stale") + "\">" + esc(status) + "</span>"
      + (s.message ? " <span class=\"cloud-msg\" role=\"status\">" + esc(s.message) + "</span>" : "") + "</span>"
      + "<span class=\"cloud-actions\">"
      + (s.session.restoreUnavailable
        ? "<button type=\"button\" class=\"btn btn-quiet btn-small\" data-action=\"cloud-refresh\"" + (s.working ? " disabled" : "") + ">Повторить восстановление</button>"
        : "")
      + (cloud.signedIn()
        ? "<button type=\"button\" class=\"btn btn-quiet btn-small\" data-action=\"cloud-refresh\"" + (s.working ? " disabled" : "") + ">" + (s.canonicalOnly ? "Обновить библиотеку" : "Обновить статусы") + "</button>"
          + "<button type=\"button\" class=\"btn btn-quiet btn-small\" data-action=\"cloud-logout\"" + (s.working ? " disabled" : "") + ">Выйти из облака</button>"
        : "<button type=\"button\" class=\"btn btn-quiet btn-small\" data-action=\"cloud-login\"" + (s.working ? " disabled" : "") + ">Войти в облако</button>")
      + "</span>" + cloudLibraryHtml;
  }

  // The cloud state changed: only the account bar and the list are redrawn, so a half-typed search is not disturbed.
  function cloudChanged() {
    const signedIn = cloud.signedIn();
    if (cloud.state.loaded && !signedIn && (allRecords().some(r => r.cloudOwned) || (data.canonicalOnly && data.cloudCatalog === "ready"))) expireCloudRows();
    if (cloud.state.loaded && signedIn && !wasCloudSignedIn && data.cloudCatalog === "unavailable") {
      refreshLessonRecords().catch(() => expireCloudRows());
    }
    wasCloudSignedIn = signedIn;
    if (ui.route.name !== "lessons") {
      return;
    }
    const bar = $("#cloudBar", mainEl);
    if (bar) {
      // Keep keyboard focus on the same kind of button across the redraw (it is disabled while a request runs).
      const active = bar.contains(doc.activeElement) ? doc.activeElement.getAttribute("data-action") : null;
      const wanted = active || ui.cloudFocus || null;
      bar.innerHTML = cloudBarHtml();
      bar.hidden = bar.innerHTML === "";
      const again = wanted ? $("[data-action=\"" + wanted + "\"]", bar) : null;
      if (again && !again.disabled) {
        again.focus({ preventScroll: true });
        ui.cloudFocus = null;
      } else if (cloud.state.working) {
        ui.cloudFocus = wanted; // the button is disabled while a request runs: focus it when the request is over
      } else {
        ui.cloudFocus = null;
        const first = wanted ? $("button:not([disabled])", bar) : null; // that button no longer exists (sign-in changed): nearest one
        if (first) {
          first.focus({ preventScroll: true });
        }
      }
    }
    refreshLibraryList();
  }

  // Desktop only, and only once the library view is on screen; a phone never calls the publish endpoints.
  function ensureCloudLoaded() {
    if (cloud && !cloudStarted && isDesktop()) {
      cloudStarted = true;
      cloud.load();
      // Coming back to the page after a while: ask the server again whether the sign-in is still alive.
      doc.addEventListener("visibilitychange", function () {
        if (!doc.hidden && ui.route.name === "lessons" && isDesktop()) {
          cloud.load();
        }
      });
    }
  }

  function publishButton(record, className) {
    return !record.cloudOwned && publishPanel && isDesktop() && record.studyReady
      ? "<button type=\"button\" class=\"" + className + "\" data-action=\"publish\" data-id=\"" + esc(record.id) + "\">Опубликовать на iPhone</button>"
      : "";
  }

  function cloudToggle(record) {
    if (record.cloudOwned) return "";
    if (!publishPanel || !isDesktop() || !cloud || !cloud.state.configured) return "";
    const status = cloud.describe(record.id);
    const published = !cloudVerificationUnknown.has(record.id) && status && (status.state === "published" || status.state === "different");
    const audioUnverified = status && status.differs.indexOf("audio_unverified") !== -1;
    const audioUnavailable = !record.playable || audioUnverified;
    const unavailable = !record.studyReady || audioUnavailable;
    const reason = record.audioKind === "test_audio"
      ? "Тестовую запись нельзя отправить в облако."
      : !record.playable ? "У занятия нет звукового файла, поэтому его нельзя отправить в облако."
        : audioUnverified ? "Локальный звук недоступен, поэтому занятие нельзя опубликовать или обновить."
        : !record.studyReady ? "Занятие ещё не готово для облака." : status && status.title;
    const disabledByEligibility = unavailable && !published;
    const disabled = cloud.state.working || disabledByEligibility;
    const reasonId = "cloud-toggle-help-" + esc(record.id);
    return "<button type=\"button\" class=\"cloud-toggle" + (published ? " is-on" : "") + "\" role=\"switch\" aria-checked=\"" + Boolean(published) + "\""
      + " data-action=\"cloud-toggle\" data-id=\"" + esc(record.id) + "\""
      + (disabled ? " disabled" : "")
      + (reason ? " title=\"" + esc(reason) + "\"" : "")
      + (disabledByEligibility && reason ? " aria-describedby=\"" + reasonId + "\"" : "")
      + " aria-label=\"В облаке: " + esc(record.title) + "\">"
      + "<span class=\"cloud-toggle-track\" aria-hidden=\"true\"><span></span></span><span>В облаке</span></button>"
      + (status && status.state === "different" && !unavailable
        ? "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"cloud-update\" data-id=\"" + esc(record.id) + "\" title=\"Обновить только это занятие после явного подтверждения\">Обновить</button>"
        : "")
      + (disabledByEligibility && reason ? "<span class=\"cloud-toggle-reason\" id=\"" + reasonId + "\" data-action=\"cloud-toggle-reason\" data-id=\"" + esc(record.id) + "\">" + esc(reason) + "</span>" : "");
  }

  // «Проверить остатки в облаке»: for an episode the live check shows as not published. That status only says the catalog
  // has no row; audio left by an interrupted removal is found by this explicit, read-only check of this one episode.
  function leftoversButton(record) {
    return !record.cloudOwned && publishPanel && isDesktop() && record.studyReady && cloud.canCheckLeftovers(record.id)
      ? "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"leftovers\" data-id=\"" + esc(record.id) + "\" title=\"Только проверка: остались ли в облаке запись или файлы звука этого занятия. Ничего не удаляется.\">Проверить остатки в облаке</button>"
      : "";
  }

  function episodeActionsMenu(record) {
    if (!isDesktop()) {
      return "";
    }
    const id = esc(record.id);
    const encodedId = encodeURIComponent(record.id);
    const items = record.cloudOwned ? ["<span>Локальные изменения отключены</span>"] : [
      "<button type=\"button\" data-action=\"lesson-rename\" data-id=\"" + id + "\">Переименовать</button>"
    ];
    if (record.sourceInputsAvailable) {
      items.push("<a href=\"/create?reuseFrom=" + encodedId + (record.cloudOwned ? "&amp;rev=" + encodeURIComponent(record.audioRevision)
        + "&amp;switchId=" + encodeURIComponent(record.switchId) : "") + "\" data-action=\"lesson-reuse\">Исходные данные и повторное создание</a>");
    }
    if (record.playable) {
      items.push("<a href=\"" + esc(Api.audioUrl(record.id, record.audioRevision)) + "\" download=\"" + esc(downloadFileName(record.title, record.id)) + "\">Скачать аудио</a>");
    }
    if (record.transcriptSizeBytes > 0) {
      items.push("<a href=\"" + esc(Api.transcriptDownloadUrl(record.id, record.audioRevision)) + "\" download=\"episode-" + id + ".txt\">Скачать текст</a>");
    }
    if (record.previousVersionAvailable) {
      items.push("<button type=\"button\" data-action=\"lesson-restore\" data-id=\"" + id + "\"" + (record.cloudOwned && !cloud?.state.cloudLibrary.consentAccepted ? " disabled" : "") + ">Вернуть предыдущую версию</button>");
    }
    if (!record.cloudOwned) items.push("<button type=\"button\" class=\"is-danger\" data-action=\"lesson-delete\" data-id=\"" + id + "\">Удалить только локально</button>");
    const menuId = "episode-actions-" + id;
    return "<details class=\"episode-actions-menu\"><summary aria-label=\"Дополнительные действия: " + esc(record.title)
      + "\" aria-controls=\"" + menuId + "\" title=\"Дополнительные действия\">···</summary>"
      + "<div class=\"episode-menu-items\" id=\"" + menuId + "\" aria-label=\"Действия с занятием\">"
      + items.join("") + "</div></details>";
  }

  function applyDevice() {
    const effective = (globalScope.innerWidth || 0) >= DESKTOP_MIN_WIDTH ? "desktop" : "phone";
    const changed = appEl.getAttribute("data-device") !== effective;
    appEl.setAttribute("data-device", effective);
    return changed;
  }

  function topicOf(id) { return data.topics.get(id) || null; }
  function topicText(id) { return rich(F.topicLabel(topicOf(id)) || id); }
  function allRecords() { return Array.from(data.records.values()); }
  function studyReadyRecords() { return allRecords().filter(function (record) { return record.studyReady; }); }
  function visibleRecords() {
    return ui.showTest ? allRecords() : studyReadyRecords();
  }
  function testRecordCount() {
    return allRecords().filter(function (record) { return !record.studyReady; }).length;
  }

  // ---------------------------------------------------------------------------
  // Pieces shared by the views
  // ---------------------------------------------------------------------------

  function goalBadge(record) {
    return record.goal ? "<span class=\"badge badge-goal goal-" + esc(record.goal) + "\">" + esc(F.GOAL_LABELS[record.goal]) + "</span>" : "";
  }

  function topicChips(record, limit) {
    const ids = record.requestedTopicIds || [];
    if (ids.length === 0) {
      return "";
    }
    const max = limit || MAX_CHIPS;
    const shown = ids.slice(0, max).map(function (id) { return "<li class=\"chip\">" + topicText(id) + "</li>"; });
    if (ids.length > max) {
      shown.push("<li class=\"chip chip-more\">ещё " + (ids.length - max) + "</li>");
    }
    return "<ul class=\"chips\" aria-label=\"Темы, выбранные при создании\">" + shown.join("") + "</ul>";
  }

  function statusOf(record) {
    const progress = player.progressOf(record.id);
    if (progress.position > 0) {
      return "inProgress";
    }
    return progress.completed ? "done" : "new";
  }

  function recordMeta(record) {
    const progress = player.progressOf(record.id);
    const status = statusOf(record);
    const parts = [F.formatMinutes(record.durationSec), F.formatDay(record.createdAt)].filter(Boolean);
    let statusText = "Новое";
    if (status === "inProgress") {
      statusText = record.durationSec ? "Прослушано " + Math.min(99, Math.round(progress.position / record.durationSec * 100)) + "%" : "Начато";
    } else if (status === "done") {
      statusText = "Прослушано";
    }
    return "<p class=\"meta\"><span class=\"status status-" + status + "\">" + esc(statusText) + "</span>"
      + (parts.length > 0 ? " · " + esc(parts.join(" · ")) : "") + "</p>";
  }

  function progressBar(record) {
    const position = player.progressOf(record.id).position;
    if (position <= 0 || !record.durationSec) {
      return "";
    }
    return "<div class=\"bar\" aria-hidden=\"true\"><span style=\"width:" + Math.min(100, Math.round(position / record.durationSec * 100)) + "%\"></span></div>";
  }

  // options: note (HTML, the match explanation), compact
  function episodeCard(record, options) {
    const opts = options || {};
    const inQueue = player.getState().queue.some(function (entry) { return entry.id === record.id; });
    const position = player.progressOf(record.id).position;
    const playLabel = position > 0 ? "Продолжить с " + F.formatTime(position) : "Слушать";
    const id = esc(record.id);
    let actions;
    if (!record.playable) {
      actions = "<p class=\"fine\">Только текст, без звука: слушать нечего.</p>"
        + "<a class=\"btn btn-primary\" href=\"" + esc("#/player/text-only/" + encodeURIComponent(record.id)) + "\">Читать текст</a>"
        + (opts.publish ? cloudToggle(record) + leftoversButton(record) : "");
    } else {
      actions = "<button type=\"button\" class=\"btn btn-primary\" data-action=\"play\" data-id=\"" + id + "\">" + icon("play") + "<span>" + esc(playLabel) + "</span></button>"
        + (record.studyReady
          ? "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"queue-add\" data-id=\"" + id + "\"" + (inQueue ? " aria-disabled=\"true\"" : "") + ">" + (inQueue ? "В очереди" : "В очередь") + "</button>"
          : "")
        + "<button type=\"button\" class=\"icon-btn fav" + (record.isFavorite ? " is-on" : "") + "\"" + favoriteDisabled(record) + " data-action=\"fav\" data-id=\"" + id + "\" aria-pressed=\"" + record.isFavorite + "\" aria-label=\"В избранное: " + esc(record.title) + "\">" + icon("star") + "</button>"
        + (opts.publish ? cloudToggle(record) + leftoversButton(record) : "");
    }
    return "<article class=\"card ep" + (opts.compact ? " ep-compact" : "") + "\" data-episode=\"" + id + "\">"
      + "<div class=\"ep-head\">" + goalBadge(record) + (opts.publish ? cloudBadge(record) : "")
      + (record.intent === "mixed_review" ? "<span class=\"badge badge-mixed\">Повторение</span>" : "")
      + (record.playable && !record.studyReady ? "<span class=\"badge badge-test\" title=\"Синтетический звук, не настоящая озвучка\">Тест: не озвучка</span>" : "")
      + "</div>"
      + "<div class=\"ep-feature\"><img class=\"episode-cover\" src=\"" + esc(Cover.dataUrl(record)) + "\" alt=\"\" aria-hidden=\"true\"><h3 class=\"ep-title\">" + rich(record.title) + "</h3></div>"
      + topicChips(record)
      + (record.playable && !record.studyReady
        ? "<p class=\"fine\">Тестовая запись: звук синтетический, а текст мог быть заготовкой. Для учёбы не подходит.</p>"
        : "")
      + recordMeta(record)
      + progressBar(record)
      + (opts.note ? "<p class=\"match-note\">" + opts.note + "</p>" : "")
      + "<div class=\"actions\">" + actions + (opts.manage ? episodeActionsMenu(record) : "") + "</div></article>";
  }

  function createLink(selection, label) {
    if (!isDesktop()) {
      return "<p class=\"boundary\">Создание занятий доступно на компьютере. Здесь можно слушать уже готовые.</p>";
    }
    return "<a class=\"btn btn-quiet\" data-create href=\"" + esc(Api.buildCreateUrl(selection)) + "\">" + icon("create") + "<span>" + esc(label || "Создать занятие") + "</span></a>";
  }

  function loadFailedHtml() {
    return "<div class=\"notice notice-error\" role=\"alert\"><p>Не удалось загрузить занятия. Запущен ли сервер приложения?</p>"
      + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"reload\">Повторить</button></div>";
  }

  function unavailableCatalogHtml() {
    return "<p role=\"status\">Облачный каталог недоступен. Проверьте вход и обновите список в разделе «Мои занятия».</p>";
  }

  function emptyLibraryHtml() {
    if (data.canonicalOnly && data.cloudCatalog === "unavailable") return unavailableCatalogHtml();
    const tests = testRecordCount();
    return "<div class=\"empty\"><p><strong>Пока нет готовых занятий.</strong></p>"
      + "<p>Здесь появятся занятия с настоящей озвучкой. Создайте первое на компьютере: выберите темы и нажмите «Создать занятие».</p>"
      + (tests > 0 && !ui.showTest
        ? "<p class=\"fine\">Тестовых записей: " + tests + ". Это синтетический звук, поэтому они скрыты. Показать их можно в разделе «Мои занятия».</p>"
        : "")
      + createLink(null, "Создать занятие") + "</div>";
  }

  // ---------------------------------------------------------------------------
  // Navigation and routing
  // ---------------------------------------------------------------------------

  function modeNotice() {
    const runtime = data.runtime;
    if (!runtime || runtime.appMode === "live") {
      return "";
    }
    const text = runtime.appMode === "mock"
      ? "Сейчас включён демо-режим: новые занятия получают тестовый звук (тоны, а не японская речь) и не считаются учебными. Чтобы создавать настоящие занятия, запустите приложение с APP_MODE=live."
      : "Включён смешанный режим для разработчика: " + (runtime.warning || "службы настроены по отдельности") + ".";
    return "<p class=\"notice\" role=\"status\"><strong>Сейчас: " + esc(runtime.label) + ".</strong> " + esc(text) + "</p>";
  }

  function renderNav() {
    navEl.innerHTML = shell.navHtml({
      current: ui.route.name,
      inApp: true,
      desktop: isDesktop(),
      lesson: data.studyContext ? data.studyContext.currentLesson : null,
      runtime: data.runtime
    });
  }

  function parseHash() {
    const parts = String(globalScope.location.hash || "").replace(/^#\/?/, "").split("/").filter(Boolean);
    const name = Object.prototype.hasOwnProperty.call(ROUTES, parts[0]) ? parts[0] : "home";
    let episodeId = null;
    if (name === "player" && parts[1] === "text-only" && parts[2]) {
      try {
        episodeId = decodeURIComponent(parts.slice(2).join("/"));
      } catch (_error) {
        episodeId = null;
      }
    }
    return { name: name, sub: parts[1] || "", episodeId: episodeId };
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
    if (ui.route.name === "practice" && !["lesson", "review"].includes(ui.route.sub)) {
      ui.route.sub = "lesson";
    }
    if (ui.route.name === "player" && ui.route.sub === "text-only") {
      player.unload();
    }
    renderNav();
    renderMain();
    renderMini();
    doc.title = ROUTES[ui.route.name].title + " · Мой японский";
    if (ui.route.name === "practice") {
      runSearch();
    }
    if (moveFocus) {
      mainEl.focus({ preventScroll: true });
      if (globalScope.scrollTo) {
        try { globalScope.scrollTo(0, 0); } catch (_error) { /* not supported in every test DOM */ }
      }
    }
  }

  function renderMain() {
    if (!data.loaded && !data.loadError) {
      mainEl.innerHTML = "<p class=\"loading\">Загрузка…</p>";
      return;
    }
    const views = { home: viewHome, practice: viewPractice, lessons: viewLessons, player: viewPlayer };
    mainEl.innerHTML = data.loadError && ui.route.name !== "player" ? "<div class=\"page\">" + loadFailedHtml() + "</div>" : views[ui.route.name]();
    mainEl.setAttribute("data-view", ui.route.name);
    mountTranscript();
    if (ui.route.name === "lessons") {
      ensureCloudLoaded();
    }
  }

  // In «Слушать с текстом» the player screen has a place for the text; anywhere else the text is forgotten.
  function mountTranscript() {
    if (!transcript) {
      return;
    }
    const textOnlyId = ui.route.name === "player" && ui.route.sub === "text-only" ? ui.route.episodeId : null;
    const holder = ui.route.name === "player" && (textOnlyId || textModeOn()) ? $("#transcript", mainEl) : null;
    const id = textOnlyId || player.getState().currentId;
    if (holder && id) {
      transcript.mount(holder, id);
    } else {
      transcript.unmount();
    }
  }

  function focusSelector() {
    const active = doc.activeElement;
    if (!active || !(mainEl.contains(active) || miniEl.contains(active))) {
      return null;
    }
    if (active.id) {
      return "#" + active.id;
    }
    if (active.getAttribute("data-topic")) {
      return "input[data-topic=\"" + active.getAttribute("data-topic") + "\"]";
    }
    if (active.getAttribute("data-action")) {
      return "[data-action=\"" + active.getAttribute("data-action") + "\"]"
        + (active.getAttribute("data-id") ? "[data-id=\"" + active.getAttribute("data-id") + "\"]" : "")
        + (active.getAttribute("data-value") ? "[data-value=\"" + active.getAttribute("data-value") + "\"]" : "");
    }
    return null;
  }

  // If the control is gone or disabled (a removed queue item), focus lands on the page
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
    if (ui.route.name === "practice") {
      renderResults();
    }
    if (globalScope.scrollTo) {
      try { globalScope.scrollTo(0, scroll); } catch (_error) { /* ignore */ }
    }
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("is-on");
    globalScope.clearTimeout(ui.toastTimer);
    ui.toastTimer = globalScope.setTimeout(function () { toastEl.classList.remove("is-on"); }, 3200);
  }

  // ---------------------------------------------------------------------------
  // Home
  // ---------------------------------------------------------------------------

  function viewHome() {
    const state = player.getState();
    const ready = studyReadyRecords();
    const context = data.studyContext;
    const resume = state.resumeId ? data.records.get(state.resumeId) : null;
    const queue = state.queue;
    const fallback = ready.filter(function (record) { return statusOf(record) !== "done"; })
      .sort(function (a, b) { return (statusOf(a) === "inProgress" ? 0 : 1) - (statusOf(b) === "inProgress" ? 0 : 1) || String(b.createdAt).localeCompare(String(a.createdAt)); })[0]
      || ready.slice().sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); })[0]
      || null;
    const featured = resume || fallback;

    let hero = "";
    if (featured) {
      const hasResume = Boolean(resume);
      const hasPosition = hasResume && state.resumePosition > 0;
      hero = "<section class=\"card hero\" aria-labelledby=\"hero-h\">"
        + "<p class=\"eyebrow\">" + (hasResume ? (hasPosition ? "Продолжить" : "Начать") : "Слушать") + "</p>"
        + "<h2 id=\"hero-h\" class=\"hero-title\">" + rich(featured.title) + "</h2>"
        + topicChips(featured) + recordMeta(featured) + (hasResume ? progressBar(featured) : "")
        + "<button type=\"button\" class=\"btn btn-hero\" data-action=\"" + (hasResume ? "resume" : "restart") + "\" data-id=\"" + esc(featured.id) + "\">" + icon("play")
        + "<span>" + (hasPosition ? "Продолжить с " + F.formatTime(state.resumePosition) : (hasResume ? "Слушать" : "Слушать с начала")) + "</span></button>"
        + (hasPosition ? "<button type=\"button\" class=\"btn btn-link\" data-action=\"restart\" data-id=\"" + esc(featured.id) + "\">С начала</button>" : "")
        + "<p class=\"fine\">" + (hasResume ? "Место сохраняется только в этом браузере." : "Это занятие начнётся с начала.") + "</p>"
        + "</section>";
    } else if (ready.length === 0) {
      hero = "<section class=\"card\">" + emptyLibraryHtml() + "</section>";
    }

    let lessonCard = "";
    if (context) {
      // A short heading; the lesson's chosen topics are listed under it instead of inside it.
      const focusIds = context.currentFocusTopicIds || [];
      lessonCard = "<section class=\"card lesson-card\" aria-labelledby=\"lesson-h\">"
        + "<p class=\"eyebrow\">Сейчас в учебнике</p>"
        + "<h2 id=\"lesson-h\">Урок " + esc(context.currentLesson) + "</h2>"
        + (focusIds.length > 0
          ? "<ul class=\"chips\" aria-label=\"Темы урока\">" + focusIds.map(function (id) { return "<li class=\"chip\">" + topicText(id) + "</li>"; }).join("") + "</ul>"
          : "<p>Темы урока не выбраны. Выберите их в карточке учебного контекста на странице создания или прямо в разделе «Практика».</p>")
        + (data.studyContextIsSeed ? "<p class=\"fine\">Это стартовый урок. Укажите свой урок и темы в «Практике» или на странице создания.</p>" : "")
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"practice-lesson\">Практиковать урок " + esc(context.currentLesson) + "</button></div>"
        + "</section>";
    }

    const continueRow = ready.filter(function (record) { return !featured || record.id !== featured.id; })
      .filter(function (record) { return statusOf(record) !== "done"; })
      .sort(function (a, b) { return (statusOf(a) === "inProgress" ? 0 : 1) - (statusOf(b) === "inProgress" ? 0 : 1) || String(b.createdAt).localeCompare(String(a.createdAt)); })
      .slice(0, 3);
    const continueSection = continueRow.length > 0
      ? "<section aria-labelledby=\"cont-h\" class=\"continue\"><div class=\"row-head\"><h2 id=\"cont-h\">Слушать дальше</h2></div>"
        + "<div class=\"scroller\">" + continueRow.map(function (record) { return episodeCard(record, { compact: true }); }).join("") + "</div></section>"
      : "";
    const lessonsLink = ready.length > 0
      ? "<div class=\"home-library-link\"><a class=\"link\" href=\"#/lessons\">Все мои занятия (" + ready.length + ")</a></div>"
      : "";

    const queueMinutes = queue.reduce(function (sum, entry) { return sum + (Number(entry.durationSec) || 0); }, 0);
    const queueCard = queue.length > 0
      ? "<section class=\"card queue-card\" aria-labelledby=\"home-queue\"><h2 id=\"home-queue\">Очередь</h2>"
        + "<p>" + queue.length + " " + F.pluralRu(queue.length, "занятие", "занятия", "занятий") + (queueMinutes ? " · " + esc(F.formatMinutes(queueMinutes)) : "") + "</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"queue-start\">" + icon("play") + "<span>Слушать очередь</span></button>"
        + "<a class=\"btn btn-quiet\" href=\"#/player\">Открыть очередь</a></div></section>"
      : "";

    return "<div class=\"page page-home\"><h1 class=\"page-title\">Главная</h1>"
      + lessonsLink + modeNotice() + hero + lessonCard + continueSection + queueCard + "</div>";
  }

  // ---------------------------------------------------------------------------
  // Practice
  // ---------------------------------------------------------------------------

  function initPractice() {
    const context = data.studyContext;
    const withTopics = data.lessons.map(function (lesson) { return lesson.lessonNumber; });
    const current = context && withTopics.includes(context.currentLesson) ? context.currentLesson : (withTopics[0] || null);
    const p = ui.practice;
    p.lesson = current;
    const focus = context ? (context.currentFocusTopicIds || []) : [];
    p.selected = new Set(focus.filter(function (id) { return topicOf(id) && topicOf(id).lessonNumber === current; }));
    p.current = new Set(p.selected);
    p.review = new Set(context ? (context.reviewTopicIds || []).filter(function (id) { return topicOf(id); }) : []);
  }

  function topicsOfLesson(lessonNumber) {
    const entry = data.lessons.find(function (lesson) { return lesson.lessonNumber === lessonNumber; });
    return entry ? entry.topics : [];
  }

  function topicCheck(topic, group, checked) {
    const hint = F.KIND_HINTS[topic.kind] || "";
    return "<label class=\"check\"><input type=\"checkbox\" data-topic=\"" + esc(topic.id) + "\" data-group=\"" + group + "\"" + (checked ? " checked" : "") + ">"
      + "<span class=\"check-box\" aria-hidden=\"true\"></span>"
      + "<span class=\"check-text\"><span class=\"check-label\">" + rich(F.topicLabel(topic)) + "</span>"
      + "<span class=\"check-hint\">" + esc([topic.ja ? topic.ru : "", hint].filter(Boolean).join(" · ")) + "</span></span></label>";
  }

  function practiceTabs() {
    const tabs = [["lesson", "По уроку"], ["review", "Повторение"]];
    return "<nav class=\"tabs\" aria-label=\"Что практикуем\">" + tabs.map(function (tab) {
      return "<a class=\"tab\" href=\"#/practice/" + tab[0] + "\"" + (ui.route.sub === tab[0] ? " aria-current=\"page\"" : "") + ">" + tab[1] + "</a>";
    }).join("") + "</nav>";
  }

  function viewPractice() {
    const p = ui.practice;
    if (data.lessons.length === 0) {
      return "<div class=\"page\"><h1 class=\"page-title\">Практика</h1><div class=\"notice notice-error\" role=\"alert\"><p>Каталог тем Minna no Nihongo не загрузился, поэтому выбрать темы нельзя.</p>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"reload\">Повторить</button></div></div>";
    }
    let body;
    if (ui.route.sub === "lesson") {
      body = "<section class=\"card\" aria-labelledby=\"pl-h\"><h2 id=\"pl-h\">Урок и темы</h2>"
        + "<p class=\"fine\">Темы взяты из каталога учебника. По умолчанию отмечены темы вашего текущего урока.</p>"
        + "<div class=\"filters\"><label class=\"select-label\" for=\"practiceLesson\">Урок</label>"
        + "<select id=\"practiceLesson\" class=\"input\">" + data.lessons.map(function (lesson) {
          const current = data.studyContext && data.studyContext.currentLesson === lesson.lessonNumber;
          return "<option value=\"" + lesson.lessonNumber + "\"" + (p.lesson === lesson.lessonNumber ? " selected" : "") + ">Урок " + lesson.lessonNumber + (current ? " · сейчас" : "") + "</option>";
        }).join("") + "</select></div>"
        + "<fieldset class=\"checks\"><legend class=\"sr-only\">Темы урока " + esc(p.lesson) + "</legend>"
        + topicsOfLesson(p.lesson).map(function (topic) { return topicCheck(topic, "lesson", p.selected.has(topic.id)); }).join("") + "</fieldset></section>";
    } else {
      const currentLesson = data.studyContext ? data.studyContext.currentLesson : null;
      const earlier = data.lessons.filter(function (lesson) { return currentLesson && lesson.lessonNumber < currentLesson; });
      body = "<section class=\"card\" aria-labelledby=\"pr-h\"><h2 id=\"pr-h\">Текущий урок" + (currentLesson ? " " + currentLesson : "") + "</h2>"
        + (currentLesson && topicsOfLesson(currentLesson).length > 0
          ? "<fieldset class=\"checks\"><legend class=\"sr-only\">Темы текущего урока</legend>"
            + topicsOfLesson(currentLesson).map(function (topic) { return topicCheck(topic, "current", p.current.has(topic.id)); }).join("") + "</fieldset>"
          : "<p>Для текущего урока в каталоге пока нет тем.</p>")
        + "<h3 class=\"small-h\">Из прошлых уроков</h3>"
        + earlier.map(function (lesson) {
          const count = lesson.topics.filter(function (topic) { return p.review.has(topic.id); }).length;
          return "<details class=\"lesson-fold\"" + (count > 0 ? " open" : "") + "><summary>Урок " + lesson.lessonNumber + (count > 0 ? " · выбрано " + count : "") + "</summary>"
            + "<fieldset class=\"checks\"><legend class=\"sr-only\">Темы урока " + lesson.lessonNumber + "</legend>"
            + lesson.topics.map(function (topic) { return topicCheck(topic, "review", p.review.has(topic.id)); }).join("") + "</fieldset></details>";
        }).join("")
        + "<p class=\"fine\">В обычном занятии на 10 фраз 4 — про текущий урок и 6 — про прошлые темы, в случайном порядке. Слова-помощники и правила идут как контекст, а не как отдельные упражнения.</p>"
        + "</section>";
    }
    return "<div class=\"page page-practice\"><h1 class=\"page-title\">Практика</h1>" + practiceTabs() + body
      + "<div id=\"results\" class=\"results\"></div></div>";
  }

  const NEEDS = {
    topics: "Отметьте хотя бы одну тему, и здесь появятся подходящие занятия.",
    target: "Отметьте грамматическую тему. Слова-помощники и правила сами по себе не тема занятия.",
    current: "Для повторения отметьте хотя бы одну грамматическую тему текущего урока.",
    review: "Для повторения отметьте ещё хотя бы одну грамматическую тему из прошлых уроков.",
    both: "Для повторения отметьте грамматическую тему текущего урока и тему из прошлых уроков."
  };

  function countTargets(ids) {
    return ids.filter(function (id) { return topicOf(id) && topicOf(id).kind === "target"; }).length;
  }

  // The server query for the current Practice selection, or the reason there is none yet.
  function practiceQuery() {
    const p = ui.practice;
    if (ui.route.sub === "review") {
      const current = Array.from(p.current);
      const review = Array.from(p.review);
      const hasCurrent = countTargets(current) > 0;
      const hasReview = countTargets(review) > 0;
      if (!hasCurrent || !hasReview) {
        return { needs: hasCurrent ? "review" : (hasReview ? "current" : "both") };
      }
      return { params: { mixedReview: { currentTopicIds: current, reviewTopicIds: review }, studyReadyOnly: !ui.showTest } };
    }
    const selected = Array.from(p.selected);
    if (selected.length === 0) {
      return { needs: "topics" };
    }
    if (countTargets(selected) === 0) {
      return { needs: "target" };
    }
    return { params: { topicIds: selected, studyReadyOnly: !ui.showTest } };
  }

  async function runSearch() {
    const p = ui.practice;
    const sequence = ++p.seq;
    const query = practiceQuery();
    if (query.needs) {
      p.result = { needs: query.needs };
      renderResults();
      return;
    }
    p.result = { loading: true };
    renderResults();
    try {
      const body = await api.listEpisodes(query.params);
      if (sequence !== p.seq) {
        return;
      }
      if (body.canonicalOnly && body.cloudCatalog === "unavailable") {
        expireCloudRows();
        return;
      }
      // Cards need the full lean record; merge what the search returned into the cache.
      [].concat(body.exact || [], body.partial || []).forEach(function (match) { data.records.set(match.episode.id, match.episode); });
      p.result = { exact: body.exact || [], partial: body.partial || [] };
    } catch (_error) {
      if (sequence !== p.seq) {
        return;
      }
      p.result = { error: true };
    }
    renderResults();
  }

  function matchNote(match) {
    if (match.missingTopicIds.length === 0) {
      const extra = match.extraTargetIds.length > 0 ? " Ещё в занятии: " + match.extraTargetIds.map(topicText).join(", ") + "." : "";
      return "Есть все выбранные темы." + extra;
    }
    return "Покрыто " + match.coveredTopicIds.length + " из " + (match.coveredTopicIds.length + match.missingTopicIds.length)
      + ". Нет: " + match.missingTopicIds.map(topicText).join(", ") + ".";
  }

  function matchGroup(title, explain, matches) {
    return "<section class=\"match-group\"><h3>" + esc(title) + " <span class=\"count\">" + matches.length + "</span></h3><p class=\"fine\">" + esc(explain) + "</p>"
      + "<div class=\"cards\">" + matches.map(function (match) {
        return episodeCard(data.records.get(match.episode.id) || match.episode, { note: matchNote(match) });
      }).join("") + "</div></section>";
  }

  function createSelection() {
    const p = ui.practice;
    if (ui.route.sub === "review") {
      const current = Array.from(p.current);
      const review = Array.from(p.review);
      return countTargets(current) > 0 && countTargets(review) > 0 ? { mixedReview: { currentTopicIds: current, reviewTopicIds: review } } : null;
    }
    return p.selected.size > 0 ? { lessonNumber: p.lesson, topicIds: Array.from(p.selected) } : null;
  }

  function renderResults() {
    const holder = $("#results", mainEl);
    if (!holder) {
      return;
    }
    const result = ui.practice.result;
    let html = "";
    if (data.canonicalOnly && data.cloudCatalog === "unavailable") {
      holder.innerHTML = unavailableCatalogHtml();
      return;
    }
    if (!result || result.loading) {
      html = "<p class=\"loading\">Ищем подходящие занятия…</p>";
    } else if (result.error) {
      html = "<div class=\"notice notice-error\" role=\"alert\"><p>Не удалось выполнить поиск по занятиям.</p></div>";
    } else if (result.needs) {
      html = "<p class=\"empty\">" + esc(NEEDS[result.needs]) + "</p>";
    } else {
      const total = result.exact.length + result.partial.length;
      const mixed = ui.route.sub === "review";
      html = "<section aria-labelledby=\"found-h\"><h2 id=\"found-h\">Уже есть подходящее</h2>"
        + "<p class=\"fine\">Совпадение считается по темам, выбранным при создании занятия. Это не проверка того, что каждая конструкция прозвучала"
        + (mixed ? ": в повторении часть прошлых тем могла не попасть в занятие." : ".") + "</p>"
        + (result.exact.length > 0 ? matchGroup("Точное совпадение", "В занятии есть все выбранные темы.", result.exact) : "")
        + (result.partial.length > 0 ? matchGroup("Частичное совпадение", "Есть только часть выбранных тем.", result.partial) : "")
        + (total === 0 ? "<div class=\"empty\"><p>Подходящих занятий пока нет.</p></div>" : "")
        + (total === 0 && !ui.showTest && testRecordCount() > 0
          ? "<p class=\"fine\">Тестовые записи (синтетический звук) скрыты. Показать их можно в «Мои занятия».</p>"
          : "")
        + "</section>";
    }
    if (result && !result.loading && !result.error) {
      const selection = createSelection();
      html += "<section class=\"card generate\" aria-labelledby=\"gen-h\"><h2 id=\"gen-h\">Нужно что-то новое?</h2>"
        + "<p>Сначала послушайте то, что уже есть. Если не подходит, откройте страницу создания: " + (selection
          ? "выбранные темы будут уже подставлены, а запрос можно отредактировать. Ничего не создаётся, пока вы сами не запустите создание на странице генератора."
          : "темы пока не выбраны, поэтому форма откроется пустой.") + "</p>"
        + "<div class=\"actions\">" + createLink(selection, "Создать занятие") + "</div></section>";
    }
    holder.innerHTML = html;
  }

  // ---------------------------------------------------------------------------
  // My lessons
  // ---------------------------------------------------------------------------

  function recordSearchText(record) {
    const topics = (record.requestedTopicIds || []).map(function (id) {
      const topic = topicOf(id);
      return topic ? [topic.ja, topic.ru].join(" ") : "";
    });
    return F.normalizeText([
      record.title, F.GOAL_LABELS[record.goal] || "", record.lessonNumber ? "урок " + record.lessonNumber + " " + record.lessonNumber : ""
    ].concat(topics).join(" "));
  }

  function filteredRecords() {
    const l = ui.library;
    const tokens = F.normalizeText(l.query).split(" ").filter(Boolean);
    const list = visibleRecords().filter(function (record) {
      if (l.goal !== "all" && record.goal !== l.goal) {
        return false;
      }
      if (l.favoritesOnly && !record.isFavorite) {
        return false;
      }
      if (l.status !== "all" && statusOf(record) !== l.status) {
        return false;
      }
      if (tokens.length > 0) {
        const text = recordSearchText(record);
        return tokens.every(function (token) { return text.includes(token); });
      }
      return true;
    });
    const byDate = function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); };
    if (l.sort === "old") {
      list.sort(function (a, b) { return -byDate(a, b); });
    } else if (l.sort === "title") {
      list.sort(function (a, b) { return a.title.localeCompare(b.title, "ru"); });
    } else {
      list.sort(byDate);
    }
    return list;
  }

  function groupByLesson(records) {
    const groups = new Map();
    records.forEach(function (record) {
      const key = record.lessonNumber || 0;
      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key).push(record);
    });
    return Array.from(groups.entries()).sort(function (a, b) {
      return (a[0] === 0 ? -1 : 0) - (b[0] === 0 ? -1 : 0) || b[0] - a[0];
    }).map(function (entry) {
      return { title: entry[0] === 0 ? "Без привязки к уроку" : "Урок " + entry[0], records: entry[1] };
    });
  }

  function libraryListHtml() {
    const records = filteredRecords();
    const total = visibleRecords().length;
    if (total === 0) {
      return emptyLibraryHtml();
    }
    if (records.length === 0) {
      return "<div class=\"empty\"><p>Ничего не найдено. Измените поиск или фильтры.</p>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"lib-reset\">Сбросить фильтры</button></div>";
    }
    const body = ui.library.sort === "title"
      ? "<div class=\"cards\">" + records.map(function (record) { return episodeCard(record, { publish: true, manage: true }); }).join("") + "</div>"
      : groupByLesson(records).map(function (group) {
        return "<section class=\"group\" aria-label=\"" + esc(group.title) + "\"><h2 class=\"group-title\">" + esc(group.title) + "</h2>"
          + "<div class=\"cards\">" + group.records.map(function (record) { return episodeCard(record, { publish: true, manage: true }); }).join("") + "</div></section>";
      }).join("");
    return "<p class=\"count-line\" role=\"status\">Найдено: " + records.length + " из " + total + "</p>" + body;
  }

  function tableSortValue(record, key) {
    if (key === "type") {
      return F.GOAL_LABELS[record.goal] || record.goal || "";
    }
    if (key === "topic") {
      return (record.requestedTopicIds || []).map(function (id) {
        return F.topicLabel(topicOf(id)) || id;
      }).join(" ");
    }
    if (key === "transcript") {
      return Number(record.transcriptSizeBytes) || 0;
    }
    if (key === "audio") {
      return Number(record.durationSec) || 0;
    }
    if (key === "plays") {
      return Number(record.playCount) || 0;
    }
    if (key === "favorite") {
      return record.isFavorite ? 1 : 0;
    }
    return new Date(record.createdAt || 0).getTime() || 0;
  }

  function formatTranscriptSize(bytes) {
    const count = Number(bytes);
    if (!Number.isFinite(count) || count <= 0) {
      return "—";
    }
    if (count < 1024) {
      return count + " Б";
    }
    const kibibytes = count / 1024;
    return (kibibytes >= 10 ? Math.round(kibibytes) : kibibytes.toFixed(1)).toString().replace(".", ",") + " КБ";
  }

  function libraryTableHtml() {
    const records = filteredRecords().slice().sort(function (a, b) {
      const left = tableSortValue(a, ui.library.tableSort);
      const right = tableSortValue(b, ui.library.tableSort);
      let comparison = typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right), "ru");
      if (comparison === 0) {
        comparison = String(a.title || "").localeCompare(String(b.title || ""), "ru");
      }
      return ui.library.tableDirection === "asc" ? comparison : -comparison;
    });
    if (records.length === 0) {
      return "<div class=\"empty\"><p>Ничего не найдено. Измените поиск или фильтры.</p>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"lib-reset\">Сбросить фильтры</button></div>";
    }

    const selectedCount = ui.library.selectedIds.size;
    const playerState = player.getState();
    const headings = [
      ["type", "Тип"], ["topic", "Тема"], ["created", "Создано"], ["transcript", "Текст"],
      ["audio", "Аудио"], ["plays", "Прослушано"], ["favorite", "★"]
    ];
    const header = headings.map(function (entry) {
      const active = ui.library.tableSort === entry[0];
      const direction = active ? ui.library.tableDirection : "none";
      const arrow = !active ? "" : (direction === "asc" ? " ▲" : " ▼");
      const ariaSort = !active ? "none" : (direction === "asc" ? "ascending" : "descending");
      return "<th scope=\"col\" aria-sort=\"" + ariaSort + "\"><button type=\"button\" class=\"table-sort\" data-action=\"lib-table-sort\" data-value=\"" + entry[0] + "\">"
        + esc(entry[1] + arrow) + "</button></th>";
    }).join("");
    const rows = records.map(function (record) {
      const id = String(record.id || "");
      const selected = ui.library.selectedIds.has(id);
      const date = record.createdAt && !Number.isNaN(new Date(record.createdAt).getTime())
        ? new Date(record.createdAt).toLocaleString("ru-RU")
        : "—";
      const topics = (record.requestedTopicIds || []).map(function (topicId) {
        return F.topicLabel(topicOf(topicId)) || topicId;
      });
      const current = playerState.playing && playerState.currentId === id;
      const favoriteLabel = record.isFavorite ? "Убрать из избранного: " : "Добавить в избранное: ";
      const favorite = "<button type=\"button\" class=\"icon-btn fav" + (record.isFavorite ? " is-on" : "")
        + "\"" + favoriteDisabled(record) + " data-action=\"fav\" data-id=\"" + esc(id) + "\" aria-pressed=\"" + Boolean(record.isFavorite)
        + "\" aria-label=\"" + esc(favoriteLabel + record.title) + "\">" + icon("star") + "</button>";
      const cloudActions = "<div class=\"table-cloud-actions\">" + cloudToggle(record) + leftoversButton(record) + "</div>";
      const position = playerState.currentId === id ? playerState.position : player.progressOf(id).position;
      const playerUrl = buildPlayerUrl(id, position);
      const topicLink = "<a href=\"" + esc(playerUrl) + "\" data-player-link-id=\"" + esc(id) + "\">" + rich(record.title) + "</a>";
      return "<tr data-episode=\"" + esc(id) + "\">"
        + "<td><input type=\"checkbox\" data-select-episode data-id=\"" + esc(id) + "\" aria-label=\"Выбрать занятие " + esc(record.title) + "\""
        + (selected && !current ? " checked" : "") + (record.cloudOwned || current || ui.library.bulkBusy ? " disabled" : "")
        + (current ? " title=\"Сначала остановите текущее занятие в плеере.\"" : "") + "></td>"
        + "<td>" + esc(F.GOAL_LABELS[record.goal] || record.goal || "—") + "</td>"
        + "<td class=\"table-topic-cell\">" + topicLink + (topics.length ? "<span class=\"table-topic-meta\">" + topics.map(rich).join(", ") + "</span>" : "") + "</td>"
        + "<td>" + esc(date) + "</td>"
        + "<td>" + esc(formatTranscriptSize(record.transcriptSizeBytes)) + "</td>"
        + "<td>" + esc(record.durationSec ? F.formatMinutes(record.durationSec) : "—") + "</td>"
        + "<td>" + esc(String(Number(record.playCount) || 0)) + "</td>"
        + "<td>" + favorite + "</td>"
        + "<td><span class=\"table-cloud-status\">" + cloudBadge(record) + "</span>" + cloudActions + "</td>"
        + "</tr>";
    }).join("");

    return "<p class=\"count-line\" role=\"status\">Найдено: " + records.length + " из " + visibleRecords().length + "</p>"
      + "<div class=\"lessons-table-wrap\" role=\"region\" aria-label=\"Расширенная таблица занятий\" tabindex=\"0\">"
      + "<table class=\"lessons-table\"><thead><tr>"
      + "<th scope=\"col\"><input type=\"checkbox\" id=\"lessonsSelectAll\" aria-label=\"Выбрать все показанные занятия\"></th>"
      + header + "<th scope=\"col\">В облаке</th></tr></thead><tbody>" + rows + "</tbody></table></div>"
      + "<div class=\"lessons-table-actions\"><span id=\"lessonsSelectedCount\" role=\"status\">Выбрано: " + selectedCount + "</span>"
      + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"lib-download\" " + (selectedCount === 0 || ui.library.bulkBusy ? "disabled" : "") + ">Скачать MP3</button>"
      + "<button type=\"button\" class=\"btn btn-danger\" data-action=\"lib-delete\" " + (selectedCount === 0 || ui.library.bulkBusy ? "disabled" : "") + ">Удалить</button></div>";
  }

  function buildPlayerUrl(id, position) {
    const query = new globalScope.URLSearchParams({ play: String(id || "") });
    const whole = Math.floor(Number(position));
    if (Number.isFinite(whole) && whole > 0) {
      query.set("t", String(whole));
    }
    query.set("mode", "text");
    return "/?" + query.toString() + "#/player";
  }

  function libraryContentHtml() {
    if (data.canonicalOnly && data.cloudCatalog === "unavailable") return unavailableCatalogHtml();
    const warning = data.cloudCatalog === "unavailable" && isDesktop()
      ? "<p role=\"status\">Облачный каталог недоступен. Показаны только локальные занятия. Проверьте вход и обновите список.</p>" : "";
    return warning + (ui.library.view === "table" ? libraryTableHtml() : libraryListHtml());
  }

  function viewLessons() {
    const l = ui.library;
    const goals = [["all", "Все"]].concat(F.GOALS.map(function (goal) { return [goal, F.GOAL_LABELS[goal]]; }));
    const option = function (value, label, current) { return "<option value=\"" + value + "\"" + (current === value ? " selected" : "") + ">" + label + "</option>"; };
    const bar = cloudBarHtml();
    return "<div class=\"page page-lessons\"><h1 class=\"page-title\">Мои занятия</h1>"
      + "<div id=\"cloudBar\" class=\"cloud-bar\" role=\"group\" aria-label=\"Облако iPhone\"" + (bar ? "" : " hidden") + ">" + bar + "</div>"
      + "<div class=\"search\"><label for=\"libQuery\" class=\"sr-only\">Поиск по занятиям</label>"
      + "<input id=\"libQuery\" type=\"search\" class=\"input\" placeholder=\"Поиск: тема, урок, название\" value=\"" + esc(l.query) + "\" autocomplete=\"off\" enterkeyhint=\"search\"></div>"
      + "<div class=\"pills\" role=\"group\" aria-label=\"Фильтр по цели\">" + goals.map(function (goal) {
        return "<button type=\"button\" class=\"pill\" data-action=\"lib-goal\" data-value=\"" + goal[0] + "\" aria-pressed=\"" + (l.goal === goal[0]) + "\">" + esc(goal[1]) + "</button>";
      }).join("") + "</div>"
      + "<div class=\"filters\"><label class=\"select-label\" for=\"libStatus\">Статус</label>"
      + "<select id=\"libStatus\" class=\"input\">" + option("all", "Любой", l.status) + option("new", "Новые", l.status) + option("inProgress", "В процессе", l.status) + option("done", "Прослушанные", l.status) + "</select>"
      + "<label class=\"select-label\" for=\"libSort\">Порядок</label>"
      + "<select id=\"libSort\" class=\"input\">" + option("new", "Сначала новые", l.sort) + option("old", "Сначала старые", l.sort) + option("title", "По названию", l.sort) + "</select>"
      + "<button type=\"button\" class=\"pill\" data-action=\"lib-fav\" aria-pressed=\"" + l.favoritesOnly + "\">Только избранное</button></div>"
      + "<label class=\"check\"><input type=\"checkbox\" id=\"showTest\"" + (ui.showTest ? " checked" : "") + ">"
      + "<span class=\"check-box\" aria-hidden=\"true\"></span><span class=\"check-text\"><span class=\"check-label\">Показать тестовые записи</span>"
      + "<span class=\"check-hint\">Для проверки программы: синтетический звук вместо озвучки, в очередь их добавить нельзя.</span></span></label>"
      + "<div class=\"lessons-view-switch\" role=\"group\" aria-label=\"Вид занятий\">"
      + "<button type=\"button\" class=\"pill\" data-action=\"lib-view\" data-value=\"list\" aria-pressed=\"" + (l.view === "list") + "\">Список</button>"
      + "<button type=\"button\" class=\"pill\" data-action=\"lib-view\" data-value=\"table\" aria-pressed=\"" + (l.view === "table") + "\">Расширенная таблица</button></div>"
      + "<div id=\"libList\">" + libraryContentHtml() + "</div></div>";
  }

  function refreshLibraryList() {
    const holder = $("#libList", mainEl);
    if (holder) {
      holder.innerHTML = libraryContentHtml();
    }
  }

  function clearTableSelection() {
    ui.library.selectedIds.clear();
  }

  function syncTableSelection() {
    const selectedIds = ui.library.selectedIds;
    const visibleBoxes = Array.from(mainEl.querySelectorAll("input[data-select-episode]"));
    const playerState = player.getState();
    const currentId = playerState.playing ? playerState.currentId : null;
    if (currentId) {
      selectedIds.delete(currentId);
    }
    for (const box of visibleBoxes) {
      const current = box.getAttribute("data-id") === currentId;
      box.disabled = current || ui.library.bulkBusy || Boolean(data.records.get(box.getAttribute("data-id"))?.cloudOwned);
      box.checked = !current && selectedIds.has(box.getAttribute("data-id"));
      if (current) {
        box.title = "Сначала остановите текущее занятие в плеере.";
      } else {
        box.removeAttribute("title");
      }
    }
    const selectableBoxes = visibleBoxes.filter(function (box) { return !box.disabled; });
    let selectedVisible = 0;
    for (const box of selectableBoxes) {
      if (selectedIds.has(box.getAttribute("data-id"))) {
        selectedVisible += 1;
      }
    }
    const selectAll = $("#lessonsSelectAll", mainEl);
    if (selectAll) {
      selectAll.checked = selectableBoxes.length > 0 && selectedVisible === selectableBoxes.length;
      selectAll.indeterminate = selectedVisible > 0 && selectedVisible < selectableBoxes.length;
      selectAll.disabled = selectableBoxes.length === 0 || ui.library.bulkBusy;
    }
    const count = $("#lessonsSelectedCount", mainEl);
    if (count) {
      count.textContent = "Выбрано: " + selectedIds.size;
    }
    for (const button of mainEl.querySelectorAll("[data-action=\"lib-download\"], [data-action=\"lib-delete\"]")) {
      button.disabled = selectedIds.size === 0 || ui.library.bulkBusy;
    }
  }

  function downloadFileName(title, id) {
    const safeTitle = String(title || "").replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").replace(/[.\s]+$/g, "").trim();
    return (safeTitle || "episode-" + id) + ".mp3";
  }

  async function downloadSelectedLessons() {
    const selectedIds = Array.from(ui.library.selectedIds).filter(function (id) { return data.records.has(id); });
    if (selectedIds.length === 0 || ui.library.bulkBusy) {
      return;
    }

    ui.library.bulkBusy = true;
    syncTableSelection();
    let downloaded = 0;
    const unavailable = [];
    const failed = [];
    for (const id of selectedIds) {
      const record = data.records.get(id);
      if (!record || !record.playable) {
        unavailable.push(id);
        continue;
      }
      let objectUrl = "";
      try {
        const response = await globalScope.fetch(Api.audioUrl(id, record.audioRevision));
        if (!response.ok) {
          failed.push(id);
          continue;
        }
        objectUrl = globalScope.URL.createObjectURL(await response.blob());
        const anchor = doc.createElement("a");
        anchor.href = objectUrl;
        anchor.download = downloadFileName(record.title, id);
        anchor.rel = "noopener";
        anchor.hidden = true;
        doc.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        downloaded += 1;
      } catch (_error) {
        failed.push(id);
      } finally {
        if (objectUrl) {
          globalScope.setTimeout(function () { globalScope.URL.revokeObjectURL(objectUrl); }, 1000);
        }
      }
    }
    ui.library.bulkBusy = false;
    syncTableSelection();
    if (failed.length > 0 || unavailable.length > 0) {
      toast("Скачано: " + downloaded + ". Не удалось: " + failed.length + ". Без аудио: " + unavailable.length + ".");
    } else {
      toast("Скачано MP3: " + downloaded + ".");
    }
  }

  async function renameLesson(id) {
    const record = data.records.get(id);
    if (!record || ui.library.bulkBusy) {
      return;
    }
    const proposedName = globalScope.prompt("Новое название занятия:", record.title);
    if (proposedName === null) {
      return;
    }
    const displayName = String(proposedName || "").trim();
    if (!displayName) {
      toast("Название занятия не может быть пустым.");
      return;
    }
    if (displayName === record.title) {
      return;
    }
    try {
      await api.renameEpisode(id, displayName);
      record.title = displayName;
      toast("Занятие переименовано.");
      rerender();
    } catch (error) {
      toast("Не удалось переименовать занятие. " + error.message);
    }
  }

  async function refreshLessonRecords() {
    const body = await api.listEpisodes({});
    installRecords(body);
    player.reconcile();
    refreshLibraryList();
  }

  let cloudExpiry;
  if (globalScope.BroadcastChannel) {
    const channel = new globalScope.BroadcastChannel("learning-owner-session");
    channel.onmessage = event => {
      if (event.data === "ended" && data.cloudCatalog) globalScope.location.reload();
    };
  }
  function expireCloudRows() {
    clearTimeout(cloudExpiry);
    if (data.records.get(player.getState().currentId)?.cloudOwned) player.unload();
    for (const r of allRecords()) if (r.cloudOwned) data.records.delete(r.id);
    ui.practice.seq++;
    ui.practice.result = null;
    transcript?.unmount();
    data.cloudCatalog = "unavailable";
    player.reconcile();
    if (data.loaded) rerender();
  }
  function installRecords(body) {
    clearTimeout(cloudExpiry);
    data.cloudCatalog = body.cloudCatalog;
    data.canonicalOnly = body.canonicalOnly === true;
    if (data.records.get(player.getState().currentId)?.cloudOwned && body.cloudCatalog !== "ready") player.unload();
    data.records = new Map((body.episodes || []).map(r => [r.id, r]));
    if (body.cloudExpiresAt) cloudExpiry = setTimeout(expireCloudRows, Math.max(0, body.cloudExpiresAt - Date.now()));
  }
  function favoriteDisabled(record) {
    return record.cloudOwned ? " disabled title=\"Избранное недоступно для облачного занятия\"" : "";
  }

  async function restorePreviousLessonVersion(id) {
    const record = data.records.get(id);
    if (!record || !record.previousVersionAvailable || ui.library.bulkBusy) {
      return;
    }
    const playerState = player.getState();
    if (playerState.currentId === id && playerState.playing) {
      toast("Поставьте занятие на паузу в плеере перед восстановлением версии.");
      return;
    }
    if (!globalScope.confirm(record.cloudOwned ? "Вернуть предыдущую версию занятия «" + record.title + "» в облачной библиотеке?"
      : "Вернуть предыдущую версию занятия «" + record.title + "» только на этом компьютере? Текущая версия станет предыдущей. Облачная копия не изменится.")) {
      return;
    }

    ui.library.bulkBusy = true;
    try {
      if (playerState.currentId === id) {
        player.unload();
      }
      if (record.cloudOwned && !record.rollbackOperation) record.rollbackOperation = globalScope.crypto.randomUUID();
      const result = record.cloudOwned ? await cloud.cloudLibraryRequest("POST", "/api/library/lessons/" + encodeURIComponent(id) + "/restore-previous",
        { revision: record.audioRevision, previousRevision: record.previousRevision, switchId: record.switchId, operationId: record.rollbackOperation }) : await api.restorePreviousVersion(id);
      record.previousVersionAvailable = result.previousVersionAvailable === true;
      record.sourceInputsAvailable = result.sourceInputsAvailable === true;
      try {
        await refreshLessonRecords();
        toast(record.cloudOwned ? "Предыдущая облачная версия восстановлена." : "Предыдущая версия восстановлена локально. Облачная копия не изменена.");
      } catch (error) {
        toast("Версия восстановлена, но список не обновился. " + error.message);
      }
    } catch (error) {
      toast(record.cloudOwned ? "Откат не подтверждён. Проверьте ожидающие операции и обновите список." : "Не удалось вернуть предыдущую версию. " + error.message);
    } finally {
      ui.library.bulkBusy = false;
      refreshLibraryList();
    }
  }

  async function deleteSelectedLessons(singleId) {
    const isSingle = typeof singleId === "string" && singleId.length > 0;
    const selectedIds = isSingle
      ? (data.records.has(singleId) ? [singleId] : [])
      : Array.from(ui.library.selectedIds).filter(function (id) { return data.records.has(id); });
    if (selectedIds.length === 0 || ui.library.bulkBusy) {
      return;
    }
    const playerState = player.getState();
    if (playerState.playing && selectedIds.includes(playerState.currentId)) {
      toast("Сначала остановите текущее занятие в плеере.");
      return;
    }
    const cloudStatuses = selectedIds.map(function (id) {
      return cloud && cloud.state.configured ? cloud.describe(id) : null;
    });
    if (selectedIds.some(function (id) { return cloudVerificationUnknown.has(id); })) {
      toast("Проверка облака для выбранного занятия не завершена. Повторите проверку через действие в его строке или проверьте остатки, затем обновите статусы перед удалением.");
      return;
    }
    if (cloudStatuses.some(function (status) {
      return status && (status.state === "published" || status.state === "different");
    })) {
      const nextAction = cloud && cloud.fresh()
        ? "Сначала удалите облачную копию через действия в строках выбранных занятий."
        : "Войдите в облако и обновите статусы выбранных занятий.";
      toast(nextAction + " Локальные записи не удалены.");
      return;
    }
    const cloudManagedIds = selectedIds.filter(function (id) {
      const record = data.records.get(id);
      return record && record.audioKind !== "test_audio" && record.storage !== "text_only";
    });
    if (cloudManagedIds.length > 0) {
      if (!cloud || !cloud.state.configured) {
        const cloudError = cloud && cloud.state.message;
        toast(cloudError || "Подключение к облаку не настроено. Настройте его и обновите статусы перед удалением реальных занятий.");
        return;
      }
      if (!cloud.fresh()) {
        toast("Облачный статус не подтверждён. Войдите в облако и нажмите «Обновить статусы» перед удалением реальных занятий.");
        return;
      }
      const managedStatuses = cloudManagedIds.map(function (id) { return cloud.describe(id); });
      if (managedStatuses.some(function (status) { return !status || status.state === "unknown"; })) {
        toast("Не удалось подтвердить состояние облака для выбранного занятия. Нажмите «Обновить статусы» и повторите.");
        return;
      }
      if (managedStatuses.some(function (status) { return status.state !== "not_published"; })) {
        toast("Облачный статус не позволяет безопасно удалить выбранные занятия. Нажмите «Обновить статусы» и повторите.");
        return;
      }
    }
    const confirmation = isSingle
      ? "Удалить локальную запись «" + data.records.get(selectedIds[0]).title + "»? Копия в облаке не удаляется. Это нельзя отменить."
      : "Удалить выбранные занятия (" + selectedIds.length + ") только с этого компьютера? Облачные копии не удаляются. Это нельзя отменить.";
    if (!globalScope.confirm(confirmation)) {
      return;
    }

    ui.library.bulkBusy = true;
    syncTableSelection();
    if (selectedIds.includes(playerState.currentId) && !playerState.playing) {
      player.unload();
    }
    for (const id of selectedIds) {
      player.dequeue(id);
    }
    let deleted = 0;
    const failed = [];
    const skipped = [];
    for (const id of selectedIds) {
      if (player.getState().playing && player.getState().currentId === id) {
        skipped.push(id);
        continue;
      }
      try {
        await api.deleteEpisode(id);
        data.records.delete(id);
        ui.library.selectedIds.delete(id);
        deleted += 1;
      } catch (_error) {
        failed.push(id);
      }
    }
    ui.library.bulkBusy = false;
    player.reconcile();
    refreshLibraryList();
    if (failed.length > 0 || skipped.length > 0) {
      toast("Удалено: " + deleted + ". Не удалось удалить: " + failed.length + ". Пропущено: " + skipped.length + ".");
    } else {
      toast("Удалено занятий: " + deleted + ".");
    }
  }

  // ---------------------------------------------------------------------------
  // Player
  // ---------------------------------------------------------------------------

  function speedLabel(speed) {
    return String(speed).replace(".", ",") + "×";
  }

  function queueItemHtml(record, index, total, currentId) {
    const isCurrent = record.id === currentId;
    const id = esc(record.id);
    return "<li class=\"q-item" + (isCurrent ? " is-current" : "") + "\" data-queue=\"" + id + "\">"
      + "<span class=\"q-num\" aria-hidden=\"true\">" + (index + 1) + "</span>"
      + "<span class=\"q-text\"><span class=\"q-title\">" + rich(record.title) + "</span>"
      + "<span class=\"q-meta\">" + esc(F.formatMinutes(record.durationSec)) + (isCurrent ? " · сейчас" : "") + "</span></span>"
      + "<span class=\"q-tools\">"
      + "<button type=\"button\" class=\"icon-btn\" data-action=\"queue-up\" data-id=\"" + id + "\" aria-label=\"Выше: " + esc(record.title) + "\"" + (index === 0 ? " disabled" : "") + ">↑</button>"
      + "<button type=\"button\" class=\"icon-btn\" data-action=\"queue-down\" data-id=\"" + id + "\" aria-label=\"Ниже: " + esc(record.title) + "\"" + (index === total - 1 ? " disabled" : "") + ">↓</button>"
      + "<button type=\"button\" class=\"icon-btn\" data-action=\"queue-remove\" data-id=\"" + id + "\" aria-label=\"Убрать из очереди: " + esc(record.title) + "\">×</button>"
      + "</span></li>";
  }

  function viewPlayer() {
    if (ui.route.sub === "text-only") {
      const record = ui.route.episodeId ? data.records.get(ui.route.episodeId) : null;
      if (!record || record.playable) {
        return "<div class=\"page page-player\"><h1 class=\"page-title\">Занятие недоступно</h1>"
          + "<p class=\"notice notice-error\" role=\"alert\">Это текстовое занятие больше недоступно.</p>"
          + "<a class=\"btn btn-primary\" href=\"#/lessons\">Мои занятия</a></div>";
      }
      return "<div class=\"page page-player page-player-text-only\"><h1 class=\"page-title\">Занятие</h1>"
        + "<section class=\"now card\" aria-labelledby=\"now-h\">"
        + "<p id=\"textOnlyNotice\" class=\"notice\" role=\"status\">Только текст, звука нет. Ниже показан текст занятия.</p>"
        + "<h2 id=\"now-h\" class=\"now-title\">" + rich(record.title) + "</h2>"
        + topicChips(record, 4)
        + "<div class=\"secondary\">" + episodeActionsMenu(record) + "</div>"
        + "</section>"
        + "<section class=\"card transcript\" id=\"transcript\" aria-label=\"Текст занятия\"></section>"
        + "<a class=\"btn btn-quiet\" href=\"#/lessons\">Вернуться к занятиям</a></div>";
    }
    const state = player.getState();
    const record = state.current;
    const queueHtml = state.queue.length > 0
      ? "<ol class=\"queue-list\">" + state.queue.map(function (entry, index) { return queueItemHtml(entry, index, state.queue.length, state.currentId); }).join("") + "</ol>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-action=\"queue-start\">" + icon("play") + "<span>Слушать очередь с начала</span></button>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"queue-clear\">Очистить</button></div>"
      : "<p>Очередь пуста. Добавляйте занятия кнопкой «В очередь» в разделах «Практика» и «Мои занятия».</p>";
    const queueSection = "<section class=\"card queue\" aria-labelledby=\"q-h\"><h2 id=\"q-h\">Очередь</h2>"
      + "<p class=\"fine\">Занятия из очереди идут одно за другим. Очередь хранится только в этом браузере. За рулём телефоном не пользуйтесь.</p>"
      + queueHtml + "</section>";
    const alert = state.error ? "<p class=\"notice notice-error\" role=\"alert\">" + esc(state.error.message) + "</p>" : "";

    if (!record) {
      return "<div class=\"page page-player\"><h1 class=\"page-title\">Плеер</h1>" + alert
        + "<div class=\"empty\"><p>Ничего не выбрано. Откройте «Мои занятия» и нажмите «Слушать».</p><a class=\"btn btn-primary\" href=\"#/lessons\">Мои занятия</a></div>"
        + queueSection + "</div>";
    }

    const duration = Math.max(1, Math.floor(state.duration || record.durationSec || 0));
    const textMode = textModeOn();
    const step = skipSeconds();
    return "<div class=\"page page-player\" data-mode=\"" + (textMode ? "text" : "audio") + "\"><h1 class=\"sr-only\">Плеер</h1>" + alert
      + modeSwitchHtml(textMode)
      + "<section class=\"now card\" aria-labelledby=\"now-h\">"
      + "<img class=\"art\" src=\"" + esc(Cover.dataUrl(record)) + "\" alt=\"\" aria-hidden=\"true\">"
      + "<div class=\"ep-head\">" + goalBadge(record)
      + (record.studyReady ? "" : "<span class=\"badge badge-test\">Тест: не озвучка</span>") + "</div>"
      + "<h2 id=\"now-h\" class=\"now-title\">" + rich(record.title) + "</h2>"
      + topicChips(record, 4)
      + "<div class=\"seek\"><label for=\"seek\" class=\"sr-only\">Позиция в занятии</label>"
      + "<input type=\"range\" id=\"seek\" min=\"0\" max=\"" + duration + "\" step=\"1\" value=\"" + Math.floor(state.position) + "\" aria-valuetext=\"" + esc(F.formatTime(state.position) + " из " + F.formatTime(duration)) + "\">"
      + "<div class=\"times\"><span id=\"timeNow\">" + F.formatTime(state.position) + "</span><span id=\"timeLeft\">−" + F.formatTime(duration - state.position) + "</span></div></div>"
      + "<div class=\"controls\">"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"prev\" aria-label=\"Предыдущее занятие или сначала\">" + icon("prev") + "</button>"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"skip\" data-value=\"-" + step + "\" aria-label=\"Назад на " + step + " секунд\">" + icon("back") + "<span class=\"skip-num\" aria-hidden=\"true\">" + step + "</span></button>"
      + "<button type=\"button\" class=\"play-btn\" id=\"playBtn\" data-action=\"toggle\" aria-label=\"" + (state.playing ? "Пауза" : "Играть") + "\">" + icon(state.playing ? "pause" : "play") + "</button>"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"skip\" data-value=\"" + step + "\" aria-label=\"Вперёд на " + step + " секунд\">" + icon("forward") + "<span class=\"skip-num\" aria-hidden=\"true\">" + step + "</span></button>"
      + "<button type=\"button\" class=\"icon-btn big\" data-action=\"next\" aria-label=\"Следующее занятие\"" + (state.queueIndex < 0 || state.queueIndex >= state.queue.length - 1 ? " disabled" : "") + ">" + icon("next") + "</button>"
      + "</div>"
      + "<div class=\"secondary\">"
      + "<button type=\"button\" class=\"btn btn-quiet\" data-action=\"speed\" id=\"speedBtn\">Скорость " + speedLabel(state.speed) + "</button>"
      + "<button type=\"button\" class=\"icon-btn fav" + (record.isFavorite ? " is-on" : "") + "\"" + favoriteDisabled(record) + " data-action=\"fav\" data-id=\"" + esc(record.id) + "\" aria-pressed=\"" + record.isFavorite + "\" aria-label=\"В избранное\">" + icon("star") + "</button>"
      + publishButton(record, "btn btn-quiet")
      + episodeActionsMenu(record)
      + "</div></section>"
      + (isDesktop() ? "<label class=\"player-autoplay\"><input type=\"checkbox\" id=\"autoplayOnOpen\"" + (ui.autoplayOnOpen ? " checked" : "") + "> <span>Автозапуск при открытии занятия</span></label>" : "")
      + (textMode ? "<section class=\"card transcript\" id=\"transcript\" aria-label=\"Текст занятия\"></section>" : "")
      + queueSection + "</div>";
  }

  // «Слушать» / «Слушать с текстом»: the same audio, position and queue; only what is drawn changes.
  function modeSwitchHtml(textMode) {
    if (!transcript || !isDesktop()) {
      return "";
    }
    return "<div class=\"mode-switch pills\" role=\"group\" aria-label=\"Как слушать\">"
      + "<button type=\"button\" class=\"pill\" id=\"modeAudio\" data-action=\"mode\" data-value=\"audio\" aria-pressed=\"" + (!textMode) + "\">Слушать</button>"
      + "<button type=\"button\" class=\"pill\" id=\"modeText\" data-action=\"mode\" data-value=\"text\" aria-pressed=\"" + textMode + "\">Слушать с текстом</button>"
      + "</div>";
  }

  // The mini player appears on every screen except the full player, unless the learner has hidden it. Hidden, it stays
  // hidden until playback is started again (learning-player.js decides that), and the full player still works.
  function renderMini() {
    const state = player.getState();
    if (!state.current || ui.route.name === "player" || state.miniDismissed) {
      miniEl.hidden = true;
      miniEl.innerHTML = "";
      appEl.removeAttribute("data-has-mini");
      return;
    }
    const record = state.current;
    const duration = state.duration || record.durationSec || 0;
    miniEl.hidden = false;
    appEl.setAttribute("data-has-mini", "true");
    miniEl.innerHTML = "<div class=\"mini-bar\" aria-hidden=\"true\"><span id=\"miniBar\" style=\"width:" + (duration ? Math.round(state.position / duration * 100) : 0) + "%\"></span></div>"
      + "<a class=\"mini-open\" href=\"#/player\" aria-label=\"Открыть плеер: " + esc(record.title) + "\"><span class=\"mini-title\">" + rich(record.title) + "</span>"
      + "<span class=\"mini-time\" id=\"miniTime\">" + F.formatTime(state.position) + " / " + F.formatTime(duration) + "</span></a>"
      + "<button type=\"button\" class=\"icon-btn big\" id=\"miniBtn\" data-action=\"toggle\" aria-label=\"" + (state.playing ? "Пауза" : "Играть") + "\">" + icon(state.playing ? "pause" : "play") + "</button>"
      + "<button type=\"button\" class=\"icon-btn mini-close\" id=\"miniClose\" data-action=\"mini-close\" aria-label=\"Скрыть плеер\" title=\"Скрыть плеер\">" + icon("close") + "</button>";
  }

  // Cheap per-event update: no re-render, so focus and the slider are not disturbed.
  let lastId = null;
  let lastPlaying = null;
  let lastQueueKey = "";
  let lastErrorKey = "";
  let lastMiniDismissed = false;
  function syncTablePlayerLinks(state) {
    if (ui.route.name !== "lessons" || ui.library.view !== "table" || !state.currentId) {
      return;
    }
    doc.querySelectorAll(".lessons-table a[data-player-link-id]").forEach(function (link) {
      const id = link.getAttribute("data-player-link-id");
      if (state.currentId === id) {
        link.href = buildPlayerUrl(id, state.position);
      }
    });
  }

  function onPlayerChange(state) {
    syncTablePlayerLinks(state);
    const queueKey = state.queue.map(function (entry) { return entry.id; }).join(",");
    const errorKey = state.error ? state.error.id + state.error.message : "";
    if (state.currentId !== lastId || queueKey !== lastQueueKey || errorKey !== lastErrorKey) {
      const selector = focusSelector();
      const newError = errorKey && errorKey !== lastErrorKey;
      lastId = state.currentId;
      lastPlaying = state.playing;
      lastQueueKey = queueKey;
      lastErrorKey = errorKey;
      lastMiniDismissed = state.miniDismissed;
      if (ui.route.name === "lessons" && ui.library.view === "table") {
        syncTableSelection();
      }
      if (ui.route.name === "player") {
        renderMain();
      }
      renderMini();
      restoreFocus(selector);
      updateMediaSession(state);
      if (newError) {
        toast(state.error.message);
      }
      return;
    }
    if (state.miniDismissed !== lastMiniDismissed) {
      // The mini player was hidden, or is wanted again because something started playing (a tap, a headset button).
      // Only the bar is redrawn; focus moves to the page only if it was on a control that is now gone.
      lastMiniDismissed = state.miniDismissed;
      const selector = miniEl.contains(doc.activeElement) ? focusSelector() : null;
      renderMini();
      restoreFocus(selector);
    }
    if (state.playing !== lastPlaying) {
      lastPlaying = state.playing;
      if (ui.route.name === "lessons" && ui.library.view === "table") {
        syncTableSelection();
      }
      // Update the buttons in place: rebuilding them would drop keyboard focus.
      [$("#miniBtn", miniEl), $("#playBtn", mainEl)].forEach(function (button) {
        if (button) {
          button.innerHTML = icon(state.playing ? "pause" : "play");
          button.setAttribute("aria-label", state.playing ? "Пауза" : "Играть");
        }
      });
      updateMediaSession(state);
    }
    if (!state.current) {
      return;
    }
    const duration = Math.max(1, Math.floor(state.duration || state.current.durationSec || 0));
    const bar = $("#miniBar");
    if (bar) {
      bar.style.width = Math.round(state.position / duration * 100) + "%";
      $("#miniTime").textContent = F.formatTime(state.position) + " / " + F.formatTime(duration);
    }
    const seek = $("#seek", mainEl);
    if (seek) {
      seek.max = String(duration);
      // Keep the slider in step with playback, except while a pointer drag is in progress.
      if (!ui.seekDragging) {
        seek.value = String(Math.floor(state.position));
      }
      seek.setAttribute("aria-valuetext", F.formatTime(state.position) + " из " + F.formatTime(duration));
      $("#timeNow", mainEl).textContent = F.formatTime(state.position);
      $("#timeLeft", mainEl).textContent = "−" + F.formatTime(duration - state.position);
    }
    const speed = $("#speedBtn", mainEl);
    if (speed) {
      speed.textContent = "Скорость " + speedLabel(state.speed);
    }
    if (transcript && ui.route.name === "player") {
      transcript.update(state);
    }
  }

  // Lock-screen / headset controls where the browser supports them. This is a convenience
  // only: it has not been verified on iPhone and nothing relies on it.
  let mediaSessionBound = false;
  function updateMediaSession(state) {
    const session = globalScope.navigator && globalScope.navigator.mediaSession;
    if (!session || typeof globalScope.MediaMetadata !== "function") {
      return;
    }
    try {
      if (state.current) {
        session.metadata = new globalScope.MediaMetadata({ title: state.current.title, artist: "Японский: практика" });
      }
      session.playbackState = state.playing ? "playing" : "paused";
      if (!mediaSessionBound) {
        mediaSessionBound = true;
        session.setActionHandler("play", function () { player.play(); });
        session.setActionHandler("pause", function () { player.pause(); });
        session.setActionHandler("seekbackward", function () { player.skip(-Pl.SKIP_SECONDS); });
        session.setActionHandler("seekforward", function () { player.skip(Pl.SKIP_SECONDS); });
        session.setActionHandler("previoustrack", function () { player.previous(); });
        session.setActionHandler("nexttrack", function () { player.next(); });
      }
    } catch (_error) {
      // Some browsers reject unsupported actions; playback itself is unaffected.
    }
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  async function toggleFavorite(id) {
    const record = data.records.get(id);
    if (!record) {
      return;
    }
    try {
      await api.setFavorite(id, !record.isFavorite);
      record.isFavorite = !record.isFavorite;
      toast(record.isFavorite ? "Добавлено в избранное" : "Убрано из избранного");
    } catch (_error) {
      toast("Не удалось изменить избранное.");
    }
    rerender();
  }

  function startAndAnnounce(id, thenGo) {
    if (!player.playEpisode(id)) {
      toast("Это занятие недоступно: возможно, оно удалено.");
      return;
    }
    if (thenGo) {
      go("#/player");
    } else {
      rerender();
    }
  }

  function handleAction(action, target) {
    const id = target.getAttribute("data-id");
    const value = target.getAttribute("data-value");
    switch (action) {
      case "reload":
        loadAll();
        break;
      case "play":
        startAndAnnounce(id, false);
        break;
      case "resume":
        startAndAnnounce(id, true);
        break;
      case "restart":
        if (player.playEpisode(id, { fromStart: true })) {
          go("#/player");
        }
        break;
      case "mode":
        // Only what is drawn changes: the audio element, the place, the speed and the queue are the player's, not the screen's.
        if ((value === "text" || value === "audio") && ui.playerMode !== value) {
          ui.playerMode = value;
          writePlayerMode(value);
          rerender();
        }
        break;
      case "toggle":
        player.toggle();
        break;
      case "mini-close":
        // Pauses and keeps the place; nothing is deleted. Home is redrawn so «Продолжить» shows where it stopped.
        if (player.dismissMini()) {
          const state = player.getState();
          rerender();
          toast(state.resumeId && state.resumeId === state.currentId
            ? "Плеер скрыт, место сохранено. Продолжить можно на Главной."
            : "Плеер скрыт, место сохранено.");
        }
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
      case "speed":
        toast("Скорость " + speedLabel(player.cycleSpeed()));
        break;
      case "fav":
        toggleFavorite(id);
        break;
      case "lesson-rename":
        renameLesson(id);
        break;
      case "lesson-restore":
        restorePreviousLessonVersion(id);
        break;
      case "lesson-delete":
        deleteSelectedLessons(id);
        break;
      case "queue-add": {
        const result = player.enqueue(id);
        toast(result.added ? "Добавлено в очередь: " + result.size : (result.already ? "Уже в очереди" : "Это занятие нельзя добавить в очередь."));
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
        if (player.startQueue()) {
          go("#/player");
        }
        break;
      case "practice-lesson":
        go("#/practice/lesson");
        break;
      case "publish":
        if (publishPanel && isDesktop()) {
          publishPanel.open(id, target);
        }
        break;
      case "cloud-toggle":
        if (publishPanel && isDesktop()) {
          publishPanel.openToggle(id, target, target.getAttribute("aria-checked") !== "true", false);
        }
        break;
      case "cloud-update":
        if (publishPanel && isDesktop()) {
          publishPanel.openToggle(id, target, true, true);
        }
        break;
      case "unpublish":
        if (publishPanel && isDesktop()) {
          publishPanel.openRemove(id, target);
        }
        break;
      case "leftovers":
        if (publishPanel && isDesktop()) {
          publishPanel.openRemove(id, target, { recovery: true });
        }
        break;
      case "cloud-login":
        if (publishPanel && isDesktop()) {
          publishPanel.openLogin(target);
        }
        break;
      case "cloud-refresh":
        cloud.refresh().then(function () { if (data.cloudCatalog) refreshLessonRecords().catch(() => expireCloudRows()); });
        break;
      case "cloud-logout":
        cloud.logout().then(function (done) { if (done) { toast("Вы вышли из облака."); } });
        break;
      case "cloud-library-consent":
        cloud.acceptCloudLibraryConsent().then(function () { toast("Согласие на облачную библиотеку принято."); }).catch(function (error) {
          toast(error.userMessage || "Согласие не принято.");
        });
        break;
      case "cloud-library-revoke":
        cloud.revokeCloudLibraryConsent().then(function () { toast("Передача в облачную библиотеку остановлена."); }).catch(function (error) {
          toast(error.userMessage || "Не удалось отозвать согласие.");
        });
        break;
      case "cloud-library-retry":
        cloud.retryCloudLibraryOperation(target.getAttribute("data-operation")).then(function () { toast("Операция облачной библиотеки повторена."); }).catch(function (error) {
          toast(error.userMessage || "Повтор облачной операции не выполнен.");
        });
        break;
      case "lib-goal":
        clearTableSelection();
        ui.library.goal = value;
        rerender();
        break;
      case "lib-fav":
        clearTableSelection();
        ui.library.favoritesOnly = !ui.library.favoritesOnly;
        rerender();
        break;
      case "lib-view":
        if (value === "list" || value === "table") {
          if (value !== ui.library.view) {
            clearTableSelection();
            ui.library.view = value;
            rerender();
            const viewButton = $("[data-action=\"lib-view\"][data-value=\"" + value + "\"]", mainEl);
            if (viewButton) viewButton.focus({ preventScroll: true });
          }
        }
        break;
      case "lib-table-sort":
        if (["type", "topic", "created", "transcript", "audio", "plays", "favorite"].includes(value)) {
          if (ui.library.tableSort === value) {
            ui.library.tableDirection = ui.library.tableDirection === "asc" ? "desc" : "asc";
          } else {
            ui.library.tableSort = value;
            ui.library.tableDirection = value === "created" ? "desc" : "asc";
          }
          refreshLibraryList();
          const sortButton = $("[data-action=\"lib-table-sort\"][data-value=\"" + value + "\"]", mainEl);
          if (sortButton) sortButton.focus({ preventScroll: true });
        }
        break;
      case "lib-download":
        downloadSelectedLessons();
        break;
      case "lib-delete":
        deleteSelectedLessons();
        break;
      case "lib-reset":
        ui.library.query = "";
        ui.library.goal = "all";
        ui.library.status = "all";
        ui.library.favoritesOnly = false;
        ui.library.sort = "new";
        clearTableSelection();
        rerender();
        break;
      default:
        break;
    }
  }

  doc.addEventListener("click", function (event) {
    const reuseLink = event.target.closest ? event.target.closest("a[data-action=\"lesson-reuse\"]") : null;
    if (reuseLink && player.getState().playing) {
        player.pause();
    }
    const target = event.target.closest ? event.target.closest("[data-action]") : null;
    if (!target || target.disabled) {
      return;
    }
    if (target.getAttribute("aria-disabled") === "true" && target.getAttribute("data-action") === "queue-add") {
      toast("Уже в очереди");
      return;
    }
    const menu = target.closest ? target.closest(".episode-actions-menu") : null;
    if (menu) {
      menu.open = false;
    }
    handleAction(target.getAttribute("data-action"), target);
  });

  doc.addEventListener("change", function (event) {
    const t = event.target;
    if (t.id === "autoplayOnOpen") {
      ui.autoplayOnOpen = t.checked;
      writeStoredFlag(AUTOPLAY_ON_OPEN_KEY, ui.autoplayOnOpen);
    } else if (t.matches && t.matches("input[data-topic]")) {
      const group = t.getAttribute("data-group");
      const set = group === "current" ? ui.practice.current : (group === "review" ? ui.practice.review : ui.practice.selected);
      if (t.checked) {
        set.add(t.getAttribute("data-topic"));
      } else {
        set.delete(t.getAttribute("data-topic"));
      }
      const fold = t.closest("details");
      if (fold) {
        const lesson = fold.querySelector("summary").textContent.replace(/ · выбрано \d+$/, "");
        const count = fold.querySelectorAll("input:checked").length;
        fold.querySelector("summary").textContent = lesson + (count > 0 ? " · выбрано " + count : "");
      }
      runSearch();
    } else if (t.id === "practiceLesson") {
      const lesson = Number(t.value);
      ui.practice.lesson = lesson;
      const focus = data.studyContext ? (data.studyContext.currentFocusTopicIds || []) : [];
      ui.practice.selected = new Set(focus.filter(function (id) { return topicOf(id) && topicOf(id).lessonNumber === lesson; }));
      rerender();
      runSearch();
    } else if (t.id === "libStatus") {
      clearTableSelection();
      ui.library.status = t.value;
      refreshLibraryList();
    } else if (t.id === "libSort") {
      clearTableSelection();
      ui.library.sort = t.value;
      refreshLibraryList();
    } else if (t.id === "showTest") {
      clearTableSelection();
      ui.showTest = t.checked;
      refreshLibraryList();
    } else if (t.id === "lessonsSelectAll") {
      const playerState = player.getState();
      const currentId = playerState.playing ? playerState.currentId : null;
      const visibleIds = filteredRecords().filter(r => !r.cloudOwned).map(function (record) { return record.id; }).filter(function (id) { return id !== currentId; });
      if (t.checked) {
        visibleIds.forEach(function (id) { ui.library.selectedIds.add(id); });
      } else {
        visibleIds.forEach(function (id) { ui.library.selectedIds.delete(id); });
      }
      syncTableSelection();
    } else if (t.matches && t.matches("input[data-select-episode]")) {
      const id = t.getAttribute("data-id");
      if (id && t.checked) {
        ui.library.selectedIds.add(id);
      } else if (id) {
        ui.library.selectedIds.delete(id);
      }
      syncTableSelection();
    }
  });

  doc.addEventListener("input", function (event) {
    const t = event.target;
    if (t.id === "libQuery") {
      clearTableSelection();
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

  // Keys on the player screen: Space plays and pauses, ← and → jump back and forward (by the screen's step: 15 s
  // listening, 5 s reading along). Never while typing, never over a dialog, and Space never steals a press from the
  // button or link that has the focus (it would activate it anyway).
  doc.addEventListener("keydown", function (event) {
    if (ui.route.name !== "player" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const target = event.target;
    const tag = target && target.tagName ? target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select" || (target && target.isContentEditable)) {
      return;
    }
    if (doc.querySelector(".pub-overlay") || !player.getState().currentId) {
      return;
    }
    if (event.code === "Space" && tag !== "button" && tag !== "a" && tag !== "summary") {
      event.preventDefault();
      player.toggle();
    } else if (event.code === "ArrowLeft" || event.code === "ArrowRight") {
      event.preventDefault();
      player.skip((event.code === "ArrowLeft" ? -1 : 1) * skipSeconds());
    }
  });

  globalScope.addEventListener("hashchange", function () { route(true); });
  globalScope.addEventListener("resize", function () {
    if (applyDevice()) {
      renderNav();
      rerender();
    }
  });

  player.subscribe(onPlayerChange);

  // ---------------------------------------------------------------------------
  // Loading the real data
  // ---------------------------------------------------------------------------

  function indexCatalog(catalog) {
    data.topics = new Map();
    data.lessons = [];
    ((catalog && catalog.lessons) || []).forEach(function (lesson) {
      (lesson.topics || []).forEach(function (topic) {
        data.topics.set(topic.id, Object.assign({}, topic, { lessonNumber: lesson.lessonNumber }));
      });
      if ((lesson.topics || []).length > 0) {
        data.lessons.push({ lessonNumber: lesson.lessonNumber, topics: lesson.topics });
      }
    });
  }

  // "/?play=<id>&t=95&mode=text#/player": the generator hands its result to this player at that place, paused
  // (never an automatic start), in the mode the address names. Only a known, playable episode is opened; the
  // address is cleaned at once, so a reload is an ordinary one.
  function applyHandoff() {
    let params;
    try {
      params = new globalScope.URLSearchParams(globalScope.location.search || "");
    } catch (_error) {
      return;
    }
    if (!params.has("play")) {
      return;
    }
    const id = String(params.get("play") || "");
    const seconds = Number(params.get("t"));
    const mode = params.get("mode");
    try {
      globalScope.history.replaceState(null, "", globalScope.location.pathname + (globalScope.location.hash || ""));
    } catch (_error) {
      // Not supported in every test DOM.
    }
    const record = data.records.get(id);
    if (record && !record.playable) {
      player.unload();
      go("#/player/text-only/" + encodeURIComponent(id));
      return;
    }
    if (player.openAt(id, Number.isFinite(seconds) && seconds > 0 ? seconds : 0)) {
      if (mode === "text" && transcript && isDesktop()) {
        ui.playerMode = "text";
        writePlayerMode("text");
      }
      if (ui.autoplayOnOpen) {
        player.play();
      }
      go("#/player");
    }
  }

  async function loadAll() {
    data.loadError = false;
    const results = await Promise.allSettled([api.getStudyContext(), api.getCatalog(), api.listEpisodes({}), api.getRuntimeMode()]);
    data.runtime = results[3].status === "fulfilled" && results[3].value && results[3].value.appMode
      ? { appMode: results[3].value.appMode, label: results[3].value.appModeLabel, warning: results[3].value.modeWarning }
      : null;
    // The study context and the catalog are helpful but not required to listen.
    data.studyContext = results[0].status === "fulfilled" ? results[0].value.studyContext : null;
    data.studyContextIsSeed = results[0].status === "fulfilled" && results[0].value.isSeed === true;
    data.catalogLoaded = results[1].status === "fulfilled";
    indexCatalog(results[1].status === "fulfilled" ? results[1].value : null);
    if (results[2].status === "fulfilled") {
      installRecords(results[2].value);
      data.loaded = true;
      // Forget saved queue/resume entries that no longer exist or are not study-ready, then
      // show the resume episode (paused) so a reload never loses the place.
      player.reconcile();
      if (ui.route.name !== "player" || ui.route.sub !== "text-only") {
        player.prepareResume();
      }
      applyHandoff();
    } else {
      data.loadError = true;
    }
    initPractice();
    route(false);
  }

  applyDevice();
  route(false);
  loadAll();

  globalScope.LearningApp = { player: player, data: data, ui: ui, go: go, reload: loadAll };
})(typeof window !== "undefined" ? window : globalThis);
