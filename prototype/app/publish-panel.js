"use strict";

// Learning app: «Опубликовать на iPhone» (issue #46). A dialog that walks one saved real-speech episode
// through the reviewed publication steps of the local server (/api/publish/*): look at it, approve it,
// sign in as the owner, review the plan, confirm, watch it publish and verify.
//
// Nothing is automatic: every step that changes something is its own button. The owner signs in once per app run
// (cloud-library.js holds that state; the password is read from the field at the moment of the click, sent once,
// and the field is emptied; it is never kept in a variable, storage, URL or the page). The server keeps the
// signed-in session in its memory, so the next episode needs no password; each episode still gets its own
// approval, reviewed plan and confirmation. No delete or unpublish exists here. All visible text is Russian.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PublishPanel = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
    const POLL_MS = 400;

  const CHANGE_LABELS = Object.freeze({
    audio: "звук", title: "название", goal: "формат", intent: "тип занятия", lessonNumber: "номер урока",
    currentTopicIds: "темы урока", reviewTopicIds: "темы повторения", requestedTopicIds: "темы",
    coverage: "сведения о покрытии тем", durationSec: "длительность", createdAt: "дата создания",
    details_not_recorded: "подробности утверждения не были записаны"
  });

  const STEP_LABELS = Object.freeze({
    uploaded: "Звук загружен в облако",
    already_present: "Этот звук уже был в облаке",
    verified_upload: "Загруженный звук проверен: размер и контрольная сумма совпали",
    catalog_added: "Запись добавлена в каталог",
    catalog_switched: "Каталог переключён на новую версию звука",
    details_updated: "Данные записи обновлены",
    catalog_unchanged: "Каталог уже в нужном состоянии",
    final_check: "Итоговая проверка: запись в облаке совпадает с утверждённой"
  });

  const ACTION_TEXT = Object.freeze({
    new: "Новая запись: в облако загрузится звук и в каталог добавится запись.",
    revised: "Новая версия звука: загрузится новый файл, каталог переключится на него. Прежний файл останется в облаке, ничего не удаляется.",
    metadata_only: "Изменились только данные записи (например, название). Звук заново не отправляется.",
    unchanged: "Уже опубликовано, и всё совпадает. Менять нечего."
  });

  const BLOCKER_TEXT = Object.freeze({
    quota: "Не хватит бесплатного места в хранилище (1 ГБ).",
    invalid_row: "Данные занятия не подходят для облака.",
    revision_conflict: "В каталоге облака уже есть эта версия с другим звуком.",
    object_conflict: "В облаке по этому пути уже лежит другой файл. Он не будет перезаписан."
  });

  // Errors a new plan on the still-open session can fix; every other error starts again from the fresh episode status.
  const RETRY_CODES = ["PUBLISH_NETWORK", "PUBLISH_STALE_PLAN", "PUBLISH_HTTP", "PUBLISH_PRECONDITION", "PUBLISH_VERIFY_FAILED", "PUBLISH_PACKAGE_CHANGED"];
  // Sign-in problems keep the password form on screen with the message.
  const SIGN_IN_CODES = ["PUBLISH_AUTH", "PUBLISH_LOCKED", "PUBLISH_NOT_OWNER"];

  function create(options) {
    const doc = options.doc;
    const esc = options.esc;
    const appEl = options.appEl;
    const cloud = options.cloud;
    const request = cloud.request;
    const topicLabel = options.topicLabel || function (id) { return id; };
    const goalLabels = options.goalLabels || {};
    const timers = options.timers || { set: function (fn, ms) { return setTimeout(fn, ms); }, clear: function (id) { clearTimeout(id); } };

    let overlay = null;
    let opener = null;
    let openerSelector = null;
    let pollTimer = null;
    let config = null;
    const view = { step: "closed", lessonId: null, episode: null, plan: null, operationId: null, job: null, error: null, busy: "", message: "" };

    // ---- views -------------------------------------------------------------------------------------------

    const row = (label, value) => "<div class=\"pub-row\"><dt>" + esc(label) + "</dt><dd>" + value + "</dd></div>";

    function episodeSummary(ep) {
      const meta = ep.metadata || {};
      const topics = (meta.requestedTopicIds || []).map(function (id) { return esc(topicLabel(id)); }).join(", ");
      const minutes = meta.durationSec ? Math.max(1, Math.round(meta.durationSec / 60)) + " мин" : "не указана";
      return "<dl class=\"pub-list\">"
        + row("Название", esc(ep.title))
        + row("Урок", meta.lessonNumber ? esc(meta.lessonNumber) : "не указан")
        + row("Формат", esc(goalLabels[meta.goal] || "не указан"))
        + row("Темы", topics ? topics + "<br><span class=\"fine\">Темы выбраны при создании занятия. Это не проверка, что они прозвучали.</span>" : "не выбраны")
        + row("Длительность", esc(minutes))
        + row("Файл", esc(ep.sizeText || "—") + " <span class=\"fine\">(версия звука " + esc(String(ep.revision || "").slice(0, 8)) + ")</span>")
        + "</dl>";
    }

    function statusLine(ep) {
      if (ep.state === "approved") return "<p class=\"pub-status pub-ok\">Утверждено для публикации.</p>";
      if (ep.state === "needs_reapproval") {
        const what = (ep.changes || []).map(function (key) { return CHANGE_LABELS[key] || key; }).join(", ");
        return "<p class=\"pub-status pub-warn\">Изменилось после утверждения: " + esc(what) + ". Нужно утвердить заново.</p>";
      }
      if (ep.state === "not_approved") return "<p class=\"pub-status\">Ещё не утверждено для публикации.</p>";
      return "<p class=\"pub-status pub-warn\">Это занятие нельзя опубликовать: " + (ep.reason === "test_audio" ? "тестовая запись без настоящей озвучки" : "у него нет звука") + ".</p>";
    }

    function cloudLine(ep) {
      if (view.plan) {
        const action = view.plan.entry && view.plan.entry.action;
        const text = action === "unchanged" ? "опубликовано, совпадает"
          : action === "new" ? "ещё не опубликовано"
          : action === "revised" ? "опубликована другая версия звука"
          : "опубликовано, данные отличаются";
        return "<p class=\"fine\">В облаке: " + esc(text) + ".</p>";
      }
      const known = cloud.describe(ep.id);
      return "<p class=\"fine\">" + (known && known.state !== "unknown" ? "Статус в облаке: " + esc(known.text) + "." : "В облаке: пока не проверено.") + " Пока ничего не отправляется.</p>";
    }

    function setupHtml() {
      const missing = (config.missing || []).join(", ");
      return "<p class=\"notice\" role=\"status\">Публикация ещё не настроена" + (config.problem ? ": значения заданы неверно." : ".") + "</p>"
        + "<p>Добавьте в файл <code>.env</code> (он остаётся только на этом компьютере) три строки и перезапустите приложение:</p>"
        + "<pre class=\"pub-code\">SUPABASE_URL=https://ВАШ-ПРОЕКТ.supabase.co\nSUPABASE_PUBLISHABLE_KEY=sb_publishable_...\nCLOUD_PUBLISH_EMAIL=ваш e-mail владельца</pre>"
        + (missing ? "<p class=\"fine\">Не хватает: " + esc(missing) + ".</p>" : "")
        + "<p class=\"fine\">Нужен только публичный ключ (sb_publishable_...). Секретные ключи и пароль сюда не вписывают. Подробнее: docs/PUBLISH_TO_IPHONE.md.</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
    }

    function reviewHtml(ep) {
      const blocked = !["not_approved", "needs_reapproval"].includes(ep.state);
      return statusLine(ep) + episodeSummary(ep)
        + (blocked ? "" : "<p>Утверждается <strong>эта запись звука</strong> и <strong>именно эти данные</strong>, которые увидит телефон. Изменится звук, название или темы: потребуется новое утверждение. Расшифровка, исходные данные и картинки не публикуются.</p>")
        + "<div class=\"actions\">"
        + (blocked ? "" : "<button type=\"button\" class=\"btn btn-primary\" data-pub=\"approve\"" + (view.busy ? " disabled" : "") + ">Утвердить для публикации</button>")
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
    }

    function passwordForm(submitLabel, busyLabel, intro) {
      return "<form class=\"pub-form\" data-pub-form=\"plan\" autocomplete=\"off\">"
        + "<p>" + intro + "</p>"
        + "<label for=\"pubPassword\" class=\"label\">Пароль</label>"
        + "<input id=\"pubPassword\" class=\"input\" type=\"password\" autocomplete=\"new-password\" autocapitalize=\"off\" spellcheck=\"false\" required>"
        + "<div class=\"actions\"><button type=\"submit\" class=\"btn btn-primary\"" + (view.busy ? " disabled" : "") + ">" + (view.busy ? busyLabel : submitLabel) + "</button>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\"" + (view.busy ? " disabled" : "") + ">Закрыть</button></div></form>";
    }

    function readyHtml(ep) {
      const session = cloud.state.session;
      const head = statusLine(ep) + episodeSummary(ep) + cloudLine(ep);
      if (cloud.signedIn()) {
        return head
          + "<p>Вы вошли в облако как <strong>" + esc(session.email) + "</strong>. Пароль второй раз не нужен: можно составить план для этого занятия.</p>"
          + "<p class=\"fine\">Дальше вы увидите план. Пока ничего не отправляется и не меняется.</p>"
          + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"replan\"" + (view.busy ? " disabled" : "") + ">" + (view.busy === "plan" ? "Составляем план…" : "Составить план") + "</button>"
          + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"logout\"" + (view.busy ? " disabled" : "") + ">Выйти из облака</button>"
          + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\"" + (view.busy ? " disabled" : "") + ">Закрыть</button></div>";
      }
      return head + passwordForm("Войти и составить план", "Входим…",
        "Вход как владелец: <strong>" + esc(config.email) + "</strong>. Пароль нужен один раз, пока приложение запущено: он нигде не сохраняется и не показывается. Дальше вы увидите план; пока ничего не отправляется и не меняется.");
    }

    function loginHtml() {
      return passwordForm("Войти в облако", "Входим…",
        "Вход как владелец: <strong>" + esc(config.email) + "</strong>. Пароль нужен один раз, пока приложение запущено: он нигде не сохраняется и не показывается. После входа статусы занятий проверятся по облаку, а публиковать можно без пароля.");
    }
    function planHtml(ep, plan) {
      const entry = plan.entry;
      const blocked = plan.blockers.length > 0;
      const quota = plan.quota ? "<p class=\"fine\">Бесплатное хранилище после публикации: " + esc(plan.quota.projectedText) + " из " + esc(plan.quota.limitText) + " (" + esc(plan.quota.usedPercent) + "%).</p>" : "";
      const blockers = plan.blockers.map(function (b) {
        return "<li>" + esc(BLOCKER_TEXT[b.kind] || "План заблокирован.") + "<br><span class=\"fine\">" + esc(b.detail) + "</span></li>";
      }).join("");
      const lessWarning = plan.warnings.some(function (w) { return w.kind === "quota"; }) ? "<p class=\"notice\" role=\"status\">Бесплатное хранилище почти заполнено.</p>" : "";
      return "<dl class=\"pub-list\">"
        + row("Куда", esc(plan.destination) + " <span class=\"fine\">(ваше частное хранилище Supabase)</span>")
        + row("Занятие", esc(entry ? entry.title : ep.title))
        + row("Файл", esc(ep.sizeText || "—"))
        + row("Что изменится", esc(entry ? ACTION_TEXT[entry.action] || "" : ""))
        + "</dl>"
        + (plan.audioLeavesPc
          ? "<p class=\"notice pub-leaves\" role=\"status\"><strong>Звук этого занятия (" + esc(plan.uploadText) + ") уйдёт с компьютера в ваше частное хранилище.</strong> Продолжайте, только если вы разрешили публиковать эту запись.</p>"
          : "<p class=\"fine\">Звук заново не отправляется.</p>")
        + "<p class=\"fine\">" + (plan.otherPublished > 0 ? "Других записей в облаке: " + esc(plan.otherPublished) + ". Они не затрагиваются. " : "") + "Ничего не удаляется" + (plan.protectedRecords > 0 ? ", тестовая запись проекта остаётся как есть" : "") + ".</p>"
        + quota + lessWarning
        + (blocked ? "<div class=\"notice notice-error\" role=\"alert\"><p><strong>Опубликовать сейчас нельзя.</strong> Ничего не изменено.</p><ul>" + blockers + "</ul></div>" : "")
        + "<p class=\"fine\">План № " + esc(plan.planId) + ". Он действует, пока не изменились занятие, утверждение и облако.</p>"
        + "<div class=\"actions\">"
        + (plan.nothingToDo
          ? "<button type=\"button\" class=\"btn btn-primary\" data-pub=\"verify\">Проверить звук в облаке</button>"
          : "<button type=\"button\" class=\"btn btn-primary\" data-pub=\"apply\"" + (blocked || view.busy ? " disabled" : "") + ">Опубликовать на iPhone</button>")
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Отмена</button></div>";
    }

    function runningHtml() {
      const steps = (view.job && view.job.steps || []).map(function (key) { return "<li>" + esc(STEP_LABELS[key] || key) + "</li>"; }).join("");
      return "<p role=\"status\">" + (view.job && view.job.kind === "verify" ? "Проверяем звук в облаке…" : "Публикуем…") + " Не закрывайте страницу.</p>"
        + "<ol class=\"pub-steps\" aria-live=\"polite\">" + steps + "</ol>";
    }

    function doneHtml() {
      const job = view.job;
      const result = job.result || {};
      const listener = config.listenerUrl;
      const ok = result.verified === true;
      return (ok
        ? "<p class=\"pub-status pub-ok\" role=\"status\">" + (result.applied ? "Готово: опубликовано и проверено." : "Проверено: звук в облаке совпадает с утверждённым.") + "</p>"
        : "<div class=\"notice notice-error\" role=\"alert\"><p><strong>Опубликовано, но проверка не прошла.</strong> Не считайте занятие готовым: составьте план заново и повторите.</p>"
          + (result.problems && result.problems.length ? "<ul>" + result.problems.map(function (p) { return "<li class=\"fine\">" + esc(p) + "</li>"; }).join("") + "</ul>" : "") + "</div>")
        + "<ol class=\"pub-steps\">" + job.steps.map(function (key) { return "<li>" + esc(STEP_LABELS[key] || key) + "</li>"; }).join("") + "</ol>"
        + (ok ? "<p>Откройте на iPhone <a href=\"" + esc(listener) + "\" target=\"_blank\" rel=\"noopener noreferrer\" data-pub-listener>" + esc(listener) + "</a> и войдите тем же e-mail. Занятие «" + esc(view.episode.title) + "» появится в списке.</p>" : "")
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"close\">Закрыть</button></div>";
    }

    function errorHtml() {
      const err = view.error;
      const retry = Boolean(view.operationId) && RETRY_CODES.indexOf(err.code) !== -1;
      return "<div class=\"notice notice-error\" role=\"alert\"><p>" + esc(err.userMessage) + "</p>"
        + (err.detail ? "<details><summary class=\"fine\">Технические подробности</summary><p class=\"fine\">" + esc(err.detail) + "</p></details>" : "") + "</div>"
        + "<div class=\"actions\">"
        + (view.episode
          ? "<button type=\"button\" class=\"btn btn-primary\" data-pub=\"" + (retry ? "replan" : "restart") + "\">" + (retry ? "Повторить (план составится заново)" : "Проверить заново") + "</button>"
          : "")
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
    }

    function body() {
      const ep = view.episode;
      switch (view.step) {
        case "loading": return "<p role=\"status\">Загрузка…</p>";
        case "setup": return setupHtml();
        case "review": return reviewHtml(ep);
        case "ready": return readyHtml(ep);
        case "login": return loginHtml();
        case "plan": return planHtml(ep, view.plan);
        case "running": return runningHtml();
        case "done": return doneHtml();
        default: return errorHtml();
      }
    }

    function render() {
      if (!overlay) return;
      const title = view.episode ? view.episode.title : "";
      overlay.innerHTML = "<div class=\"pub-dialog\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"pubTitle\" tabindex=\"-1\">"
        + "<h2 id=\"pubTitle\" tabindex=\"-1\">" + (view.step === "login" ? "Вход в облако" : "Опубликовать на iPhone") + "</h2>"
        + (title ? "<p class=\"pub-sub\">" + esc(title) + "</p>" : "")
        + (view.message ? "<p class=\"fine\" role=\"status\">" + esc(view.message) + "</p>" : "")
        + body() + "</div>";
      const heading = overlay.querySelector("#pubTitle");
      const field = overlay.querySelector("#pubPassword");
      (field || heading).focus();
    }

    // ---- steps ---------------------------------------------------------------------------------------------

    function show(step, extra) {
      view.step = step;
      Object.assign(view, extra || {});
      render();
    }

    function fail(error) {
      show("error", { error: error && error.userMessage ? error : { code: "LOCAL_ERROR", userMessage: "Не удалось выполнить действие. Ничего не изменено.", detail: "" }, busy: "" });
    }

    async function load() {
      try {
        await cloud.load();
        config = cloud.config();
        if (!config || !config.configured) { if (!config) throw { userMessage: cloud.state.message }; show("setup"); return; }
        const payload = await request("GET", "/api/publish/episodes/" + encodeURIComponent(view.lessonId));
        view.episode = payload.episode;
        show(payload.episode.state === "approved" ? "ready" : "review", { busy: "" });
      } catch (error) {
        fail(error);
      }
    }

    async function approve() {
      const ep = view.episode;
      show("review", { busy: "approve" });
      try {
        const payload = await request("POST", "/api/publish/approve", { lessonId: ep.id, revision: ep.revision, metadataHash: ep.metadataHash });
        view.episode = payload.episode;
        show("ready", { busy: "", message: cloud.signedIn() ? "Утверждено. Теперь можно составить план." : "Утверждено. Теперь можно войти и составить план." });
      } catch (error) {
        // A stale review (the episode changed while it was open) shows the fresh values again.
        if (error && error.code === "PUBLISH_REVIEW_STALE") {
          try { view.episode = (await request("GET", "/api/publish/episodes/" + encodeURIComponent(view.lessonId))).episode; } catch (_e) { /* keep the old view */ }
          show("review", { busy: "", message: error.userMessage });
          return;
        }
        fail(error);
      }
    }

    // `password` only when signing in; with the owner already signed in, planning needs none.
    async function plan(password) {
      if (!password && !cloud.signedIn()) {
        show("ready", { busy: "", message: "Вход в облако закончился. Войдите заново." });
        return;
      }
      show("ready", { busy: password ? "login" : "plan", message: "" });
      try {
        if (password) {
          await cloud.login(password);
          await cloud.refresh(); // the first live check of the cloud: every card's status
          view.busy = "plan";
          render();
        }
        const payload = await request("POST", "/api/publish/plan", { lessonId: view.lessonId, operationId: view.operationId || undefined });
        view.plan = payload.plan;
        view.operationId = payload.plan.operationId;
        show("plan", { busy: "", message: "" });
      } catch (error) {
        if (error && SIGN_IN_CODES.indexOf(error.code) !== -1) {
          show("ready", { busy: "", message: error.userMessage });
          return;
        }
        if (error && error.code === "PUBLISH_SESSION") {
          view.operationId = null;
          await cloud.load(); // the sign-in has ended: the form comes back
          show("ready", { busy: "", message: error.userMessage });
          return;
        }
        fail(error);
      }
    }

    // The sign-in dialog opened from the account bar (no episode).
    async function signInOnly(password) {
      show("login", { busy: "login", message: "" });
      try {
        await cloud.login(password);
        await cloud.refresh();
        await close(true);
      } catch (error) {
        show("login", { busy: "", message: (error && error.userMessage) || "Не удалось войти." });
      }
    }

    async function signOut() {
      show("ready", { busy: "logout", message: "" });
      try {
        await cloud.logout();
        show("ready", { busy: "", message: cloud.signedIn() ? cloud.state.message : "Вы вышли из облака." });
      } catch (error) {
        show("ready", { busy: "", message: (error && error.userMessage) || "Не удалось выйти." });
      }
    }
    function stopPolling() {
      if (pollTimer !== null) { timers.clear(pollTimer); pollTimer = null; }
    }

    async function startJob(kind) {
      show("running", { job: { kind: kind, state: "running", steps: [], result: null }, busy: "" });
      try {
        const started = await request("POST", "/api/publish/jobs", { operationId: view.operationId, planId: view.plan.planId, kind: kind });
        poll(started.jobId);
      } catch (error) {
        fail(error);
      }
    }

    function poll(jobId) {
      stopPolling();
      pollTimer = timers.set(async function () {
        pollTimer = null;
        if (view.step !== "running") return;
        try {
          const job = (await request("GET", "/api/publish/jobs/" + jobId)).job;
          view.job = job;
          if (job.state === "running") {
            render();
            poll(jobId);
            return;
          }
          if (job.state === "done") {
            if (job.result && job.result.verified && job.kind === "apply") view.operationId = null; // the server removed the finished plan
            cloud.load(); // the server has already re-read the cloud: the cards show the new status
            show("done");
            return;
          }
          cloud.load(); // a failed job may have ended the sign-in
          fail({ code: job.error && job.error.code, userMessage: errorText(job.error), detail: job.error && job.error.detail });
        } catch (error) {
          fail(error);
        }
      }, POLL_MS);
    }

    // Job errors come with a code only; the readable text lives in one place on the server, so ask for the shared mapping.
    function errorText(error) {
      const known = {
        PUBLISH_STALE_PLAN: "План устарел: изменилось занятие, утверждение или облако. Ничего не изменено. Составьте план заново.",
        PUBLISH_NETWORK: "Нет связи с Supabase. Ничего не потеряно: повторите, это безопасно.",
        PUBLISH_VERIFY_FAILED: "Загруженный звук не совпал с утверждённым при проверке. Запись в каталог не добавлена. Составьте план заново.",
        PUBLISH_PROVENANCE: "Занятие или его утверждение изменились. Ничего не отправлено. Утвердите заново и составьте новый план.",
        PUBLISH_PRECONDITION: "Данные в облаке изменились, пока шла публикация. Дальше ничего не менялось. Составьте план заново.",
        PUBLISH_PACKAGE_CHANGED: "Файл звука изменился во время публикации. Ничего не отправлено. Составьте план заново.",
        PUBLISH_HTTP: "Supabase не смог выполнить запрос. Повторите позже, это безопасно.",
        PUBLISH_DENIED: "Supabase отказал в доступе. Проверьте, что вы вошли как владелец.",
        PUBLISH_SESSION: "Вход в облако закончился во время работы. Войдите заново и составьте план: ничего лишнего не изменено."
      };
      return known[error && error.code] || "Публикация не завершена. Ничего лишнего не изменено; составьте план заново и повторите.";
    }

    // ---- open / close / keyboard -----------------------------------------------------------------------------

    function focusables() {
      return Array.prototype.slice.call(overlay.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), summary, [tabindex=\"0\"]"));
    }

    async function close(force) {
      // Not while an upload runs, nor while a request is in flight (the server would be left with a half-made plan).
      if (!overlay || ((view.step === "running" || view.busy) && !force)) return;
      stopPolling();
      const operationId = view.operationId;
      overlay.remove();
      overlay = null;
      if (appEl) { appEl.removeAttribute("inert"); appEl.removeAttribute("aria-hidden"); }
      doc.removeEventListener("keydown", onKey, true);
      view.step = "closed";
      // The list behind the dialog may have been redrawn (a new cloud status): find the same control again.
      const back = opener && opener.isConnected !== false ? opener : (openerSelector ? doc.querySelector(openerSelector) : null);
      if (back && typeof back.focus === "function") back.focus({ preventScroll: true });
      opener = null;
      openerSelector = null;
      if (operationId) {
        // Drop the reviewed plan and its package copy on the server. The owner stays signed in for the next episode.
        try { await request("POST", "/api/publish/cancel", { operationId: operationId }); } catch (_error) { /* it also expires by itself */ }
      }
      view.operationId = null;
    }

    function onKey(event) {
      if (!overlay) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close(false);
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) { event.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = doc.activeElement;
      if (!overlay.contains(active)) { event.preventDefault(); first.focus(); return; }
      if (event.shiftKey && (active === first || active.id === "pubTitle")) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    }

    function mount(lessonId, openerElement) {
      opener = openerElement || doc.activeElement;
      const action = opener && opener.getAttribute ? opener.getAttribute("data-action") : null;
      openerSelector = action && action.indexOf("cloud-") === 0 ? "#cloudBar button:not([disabled])" : action ? "[data-action=\"" + action + "\"]" + (opener.getAttribute("data-id") ? "[data-id=\"" + opener.getAttribute("data-id") + "\"]" : "") : null;
      Object.assign(view, { step: "loading", lessonId: lessonId, episode: null, plan: null, operationId: null, job: null, error: null, busy: "", message: "" });
      overlay = doc.createElement("div");
      overlay.className = "pub-overlay";
      overlay.setAttribute("data-publish-overlay", "");
      doc.body.appendChild(overlay);
      if (appEl) { appEl.setAttribute("inert", ""); appEl.setAttribute("aria-hidden", "true"); }
      doc.addEventListener("keydown", onKey, true);
      overlay.addEventListener("click", function (event) {
        const target = event.target.closest ? event.target.closest("[data-pub]") : null;
        if (!target || target.disabled) return;
        const action = target.getAttribute("data-pub");
        if (action === "close") close(false);
        else if (action === "approve") approve();
        else if (action === "apply") startJob("apply");
        else if (action === "verify") startJob("verify");
        else if (action === "replan") plan("");
        else if (action === "logout") signOut();
        else if (action === "restart") { view.plan = null; view.error = null; show("loading", { busy: "", message: "" }); load(); }
      });
      overlay.addEventListener("submit", function (event) {
        event.preventDefault();
        const field = overlay.querySelector("#pubPassword");
        const password = field ? field.value : "";
        if (!password) return;
        field.value = ""; // the password lives only in this local variable, for this one call
        if (view.step === "login") signInOnly(password);
        else plan(password);
      });
    }

    function open(lessonId, openerElement) {
      if (overlay) return;
      mount(lessonId, openerElement);
      render();
      load();
    }

    // The sign-in dialog from the account bar: no episode, just the password and the first status check.
    async function openLogin(openerElement) {
      if (overlay) return;
      mount(null, openerElement);
      render();
      await cloud.load();
      config = cloud.config();
      if (!config || !config.configured) show("setup");
      else if (cloud.signedIn()) await close(true);
      else show("login", { busy: "" });
    }

    return { open: open, openLogin: openLogin, close: function () { return close(true); }, isOpen: function () { return overlay !== null; } };
  }

  return { create, STEP_LABELS, CHANGE_LABELS };
});
