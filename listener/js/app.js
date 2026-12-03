"use strict";

// The private iPhone listener: owner sign-in, the private catalog, and a player over short-lived signed audio links.
// All text goes in as plain text (never parsed as markup); the signed URL is held only by the audio element. A
// remembered Supabase session is kept in browser local storage for at most 30 days; a temporary session is tab-only.
// Progress and display choices contain no credentials.
// The Japanese text of the episode on screen (transcript.js) is private: read with the session only when the text view
// is open, and removed from the page on sign-out.
// Playback rules (renewing a link without losing the place, one request at a time, no autoplay) live in player.js.

(function () {
  const lite = window.SupabaseLite;
  const Player = window.ListenerPlayer;
  const Cover = window.EpisodeCover;
  const Transcript = window.ListenerTranscript;
  const $ = (id) => document.getElementById(id);
  const statusLine = $("status");
  const audio = $("player");
  const SVG_NS = "http://www.w3.org/2000/svg";

  document.addEventListener("error", (event) => {
    const image = event.target;
    if (image && image.matches && image.matches(".episode-cover, .art")) Cover.markUnavailable(image);
  }, true);

  function sessionBox(key) {
    return {
      get() { try { return JSON.parse(window.sessionStorage.getItem(key)); } catch { return null; } },
      set(value) { window.sessionStorage.setItem(key, JSON.stringify(value)); },
      clear() { window.sessionStorage.removeItem(key); }
    };
  }
  const SIGNOUT_MARKER_KEY = "listener-session-signout";
  const SIGNOUT_MARKER_MS = 2 * 60 * 1000;
  const newSessionId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  function readSignOutMarker() {
    const raw = window.localStorage.getItem(SIGNOUT_MARKER_KEY);
    if (!raw) return null;
    let marker;
    try { marker = JSON.parse(raw); } catch { marker = null; }
    if (!marker || typeof marker.id !== "string" || typeof marker.sessionId !== "string" ||
      !Number.isFinite(marker.expiresAt) || marker.expiresAt <= Date.now()) {
      window.localStorage.removeItem("listener-session-persistent");
      window.localStorage.removeItem("listener-session-remembers-until");
      window.localStorage.removeItem(SIGNOUT_MARKER_KEY);
      return null;
    }
    return marker;
  }
  async function withRefreshLock(work) {
    const locks = typeof navigator !== "undefined" && navigator.locks;
    if (locks && typeof locks.request === "function" && typeof AbortController === "function") {
      const controller = new AbortController();
      let timedOut = false;
      let acquired = false;
      const timer = setTimeout(() => {
        if (!acquired) {
          timedOut = true;
          controller.abort();
        }
      }, 30000);
      try {
        return await locks.request("listener-auth-refresh", { mode: "exclusive", signal: controller.signal }, async () => {
          if (timedOut) throw new lite.SupabaseError("Не удалось согласовать обновление входа между вкладками.", 0, "refresh_lock");
          acquired = true;
          clearTimeout(timer);
          return work();
        });
      } catch (error) {
        if (timedOut) throw new lite.SupabaseError("Не удалось согласовать обновление входа между вкладками.", 0, "refresh_lock");
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    if (locks && typeof locks.request === "function") return locks.request("listener-auth-refresh", work);
    const lockError = () => new lite.SupabaseError("Не удалось согласовать обновление входа между вкладками.", 0, "refresh_lock");
    let storage;
    try { storage = window.localStorage; } catch { throw lockError(); }
    if (!storage) throw lockError();
    const key = "listener-auth-refresh-lock";
    const owner = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const startedAt = Date.now();
    for (;;) {
      let current = null;
      let raw;
      try { raw = storage.getItem(key); } catch { throw lockError(); }
      try { current = JSON.parse(raw); } catch { current = null; }
      if (!current || !Number.isFinite(current.until) || current.until <= Date.now()) {
        try { storage.setItem(key, JSON.stringify({ owner, until: Date.now() + 120000 })); } catch { throw lockError(); }
        await new Promise((resolve) => setTimeout(resolve, 25 + Math.floor(Math.random() * 40)));
        try { raw = storage.getItem(key); } catch { throw lockError(); }
        try { current = JSON.parse(raw); } catch { current = null; }
        if (current && current.owner === owner) {
          try { return await work(); }
          finally {
            try {
              const held = JSON.parse(storage.getItem(key));
              if (held && held.owner === owner) storage.removeItem(key);
            } catch { /* the lease expires if storage is unavailable */ }
          }
        }
      }
      if (Date.now() - startedAt > 30000) throw new lite.SupabaseError("Не удалось согласовать обновление входа между вкладками.", 0, "refresh_lock");
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
  function persistentSessionBox(key, expiryKey) {
    return {
      get() {
        try {
          if (readSignOutMarker()) return null;
          const record = JSON.parse(window.localStorage.getItem(key));
          if (!record || typeof record !== "object" || !record.session || typeof record.session !== "object" ||
            !Number.isFinite(record.rememberUntil) || record.rememberUntil <= Date.now()) {
            window.localStorage.removeItem(key);
            window.localStorage.removeItem(expiryKey);
            return null;
          }
          let sessionId = record.sessionId;
          if (typeof sessionId !== "string" || !sessionId) {
            sessionId = newSessionId();
            window.localStorage.setItem(key, JSON.stringify({ ...record, sessionId }));
          }
          window.localStorage.removeItem(expiryKey);
          return { ...record.session, remembered: true, rememberedSessionId: sessionId };
        } catch { return null; }
      },
      set(value, { explicitSignIn = false } = {}) {
        const marker = readSignOutMarker();
        if (marker) {
          if (explicitSignIn) throw Object.assign(new Error("A sign-out is still in progress."), { code: "storage" });
          return false;
        }
        let current = null;
        try { current = JSON.parse(window.localStorage.getItem(key)); } catch { current = null; }
        const rememberUntil = explicitSignIn ? Date.now() + 30 * 24 * 60 * 60 * 1000 : current && current.rememberUntil;
        const sessionId = explicitSignIn ? newSessionId() : current && current.sessionId || value.rememberedSessionId;
        if (!Number.isFinite(rememberUntil) || rememberUntil <= Date.now()) {
          window.localStorage.removeItem(key);
          window.localStorage.removeItem(expiryKey);
          return false;
        }
        if (typeof sessionId !== "string" || !sessionId) return false;
        try {
          const session = { ...value };
          delete session.remembered;
          delete session.rememberedSessionId;
          window.localStorage.setItem(key, JSON.stringify({ rememberUntil, sessionId, session }));
          window.localStorage.removeItem(expiryKey);
        } catch (error) {
          window.localStorage.removeItem(key);
          window.localStorage.removeItem(expiryKey);
          throw error;
        }
        return true;
      },
      beginSignOut(session) {
        if (!session) { this.clear(); return null; }
        if (!session.rememberedSessionId) {
          this.clear();
          throw Object.assign(new Error("The remembered session cannot be identified safely."), { code: "storage" });
        }
        const id = newSessionId();
        let failure = null;
        try {
          window.localStorage.setItem(SIGNOUT_MARKER_KEY, JSON.stringify({
            id, sessionId: session.rememberedSessionId, expiresAt: Date.now() + SIGNOUT_MARKER_MS
          }));
        } catch (error) { failure = error; }
        try { this.clear(); } catch (error) { failure = failure || error; }
        if (failure) throw failure;
        return id;
      },
      markSignOutRevoked(session) {
        const marker = readSignOutMarker();
        if (!marker || !session || !session.remembered ||
          marker.sessionId !== session.rememberedSessionId) return false;
        marker.revoked = true;
        window.localStorage.setItem(SIGNOUT_MARKER_KEY, JSON.stringify(marker));
        return true;
      },
      isSignOutRevoked(id) {
        const marker = readSignOutMarker();
        return Boolean(marker && marker.id === id && marker.revoked === true);
      },
      finishSignOut(id) {
        const marker = readSignOutMarker();
        if (!marker || marker.id !== id) return;
        window.localStorage.removeItem(SIGNOUT_MARKER_KEY);
      },
      clear() {
        window.localStorage.removeItem(key);
        window.localStorage.removeItem(expiryKey);
      }
    };
  }
  const temporarySessionStore = sessionBox("listener-session");
  const persistentSessionStore = persistentSessionBox("listener-session-persistent", "listener-session-remembers-until");
  let rememberSession = Boolean(persistentSessionStore.get());
  let sessionModeEpoch = 0;
  let signOutPending = false;
  const sessionStore = {
    get() { return rememberSession ? persistentSessionStore.get() : temporarySessionStore.get(); },
    set(value, options) {
      if (options && options.refresh && value && value.remembered) return persistentSessionStore.set(value, options);
      return rememberSession ? persistentSessionStore.set(value, options) : temporarySessionStore.set(value, options);
    },
    beginSignOut(session) {
      if (rememberSession) return persistentSessionStore.beginSignOut(session);
      temporarySessionStore.clear();
      return null;
    },
    markSignOutRevoked(session) { return persistentSessionStore.markSignOutRevoked(session); },
    isSignOutRevoked(id) { return persistentSessionStore.isSignOutRevoked(id); },
    finishSignOut(id) { return persistentSessionStore.finishSignOut(id); },
    clear(expected) {
      const current = this.get();
      if (expected && current && current.user && expected.user && current.user.id !== expected.user.id) return false;
      return rememberSession ? persistentSessionStore.clear() : temporarySessionStore.clear();
    }
  };
  const progressStore = sessionBox("listener-progress");

  const text = {
    configMissing: "Нет настроек. Скопируйте config.example.js в config.js и впишите адрес проекта и публичный ключ.",
    signedOut: "Вы вышли.",
    logoutIncomplete: "Не удалось полностью завершить выход. Проверьте подключение и повторите попытку.",
    sessionEnded: "Сессия закончилась. Войдите снова: место в записи сохранено.",
    signingIn: "Входим…",
    wrongLogin: "Неверная почта или пароль.",
    loginNetwork: "Нет связи с облаком. Проверьте интернет и попробуйте снова.",
    loginRate: "Слишком много попыток. Подождите немного и попробуйте снова.",
    loginStorage: "Не удалось безопасно сохранить вход. Проверьте свободное место в браузере и попробуйте снова.",
    loginFailed: "Не удалось войти. Попробуйте ещё раз.",
    loadFailed: "Не удалось загрузить список занятий.",
    loadOffline: "Нет связи. Не удалось загрузить список занятий.",
    refreshFailed: "Список не обновился: нет связи. Показан прежний.",
    recoverySending: "Отправляем письмо…",
    recoverySent: "Если для этого адреса есть учётная запись, письмо отправлено. Проверьте почту, в том числе папку «Спам».",
    recoveryRateLimited: "Слишком много писем за короткое время. Подождите немного (при встроенной почте Supabase примерно два письма в час) и попробуйте снова.",
    recoveryNetwork: "Не удалось связаться с Supabase. Проверьте адрес проекта в listener/config.js (он должен быть вида https://<ref>.supabase.co, не пример) и интернет, затем обновите страницу.",
    recoveryUnavailable: "Письмо отправить не удалось: почтовая служба недоступна или не разрешила отправку. Попробуйте позже и проверьте настройки почты в панели Supabase.",
    recoveryBadOrigin: "Эту страницу нельзя использовать для восстановления: адрес должен быть https или http://127.0.0.1.",
    offlineShort: "Нет сети: загруженная часть доиграет, остальное появится, когда связь вернётся.",
    busyLoading: "Открываем запись…",
    busyRenewing: "Обновляем защищённую ссылку…",
    busyBuffering: "Загрузка…",
    tapToPlay: "Нажмите ▶, чтобы начать.",
    ended: "Запись закончилась. Нажмите ▶, чтобы послушать снова.",
    network: "Нет связи с облаком. Место в записи сохранено: нажмите «Повторить», когда сеть появится.",
    link: "Не удалось получить защищённую ссылку на запись. Место сохранено. Повторите попытку.",
    gone: "Эта запись больше недоступна в облаке: её удалили или заменили. Обновите список.",
    broken: "Запись не воспроизводится. Место сохранено. Если это повторяется, запись могла повредиться: опубликуйте её заново с компьютера.",
    removed: "Эта запись больше не опубликована. Она доиграет из уже открытой ссылки, но после обновления ссылки открыться не сможет.",
    changed: "В облаке появилась новая версия этой записи. Эта продолжит играть как есть; новая откроется из списка и начнётся сначала."
  };

  const GOALS = { speak: "Говорю сам", grammar: "Разбираю грамматику", shadow: "Слушаю и повторяю", dialogue: "Диалоги" };

  const config = window.LISTENER_CONFIG;
  let client = null;
  let rows = [];
  let player = null;
  let transcript = null;
  let view = readView();
  let nowOpen = false;
  let loadingCatalog = false;
  // Bumped whenever the owner signs out or the session ends. A catalog request that was started before that belongs to the
  // old session: its answer is dropped, whatever it contains, so private titles never reach the page after sign-out.
  let sessionEpoch = 0;
  let dragging = false;
  let shownEpisodeKey = "";
  let sessionMetaKey = "";
  let mediaArtworkRequest = 0;
  let lastPositionStateAt = 0;
  const cards = new Map();

  if (!config) {
    setStatus(text.configMissing, true);
  } else {
    try {
      client = lite.createClient({ url: config.supabaseUrl, publishableKey: config.publishableKey, store: sessionStore, withRefreshLock,
        cloudLibraryEnabled: config.cloudLibraryEnabled === true, cloudLibraryCutoverApproved: config.cloudLibraryCutoverApproved });
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  function setStatus(message, isError) {
    statusLine.textContent = message || "";
    statusLine.classList.toggle("error", Boolean(isError));
  }

  // ---- the listening view and the text view ---------------------------------------------------------------

  function readView() {
    try { return window.localStorage.getItem(Transcript.VIEW_KEY) === "text" ? "text" : "listen"; } catch { return "listen"; }
  }

  function setView(next, remember) {
    view = next === "text" ? "text" : "listen";
    $("now").dataset.view = view;
    $("np-tab-listen").setAttribute("aria-pressed", view === "listen" ? "true" : "false");
    $("np-tab-text").setAttribute("aria-pressed", view === "text" ? "true" : "false");
    $("np-text").hidden = view !== "text";
    if (remember) {
      try { window.localStorage.setItem(Transcript.VIEW_KEY, view); } catch { /* the choice only lasts for this visit */ }
    }
    renderState();
  }

  // The text view follows the player; it loads the text of the episode on screen, and only while it is shown.
  function renderText(state) {
    if (!transcript || view !== "text") return;
    if (!state.episode) { transcript.clear(); return; }
    transcript.show(state.episode);
    transcript.update(state);
  }

  // ---- small formatting helpers ------------------------------------------------------------------

  function clock(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  }
  const minutes = (seconds) => (Number.isFinite(Number(seconds)) && Number(seconds) > 0 ? `${Math.max(1, Math.round(Number(seconds) / 60))} мин` : "");

  // What the catalog really holds: lesson, kind of practice, length. Raw topic ids are not shown.
  function metaParts(row) {
    const parts = [];
    if (row.lesson_number) parts.push(`Урок ${row.lesson_number}`);
    if (GOALS[row.goal]) parts.push(GOALS[row.goal]);
    const length = minutes(row.duration_sec);
    if (length) parts.push(length);
    return parts;
  }

  function icon(name) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", `#i-${name}`);
    svg.append(use);
    return svg;
  }

  // ---- screens ----------------------------------------------------------------------------------------

  function showScreen(name) {
    $("login-panel").hidden = name !== "login";
    $("catalog-panel").hidden = name !== "library";
    if (name !== "library") hideNow(true);
    renderState();
  }

  function clearEpisodeDetails() {
    // Hidden is not gone: the titles of private episodes must not stay in the page's text either.
    for (const id of ["mini-title", "mini-sub", "np-title", "np-meta", "np-notice-text", "np-status"]) $(id).replaceChildren();
    // Nor the Japanese text of the episode that was open.
    if (transcript) transcript.clear();
    shownEpisodeKey = "";
  }

  function showLogin(message, isError) {
    sessionEpoch += 1;
    loadingCatalog = false;
    rows = [];
    cards.clear();
    $("episodes").replaceChildren();
    clearEpisodeDetails();
    setLibraryState("none");
    showScreen("login");
    setStatus(message || "", Boolean(isError));
  }

  function sessionEnded() {
    sessionStore.clear();
    rememberSession = false;
    sessionModeEpoch += 1;
    if (player) player.stop(false);
    showLogin(text.sessionEnded, false);
  }

  function setLibraryState(state, message) {
    $("loading").hidden = true;
    $("skeleton").hidden = state !== "loading";
    $("library-error").hidden = state !== "error";
    $("empty").hidden = state !== "empty";
    $("episodes").hidden = state === "loading" || state === "error" || state === "empty";
    if (state === "error") $("library-error-text").textContent = message || text.loadFailed;
    $("catalog-panel").setAttribute("aria-busy", state === "loading" ? "true" : "false");
  }

  async function showCatalog() {
    setStatus("");
    showScreen("library");
    await loadCatalog();
  }

  async function loadCatalog() {
    if (!client || loadingCatalog) return;
    const epoch = sessionEpoch;
    loadingCatalog = true;
    const hadRows = rows.length > 0;
    if (!hadRows) setLibraryState("loading");
    $("reload").disabled = true;
    try {
      const list = await client.listEpisodes();
      if (epoch !== sessionEpoch) return;
      rows = list;
      renderList();
      player.reconcile(rows);
      const last = player.lastEpisodeId();
      if (last && !player.getState().episode) {
        const row = rows.find((candidate) => candidate.id === last);
        if (row) player.restore(row);
      }
      setLibraryState(rows.length ? "list" : "empty");
      setStatus("");
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      if (config.cloudLibraryCutoverApproved === true) {
        rows = [];
        renderList();
        player.stop(false, true);
        hideNow(true);
        clearEpisodeDetails();
      }
      if (error.status === 401 || !sessionStore.get()) {
        if (error.code === "network") {
          setLibraryState(rows.length ? "list" : "error", text.loadOffline);
        } else {
          sessionEnded();
        }
      } else if (rows.length) {
        setLibraryState("list");
        setStatus(error.code === "network" ? text.refreshFailed : text.loadFailed, true);
      } else {
        setLibraryState("error", error.code === "network" ? text.loadOffline : text.loadFailed);
      }
    } finally {
      if (epoch === sessionEpoch) {
        loadingCatalog = false;
        $("reload").disabled = false;
      }
    }
  }

  // ---- the list -----------------------------------------------------------------------------------------

  function renderList() {
    const list = $("episodes");
    list.replaceChildren();
    cards.clear();
    for (const row of rows) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "episode";
      button.dataset.id = row.id;

      const mark = document.createElement("span");
      mark.className = "episode-cover-wrap";
      const cover = document.createElement("img");
      cover.className = "episode-cover";
      cover.src = Cover.dataUrl(row);
      cover.alt = "";
      cover.setAttribute("aria-hidden", "true");
      const playMark = document.createElement("span");
      playMark.className = "episode-icon";
      const playIcon = icon("play");
      const pauseIcon = icon("pause");
      pauseIcon.setAttribute("hidden", "");
      playMark.append(playIcon, pauseIcon);
      mark.append(cover, playMark);

      const body = document.createElement("span");
      body.className = "episode-text";
      const title = document.createElement("span");
      title.className = "episode-title";
      title.textContent = row.title;
      const meta = document.createElement("span");
      meta.className = "episode-meta";
      meta.textContent = metaParts(row).join(" · ");
      const state = document.createElement("span");
      state.className = "episode-state";
      state.hidden = true;
      const progress = document.createElement("progress");
      progress.className = "episode-progress";
      progress.hidden = true;
      progress.setAttribute("aria-hidden", "true");
      body.append(title, meta, state, progress);
      button.append(mark, body);
      button.addEventListener("click", () => onEpisodeTap(row));
      item.append(button);
      list.append(item);
      cards.set(row.id, { button, playIcon, pauseIcon, meta, state, progress, row });
    }
    renderState();
  }

  function onEpisodeTap(row) {
    const state = player.getState();
    const sameLoaded = state.episode && state.episode.id === row.id && state.episode.revision === row.revision && state.hasRecording;
    if (!sameLoaded) player.play(row);
    openNow();
  }

  // The sheet is modal: what is behind it can be neither focused nor read out while it is open.
  function setBackgroundInert(on) {
    for (const id of ["login-panel", "catalog-panel", "mini", "status"]) {
      if (on) $(id).setAttribute("inert", "");
      else $(id).removeAttribute("inert");
    }
  }

  // ---- the player sheet and the mini player -----------------------------------------------------------------

  function openNow() {
    if (!player.getState().episode) return;
    if (!nowOpen) {
      nowOpen = true;
      try { window.history.pushState({ now: true }, ""); } catch { /* history unavailable */ }
    }
    $("now").hidden = false;
    document.body.classList.add("sheet-open");
    setBackgroundInert(true);
    renderState();
    $("np-toggle").focus();
  }

  // `quiet`: the screen is going away anyway (sign-out), no history step to undo and no focus to move.
  function hideNow(quiet) {
    if (!nowOpen && $("now").hidden) return;
    nowOpen = false;
    $("now").hidden = true;
    document.body.classList.remove("sheet-open");
    setBackgroundInert(false);
    renderState();
    if (!quiet) {
      const state = player ? player.getState() : null;
      const card = state && state.episode ? cards.get(state.episode.id) : null;
      if (card) card.button.focus();
    }
  }

  function closeNow() {
    if (window.history.state && window.history.state.now) {
      window.history.back();
    } else {
      hideNow(false);
    }
  }

  // SVG elements have no `hidden` property, only the attribute: set that.
  function setHidden(element, hidden) {
    element.toggleAttribute("hidden", Boolean(hidden));
  }

  function setToggle(button, playing, label) {
    button.setAttribute("aria-label", label);
    setHidden(button.querySelector(".i-play"), playing);
    setHidden(button.querySelector(".i-pause"), !playing);
  }

  function toggleLabel(state) {
    if (state.failure && state.failure.retryable) return "Повторить";
    if (state.playing) return "Пауза";
    return state.ended ? "Слушать снова" : "Играть";
  }

  function busyText(state) {
    if (state.busy === "renewing") return text.busyRenewing;
    if (state.busy === "loading") return text.busyLoading;
    if (state.busy === "buffering") return text.busyBuffering;
    return "";
  }

  function renderNotice(state) {
    const failure = state.failure;
    const box = $("np-notice");
    let message = "";
    let info = false;
    if (failure) {
      message = text[failure.kind] || text.link;
    } else if (state.catalogNote) {
      message = text[state.catalogNote];
      info = true;
    }
    const newer = state.catalogNote === "changed" && !failure && rows.find((row) => state.episode && row.id === state.episode.id);
    box.hidden = !message;
    box.classList.toggle("notice-info", info);
    $("np-notice-text").textContent = message;
    $("np-retry").hidden = !(failure && failure.retryable);
    $("np-refresh").hidden = !(failure && failure.kind === "gone") && state.catalogNote !== "removed";
    $("np-newer").hidden = !newer;
  }

  function renderNow(state) {
    const episode = state.episode;
    if (!episode) return;
    const key = `${episode.id}:${episode.revision}`;
    if (key !== shownEpisodeKey) {
      shownEpisodeKey = key;
      $("np-title").textContent = episode.title;
      $("np-art").src = Cover.dataUrl(episode);
      const chips = $("np-meta");
      chips.replaceChildren();
      for (const part of metaParts(episode)) {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.textContent = part;
        chips.append(chip);
      }
    }
    const duration = Math.max(0, state.duration);
    const seek = $("seek");
    seek.disabled = duration <= 0;
    seek.max = String(Math.max(1, Math.floor(duration)));
    if (!dragging) {
      seek.value = String(Math.min(Math.floor(state.position), Number(seek.max)));
      paintSeek(seek, state.position, duration);
    }
    $("np-elapsed").textContent = clock(dragging ? Number(seek.value) : state.position);
    $("np-remaining").textContent = duration > 0 ? `−${clock(duration - (dragging ? Number(seek.value) : state.position))}` : "";
    setToggle($("np-toggle"), state.playing, toggleLabel(state));
    renderNotice(state);
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const statusText = busyText(state) || (state.needsTap ? text.tapToPlay : (state.ended ? text.ended : (offline ? text.offlineShort : "")));
    $("np-status").textContent = statusText;
    renderText(state);
  }

  function paintSeek(seek, position, duration) {
    seek.style.setProperty("--fill", duration > 0 ? `${Math.min(100, Math.max(0, (position / duration) * 100))}%` : "0%");
    seek.setAttribute("aria-valuetext", duration > 0 ? `${clock(position)} из ${clock(duration)}` : clock(position));
  }

  function renderMini(state) {
    const episode = state.episode;
    const libraryVisible = !$("catalog-panel").hidden;
    const show = Boolean(episode) && libraryVisible && !nowOpen;
    $("mini").hidden = !show;
    $("app").classList.toggle("has-mini", show);
    if (!show) return;
    $("mini-title").textContent = episode.title;
    $("mini-sub").textContent = state.failure ? "Не удалось открыть: нажмите, чтобы посмотреть" : (busyText(state) || `${clock(state.position)} из ${clock(state.duration)}`);
    const progress = $("mini-progress");
    progress.max = Math.max(1, Math.floor(state.duration));
    progress.value = Math.min(Math.floor(state.position), progress.max);
    setToggle($("mini-toggle"), state.playing, toggleLabel(state));
  }

  function renderCards(state) {
    const currentId = state.episode ? state.episode.id : null;
    for (const [id, card] of cards) {
      const isCurrent = id === currentId;
      const playing = isCurrent && state.playing;
      card.button.setAttribute("aria-current", isCurrent ? "true" : "false");
      card.button.classList.toggle("is-playing", playing);
      setHidden(card.playIcon, playing);
      setHidden(card.pauseIcon, !playing);
      const place = isCurrent ? state.position : player.placeOf(card.row);
      const total = Number(card.row.duration_sec) || 0;
      let label = "";
      if (isCurrent && state.busy && state.busy !== "buffering") label = busyText(state);
      else if (isCurrent && state.failure) label = "Не удалось открыть";
      else if (playing) label = "Играет";
      else if (isCurrent && place >= 1) label = `Пауза · ${clock(place)}`;
      else if (isCurrent) label = "Выбрано";
      else if (place >= 1) label = `Продолжить с ${clock(place)}`;
      card.state.hidden = !label;
      card.state.textContent = label;
      const showProgress = place >= 1 && total > 0;
      card.progress.hidden = !showProgress;
      if (showProgress) {
        card.progress.max = Math.floor(total);
        card.progress.value = Math.min(Math.floor(place), Math.floor(total));
      }
    }
  }

  function createMediaArtwork(record) {
    return new Promise((resolve, reject) => {
      const image = new window.Image();
      image.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 480;
          canvas.height = 480;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Canvas 2D is unavailable");
          context.drawImage(image, 0, 0, 480, 480);
          const artwork = canvas.toDataURL("image/png");
          if (!artwork.startsWith("data:image/png;base64,")) throw new Error("PNG artwork is unavailable");
          resolve(artwork);
        } catch (error) {
          reject(error);
        }
      };
      image.onerror = () => reject(new Error("Episode cover could not be decoded"));
      image.src = Cover.dataUrl(record);
    });
  }

  // The lock-screen / system card must not outlive the signed-in screen: the title of a private episode would stay there.
  function clearMediaSession() {
    sessionMetaKey = "";
    mediaArtworkRequest += 1;
    const session = typeof navigator !== "undefined" ? navigator.mediaSession : null;
    if (!session) return;
    try {
      session.metadata = null;
      session.playbackState = "none";
      if (typeof session.setPositionState === "function") session.setPositionState();
    } catch { /* nothing to clear */ }
  }

  function updateMediaSession(state) {
    const session = typeof navigator !== "undefined" ? navigator.mediaSession : null;
    if (!session) return;
    if (!state.episode || $("catalog-panel").hidden) {
      clearMediaSession();
      return;
    }
    try {
      const key = `${state.episode.id}:${state.episode.revision}`;
      if (key !== sessionMetaKey && typeof window.MediaMetadata === "function") {
        sessionMetaKey = key;
        const request = ++mediaArtworkRequest;
        session.metadata = new window.MediaMetadata({
          title: state.episode.title,
          artist: "Мой японский",
          album: "Занятия"
        });
        createMediaArtwork(state.episode).then((artwork) => {
          const current = player.getState().episode;
          if (request !== mediaArtworkRequest || key !== sessionMetaKey || $("catalog-panel").hidden ||
            !current || `${current.id}:${current.revision}` !== key) return;
          session.metadata = new window.MediaMetadata({
            title: state.episode.title,
            artist: "Мой японский",
            album: "Занятия",
            artwork: [{ src: artwork, sizes: "480x480", type: "image/png" }]
          });
        }).catch(() => {
          const current = player.getState().episode;
          if (request === mediaArtworkRequest && key === sessionMetaKey && !$("catalog-panel").hidden &&
            current && `${current.id}:${current.revision}` === key) {
            if (!$("status").textContent) {
              setStatus("Обложку для экрана блокировки подготовить не удалось; воспроизведение продолжается.", false);
            }
          }
        });
      }
      session.playbackState = state.playing ? "playing" : "paused";
      const now = Date.now();
      if (state.duration > 0 && typeof session.setPositionState === "function" && now - lastPositionStateAt > 1000) {
        lastPositionStateAt = now;
        session.setPositionState({ duration: state.duration, position: Math.min(state.position, state.duration), playbackRate: 1 });
      }
    } catch { /* the lock-screen card is a convenience, never a reason to fail */ }
  }

  function bindMediaSession() {
    const session = typeof navigator !== "undefined" ? navigator.mediaSession : null;
    if (!session || typeof session.setActionHandler !== "function") return;
    const handlers = {
      play: () => { if (!player.getState().playing) player.toggle(); },
      pause: () => { if (player.getState().playing) player.toggle(); },
      seekbackward: (details) => player.skip(-((details && details.seekOffset) || Player.SKIP_SECONDS)),
      seekforward: (details) => player.skip((details && details.seekOffset) || Player.SKIP_SECONDS),
      seekto: (details) => { if (details && Number.isFinite(details.seekTime)) player.seek(details.seekTime); }
    };
    for (const [action, handler] of Object.entries(handlers)) {
      try { session.setActionHandler(action, handler); } catch { /* an action this browser does not know */ }
    }
  }

  function renderState() {
    if (!player) return;
    const state = player.getState();
    renderCards(state);
    renderMini(state);
    if (!$("now").hidden) renderNow(state);
    updateMediaSession(state);
  }

  // ---- controls ---------------------------------------------------------------------------------------------

  function bindControls() {
    $("mini-open").addEventListener("click", openNow);
    $("mini-toggle").addEventListener("click", () => player.toggle());
    $("np-close").addEventListener("click", closeNow);
    $("np-toggle").addEventListener("click", () => player.toggle());
    $("np-back").addEventListener("click", () => player.skip(-Player.SKIP_SECONDS));
    $("np-forward").addEventListener("click", () => player.skip(Player.SKIP_SECONDS));
    $("np-retry").addEventListener("click", () => player.retry());
    $("np-refresh").addEventListener("click", () => loadCatalog());
    $("np-newer").addEventListener("click", () => {
      const state = player.getState();
      const row = state.episode && rows.find((candidate) => candidate.id === state.episode.id);
      if (row) player.play(row);
    });
    $("np-tab-listen").addEventListener("click", () => setView("listen", true));
    $("np-tab-text").addEventListener("click", () => setView("text", true));
    $("reload").addEventListener("click", () => loadCatalog());
    $("library-retry").addEventListener("click", () => loadCatalog());

    // The slider: while a finger is on it only the clock follows; the recording moves when it is released.
    const seek = $("seek");
    const release = () => { dragging = false; renderState(); };
    seek.addEventListener("input", () => {
      dragging = true;
      const state = player.getState();
      paintSeek(seek, Number(seek.value), state.duration);
      $("np-elapsed").textContent = clock(Number(seek.value));
      $("np-remaining").textContent = state.duration > 0 ? `−${clock(state.duration - Number(seek.value))}` : "";
    });
    seek.addEventListener("change", () => {
      dragging = false;
      player.seek(Number(seek.value));
    });
    seek.addEventListener("pointerup", () => setTimeout(release, 0));
    seek.addEventListener("touchend", () => setTimeout(release, 0));
    seek.addEventListener("blur", release);

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && nowOpen) closeNow();
    });
    window.addEventListener("popstate", () => { if (nowOpen) hideNow(false); });
    // The place is saved as it moves; this also catches a tab put away or closed in between.
    document.addEventListener("visibilitychange", () => { if (document.hidden) player.saveProgress(); });
    window.addEventListener("pagehide", () => player.saveProgress());

    const syncOnline = () => {
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      $("offline").hidden = !offline;
      renderState();
      if (!offline && !$("library-error").hidden) loadCatalog();
    };
    window.addEventListener("online", syncOnline);
    window.addEventListener("offline", syncOnline);
    syncOnline();
  }

  // ---- sign-in, sign-out, recovery -------------------------------------------------------------------------------

  function loginMessage(error) {
    if (error.status === 400) return text.wrongLogin;
    if (error.status === 429) return text.loginRate;
    if (error.code === "network") return text.loginNetwork;
    if (error.code === "storage") return text.loginStorage;
    return text.loginFailed;
  }

  if (client) {
    player = Player.create({
      audio,
      sign: (audioPath) => client.signAudio(audioPath),
      store: progressStore,
      onChange: renderState,
      onAuthLost: sessionEnded
    });
    bindControls();
    bindMediaSession();
    transcript = Transcript.create({
      doc: document,
      win: window,
      core: window.TranscriptCore,
      storage: (() => { try { return window.localStorage; } catch { return null; } })(),
      els: {
        panel: $("np-text"), lines: $("np-lines"), notice: $("np-text-notice"), noticeText: $("np-text-notice-text"),
        retry: $("np-text-retry"), furigana: $("np-furigana")
      },
      fetchTranscript: (id, revision) => client.getTranscript(id, revision),
      // A line pressed on purpose: go there and, if the recording was paused, play it (a tap is allowed to start sound).
      seekTo: (seconds) => {
        player.seek(seconds);
        if (!player.getState().playing) player.toggle();
      },
      onAuthLost: sessionEnded
    });
    setView(view, false);

    $("login-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = event.target.querySelector("button[type=submit]");
      submit.disabled = true;
      setStatus(text.signingIn);
      try {
        sessionModeEpoch += 1;
        rememberSession = Boolean($("remember-session").checked);
        temporarySessionStore.clear();
        await client.signIn($("email").value, $("password").value);
        $("password").value = "";
        setStatus("");
        await showCatalog();
      } catch (error) {
        $("password").value = "";
        setStatus(loginMessage(error), true);
      } finally {
        submit.disabled = false;
      }
    });
    $("logout").addEventListener("click", async () => {
      sessionEpoch += 1; // a catalog request still on its way belongs to the session that is ending
      player.stop(true);
      // The store is cleared immediately; a refreshing remembered tab revokes its rotated token before releasing the shared lock.
      const logoutModeEpoch = ++sessionModeEpoch;
      signOutPending = true;
      const ending = client.signOut();
      rememberSession = false;
      showLogin(text.signedOut, false);
      try {
        await ending;
      } catch {
        setStatus(text.logoutIncomplete, true);
      } finally {
        if (sessionModeEpoch === logoutModeEpoch) {
          rememberSession = Boolean(persistentSessionStore.get());
          sessionModeEpoch += 1;
        }
        signOutPending = false;
      }
    });

    window.addEventListener("storage", (event) => {
      if (!signOutPending && rememberSession && (!event.key || event.key === "listener-session-persistent" || event.key === "listener-session-remembers-until") &&
        !persistentSessionStore.get()) sessionEnded();
    });

    // Password recovery: nothing is sent until the owner presses the button, and the link can only
    // lead back to this app's own reset page.
    $("forgot").addEventListener("click", () => {
      const form = $("recovery-form");
      form.hidden = !form.hidden;
      $("forgot").setAttribute("aria-expanded", form.hidden ? "false" : "true");
      if (!form.hidden) {
        $("recovery-email").value = $("email").value;
        $("recovery-email").focus();
      }
    });
    $("recovery-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = $("recovery-send");
      button.disabled = true;
      setStatus(text.recoverySending);
      try {
        await client.requestRecovery($("recovery-email").value, lite.recoveryRedirectUrl(window.location.origin));
        setStatus(text.recoverySent);
        // A pause before another request: the built-in mail service allows very few messages an hour.
        setTimeout(() => { button.disabled = false; }, 60000);
      } catch (error) {
        button.disabled = false;
        if (error.code === "bad_redirect") setStatus(text.recoveryBadOrigin, true);
        else {
          const kind = lite.recoveryRequestFailure(error);
          setStatus(kind === "rate_limited" ? text.recoveryRateLimited : kind === "network" ? text.recoveryNetwork : text.recoveryUnavailable, true);
        }
      }
    });
    client.getSession().then((session) => (session ? showCatalog() : showLogin()), (error) => (
      lite.isTransientSessionError(error) && sessionStore.get() ? showCatalog() : showLogin()
    ));
  }
})();
