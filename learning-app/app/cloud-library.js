"use strict";

// Learning app: the cloud side of the desktop library (issues #51 and #46). It talks to the local server's
// /api/publish/* endpoints, which keep the owner's current Supabase session in memory and, when requested,
// a DPAPI-protected copy for 30-day restore. This module keeps only
// what the screen needs: whether publishing is set up, the sign-in state (an e-mail and expiry times, never a
// password or token), and the cloud status of each local episode.
//
// The password goes from the field to the server in one request and is not kept here. The per-run local token the
// server hands out is kept in memory only; nothing is written to browser storage, cookies or the address bar.
// A status is "live" only when the server says it was read in the current sign-in; otherwise it is shown as
// historical, with the time of the check it comes from.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CloudLibrary = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const TOKEN_HEADER = "X-Publish-Token";

  // Order matters only for the legend; the texts are what the owner sees on the cards.
  const STATE_TEXT = Object.freeze({
    published: "Опубликовано",
    different: "Изменено после публикации",
    not_published: "Не опубликовано",
    unknown: "Не проверено",
    not_publishable: "Не для облака"
  });

  const DIFF_LABELS = Object.freeze({
    audio: "звук", text: "текст на iPhone", text_unverified: "опубликованный текст не удалось сверить с библиотекой", title: "название", goal: "формат", intent: "тип занятия", lessonNumber: "номер урока",
    audio_unverified: "локальный звук недоступен для сверки",
    currentTopicIds: "темы урока", reviewTopicIds: "темы повторения", requestedTopicIds: "темы",
    coverage: "сведения о покрытии тем", durationSec: "длительность", createdAt: "дата создания"
  });

  // "14:05" for today, "20 нояб., 14:05" for another day.
  function timeLabel(iso, now) {
    const at = new Date(iso);
    if (!iso || Number.isNaN(at.getTime())) return "";
    const clock = at.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    const today = new Date(now === undefined ? Date.now() : now);
    if (at.toDateString() === today.toDateString()) return clock;
    return at.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) + ", " + clock;
  }

  function create(options) {
    const callFetch = options.fetchImpl;
    const onChange = options.onChange || function () {};
    const clock = options.now || function () { return Date.now(); };

    let token = null;
    let config = null;
    let cloudLibraryToken = null;
    const state = {
      loaded: false,          // the server has answered at least once
      configured: false,      // SUPABASE_URL, key and e-mail are set in .env
      email: null,
      destinationHost: null,
      listenerUrl: null,
      session: { signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null, restoreUnavailable: false },
      check: { fresh: false, at: null, error: null },
      episodes: {},
      working: "",            // "refresh" | "login" | "logout" while one of them runs
      message: "",            // the last problem, in Russian, for the account bar
      cloudLibrary: { enabled: false, consentAccepted: false, consent: null, pendingOperations: [] }
    };

    async function request(method, path, body) {
      const headers = {};
      if (token) headers[TOKEN_HEADER] = token;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      let response;
      try {
        response = await callFetch(path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body) });
      } catch (_error) {
        throw { code: "LOCAL_UNREACHABLE", userMessage: "Нет связи с приложением на этом компьютере. Запущен ли сервер (npm run dev)?" };
      }
      let payload = null;
      try { payload = await response.json(); } catch (_error) { payload = null; }
      if (!response.ok || !payload || payload.status === "error") {
        throw {
          code: (payload && payload.code) || "LOCAL_ERROR",
          userMessage: (payload && payload.userMessage) || "Не удалось выполнить действие. Ничего не изменено.",
          detail: (payload && payload.detail) || ""
        };
      }
      return payload;
    }

    // The server decides whether the sign-in is alive, but only when asked. Between answers the page checks the expiry times
    // itself, so a sign-in that has run out is never shown as current, and a status is never shown as live after it.
    function signedIn() {
      const s = state.session;
      if (!s.signedIn) return false;
      const now = clock();
      if (s.maxExpiresAt && Date.parse(s.maxExpiresAt) <= now) return false;
      return Boolean(s.busy) || !s.idleExpiresAt || Date.parse(s.idleExpiresAt) > now;
    }

    function fresh() {
      return Boolean(state.check.fresh) && signedIn();
    }

    let expiryTimer = null;
    // At the expiry time, ask the server again (another tab may have kept the sign-in alive) and redraw.
    function watchExpiry() {
      clearTimeout(expiryTimer);
      expiryTimer = null;
      const s = state.session;
      if (!s.signedIn || s.busy) return;
      const deadline = Math.min(Date.parse(s.idleExpiresAt) || Infinity, Date.parse(s.maxExpiresAt) || Infinity);
      const due = deadline - clock();
      if (!Number.isFinite(due)) return;
      expiryTimer = setTimeout(function () {
        expiryTimer = null;
        if (clock() < deadline) {
          watchExpiry();
        } else {
          return load();
        }
      }, Math.min(2147483647, Math.max(due, 0) + 50));
      if (expiryTimer && expiryTimer.unref) expiryTimer.unref(); // under Node (tests) a pending timer must not keep the process alive
    }

    function apply(payload) {
      if (payload.session) state.session = payload.session;
      if (payload.check) state.check = payload.check;
      if (payload.episodes) state.episodes = payload.episodes;
      watchExpiry();
    }

    // Reads the setup (and the per-run token). Called once; later calls reuse the answer.
    async function loadConfig() {
      if (config) return config;
      const payload = await request("GET", "/api/publish/config");
      config = payload;
      token = payload.token;
      state.configured = Boolean(payload.configured);
      state.canonicalOnly = payload.canonicalOnly === true;
      state.email = payload.email || null;
      state.destinationHost = payload.destinationHost || null;
      state.listenerUrl = payload.listenerUrl || null;
      return config;
    }

    // What the server knows, without asking Supabase: the sign-in state and the last catalog check.
    async function load() {
      try {
        await loadConfig();
        if (state.configured) {
          apply(await request("GET", "/api/publish/cloud-status"));
        }
        state.message = "";
      } catch (error) {
        state.message = error.userMessage || "";
      }
      await loadCloudLibrary();
      state.loaded = true;
      onChange();
    }

    async function work(kind, fn) {
      if (state.working) return false;
      state.working = kind;
      state.message = "";
      onChange();
      try {
        await fn();
        return true;
      } catch (error) {
        state.message = error.userMessage || "Не удалось выполнить действие. Ничего не изменено.";
        return false;
      } finally {
        state.working = "";
        onChange();
      }
    }

    // One authenticated catalog read on the server; the answer is every episode's status.
    function refresh() {
      return work("refresh", async function () {
        await loadConfig();
        if (state.canonicalOnly) {
          apply(await request("GET", "/api/publish/cloud-status"));
          await loadCloudLibrary();
          return;
        }
        const payload = await request("POST", "/api/publish/refresh-status", {});
        apply(payload);
        await loadCloudLibrary();
        if (!signedIn() && !state.session.restoreUnavailable) state.message = "Вход в облако закончился. Войдите заново, чтобы проверить статусы.";
        else if (payload.check.error) state.message = "Нет связи с облаком: показаны данные последней проверки.";
      });
    }

    // The password is read by the caller from its field and handed over here once; it is not stored.
    async function login(password, remember = true) {
      await loadConfig();
      const payload = await request("POST", "/api/publish/login", { password: password, remember: remember !== false });
      state.session = payload.session;
      state.cloudLibrary = { enabled: state.cloudLibrary.enabled, consentAccepted: false, pendingOperations: [] };
      onChange();
      state.message = "";
      watchExpiry();
      await loadCloudLibrary();
      onChange();
      return payload.session;
    }

    function sessionEnded(session) {
      state.session = session || { signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null, restoreUnavailable: false };
      state.cloudLibrary = { enabled: state.cloudLibrary.enabled, consentAccepted: false, pendingOperations: [] };
      if (typeof window !== "undefined" && window.BroadcastChannel) {
        const signal = new window.BroadcastChannel("learning-owner-session");
        signal.postMessage("ended");
        signal.close();
      }
      watchExpiry();
      onChange();
    }

    function logout() {
      return work("logout", async function () {
        let payload;
        try {
          payload = await request("POST", "/api/publish/logout", {});
        } catch (error) {
          if (error && ["PUBLISH_REMOTE_SIGNOUT", "PUBLISH_LOGOUT_INCOMPLETE"].includes(error.code)) sessionEnded(null);
          throw error;
        }
        sessionEnded(payload.session);
        apply(await request("GET", "/api/publish/cloud-status"));
      });
    }

    // How one episode's status reads on its card: text, tone, whether it is only historical, and a tooltip.
    // `eligible` false: a test recording or one without audio, which never goes to the cloud.
    function describe(episodeId, eligible) {
      if (!state.configured) return null;
      const entry = eligible === false ? { state: "not_publishable", differs: [] } : (state.episodes[episodeId] || { state: "unknown", differs: [] });
      const known = entry.state !== "unknown" && entry.state !== "not_publishable";
      const historical = known && !fresh();
      const at = state.check.at ? timeLabel(state.check.at, clock()) : "";
      let text = STATE_TEXT[entry.state] || STATE_TEXT.unknown;
      let title = "";
      if (entry.state === "different") {
        const differs = entry.differs || [];
        const what = differs.map(function (key) { return DIFF_LABELS[key] || key; }).join(", ");
        title = differs.indexOf("audio_unverified") !== -1
          ? "В облаке есть копия, но локальный звук недоступен для сверки."
          : "В облаке другая версия: отличается " + what + ". Откройте «Опубликовать на iPhone», чтобы обновить.";
      } else if (entry.state === "unknown") {
        title = "Состояние облака не проверено. Войдите в облако и нажмите «Обновить статусы».";
      } else if (entry.state === "not_publishable") {
        title = "Тестовая запись или занятие без звука: в облако не публикуется.";
      }
      if (historical) {
        text += " · проверено в " + at;
        title = "Это результат прошлой проверки (" + at + "), а не текущее состояние облака. " + title;
      }
      return { state: entry.state, text: text, title: title.trim(), historical: historical, differs: (entry.differs || []).slice() };
    }

    // «Удалить из облака» is offered only for an episode the live catalog read of this sign-in shows as published:
    // a historical status is not enough to start a destructive action.
    function canRemove(episodeId) {
      const entry = state.configured && fresh() ? state.episodes[episodeId] : null;
      return Boolean(entry) && (entry.state === "published" || entry.state === "different");
    }

    // «Проверить остатки в облаке» is offered for an episode the live catalog read shows as NOT published. "Not published"
    // only means there is no catalog row: an interrupted removal may have left audio files behind, and the catalog cannot
    // show that. The check itself (one episode, on request) is what looks at Storage; nothing is listed for every card.
    function canCheckLeftovers(episodeId) {
      const entry = state.configured && fresh() ? state.episodes[episodeId] : null;
      return Boolean(entry) && entry.state === "not_published";
    }

    // One line for the account bar.
    function summary() {
      const at = state.check.at ? timeLabel(state.check.at, clock()) : "";
      if (state.check.at && fresh()) return "Статусы проверены в " + at + ".";
      if (state.check.at) return "Статусы устарели: последняя проверка в " + at + ".";
      return "Статусы не проверены.";
    }

    async function loadCloudLibrary() {
      try {
        const status = await callFetch("/api/cloud-library/status", { method: "GET", headers: {} }).then(function (response) { return response.json(); });
        if (status && status.status !== "error") {
          state.cloudLibrary = {
            enabled: Boolean(status.enabled),
            consentAccepted: Boolean(status.consentAccepted),
            localGrantActive: Boolean(status.localGrantActive),
            consent: status.consent || null,
            pendingRevoke: Boolean(status.pendingRevoke),
            corruptQueueCount: Number(status.corruptQueueCount) || 0,
            pendingIntentCount: Number(status.pendingIntentCount) || 0,
            pendingOperations: Array.isArray(status.pendingOperations) ? status.pendingOperations : []
          };
          onChange();
        } else throw new Error("status");
      } catch (_error) {
        state.cloudLibrary = { enabled: state.cloudLibrary.enabled, unavailable: true, consentAccepted: false, pendingOperations: [] };
        onChange();
      }
    }

    async function cloudLibraryRequest(method, path, body) {
      await loadConfig();
      cloudLibraryToken = token;
      const response = await callFetch(path, {
        method: method,
        headers: { "Content-Type": "application/json", "X-Publish-Token": cloudLibraryToken || "" },
        body: JSON.stringify(body || {})
      });
      let payload = await response.json().catch(function () { return null; });
      if (!response.ok || !payload || payload.status === "error") {
        throw { code: (payload && payload.code) || "CLOUD_LIBRARY_ERROR", userMessage: (payload && payload.userMessage) || "Облачная операция не выполнена." };
      }
      return payload;
    }

    async function acceptCloudLibraryConsent() {
      await loadCloudLibrary();
      await cloudLibraryRequest("POST", "/api/cloud-library/consent", { accepted: true, categories: [
        "private_episode_audio",
        "source_text_and_images",
        "generation_script_sync_and_metadata",
        "study_context_and_source_settings",
        "diagnostics"
      ] });
      await loadCloudLibrary();
    }

    async function revokeCloudLibraryConsent() {
      try {
        await cloudLibraryRequest("POST", "/api/cloud-library/consent/revoke", { revoked: true });
      } catch (error) {
        await loadCloudLibrary();
        if (state.cloudLibrary.pendingRevoke) return;
        throw error;
      }
      await loadCloudLibrary();
    }

    async function stageCloudLibraryEpisode(lessonId) {
      await loadCloudLibrary();
      return cloudLibraryRequest("POST", "/api/cloud-library/episodes/stage", { lessonId: lessonId });
    }

    async function retryCloudLibraryOperation(operationId) {
      await cloudLibraryRequest("POST", "/api/cloud-library/operations/retry", { operationId: operationId });
      await loadCloudLibrary();
    }

    async function reconcileCloudLibraryOperation(operationId) {
      return cloudLibraryRequest("POST", "/api/cloud-library/operations/reconcile", { operationId: operationId });
    }

    return { load, refresh, login, logout, request, loadConfig, describe, summary, signedIn, fresh, canRemove, canCheckLeftovers,
      loadCloudLibrary, acceptCloudLibraryConsent, revokeCloudLibraryConsent, stageCloudLibraryEpisode,
      retryCloudLibraryOperation, reconcileCloudLibraryOperation, cloudLibraryRequest,
      state, config: function () { return config; } };
  }

  return { create, STATE_TEXT, DIFF_LABELS, timeLabel };
});
