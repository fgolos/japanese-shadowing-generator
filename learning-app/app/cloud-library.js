"use strict";

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CloudLibrary = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const TOKEN_HEADER = "X-Cloud-Library-Token";
  const EMPTY_SESSION = () => ({
    signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null, restoreUnavailable: false
  });

  function create(options) {
    const callFetch = options.fetchImpl;
    const onChange = options.onChange || function () {};
    const clock = options.now || function () { return Date.now(); };
    let token = null;
    let config = null;
    const state = {
      loaded: false,
      configured: false,
      email: null,
      destinationHost: null,
      session: EMPTY_SESSION(),
      working: "",
      message: "",
      cloudLibrary: { consentAccepted: false, pendingOperations: [] }
    };

    async function request(method, path, body) {
      const headers = {};
      if (token) headers[TOKEN_HEADER] = token;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      let response;
      try {
        response = await callFetch(path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body)
        });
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

    function signedIn() {
      const session = state.session;
      if (!session.signedIn) return false;
      if (session.maxExpiresAt && Date.parse(session.maxExpiresAt) <= clock()) return false;
      return Boolean(session.busy) || !session.idleExpiresAt || Date.parse(session.idleExpiresAt) > clock();
    }

    let expiryTimer = null;
    function watchExpiry() {
      clearTimeout(expiryTimer);
      expiryTimer = null;
      const session = state.session;
      if (!session.signedIn || session.busy) return;
      const sessionDeadline = Math.min(Date.parse(session.idleExpiresAt) || Infinity, Date.parse(session.maxExpiresAt) || Infinity);
      const accessDeadline = (Date.parse(session.accessExpiresAt) || Infinity) - 29000;
      const deadline = Math.min(sessionDeadline, accessDeadline);
      const due = deadline - clock();
      if (!Number.isFinite(due)) return;
      expiryTimer = setTimeout(function () {
        expiryTimer = null;
        if (clock() < deadline) watchExpiry();
        else load();
      }, Math.min(2147483647, Math.max(due, accessDeadline < sessionDeadline ? 15000 : 0) + 50));
      if (expiryTimer && expiryTimer.unref) expiryTimer.unref();
    }

    function applyStatus(payload) {
      config = payload;
      token = payload.token || token;
      state.configured = Boolean(payload.configured);
      state.email = payload.email || null;
      state.destinationHost = payload.destinationHost || null;
      if (payload.session) state.session = payload.session;
      state.cloudLibrary = {
        consentAccepted: Boolean(payload.consentAccepted),
        localGrantActive: Boolean(payload.localGrantActive),
        consent: payload.consent || null,
        pendingRevoke: Boolean(payload.pendingRevoke),
        corruptQueueCount: Number(payload.corruptQueueCount) || 0,
        pendingIntentCount: Number(payload.pendingIntentCount) || 0,
        pendingOperations: Array.isArray(payload.pendingOperations) ? payload.pendingOperations : []
      };
      watchExpiry();
    }

    async function loadConfig() {
      if (!config) applyStatus(await request("GET", "/api/cloud-library/status"));
      return config;
    }

    async function load() {
      try {
        applyStatus(await request("GET", "/api/cloud-library/status"));
        state.message = "";
      } catch (error) {
        state.message = error.userMessage || "";
      }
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

    function refresh() {
      return work("refresh", async function () {
        await loadConfig();
        applyStatus(await request("POST", "/api/cloud-library/refresh-status", {}));
      });
    }

    async function login(password, remember = true) {
      await loadConfig();
      const payload = await request("POST", "/api/cloud-library/login", { password, remember: remember !== false });
      state.session = payload.session;
      state.cloudLibrary = { consentAccepted: false, pendingOperations: [] };
      state.message = "";
      watchExpiry();
      await loadCloudLibrary();
      onChange();
      return payload.session;
    }

    function sessionEnded(session) {
      state.session = session || EMPTY_SESSION();
      state.cloudLibrary = { consentAccepted: false, pendingOperations: [] };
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
          payload = await request("POST", "/api/cloud-library/logout", {});
        } catch (error) {
          if (error && ["CLOUD_LIBRARY_REMOTE_SIGNOUT", "CLOUD_LIBRARY_LOGOUT_INCOMPLETE"].includes(error.code)) sessionEnded(null);
          throw error;
        }
        sessionEnded(payload.session);
        applyStatus(await request("GET", "/api/cloud-library/status"));
      });
    }

    async function loadCloudLibrary() {
      applyStatus(await request("GET", "/api/cloud-library/status"));
      onChange();
      return state.cloudLibrary;
    }

    async function cloudLibraryRequest(method, path, body) {
      await loadConfig();
      return request(method, path, body === undefined ? {} : body);
    }

    async function acceptCloudLibraryConsent() {
      await cloudLibraryRequest("POST", "/api/cloud-library/consent", {
        accepted: true,
        categories: [
          "private_episode_audio",
          "source_text_and_images",
          "generation_script_sync_and_metadata",
          "study_context_and_source_settings",
          "diagnostics"
        ]
      });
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
      return cloudLibraryRequest("POST", "/api/cloud-library/episodes/stage", { lessonId });
    }

    async function retryCloudLibraryOperation(operationId) {
      await cloudLibraryRequest("POST", "/api/cloud-library/operations/retry", { operationId });
      await loadCloudLibrary();
    }

    function reconcileCloudLibraryOperation(operationId) {
      return cloudLibraryRequest("POST", "/api/cloud-library/operations/reconcile", { operationId });
    }

    return {
      load, refresh, login, logout, request, loadConfig, signedIn, loadCloudLibrary,
      acceptCloudLibraryConsent, revokeCloudLibraryConsent, stageCloudLibraryEpisode,
      retryCloudLibraryOperation, reconcileCloudLibraryOperation, cloudLibraryRequest,
      state, config: () => config
    };
  }

  return { create };
});
