"use strict";

// Learning app: «Опубликовать на iPhone» (issue #46). A dialog that walks one saved real-speech episode
// through the reviewed publication steps of the local server (/api/publish/*): look at it, approve it,
// sign in as the owner, review the plan, confirm, watch it publish and verify. The library switch (issue #78)
// runs the same checks in one progress dialog, with a brief confirmation for updates and removals.
//
// Nothing is automatic: every step that changes something is its own button. The owner signs in once per app run
// (cloud-library.js holds that state; the password is read from the field at the moment of the click, sent once,
// and the field is emptied; it is never kept in a variable, storage, URL or the page). The server keeps the
// signed-in session in its memory, so the next episode needs no password; each episode still gets its own
// approval, reviewed plan and confirmation. «Удалить из облака» (issue #52) is a second, separate dialog mode: it removes ONE
// episode from the cloud through the server's reviewed unpublish plan, after a read-only plan and a typed confirmation, and
// never touches the local episode. «Проверить остатки в облаке» opens that same mode as a read-only check for an episode
// with no catalog row, so an interrupted removal can be finished later (after closing the dialog or restarting the app).
// All visible text is Russian.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PublishPanel = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
    const POLL_MS = 400;

  const CHANGE_LABELS = Object.freeze({
    audio: "звук", text: "текст на iPhone", text_unverified: "опубликованный текст не удалось сверить с библиотекой", title: "название", goal: "формат", intent: "тип занятия", lessonNumber: "номер урока",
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
    text_published: "Текст занятия (японские фразы, фуригана, время для подсветки) загружен в облако",
    text_unchanged: "Текст в облаке уже совпадает",
    text_older_removed: "Текст прежней версии звука убран из облака",
    final_check: "Итоговая проверка: запись в облаке совпадает с утверждённой"
  });

  const ACTION_TEXT = Object.freeze({
    new: "Новая запись: в облако загрузятся звук и текст, в каталог добавится запись.",
    revised: "Новая версия звука: загрузится новый файл и текст к нему, каталог переключится на них. Прежний файл звука останется в облаке.",
    metadata_only: "Изменились только данные записи (например, название). Звук заново не отправляется.",
    text_only: "Звук уже в облаке и не меняется. Отправится только текст занятия: японские фразы с фуриганой и время для подсветки.",
    unchanged: "Уже опубликовано, и всё совпадает. Менять нечего."
  });

  const BLOCKER_TEXT = Object.freeze({
    quota: "Не хватит бесплатного места в хранилище (1 ГБ).",
    invalid_row: "Данные занятия не подходят для облака.",
    revision_conflict: "В каталоге облака уже есть эта версия с другим звуком.",
    object_conflict: "В облаке по этому пути уже лежит другой файл. Он не будет перезаписан.",
    text_table_missing: "В Supabase ещё нет таблицы для текста. Примените миграцию supabase/migrations/20261121000100_episode_transcripts.sql (SQL Editor)."
  });

  const REMOVE_STEP_LABELS = Object.freeze({
    row_removed: "Запись убрана из каталога: iPhone её больше не покажет",
    text_removed: "Текст занятия убран из облака",
    object_removed: "Файл звука удалён из хранилища",
    final_check: "Итоговая проверка: в облаке не осталось ни записи, ни звука, ни текста этого занятия"
  });

  // What the owner types to confirm a removal. The server insists on the same word.
  const REMOVE_CONFIRMATION = "УДАЛИТЬ";

  const REMOVE_ERROR_TEXT = Object.freeze({
    PUBLISH_STALE_PLAN: "План устарел: данные в облаке изменились, пока вы смотрели. Ничего не удалено. Составьте план заново.",
    PUBLISH_PRECONDITION: "Данные в облаке изменились во время удаления. Дальше ничего не удалялось. Составьте план заново: он учтёт, что уже сделано.",
    PUBLISH_BLOCKED: "План заблокирован. Ничего не удалено.",
    PUBLISH_NETWORK: "Нет связи с Supabase. Удаление могло выполниться частично. Составьте план заново: он учтёт, что уже сделано.",
    PUBLISH_HTTP: "Supabase не смог выполнить запрос. Удаление могло выполниться частично. Составьте план заново: он учтёт, что уже сделано.",
    PUBLISH_DENIED: "Supabase отказал в доступе. Проверьте, что вы вошли как владелец. Удаление могло выполниться частично.",
    PUBLISH_INCOMPLETE_LISTING: "Не удалось получить полный список файлов в облаке. Дальше ничего не удалялось. Повторите.",
    PUBLISH_SESSION: "Вход в облако закончился во время удаления. Войдите заново и составьте план: он учтёт, что уже сделано.",
    PUBLISH_NOT_CONFIRMED: "Подтверждение введено неверно. Ничего не удалено."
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
    const onVerification = options.onVerification || function () {};
    const request = cloud.request;
    const topicLabel = options.topicLabel || function (id) { return id; };
    const goalLabels = options.goalLabels || {};
    const timers = options.timers || { set: function (fn, ms) { return setTimeout(fn, ms); }, clear: function (id) { clearTimeout(id); } };

    let overlay = null;
    let opener = null;
    let openerSelectors = [];
    let pollTimer = null;
    let config = null;
    // `recovery`: the removal dialog opened as «Проверить остатки в облаке» (same plan and confirmation, check-first wording).
    const view = { mode: "publish", quick: false, quickIntent: "", recovery: false, step: "closed", lessonId: null, episode: null, plan: null, operationId: null, job: null, error: null, busy: "", message: "" };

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
          : action === "text_only" ? "звук опубликован, текста нет или он другой"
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
        + (blocked ? "" : "<p>Утверждается <strong>эта запись звука</strong> и <strong>именно эти данные</strong>, которые увидит телефон. Изменится звук, название или темы: потребуется новое утверждение. Вместе со звуком в ваше частное облако уйдёт и <strong>текст этого занятия</strong>: японские фразы с фуриганой и время для подсветки (при публикации вы увидите план). Исходные данные и картинки не публикуются.</p>")
        + "<div class=\"actions\">"
        + (blocked ? "" : "<button type=\"button\" class=\"btn btn-primary\" data-pub=\"approve\"" + (view.busy ? " disabled" : "") + ">Утвердить для публикации</button>")
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
    }

    function passwordForm(submitLabel, busyLabel, intro) {
      return "<form class=\"pub-form\" data-pub-form=\"plan\" autocomplete=\"off\">"
        + "<p>" + intro + "</p>"
        + "<label for=\"pubPassword\" class=\"label\">Пароль</label>"
        + "<input id=\"pubPassword\" class=\"input\" type=\"password\" autocomplete=\"new-password\" autocapitalize=\"off\" spellcheck=\"false\" required>"
        + "<label class=\"check-row\"><input id=\"pubRemember\" type=\"checkbox\" checked> Запомнить вход на 30 дней</label>"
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
        "Вход как владелец: <strong>" + esc(config.email) + "</strong>. Можно запомнить вход на 30 дней для этого Windows-пользователя. Дальше вы увидите план; пока ничего не отправляется и не меняется.");
    }

    function loginHtml() {
      return passwordForm("Войти в облако", "Входим…",
        "Вход как владелец: <strong>" + esc(config.email) + "</strong>. Можно запомнить вход на 30 дней для этого Windows-пользователя. После входа статусы занятий проверятся по облаку.");
    }

    function quickLoginHtml() {
      return passwordForm("Войти и продолжить", "Входим…",
        "Чтобы продолжить с выбранным занятием, войдите как владелец: <strong>" + esc(config.email) + "</strong>. После входа приложение продолжит проверку и публикацию или удаление. Пароль нигде не сохраняется.");
    }
    // One line about the text of the episode in the plan: what will be sent, how many lines, and whether it can be followed.
    function textSummary(plan) {
      const t = plan.text;
      if (t.action === "none") return "текста для публикации нет: опубликуется только звук";
      if (t.action === "unverifiable") return "в облаке уже есть текст этой записи, но сверить его с библиотекой не удаётся; он остаётся как есть и не считается проверенным";
      const lines = t.lines + " " + plural(t.lines, "фраза", "фразы", "фраз");
      const timing = t.hasSync ? "с проверенным временем для подсветки" : "без подсветки (время не проверено или отсутствует)";
      if (t.action === "unchanged") return "уже опубликован и совпадает (" + esc(lines) + ")";
      return (t.action === "replace" ? "будет заменён: " : "будет опубликован: ") + esc(lines) + ", " + timing;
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
        + (plan.text ? row("Текст", textSummary(plan)) : "")
        + "</dl>"
        + (plan.audioLeavesPc
          ? "<p class=\"notice pub-leaves\" role=\"status\"><strong>Звук этого занятия (" + esc(plan.uploadText) + ") уйдёт с компьютера в ваше частное хранилище.</strong> Продолжайте, только если вы разрешили публиковать эту запись.</p>"
          : "<p class=\"fine\">Звук заново не отправляется.</p>")
        + (plan.text && plan.text.leavesPc
          ? "<p class=\"notice pub-leaves\" role=\"status\"><strong>Текст этого занятия (" + esc(plan.text.sizeText) + ": японские фразы с фуриганой и время для подсветки) уйдёт с компьютера в вашу частную таблицу Supabase.</strong> Читать его сможете только вы, войдя в свою учётную запись.</p>"
          : "")
        + (plan.timingsNotVerified ? "<p class=\"notice\" role=\"status\">Время фраз не удалось проверить по этому звуку, поэтому текст будет без подсветки и без перехода по касанию. Звук это не затрагивает.</p>" : "")
        + "<p class=\"fine\">" + (plan.otherPublished > 0 ? "Других записей в облаке: " + esc(plan.otherPublished) + ". Они не затрагиваются. " : "") + "Ничего не удаляется" + (plan.text && plan.text.olderRemoved > 0 ? ", кроме текста прежней версии звука (он убирается после перехода на новую)" : "") + (plan.protectedRecords > 0 ? ", тестовая запись проекта остаётся как есть" : "") + ".</p>"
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
      const removing = view.job && view.job.kind === "unpublish";
      const labels = removing ? REMOVE_STEP_LABELS : STEP_LABELS;
      const steps = (view.job && view.job.steps || []).map(function (key) { return "<li>" + esc(labels[key] || key) + "</li>"; }).join("");
      return "<p role=\"status\">" + (removing ? "Удаляем из облака…" : view.job && view.job.kind === "verify" ? "Проверяем звук в облаке…" : "Публикуем…") + " Не закрывайте страницу.</p>"
        + "<ol class=\"pub-steps\" aria-live=\"polite\">" + steps + "</ol>";
    }

    function quickConfirmHtml() {
      const plan = view.plan;
      const entry = plan && plan.entry;
      if (view.step === "quick-confirm-update") {
        return "<p>" + (entry && entry.action === "new" ? "В облаке больше нет этой записи." : "В облаке есть другая версия занятия.")
          + " Ничего ещё не изменено.</p>"
          + "<p><strong>" + esc(ACTION_TEXT[entry && entry.action] || "Данные занятия будут обновлены.") + "</strong></p>"
          + (plan && plan.audioLeavesPc ? "<p class=\"notice pub-leaves\" role=\"status\">Звук (" + esc(plan.uploadText) + ") и нужный текст будут отправлены в ваше частное облако.</p>" : "")
          + "<p class=\"fine\">Занятие: " + esc(view.episode.title) + ". Подтвердите обновление, только если хотите заменить облачную версию.</p>"
          + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"quick-update\">Обновить в облаке</button>"
          + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Отмена</button></div>";
      }
      if (view.step === "quick-confirm-last-remove") {
        return "<p><strong>Это последнее опубликованное занятие.</strong> После удаления на iPhone не останется опубликованных занятий. Ничего не удалено.</p>"
          + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-danger\" data-pub=\"quick-allow-empty\">Понимаю, убрать последнее занятие</button>"
          + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Отмена</button></div>";
      }
      const removal = plan && plan.audio || {};
      return "<p><strong>Удалить «" + esc((plan && plan.title) || view.episode.title) + "» из облака?</strong></p>"
        + "<p>Будут удалены только облачные запись, звук" + (plan && plan.textCount > 0 ? " и японский текст" : "") + " этого занятия. "
        + (removal.total ? "Файлов звука: " + esc(removal.total) + " (" + esc(removal.sizeText || "размер неизвестен") + "). " : "")
        + "Локальная версия останется на компьютере.</p>"
        + "<p class=\"fine\">Это удаление нельзя отменить. Затрагивается только выбранное занятие; копии на устройствах и ранее выданные ссылки не удаляются.</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-danger\" data-pub=\"quick-remove\">Удалить из облака</button>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Отмена</button></div>";
    }

    function quickErrorHtml(err) {
      const errorText = err && err.userMessage ? esc(err.userMessage) : "Не удалось выполнить действие. Проверьте состояние облака и повторите.";
      const labels = view.quickIntent === "remove" ? REMOVE_STEP_LABELS : STEP_LABELS;
      const steps = view.job && view.job.steps && view.job.steps.length
        ? "<p class=\"fine\">Что успело выполниться:</p><ol class=\"pub-steps\">" + view.job.steps.map(function (key) { return "<li>" + esc(labels[key] || key) + "</li>"; }).join("") + "</ol>"
        : "";
      return "<div class=\"notice notice-error\" role=\"alert\"><p>" + errorText + "</p>"
        + (err && err.detail ? "<details><summary class=\"fine\">Технические подробности</summary><p class=\"fine\">" + esc(err.detail) + "</p></details>" : "")
        + "</div>" + steps
        + (view.quickIntent === "remove" && view.job ? "<p class=\"fine\">Это окно можно закрыть. Чтобы закончить позже, войдите в облако и нажмите на карточке этого занятия «Проверить остатки в облаке».</p>" : "")
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"quick-retry\">Проверить и повторить</button>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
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
        + "<div class=\"actions\">" + (!ok && view.quick ? "<button type=\"button\" class=\"btn btn-primary\" data-pub=\"quick-retry\">Проверить и повторить</button>" : "")
        + "<button type=\"button\" class=\"btn " + (!ok && view.quick ? "btn-quiet" : "btn-primary") + "\" data-pub=\"close\">Закрыть</button></div>";
    }

    function errorHtml() {
      const err = view.error;
      if (view.mode === "remove") return removeErrorHtml(err);
      const retry = Boolean(view.operationId) && RETRY_CODES.indexOf(err.code) !== -1;
      return "<div class=\"notice notice-error\" role=\"alert\"><p>" + esc(err.userMessage) + "</p>"
        + (err.detail ? "<details><summary class=\"fine\">Технические подробности</summary><p class=\"fine\">" + esc(err.detail) + "</p></details>" : "") + "</div>"
        + "<div class=\"actions\">"
        + (view.episode
          ? "<button type=\"button\" class=\"btn btn-primary\" data-pub=\"" + (retry ? "replan" : "restart") + "\">" + (retry ? "Повторить (план составится заново)" : "Проверить заново") + "</button>"
          : "")
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
    }

    // ---- «Удалить из облака» views -------------------------------------------------------------------------

    function plural(n, one, few, many) {
      const mod10 = n % 10;
      const mod100 = n % 100;
      if (mod10 === 1 && mod100 !== 11) return one;
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
      return many;
    }

    function removeLoginHtml() {
      if (view.recovery) {
        return passwordForm("Войти и проверить облако", "Входим…",
          "Чтобы проверить, что осталось в облаке, нужно войти как владелец: <strong>" + esc(config.email) + "</strong>. Пароль нужен один раз, пока приложение запущено: он нигде не сохраняется и не показывается. Проверка только читает облако; ничего не удаляется.");
      }
      return passwordForm("Войти и составить план удаления", "Входим…",
        "Чтобы убрать занятие из облака, нужно войти как владелец: <strong>" + esc(config.email) + "</strong>. Пароль нужен один раз, пока приложение запущено: он нигде не сохраняется и не показывается. Дальше вы увидите план удаления; пока ничего не удаляется.");
    }

    function removePlanDetails(plan) {
      const audio = plan.audio;
      // Without a catalog row nothing says which file was the current version, so the files are listed without that label.
      const versions = plan.hasCatalogRow ? " <span class=\"fine\">(текущая версия: " + audio.current + ", прежних версий: " + audio.old + ")</span>" : "";
      const files = audio.files || [];
      const fileList = files.length === 0 ? "" : "<ul class=\"pub-files\">" + files.map(function (file) {
        return "<li><code>" + esc(file.name) + "</code> <span class=\"fine\">" + (file.sizeText ? esc(file.sizeText) : "размер неизвестен")
          + (plan.hasCatalogRow ? ", " + (file.current ? "текущая версия" : "прежняя версия") : "") + "</span></li>";
      }).join("") + "</ul>" + (audio.total > files.length ? "<span class=\"fine\">и ещё " + (audio.total - files.length) + "</span>" : "");
      const audioText = audio.total === 0
        ? "файлов звука этого занятия в облаке нет"
        : audio.total + " " + plural(audio.total, "файл", "файла", "файлов") + ", " + (audio.sizeKnown ? esc(audio.sizeText) : "размер неизвестен") + versions + fileList;
      return (view.recovery ? "<p class=\"pub-status pub-warn\" role=\"status\">В облаке остались данные этого занятия. Ниже точный список. Пока ничего не удалено.</p>" : "")
        + "<dl class=\"pub-list\">"
        + row("Занятие", esc(plan.title))
        + row("Номер", "<code>" + esc(plan.id) + "</code>")
        + row("Куда", esc(plan.destination) + " <span class=\"fine\">(ваше частное хранилище Supabase)</span>")
        + row("Запись в каталоге", plan.hasCatalogRow ? "будет удалена" : "её уже нет, осталось убрать только звук")
        + row("Звук в облаке", audioText)
        + (plan.textCount > 0 ? row("Текст в облаке", "японский текст с фуриганой и временем будет удалён вместе с занятием") : "")
        + "</dl>"
        + "<p class=\"notice\" role=\"status\"><strong>Локальное занятие останется на компьютере:</strong> звук, данные и утверждение не изменятся. Его можно опубликовать снова.</p>"
        + "<p class=\"fine\">Затрагивается только это занятие. Другие записи в облаке, включая тестовую запись проекта, не удаляются.</p>";
    }

    function removePlanHtml(plan) {
      if (plan.nothingToDo) {
        return "<dl class=\"pub-list\">" + row("Занятие", esc(plan.title)) + row("Номер", "<code>" + esc(plan.id) + "</code>") + "</dl>"
          + "<p class=\"pub-status pub-ok\" role=\"status\">" + (view.recovery ? "Остатков нет: в облаке нет ни записи в каталоге, ни файлов звука этого занятия. Удалять нечего." : "В облаке уже нет ни записи, ни звука этого занятия. Удалять нечего.") + "</p>"
          + "<p>Локальное занятие осталось на компьютере.</p>"
          + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"close\">Закрыть</button></div>";
      }
      const blockedByLast = plan.emptiesCatalog && !plan.allowEmptyCatalog;
      const otherBlockers = plan.blockers.filter(function (b) { return b.kind !== "empties_catalog"; });
      if (blockedByLast && otherBlockers.length === 0) {
        return removePlanDetails(plan)
          + "<div class=\"notice notice-error\" role=\"alert\"><p><strong>Это последнее опубликованное занятие.</strong> Если убрать его, на iPhone не останется ни одного занятия. По умолчанию это запрещено. Ничего не удалено.</p></div>"
          + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-danger\" data-pub=\"rm-allow-empty\"" + (view.busy ? " disabled" : "") + ">Понимаю, удалить последнее занятие…</button>"
          + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Отмена</button></div>";
      }
      if (plan.blockers.length > 0) {
        return removePlanDetails(plan)
          + "<div class=\"notice notice-error\" role=\"alert\"><p><strong>Удалить сейчас нельзя.</strong> Ничего не удалено.</p></div>"
          + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"rm-replan\">Составить план заново</button>"
          + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
      }
      return removePlanDetails(plan)
        + "<div class=\"notice notice-error\" role=\"alert\"><p><strong>Удаление нельзя отменить.</strong> "
        + (plan.hasCatalogRow
          ? "Будут удалены запись в каталоге, звук и текст этого занятия в облаке. iPhone перестанет показывать его после обновления списка."
          : "Будут удалены только оставшиеся файлы звука этого занятия в облаке. Записи в каталоге уже нет, поэтому iPhone это занятие и так не показывает.")
        + " Ссылки на звук, выданные раньше, могут работать до конца своего срока; копии на устройствах это не очищает.</p>"
        + (plan.emptiesCatalog ? "<p><strong>Это последнее опубликованное занятие.</strong> После удаления на iPhone не останется ни одного занятия. Вы подтвердили это отдельно.</p>" : "") + "</div>"
        + "<p class=\"fine\">План № " + esc(plan.planId) + ". Он действует, пока облако не изменилось: перед удалением план проверяется заново.</p>"
        + "<form class=\"pub-form\" data-pub-form=\"remove\" autocomplete=\"off\">"
        + "<label for=\"pubConfirm\" class=\"label\">Чтобы удалить, введите слово <strong>" + REMOVE_CONFIRMATION + "</strong></label>"
        + "<input id=\"pubConfirm\" class=\"input\" type=\"text\" autocomplete=\"off\" autocapitalize=\"off\" spellcheck=\"false\" required>"
        + "<div class=\"actions\"><button type=\"submit\" class=\"btn btn-danger\" data-pub-delete disabled>Удалить из облака</button>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Отмена</button></div></form>";
    }

    function removedHtml() {
      const job = view.job;
      const result = job.result || {};
      const steps = "<ol class=\"pub-steps\">" + job.steps.map(function (key) { return "<li>" + esc(REMOVE_STEP_LABELS[key] || key) + "</li>"; }).join("") + "</ol>";
      if (result.verified !== true) {
        return "<div class=\"notice notice-error\" role=\"alert\"><p><strong>Удаление выполнено, но проверка не подтвердила, что в облаке ничего не осталось.</strong> Составьте план заново: он покажет, что осталось.</p></div>"
          + steps
          + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"rm-replan\">Составить план заново</button>"
          + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
      }
      return "<p class=\"pub-status pub-ok\" role=\"status\">" + (!result.removed ? "В облаке уже ничего не оставалось." : view.recovery ? "Готово: остатки занятия удалены из облака." : "Готово: занятие удалено из облака.") + "</p>"
        + steps
        + "<p>Локальное занятие осталось на компьютере. Статус в облаке теперь «Не опубликовано»: при желании занятие можно опубликовать снова.</p>"
        + "<p class=\"fine\">" + (result.rowsRemoved > 0 ? "iPhone перестанет показывать занятие после обновления списка. " : "") + "Ссылки, выданные раньше, могут работать до конца своего срока; копии на устройствах это не очищает.</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"close\">Закрыть</button></div>";
    }

    function removeErrorHtml(err) {
      const done = view.job && view.job.steps && view.job.steps.length > 0
        ? "<p class=\"fine\">Что успело выполниться:</p><ol class=\"pub-steps\">" + view.job.steps.map(function (key) { return "<li>" + esc(REMOVE_STEP_LABELS[key] || key) + "</li>"; }).join("") + "</ol>"
        : "";
      return "<div class=\"notice notice-error\" role=\"alert\"><p>" + esc(err.userMessage) + "</p>"
        + (err.detail ? "<details><summary class=\"fine\">Технические подробности</summary><p class=\"fine\">" + esc(err.detail) + "</p></details>" : "") + "</div>"
        + done
        // A removal that stopped midway can be finished later, also after this dialog is closed or the app is restarted.
        + (view.job ? "<p class=\"fine\">Это окно можно закрыть. Чтобы закончить позже, войдите в облако и нажмите на карточке этого занятия «Удалить из облака» или, если статус уже «Не опубликовано», «Проверить остатки в облаке».</p>" : "")
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"rm-replan\">Составить план заново</button>"
        + "<button type=\"button\" class=\"btn btn-quiet\" data-pub=\"close\">Закрыть</button></div>";
    }

    function body() {
      const ep = view.episode;
      if (view.quick && view.step === "error") return quickErrorHtml(view.error);
      if (view.quick && ["quick-confirm-update", "quick-confirm-remove", "quick-confirm-last-remove"].includes(view.step)) return quickConfirmHtml();
      if (view.quick && view.step === "quick-checking") return "<p role=\"status\">Проверяем занятие и облако…</p>";
      if (view.quick && view.step === "quick-planning") return "<p role=\"status\">Проверяем возможность публикации… Ничего не отправляется.</p>";
      if (view.quick && view.step === "quick-nothing") return "<p class=\"pub-status pub-ok\" role=\"status\">В облаке уже нет данных этого занятия. Удалять нечего; локальная версия осталась.</p>"
        + "<div class=\"actions\"><button type=\"button\" class=\"btn btn-primary\" data-pub=\"close\">Закрыть</button></div>";
      if (view.quick && view.step === "login") return quickLoginHtml();
      switch (view.step) {
        case "remove-login": return removeLoginHtml();
        case "remove-planning": return "<p role=\"status\">" + (view.recovery ? "Проверяем, что осталось в облаке…" : "Составляем план удаления…") + " Ничего не удаляется.</p>";
        case "remove-plan": return removePlanHtml(view.plan);
        case "removed": return removedHtml();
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

    async function quickPlan() {
      if (!cloud.signedIn()) {
        show("login", { busy: "", message: "Войдите в облако, чтобы продолжить." });
        return;
      }
      show("quick-planning", { busy: "plan", message: "" });
      try {
        const payload = await request("POST", "/api/publish/plan", { lessonId: view.lessonId, operationId: view.operationId || undefined });
        view.plan = payload.plan;
        view.operationId = payload.plan.operationId;
        const plan = payload.plan;
        if (plan.blockers.length > 0) {
          const first = plan.blockers[0];
          fail({ code: "PUBLISH_BLOCKED", userMessage: first.kind === "text_table_missing"
            ? "В Supabase ещё нет таблицы для текста. Ничего не опубликовано; примените миграцию и повторите."
            : "Публикация сейчас заблокирована. Ничего не изменено; проверьте настройки и повторите." });
          return;
        }
        const action = plan.entry && plan.entry.action;
        if (action !== "new" && action !== "unchanged" && view.quickIntent !== "update") {
          show("quick-confirm-update", { busy: "", message: "В облаке есть другая версия. Ничего не изменено." });
          return;
        }
        if (view.quickIntent === "update" && action !== "unchanged") {
          show("quick-confirm-update", { busy: "", message: "" });
          return;
        }
        await startJob(action === "unchanged" ? "verify" : "apply");
      } catch (error) {
        if (error && SIGN_IN_CODES.indexOf(error.code) !== -1) {
          show("login", { busy: "", message: error.userMessage });
          return;
        }
        if (error && error.code === "PUBLISH_SESSION") {
          view.operationId = null;
          await cloud.load();
          show("login", { busy: "", message: error.userMessage });
          return;
        }
        fail(error);
      }
    }

    async function quickRemovePlan(options) {
      const wanted = options || {};
      if (!wanted.password && !cloud.signedIn()) {
        show("login", { busy: "", message: "Войдите в облако, чтобы продолжить." });
        return;
      }
      show("quick-planning", { busy: wanted.password ? "login" : "plan", message: "" });
      try {
        if (wanted.password) {
          await cloud.login(wanted.password, wanted.remember);
          await cloud.refresh();
        }
        const payload = await request("POST", "/api/publish/unpublish-plan", {
          lessonId: view.lessonId, operationId: view.operationId || undefined, allowEmptyCatalog: wanted.allowEmpty === true
        });
        view.plan = payload.plan;
        view.operationId = payload.plan.operationId;
        const otherBlockers = payload.plan.blockers.filter(function (blocker) { return blocker.kind !== "empties_catalog"; });
        if (otherBlockers.length > 0) {
          fail({ code: "PUBLISH_BLOCKED", userMessage: "Удалить сейчас нельзя. Ничего не удалено; проверьте облако и повторите." });
          return;
        }
        if (payload.plan.nothingToDo) {
          cloud.refresh();
          show("quick-nothing", { busy: "", message: "" });
          return;
        }
        show(payload.plan.emptiesCatalog && !payload.plan.allowEmptyCatalog ? "quick-confirm-last-remove" : "quick-confirm-remove", { busy: "", message: "" });
      } catch (error) {
        if (error && error.code === "PUBLISH_SESSION") {
          view.operationId = null;
          await cloud.load();
          show("login", { busy: "", message: error.userMessage });
          return;
        }
        fail(error);
      }
    }

    async function quickAction(action) {
      if (action === "quick-update") {
        await startJob("apply");
      } else if (action === "quick-remove") {
        await startRemoval(REMOVE_CONFIRMATION);
      } else if (action === "quick-allow-empty") {
        await quickRemovePlan({ allowEmpty: true });
      } else if (action === "quick-retry") {
        view.plan = null;
        view.operationId = null;
        view.error = null;
        await load();
      }
    }

    function render() {
      if (!overlay) return;
      const title = view.episode ? view.episode.title : (view.plan ? view.plan.title : "");
      overlay.innerHTML = "<div class=\"pub-dialog\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"pubTitle\" tabindex=\"-1\">"
        + "<h2 id=\"pubTitle\" tabindex=\"-1\">" + (view.quick ? (view.quickIntent === "remove" ? "Выключить «В облаке»" : "Публикация в облако") : view.mode === "remove" ? (view.recovery ? "Остатки в облаке" : "Удалить из облака") : view.step === "login" ? "Вход в облако" : "Опубликовать на iPhone") + "</h2>"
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
        if (view.quick) show("quick-checking");
        const payload = await request("GET", "/api/publish/episodes/" + encodeURIComponent(view.lessonId));
        view.episode = payload.episode;
        if (view.quick) {
          if (view.quickIntent === "remove") {
            await quickRemovePlan();
            return;
          }
          if (view.episode.state !== "approved") {
            await approve();
            return;
          }
          await quickPlan();
          return;
        }
        show(payload.episode.state === "approved" ? "ready" : "review", { busy: "" });
      } catch (error) {
        fail(error);
      }
    }

    async function approve() {
      const ep = view.episode;
      show(view.quick ? "quick-checking" : "review", { busy: "approve" });
      try {
        const payload = await request("POST", "/api/publish/approve", { lessonId: ep.id, revision: ep.revision, metadataHash: ep.metadataHash });
        view.episode = payload.episode;
        if (view.quick) {
          await quickPlan();
          return;
        }
        show("ready", { busy: "", message: cloud.signedIn() ? "Утверждено. Теперь можно составить план." : "Утверждено. Теперь можно войти и составить план." });
      } catch (error) {
        // A stale review (the episode changed while it was open) shows the fresh values again.
        if (error && error.code === "PUBLISH_REVIEW_STALE") {
          if (view.quick) {
            fail({ code: error.code, userMessage: "Занятие изменилось во время проверки. Ничего не опубликовано; проверьте его и повторите." });
            return;
          }
          try { view.episode = (await request("GET", "/api/publish/episodes/" + encodeURIComponent(view.lessonId))).episode; } catch (_e) { /* keep the old view */ }
          show("review", { busy: "", message: error.userMessage });
          return;
        }
        fail(error);
      }
    }

    // `password` only when signing in; with the owner already signed in, planning needs none.
    async function plan(password, remember) {
      if (!password && !cloud.signedIn()) {
        if (view.quick) {
          show("login", { busy: "", message: "Войдите в облако, чтобы продолжить." });
          return;
        }
        show("ready", { busy: "", message: "Вход в облако закончился. Войдите заново." });
        return;
      }
      show(view.quick ? "quick-planning" : "ready", { busy: password ? "login" : "plan", message: "" });
      try {
        if (password) {
          await cloud.login(password, remember);
          await cloud.refresh(); // the first live check of the cloud: every card's status
          if (view.quick) {
            view.busy = "plan";
            render();
          } else {
            view.busy = "plan";
            render();
          }
        }
        if (view.quick) {
          await quickPlan();
          return;
        }
        const payload = await request("POST", "/api/publish/plan", { lessonId: view.lessonId, operationId: view.operationId || undefined });
        view.plan = payload.plan;
        view.operationId = payload.plan.operationId;
        show("plan", { busy: "", message: "" });
      } catch (error) {
        if (error && SIGN_IN_CODES.indexOf(error.code) !== -1) {
          show(view.quick ? "login" : "ready", { busy: "", message: error.userMessage });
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
    async function signInOnly(password, remember) {
      show("login", { busy: "login", message: "" });
      try {
        await cloud.login(password, remember);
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
    // «Удалить из облака»: signed in already, the plan is made at once (read-only); otherwise the password comes first.
    async function removeLoad() {
      try {
        await cloud.load();
        config = cloud.config();
        if (!config || !config.configured) { if (!config) throw { userMessage: cloud.state.message }; show("setup"); return; }
        if (!cloud.signedIn()) { show("remove-login", { busy: "" }); return; }
        await removePlan({});
      } catch (error) {
        fail(error);
      }
    }

    // `password` only when signing in; `allowEmpty` only after the owner's separate choice to remove the last published episode.
    async function removePlan(options) {
      const wanted = options || {};
      if (!wanted.password && !cloud.signedIn()) {
        show("remove-login", { busy: "", message: "Вход в облако закончился. Войдите заново." });
        return;
      }
      show(wanted.password ? "remove-login" : "remove-planning", { busy: wanted.password ? "login" : "plan", message: "", job: null });
      try {
        if (wanted.password) {
          await cloud.login(wanted.password, wanted.remember);
          await cloud.refresh(); // the first live check of the cloud: every card's status
          show("remove-planning", { busy: "plan" });
        }
        const payload = await request("POST", "/api/publish/unpublish-plan", { lessonId: view.lessonId, operationId: view.operationId || undefined, allowEmptyCatalog: wanted.allowEmpty === true });
        view.plan = payload.plan;
        view.operationId = payload.plan.operationId;
        if (payload.plan.nothingToDo && cloud.canRemove(view.lessonId)) cloud.refresh(); // the card still says "published": ask the cloud again
        show("remove-plan", { busy: "", message: "" });
      } catch (error) {
        if (error && SIGN_IN_CODES.indexOf(error.code) !== -1) {
          show("remove-login", { busy: "", message: error.userMessage });
          return;
        }
        if (error && error.code === "PUBLISH_SESSION") {
          view.operationId = null;
          await cloud.load(); // the sign-in has ended: the form comes back
          show("remove-login", { busy: "", message: error.userMessage });
          return;
        }
        fail(error);
      }
    }

    // The typed confirmation is checked here for the owner's benefit and again by the server, which refuses without it.
    async function startRemoval(typed) {
      if (String(typed).trim().toUpperCase() !== REMOVE_CONFIRMATION) {
        view.message = "Чтобы удалить, введите слово " + REMOVE_CONFIRMATION + ".";
        render();
        return;
      }
      show("running", { job: { kind: "unpublish", state: "running", steps: [], result: null }, busy: "", message: "" });
      try {
        const started = await request("POST", "/api/publish/jobs", { operationId: view.operationId, planId: view.plan.planId, kind: "unpublish", confirmation: typed });
        poll(started.jobId);
      } catch (error) {
        if (view.quick) onVerification(view.lessonId, false, true);
        fail(error);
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
        if (view.quick) onVerification(view.lessonId, false, true);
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
            if (job.result && job.result.verified === true) onVerification(view.lessonId, true, view.quick);
            else if (view.quick) onVerification(view.lessonId, false, true);
            if (job.kind === "unpublish") {
              if (job.result && job.result.verified) view.operationId = null; // the server removed the finished plan
              cloud.load(); // the server has already re-read the cloud: the card shows «Не опубликовано»
              show("removed");
              return;
            }
            if (job.result && job.result.verified && job.kind === "apply") view.operationId = null; // the server removed the finished plan
            cloud.load(); // the server has already re-read the cloud: the cards show the new status
            show("done");
            return;
          }
          if (view.quick) onVerification(view.lessonId, false, true);
          cloud.load(); // a failed job may have ended the sign-in
          fail({
            code: job.error && job.error.code,
            userMessage: job.kind === "unpublish" ? (REMOVE_ERROR_TEXT[job.error && job.error.code] || "Удаление не завершено. Оно могло выполниться частично. Составьте план заново: он учтёт, что уже сделано.") : errorText(job.error),
            detail: job.error && job.error.detail
          });
        } catch (error) {
          if (view.quick) onVerification(view.lessonId, false, true);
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
      // The list behind the dialog may have been redrawn (a new cloud status): find the same control again, or the next best one.
      let back = opener && opener.isConnected !== false ? opener : null;
      for (let i = 0; !back && i < openerSelectors.length; i += 1) back = doc.querySelector(openerSelectors[i]);
      if (back && typeof back.focus === "function") back.focus({ preventScroll: true });
      opener = null;
      openerSelectors = [];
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

    function mount(lessonId, openerElement, mode) {
      opener = openerElement || doc.activeElement;
      const action = opener && opener.getAttribute ? opener.getAttribute("data-action") : null;
      const itemId = opener && opener.getAttribute ? opener.getAttribute("data-id") : null;
      if (action === "unpublish" && itemId) {
        // After a removal this button is gone (the card no longer says "published"): focus goes to the same card's publish button.
        openerSelectors = ["[data-action=\"unpublish\"][data-id=\"" + itemId + "\"]", "[data-action=\"publish\"][data-id=\"" + itemId + "\"]"];
      } else if (action === "publish" && itemId) {
        openerSelectors = ["[data-action=\"publish\"][data-id=\"" + itemId + "\"]", "[data-action=\"cloud-toggle\"][data-id=\"" + itemId + "\"]"];
      } else if (action === "cloud-toggle" && itemId) {
        openerSelectors = ["[data-action=\"cloud-toggle\"][data-id=\"" + itemId + "\"]", "#cloudBar button:not([disabled])"];
      } else if (action === "cloud-update" && itemId) {
        openerSelectors = ["[data-action=\"cloud-update\"][data-id=\"" + itemId + "\"]", "[data-action=\"cloud-toggle\"][data-id=\"" + itemId + "\"]", "#cloudBar button:not([disabled])"];
      } else {
        openerSelectors = action && action.indexOf("cloud-") === 0 ? ["#cloudBar button:not([disabled])"] : action ? ["[data-action=\"" + action + "\"]" + (itemId ? "[data-id=\"" + itemId + "\"]" : "")] : [];
      }
      Object.assign(view, { mode: mode || "publish", quick: false, quickIntent: "", recovery: false, step: "loading", lessonId: lessonId, episode: null, plan: null, operationId: null, job: null, error: null, busy: "", message: "" });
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
        else if (action === "rm-replan") removePlan({});
        else if (action === "rm-allow-empty") removePlan({ allowEmpty: true });
        else if (view.quick && action.indexOf("quick-") === 0) quickAction(action);
        else if (action === "logout") signOut();
        else if (action === "restart") { view.plan = null; view.error = null; show("loading", { busy: "", message: "" }); load(); }
      });
      // The destructive button is enabled only while the confirmation word is typed.
      overlay.addEventListener("input", function (event) {
        if (!event.target || event.target.id !== "pubConfirm") return;
        const button = overlay.querySelector("[data-pub-delete]");
        if (button) button.disabled = String(event.target.value).trim().toUpperCase() !== REMOVE_CONFIRMATION;
      });
      overlay.addEventListener("submit", function (event) {
        event.preventDefault();
        if (view.step === "remove-plan") {
          const confirmation = overlay.querySelector("#pubConfirm");
          if (confirmation) startRemoval(confirmation.value);
          return;
        }
        const field = overlay.querySelector("#pubPassword");
        const password = field ? field.value : "";
        if (!password) return;
        const remember = overlay.querySelector("#pubRemember")?.checked !== false;
        field.value = ""; // the password lives only in this local variable, for this one call
        if (view.quick && view.quickIntent === "remove") quickRemovePlan({ password: password, remember });
        else if (view.mode === "remove") removePlan({ password: password, remember });
        else if (view.step === "login" && view.quick) plan(password, remember);
        else if (view.step === "login") signInOnly(password, remember);
        else plan(password, remember);
      });
    }

    function open(lessonId, openerElement) {
      if (overlay) return;
      mount(lessonId, openerElement);
      render();
      load();
    }

    function openToggle(lessonId, openerElement, desired, update) {
      if (overlay) return;
      mount(lessonId, openerElement);
      view.quick = true;
      view.quickIntent = update ? "update" : (desired ? "publish" : "remove");
      render();
      load();
    }

    // «Удалить из облака» for one published episode. The local episode is never touched. With `recovery` it is opened as
    // «Проверить остатки в облаке»: the same read-only plan for an episode that has no catalog row, with the same
    // confirmation before anything it finds is removed.
    function openRemove(lessonId, openerElement, options) {
      if (overlay) return;
      mount(lessonId, openerElement, "remove");
      view.recovery = Boolean(options && options.recovery);
      render();
      removeLoad();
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

    return { open: open, openRemove: openRemove, openToggle: openToggle, openLogin: openLogin, close: function () { return close(true); }, isOpen: function () { return overlay !== null; } };
  }

  return { create, STEP_LABELS, CHANGE_LABELS, REMOVE_CONFIRMATION };
});
