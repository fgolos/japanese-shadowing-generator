"use strict";

// Study Context, browser side.
//
// A small card on the Generate Episode page that shows where the learner is in the
// Minna no Nihongo course, lets them pick grammar topics from the read-only catalog
// (GET /api/minna-catalog), and PREPARES the existing generate form from it.
// Everything here is explicit and inspectable:
//
// - "Practice current lesson" only fills the visible, editable request text (and
//   selects Active Production Drill at Normal length when the form is empty). It
//   never calls the generation API; the learner still presses Generate.
// - The prepared text is ordinary request text in the existing form. Nothing is
//   injected into requests the learner did not prepare.
// - Topics come from the catalog by id. Their pedagogical kind (target, supporting,
//   usage_rule) is read from the catalog, never guessed from the text.
// - Only the current lesson's topics can be practised. Earlier topics can be ticked
//   for later review (stored only). Later lessons are preview-only and disabled.
// - The text describes the learner's own course position. It never claims to quote
//   the textbook and it never invents grammar for a lesson number.
//
// The pure helpers are exported for tests; the controller wires them to the DOM and
// to a small `form` adapter supplied by app.js, so it needs no knowledge of the app.

(function (globalScope) {
  const COURSE_NAME = "Minna no Nihongo";
  const DEFAULT_PRACTICE_FORMAT = "active_production_drill";
  const DEFAULT_PRACTICE_LENGTH = "normal";
  const MIN_LESSON = 1;
  const MAX_LESSON = 50;
  const KIND_LABELS = Object.freeze({
    target: "target",
    supporting: "слово-помощник",
    usage_rule: "правило употребления"
  });

  // Free-text items are separated by commas, Japanese commas, semicolons, slashes or
  // new lines. Splitting is mechanical: no grammar is recognised or expanded.
  function parseFocusInput(text) {
    return String(text || "")
      .split(/[\n,\u3001\uFF0C;\uFF1B/\uFF0F]+/)
      .map(function (item) { return item.replace(/\s+/g, " ").trim(); })
      .filter(Boolean);
  }

  function formatFocus(focus) {
    return Array.isArray(focus) ? focus.join(" / ") : "";
  }

  // Lookup helpers over the catalog payload ({ lessons: [{ lessonNumber, status, topics }] }).
  function indexCatalog(catalog) {
    const topicsById = new Map();
    const lessons = catalog && Array.isArray(catalog.lessons) ? catalog.lessons : [];
    lessons.forEach(function (lesson) {
      lesson.topics.forEach(function (topic) {
        topicsById.set(topic.id, Object.assign({ lessonNumber: lesson.lessonNumber }, topic));
      });
    });
    return {
      lessons: lessons,
      getTopic: function (id) { return topicsById.get(id) || null; }
    };
  }

  function topicLabel(topic) {
    return topic.ja || topic.ru;
  }

  function selectedTopics(context, catalogIndex) {
    const ids = context && Array.isArray(context.currentFocusTopicIds) ? context.currentFocusTopicIds : [];
    return ids.map(function (id) { return catalogIndex.getTopic(id); }).filter(Boolean);
  }

  function legacyFocus(context) {
    return context && Array.isArray(context.legacyFocusText) ? context.legacyFocusText : [];
  }

  function hasSelection(context, catalogIndex) {
    return selectedTopics(context, catalogIndex).length > 0 || legacyFocus(context).length > 0;
  }

  // "Minna no Nihongo · Lesson 25 (studying) · ～たら, ～ても · Review: 2 topics"
  function describeStudyContext(context, catalogIndex) {
    if (!context) {
      return "";
    }
    const labels = selectedTopics(context, catalogIndex).map(topicLabel).concat(legacyFocus(context));
    const reviewCount = Array.isArray(context.reviewTopicIds) ? context.reviewTopicIds.length : 0;
    return COURSE_NAME +  " \u00B7 Урок " + context.currentLesson + " (" + (context.currentLessonStatus === "studying" ? "изучаю" : context.currentLessonStatus) + ") \u00B7 "
      + (labels.length > 0 ? labels.join(", ") : "темы не выбраны")
      + (reviewCount > 0 ? " \u00B7 Для повторения: " + reviewCount : "");
  }

  // Prior exposure is derived from the lesson number. It is never stored and never
  // means mastery.
  function describeExposure(context) {
    const through = context.currentLesson - 1;
    if (through < 1) {
      return "предыдущих уроков нет";
    }
    return through === 1
      ? "урок 1 уже встречался, но не обязательно освоен"
      : "уроки 1\u2013" + through + " изучались, но не обязательно освоены";
  }

  function describeTopic(topic) {
    const label = topic.ja ? topic.ja + " (" + topic.ru + ")" : topic.ru;
    return topic.hint ? label + " \u2014 " + topic.hint : label;
  }

  // The explicit library tags for an ordinary current-lesson request: the lesson and the
  // catalog ids ticked for it, plus the visible line that says so. Null when no
  // standalone grammar target is ticked (supporting words and usage rules alone say
  // nothing about what is practised), so nothing is tagged by guesswork.
  function buildStudySelection(context, catalogIndex) {
    if (!context || !catalogIndex) {
      return null;
    }
    const lesson = context.currentLesson;
    const topics = selectedTopics(context, catalogIndex).filter(function (topic) { return topic.lessonNumber === lesson; });
    if (!topics.some(function (topic) { return topic.kind === "target"; })) {
      return null;
    }
    const heading = function (topic) {
      return topicHeading(topic) + (topic.kind === "target" ? "" : " (" + (topic.kind === "supporting" ? "слово-помощник" : "правило") + ", только контекст)");
    };
    return {
      lessonNumber: lesson,
      topicIds: topics.map(function (topic) { return topic.id; }),
      summary: "Занятие будет сохранено с выбранными темами: урок " + lesson + " \u2014 " + topics.map(heading).join(", ")
        + ". Правка текста запроса ниже эти темы не меняет. Чтобы сохранить занятие без тем, нажмите \u00ABНе сохранять темы\u00BB."
    };
  }

  // Rebuild the visible summary for a selection restored from a saved episode, or null
  // when the catalog cannot describe it.
  function describeStudySelection(selection, catalogIndex) {
    if (!selection || !Array.isArray(selection.topicIds) || !catalogIndex) {
      return null;
    }
    const topics = selection.topicIds.map(function (id) { return catalogIndex.getTopic(id); });
    if (topics.some(function (topic) { return !topic; })) {
      return null;
    }
    const rebuilt = buildStudySelection({ currentLesson: selection.lessonNumber, currentFocusTopicIds: selection.topicIds }, catalogIndex);
    return rebuilt ? rebuilt.summary : null;
  }

  // The request text for the existing form. Format-neutral on purpose, so switching
  // the practice format never needs the text to change. Targets, supporting words
  // and usage rules are listed separately so that a supporting word or a usage rule
  // is never turned into a stand-alone drill. Returns { ok: true, text, studySelection }
  // (studySelection may be null) or { ok: false, reason: "focus_required" }.
  function buildPracticeRequest(context, catalogIndex) {
    if (!context || !hasSelection(context, catalogIndex)) {
      return { ok: false, reason: "focus_required" };
    }
    const topics = selectedTopics(context, catalogIndex);
    const byKind = function (kind) { return topics.filter(function (topic) { return topic.kind === kind; }); };
    const targets = byKind("target");
    const supporting = byKind("supporting");
    const rules = byKind("usage_rule");
    const typed = legacyFocus(context);
    const lesson = context.currentLesson;

    const lines = ["Практика по " + COURSE_NAME + " (второе издание), урок " + lesson + "."];
    if (targets.length > 0) {
      lines.push( "Грамматика для практики: " + targets.map(describeTopic).join("; ") + ".");
    }
    if (supporting.length > 0) {
      lines.push( "Слова-помощники (использовать естественно в предложениях, не тренировать отдельно): "
        + supporting.map(describeTopic).join("; ") + ".");
    }
    if (rules.length > 0) {
      lines.push( "Правила употребления (показывать в естественных предложениях, не тренировать отдельно): "
        + rules.map(describeTopic).join("; ") + ".");
    }
    if (typed.length > 0) {
      lines.push( "Мои дополнительные темы: " + typed.join(", ") + ".");
    }
    if (targets.length === 0 && typed.length === 0) {
      lines.push("Нет выбранной самостоятельной грамматической конструкции: создавай естественные предложения с указанными элементами, не заставляй тренировать их изолированно.");
    }
    lines.push(
       "Моё место в курсе (сообщаю сам, это не цитата из учебника): " + describeExposure(context)
        + "; сейчас изучаю урок " + lesson + ".",
      "Ограничение уровня: используй грамматику и слова не дальше урока " + lesson
        + ". Не используй конструкции из последующих уроков. Для дополнительного материала предпочитай грамматику предыдущих уроков.",
      "Используй естественный разговорный японский. Переводы, подсказки и пояснения должны быть на русском языке.",
      "Цель: свободно использовать и понимать выбранную грамматику в повседневных ситуациях."
    );
    if (topics.length > 0) {
      lines.push( "Идентификаторы тем в каталоге (справочно): " + topics.map(function (topic) { return topic.id; }).join(", ") + ".");
    }
    return { ok: true, text: lines.join("\n"), studySelection: buildStudySelection(context, catalogIndex) };
  }

  // Decide what "Practice current lesson" / "Mixed Review" does to the form. The
  // learner's edits always win:
  // - empty form: fill the text and select the default format and length;
  // - the text is still exactly what was prepared before: refresh it (a no-op when
  //   nothing changed) and leave the chosen format and length alone;
  // - anything else was typed or edited by the learner: change nothing.
  // input.mode is "practice" (default) or "mixed". A mixed plan also carries the
  // explicit intent (topic ids and a visible summary) to send with the request.
  function planFormUpdate(input) {
    const source = input && typeof input === "object" ? input : {};
    const mixedMode = source.mode === "mixed";
    const request = mixedMode
      ? buildMixedReviewRequest(source.context, source.catalogIndex)
      : buildPracticeRequest(source.context, source.catalogIndex);
    if (!request.ok) {
      return { action: "refused", reason: request.reason, ...(request.message ? { message: request.message } : {}) };
    }
    const intent = mixedMode ? { intent: request.intent } : { studySelection: request.studySelection };
    const text = String(source.text || "");
    if (text.trim() === "") {
      return { action: "fill", text: request.text, setFormat: true, ...intent };
    }
    if (typeof source.lastPreparedText === "string" && text === source.lastPreparedText) {
      return text === request.text
        ? { action: "unchanged", text: request.text, ...intent }
        : { action: "fill", text: request.text, setFormat: false, ...intent };
    }
    return { action: "kept", text: text };
  }

  // ---------------------------------------------------------------------------
  // Mixed Review: the saved selection of the current lesson plus earlier topics.
  // Only standalone `target` topics can be drilled; supporting words and usage rules
  // are context. Eligibility needs a target on each side.
  // ---------------------------------------------------------------------------

  const MIXED_CURRENT_COUNT = 4;
  const MIXED_REVIEW_COUNT = 6;

  function reviewTopics(context, catalogIndex) {
    const ids = context && Array.isArray(context.reviewTopicIds) ? context.reviewTopicIds : [];
    return ids.map(function (id) { return catalogIndex.getTopic(id); }).filter(Boolean);
  }

  function mixedReviewState(context, catalogIndex) {
    if (!context || !catalogIndex) {
      return { ok: false, reason: "unavailable", message: "Учебный контекст недоступен." };
    }
    const lesson = context.currentLesson;
    const current = selectedTopics(context, catalogIndex).filter(function (topic) { return topic.lessonNumber === lesson; });
    const earlier = reviewTopics(context, catalogIndex).filter(function (topic) { return topic.lessonNumber < lesson; });
    const currentTargets = current.filter(function (topic) { return topic.kind === "target"; });
    const reviewTargets = earlier.filter(function (topic) { return topic.kind === "target"; });
    if (currentTargets.length === 0 && reviewTargets.length === 0) {
      return {
        ok: false,
        reason: "targets_required",
        message: "Для смешанного повторения выберите хотя бы одну грамматическую конструкцию из урока " + lesson
          + " и одну из предыдущих уроков. Нажмите «Изменить» и отметьте конструкции. Слова-помощники и правила не считаются самостоятельными целями."
      };
    }
    if (currentTargets.length === 0) {
      return {
        ok: false,
        reason: "current_target_required",
        message: "Для смешанного повторения выберите грамматическую конструкцию из урока " + lesson + ". Нажмите «Изменить». Слова-помощники и правила не считаются самостоятельными целями."
      };
    }
    if (reviewTargets.length === 0) {
      return {
        ok: false,
        reason: "review_target_required",
        message: "Для смешанного повторения выберите конструкцию из предыдущих уроков. Нажмите «Изменить». Слова-помощники и правила не считаются самостоятельными целями."
      };
    }
    return { ok: true, current: current, earlier: earlier, currentTargets: currentTargets, reviewTargets: reviewTargets };
  }

  function topicHeading(topic) {
    return topic.ja || topic.ru;
  }

  // The visible line shown next to the form: exactly which topics will be sent.
  function describeMixedReviewIntent(current, earlier) {
    const heading = function (topic) { return topicHeading(topic) + (topic.kind === "target" ? "" : " (" + (topic.kind === "supporting" ? "слово-помощник" : "правило употребления") + ", только для контекста)"); };
    return  "Смешанное повторение по сохранённым темам. Текущий урок: " + current.map(heading).join(", ")
      +  ". Предыдущие уроки: " + earlier.map(function (topic) { return heading(topic) + " [урок " + topic.lessonNumber + "]"; }).join(", ")
      +  ". В обычном занятии из 10 упражнений: " + MIXED_CURRENT_COUNT +  " упражнения на текущий урок и " + MIXED_REVIEW_COUNT
      + " на предыдущую грамматику в случайном порядке. Если тем больше, чем упражнений, выбирается случайная часть.";
  }

  // The request text for a Mixed Review, and the explicit intent that travels with
  // it. Returns { ok: true, text, intent: { currentTopicIds, reviewTopicIds, summary } }
  // or { ok: false, reason, message }.
  function buildMixedReviewRequest(context, catalogIndex) {
    const state = mixedReviewState(context, catalogIndex);
    if (!state.ok) {
      return state;
    }
    const lesson = context.currentLesson;
    const byKind = function (topics, kind) { return topics.filter(function (topic) { return topic.kind === kind; }); };
    const contextOnly = state.current.concat(state.earlier).filter(function (topic) { return topic.kind !== "target"; });

    const lines = [
      "Смешанное повторение грамматики " + COURSE_NAME + " (второе издание): текущий урок " + lesson + " и ранее изученные темы.",
       "Грамматика текущего урока " + lesson + ": " + byKind(state.current, "target").map(describeTopic).join("; ") + ".",
       "Грамматика предыдущих уроков для повторения: " + byKind(state.earlier, "target").map(function (topic) {
        return topicHeading(topic) + " (урок " + topic.lessonNumber + ")";
      }).join("; ") + "."
    ];
    if (contextOnly.length > 0) {
      lines.push( "Только контекст (включать естественно в предложения, не тренировать изолированно): "
        + contextOnly.map(function (topic) { return topicHeading(topic) + " (урок " + topic.lessonNumber + ")"; }).join("; ") + ".");
    }
    lines.push(
    "Перемешай упражнения: примерно 40% на грамматику текущего урока и 60% на прежние темы. Я должен самостоятельно выбирать конструкцию по смыслу, без подсказок.",
       "Моё место в курсе (сообщаю сам, это не цитата из учебника): " + describeExposure(context)
        + "; сейчас изучаю урок " + lesson + ".",
    "Ограничение уровня: используй грамматику и слова не дальше урока " + lesson + ". Не включай конструкции из следующих уроков.",
      "Используй естественный разговорный японский. Переводы, подсказки и пояснения должны быть на русском языке.",
      "Цель: самостоятельно выбирать подходящую грамматику по смыслу, без подсказок, в повседневных ситуациях.",
       "Идентификаторы тем в каталоге (справочно): " + state.current.concat(state.earlier).map(function (topic) { return topic.id; }).join(", ") + "."
    );
    return {
      ok: true,
      text: lines.join("\n"),
      intent: {
        currentTopicIds: state.current.map(function (topic) { return topic.id; }),
        reviewTopicIds: state.earlier.map(function (topic) { return topic.id; }),
        summary: describeMixedReviewIntent(state.current, state.earlier)
      }
    };
  }

  // Rebuild the visible summary for topic ids restored from a saved episode. Returns
  // null when the catalog cannot describe them, so the caller can say so.
  function describeMixedReviewIds(ids, catalogIndex) {
    if (!ids || !Array.isArray(ids.currentTopicIds) || !Array.isArray(ids.reviewTopicIds) || !catalogIndex) {
      return null;
    }
    const current = ids.currentTopicIds.map(function (id) { return catalogIndex.getTopic(id); });
    const earlier = ids.reviewTopicIds.map(function (id) { return catalogIndex.getTopic(id); });
    if (current.concat(earlier).some(function (topic) { return !topic; })) {
      return null;
    }
    return describeMixedReviewIntent(current, earlier);
  }

  // Does a topic match the picker's search text? Matching is plain substring search
  // over the labels, aliases and id, plus the lesson number. Whitespace is ignored
  // because the textbook headings are spaced differently from how they are typed.
  function topicMatchesSearch(topic, lessonNumber, query) {
    const squash = function (text) { return String(text).toLowerCase().replace(/\s+/g, ""); };
    const needle = squash(query || "");
    if (!needle) {
      return true;
    }
    if (needle === String(lessonNumber)) {
      return true;
    }
    return [topic.ja, topic.ru, topic.id].concat(topic.aliases || [])
      .some(function (text) { return text && squash(text).indexOf(needle) !== -1; });
  }

  const MESSAGES = Object.freeze({
    focusRequired: "Чтобы практиковать текущий урок, нажмите «Изменить» и выберите хотя бы одну тему. Одного номера урока недостаточно.",
    filled: "Запрос готов. При необходимости измените его и нажмите «Создать занятие». Генерация ещё не запускалась.",
    refreshed: "Запрос обновлён для текущего урока. Генерация ещё не запускалась.",
    unchanged: "Запрос для текущего урока уже подготовлен.",
    kept: "В запросе уже есть ваш текст, поэтому он сохранён. Очистите поле, чтобы подготовить новый запрос.",
    reusing: "Сейчас используются параметры сохранённого занятия. Нажмите «Создать», чтобы начать новый запрос.",
    unavailable: "Учебный контекст недоступен.",
    catalogUnavailable: "Не удалось загрузить каталог грамматики. Пока нельзя выбрать темы.",
    saved: "Сохранено. Генерация не запускалась.",
    lessonChanged: "Урок изменён, прежние темы текущего урока сброшены. Выберите темы нового урока. Предыдущие уроки не считаются автоматически освоенными.",
    mixedFilled: "Запрос для смешанного повторения готов. Темы перечислены над полем запроса. Можно изменить текст, затем нажать «Создать занятие». Генерация ещё не запускалась.",
    mixedRefreshed: "Запрос для смешанного повторения обновлён. Генерация ещё не запускалась.",
    mixedUnchanged: "Запрос для смешанного повторения уже готов.",
    handoff: "Запрос подготовлен из тем раздела «Практика». Проверьте его и нажмите «Создать занятие». Генерация ещё не запускалась.",
    handoffInvalid: "Не удалось подготовить запрос: темы из ссылки не найдены в каталоге или относятся к разным урокам. Выберите темы в карточке ниже.",
    notTagged: "Темы в библиотеку сохранены не будут: для этого урока не отмечена ни одна самостоятельная грамматическая тема (слова-помощники и правила сами по себе не считаются).",
    migrated: "Учебный контекст обновлён: предыдущие уроки теперь определяются автоматически, а введённые вами темы сохранены. Нажмите «Изменить» и «Сохранить»."
  });

  function toInteger(value) {
    const text = String(value === undefined || value === null ? "" : value).trim();
    return /^-?\d+$/.test(text) ? Number(text) : NaN;
  }

  // options:
  //   document   the DOM document holding the card (default: global document)
  //   fetchImpl  fetch function (default: global fetch)
  //   form       { getText, setText, getFormat, setFormat, setLength, isBusy, isReusing }
  function createStudyContextController(options) {
    const settings = options && typeof options === "object" ? options : {};
    const doc = settings.document || globalScope.document;
    const fetchImpl = settings.fetchImpl || (typeof fetch === "function" ? fetch.bind(globalScope) : null);
    const form = settings.form || {};

    const el = {
      card: doc.getElementById("studyContextCard"),
      summary: doc.getElementById("studyContextSummary"),
      seedNote: doc.getElementById("studyContextSeedNote"),
      editBtn: doc.getElementById("studyContextEditBtn"),
      practiceBtn: doc.getElementById("studyContextPracticeBtn"),
      mixedBtn: doc.getElementById("studyContextMixedBtn"),
      mixedHint: doc.getElementById("studyContextMixedHint"),
      editor: doc.getElementById("studyContextEditor"),
      lessonInput: doc.getElementById("studyContextLessonInput"),
      searchInput: doc.getElementById("studyContextSearchInput"),
      picker: doc.getElementById("studyContextPicker"),
      previewToggle: doc.getElementById("studyContextPreviewToggle"),
      selectionCount: doc.getElementById("studyContextSelectionCount"),
      focusInput: doc.getElementById("studyContextFocusInput"),
      saveBtn: doc.getElementById("studyContextSaveBtn"),
      cancelBtn: doc.getElementById("studyContextCancelBtn"),
      status: doc.getElementById("studyContextStatus"),
      error: doc.getElementById("studyContextError")
    };

    const state = {
      context: null,
      catalog: null,
      isSeed: false,
      loaded: false,
      // The saved file could not be read. Saving a new context is still allowed (the
      // server keeps a copy of the unreadable file), so the editor stays available.
      recoverable: false,
      saving: false,
      lastPreparedText: null,
      // Ticks in the open editor. They span every lesson; only the ones that fit the
      // lesson typed in the editor are saved, so retyping a lesson number is harmless.
      draftFocus: new Set(),
      draftReview: new Set(),
      pickerBuilt: false
    };

    function setStatus(message) {
      el.status.textContent = message || "";
      el.status.hidden = !message;
    }

    function displayError(error) {
      const code = error && error.errorCode;
      if (code === "STUDY_CONTEXT_CORRUPT") return "Сохранённый учебный контекст повреждён или недоступен.";
      if (code === "STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON") return "Нельзя переносить старую дополнительную тему в новый урок без подтверждения. Выберите тему заново.";
      if (code === "STUDY_CONTEXT_INVALID") return "Некорректные параметры учебного контекста. Проверьте номер урока и выбранные темы.";
      if (code === "STUDY_CONTEXT_WRITE_FAILED") return "Не удалось сохранить учебный контекст. Проверьте доступ к файлу.";
      return "Не удалось получить или сохранить учебный контекст. Проверьте соединение с сервером.";
    }

    function setError(message) {
      el.error.textContent = message || "";
      el.error.hidden = !message;
    }

    function render() {
      const context = state.context;
      el.summary.textContent = context
        ? describeStudyContext(context, state.catalog || indexCatalog(null))
        : MESSAGES.unavailable;
      el.seedNote.hidden = !(context && state.isSeed);
      const ready = Boolean(context && state.catalog && hasSelection(context, state.catalog));
      el.practiceBtn.disabled = !ready;
      const mixed = context && state.catalog ? mixedReviewState(context, state.catalog) : { ok: false, message: "" };
      el.mixedBtn.disabled = !mixed.ok;
      el.mixedHint.textContent = mixed.ok
        ?  "Смешанное повторение: " + MIXED_CURRENT_COUNT +  " из 10 упражнений на текущий урок и " + MIXED_REVIEW_COUNT + " на предыдущую грамматику."
        : mixed.message;
      el.mixedHint.hidden = !el.mixedHint.textContent;
      el.editBtn.disabled = !(state.catalog && (context || state.recoverable));
      if (context && state.catalog && !ready) {
        setStatus(MESSAGES.focusRequired);
      }
    }

    function applyPayload(payload) {
      state.context = payload.studyContext;
      state.isSeed = payload.isSeed === true;
      state.loaded = true;
      state.recoverable = false;
      render();
    }

    async function request(url, method, body) {
      if (!fetchImpl) {
        throw new Error("fetch is unavailable");
      }
      const init = { method: method };
      if (body !== undefined) {
        init.headers = { "Content-Type": "application/json" };
        init.body = JSON.stringify(body);
      }
      const response = await fetchImpl(url, init);
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }
      if (!response.ok || !payload || payload.status !== "ok") {
        const message = payload && payload.message ? payload.message : MESSAGES.unavailable;
        const failure = new Error(message);
        failure.field = payload && payload.field ? payload.field : null;
        failure.errorCode = payload && payload.errorCode ? payload.errorCode : null;
        throw failure;
      }
      return payload;
    }

    async function load() {
      setError("");
      let catalogFailed = false;
      try {
        state.catalog = indexCatalog((await request("/api/minna-catalog", "GET")).catalog);
      } catch (_error) {
        state.catalog = null;
        catalogFailed = true;
      }
      try {
        const payload = await request("/api/study-context", "GET");
        applyPayload(payload);
        if (payload.migratedFromV1) {
          setStatus(MESSAGES.migrated);
        }
      } catch (error) {
        state.context = null;
        state.loaded = true;
        state.recoverable = error.errorCode === "STUDY_CONTEXT_CORRUPT";
        render();
        setError(displayError(error) + (state.recoverable ? " Нажмите «Изменить» и «Сохранить», чтобы восстановить настройки. Копия повреждённого файла сохранена." : ""));
      }
      if (catalogFailed) {
        setError(MESSAGES.catalogUnavailable);
      }
    }

    // ---- topic picker -------------------------------------------------------

    function editorLesson() {
      const lesson = toInteger(el.lessonInput.value);
      return Number.isInteger(lesson) && lesson >= MIN_LESSON && lesson <= MAX_LESSON ? lesson : null;
    }

    function buildPicker() {
      el.picker.textContent = "";
      state.catalog.lessons.forEach(function (lesson) {
        const section = doc.createElement("details");
        section.className = "study-context-lesson";
        section.dataset.lesson = String(lesson.lessonNumber);

        const heading = doc.createElement("summary");
        const count = lesson.topics.length;
        heading.textContent =  "Урок " + lesson.lessonNumber + " \u00B7 "
          + (lesson.status === "verified" ? count + (count === 1 ? " тема" : " тем") : "ещё не проверено");
        section.appendChild(heading);

        if (lesson.status !== "verified") {
          const note = doc.createElement("p");
          note.className = "help-text";
          note.textContent = "Темы этого урока пока не сверены с учебником, поэтому не отображаются.";
          section.appendChild(note);
        }

        lesson.topics.forEach(function (topic) {
          const row = doc.createElement("label");
          row.className = "study-context-topic";
          row.dataset.topicId = topic.id;

          const box = doc.createElement("input");
          box.type = "checkbox";
          box.value = topic.id;
          box.addEventListener("change", function () { onTopicToggled(topic.id, lesson.lessonNumber, box.checked); });
          row.appendChild(box);

          const main = doc.createElement("span");
          main.className = "study-context-topic-label";
          main.textContent = topicLabel(topic);
          row.appendChild(main);

          const kind = doc.createElement("span");
          kind.className = "study-context-topic-kind";
          kind.textContent = KIND_LABELS[topic.kind] || topic.kind;
          row.appendChild(kind);

          if (topic.ja) {
            const meaning = doc.createElement("span");
            meaning.className = "study-context-topic-ru";
            meaning.textContent = topic.ru;
            row.appendChild(meaning);
          }
          section.appendChild(row);
        });
        el.picker.appendChild(section);
      });
      state.pickerBuilt = true;
    }

    function onTopicToggled(topicId, topicLesson, checked) {
      const lesson = editorLesson();
      if (lesson === null) {
        return;
      }
      const target = topicLesson === lesson ? state.draftFocus : topicLesson < lesson ? state.draftReview : null;
      if (!target) {
        return;
      }
      if (checked) {
        target.add(topicId);
      } else {
        target.delete(topicId);
      }
      updateSelectionCount();
    }

    function effectiveSelection() {
      const lesson = editorLesson();
      const focus = [];
      const review = [];
      state.draftFocus.forEach(function (id) {
        const topic = state.catalog.getTopic(id);
        if (topic && topic.lessonNumber === lesson) { focus.push(id); }
      });
      state.draftReview.forEach(function (id) {
        const topic = state.catalog.getTopic(id);
        if (topic && lesson !== null && topic.lessonNumber < lesson) { review.push(id); }
      });
      return { focus: focus, review: review };
    }

    function updateSelectionCount() {
      const selection = effectiveSelection();
      el.selectionCount.textContent = selection.focus.length +  " выбрано для практики, "
        + selection.review.length + " тем из предыдущих уроков оставлено для повторения.";
    }

    // Update the built picker in place (so expanded lessons stay expanded): which
    // lessons are visible, which tick means "practise" or "review", and what a
    // search leaves showing. Later lessons stay disabled previews.
    function refreshPicker() {
      if (!state.pickerBuilt) {
        return;
      }
      const lesson = editorLesson();
      const query = el.searchInput.value;
      const searching = query.trim() !== "";
      const preview = el.previewToggle.checked;

      Array.prototype.forEach.call(el.picker.querySelectorAll("details.study-context-lesson"), function (section) {
        const number = Number(section.dataset.lesson);
        const lessonData = state.catalog.lessons[number - 1];
        const isCurrent = number === lesson;
        const isFuture = lesson !== null && number > lesson;
        let anyMatch = false;

        Array.prototype.forEach.call(section.querySelectorAll(".study-context-topic"), function (row) {
          const topic = state.catalog.getTopic(row.dataset.topicId);
          const match = topicMatchesSearch(topic, number, query);
          const box = row.querySelector("input");
          row.hidden = !match;
          anyMatch = anyMatch || match;
          box.disabled = lesson === null || isFuture;
          box.checked = isCurrent ? state.draftFocus.has(topic.id) : (!isFuture && lesson !== null && state.draftReview.has(topic.id));
          row.classList.toggle("is-review", !isCurrent && !isFuture);
        });

        const shownByLesson = !isFuture || preview;
        const shownBySearch = !searching || anyMatch || (lessonData.topics.length === 0 && topicMatchesSearch({}, number, query));
        section.hidden = !(shownByLesson && shownBySearch);
        section.classList.toggle("is-current", isCurrent);
        section.classList.toggle("is-preview", isFuture);
        if (isCurrent || (searching && anyMatch && !section.hidden)) {
          section.open = true;
        }
      });
      updateSelectionCount();
    }

    // The list is long, so bring the current lesson into view inside the picker.
    function scrollToCurrentLesson() {
      const current = el.picker.querySelector("details.is-current");
      if (current && !current.hidden) {
        el.picker.scrollTop = current.offsetTop;
      }
    }

    function openEditor() {
      if (!state.catalog || (!state.context && !state.recoverable)) {
        return;
      }
      setError("");
      if (!state.pickerBuilt) {
        buildPicker();
      }
      // With an unreadable file there is nothing to start from: the learner fills it in.
      el.lessonInput.value = state.context ? String(state.context.currentLesson) : "";
      el.searchInput.value = "";
      el.previewToggle.checked = false;
      state.draftFocus = new Set(state.context ? state.context.currentFocusTopicIds : []);
      state.draftReview = new Set(state.context ? state.context.reviewTopicIds : []);
      el.focusInput.value = state.context ? formatFocus(state.context.legacyFocusText) : "";
      el.focusInput.placeholder = "Например, тема, которой нет в каталоге";
      Array.prototype.forEach.call(el.picker.querySelectorAll("details"), function (section) { section.open = false; });
      refreshPicker();
      el.editor.hidden = false;
      el.editBtn.hidden = true;
      scrollToCurrentLesson();
      el.lessonInput.focus();
    }

    function closeEditor() {
      el.editor.hidden = true;
      el.editBtn.hidden = false;
    }

    // Changing the lesson never carries the previous lesson's topics along (they no
    // longer fit the lesson, so they are not selected or saved), and it never marks
    // anything completed. Typed free text belongs to the lesson it was typed for.
    function onLessonInputChanged() {
      refreshPicker();
      if (el.searchInput.value.trim() === "") {
        scrollToCurrentLesson();
      }
      if (!state.context) {
        return;
      }
      const lesson = toInteger(el.lessonInput.value);
      if (!Number.isInteger(lesson)) {
        return;
      }
      const savedFocusText = formatFocus(state.context.legacyFocusText);
      if (lesson !== state.context.currentLesson) {
        if (el.focusInput.value === savedFocusText) {
          el.focusInput.value = "";
        }
        setStatus(MESSAGES.lessonChanged);
      } else if (el.focusInput.value.trim() === "") {
        el.focusInput.value = savedFocusText;
        setStatus("");
      }
    }

    async function save() {
      if (state.saving) {
        return;
      }
      setError("");
      const lesson = editorLesson();
      if (lesson === null) {
        setError( "Номер урока должен быть целым числом от " + MIN_LESSON + " to " + MAX_LESSON + ".");
        return;
      }
      const selection = effectiveSelection();
      state.saving = true;
      el.saveBtn.disabled = true;
      try {
        const payload = await request("/api/study-context", "PUT", {
          currentLesson: lesson,
          currentFocusTopicIds: selection.focus,
          reviewTopicIds: selection.review,
          legacyFocusText: parseFocusInput(el.focusInput.value)
        });
        applyPayload(payload);
        closeEditor();
        setError("");
        setStatus(hasSelection(payload.studyContext, state.catalog) ? MESSAGES.saved : MESSAGES.saved + " " + MESSAGES.focusRequired);
      } catch (error) {
        setError(displayError(error));
      } finally {
        state.saving = false;
        el.saveBtn.disabled = false;
      }
    }

    // One preparation path for both shortcuts. mode is "practice" or "mixed".
    // `contextOverride` lets the new learning app hand over a selection without touching the
    // saved Study Context. Returns true when the form was (or already is) prepared.
    function prepareRequest(mode, contextOverride) {
      setError("");
      const mixedMode = mode === "mixed";
      const context = contextOverride || state.context;
      if (!context) {
        setError(MESSAGES.unavailable);
        return false;
      }
      if (!state.catalog) {
        setError(MESSAGES.catalogUnavailable);
        return false;
      }
      if (typeof form.isBusy === "function" && form.isBusy()) {
        return false;
      }
      if (typeof form.isReusing === "function" && form.isReusing()) {
        setStatus(MESSAGES.reusing);
        return false;
      }
      const plan = planFormUpdate({
        mode: mode,
        context: context,
        catalogIndex: state.catalog,
        text: form.getText(),
        lastPreparedText: state.lastPreparedText
      });
      if (plan.action === "refused") {
        setStatus(mixedMode ? plan.message : MESSAGES.focusRequired);
        return false;
      }
      if (plan.action === "kept") {
        setStatus(MESSAGES.kept);
        return false;
      }
      // Mixed Review is an Active Production Drill: it always selects that format, and
      // it attaches the explicit topic intent. A plain practice request drops any intent.
      const ensureMixedFormat = function (alsoLength) {
        if (typeof form.getFormat !== "function" || form.getFormat() !== DEFAULT_PRACTICE_FORMAT) {
          form.setFormat(DEFAULT_PRACTICE_FORMAT);
        }
        if (alsoLength) {
          form.setLength(DEFAULT_PRACTICE_LENGTH);
        }
      };
      // The explicit library tags travel with the request, next to the editable text.
      // A Mixed Review carries its own topic ids instead, so it clears these.
      const setTags = function (selection) {
        if (typeof form.setStudySelection === "function") { form.setStudySelection(selection || null); }
      };
      const tagNote = function (message) {
        return !mixedMode && !plan.studySelection ? message + " " + MESSAGES.notTagged : message;
      };
      if (plan.action === "unchanged") {
        if (mixedMode) {
          ensureMixedFormat(false);
          if (typeof form.setMixedReview === "function") { form.setMixedReview(plan.intent); }
        }
        setTags(mixedMode ? null : plan.studySelection);
        setStatus(tagNote(mixedMode ? MESSAGES.mixedUnchanged : MESSAGES.unchanged));
        return true;
      }
      const wasEmpty = String(form.getText() || "").trim() === "";
      form.setText(plan.text);
      state.lastPreparedText = plan.text;
      if (mixedMode) {
        ensureMixedFormat(plan.setFormat);
        if (typeof form.setMixedReview === "function") { form.setMixedReview(plan.intent); }
      } else {
        if (plan.setFormat) {
          form.setFormat(DEFAULT_PRACTICE_FORMAT);
          form.setLength(DEFAULT_PRACTICE_LENGTH);
        }
        if (typeof form.setMixedReview === "function") { form.setMixedReview(null); }
      }
      setTags(mixedMode ? null : plan.studySelection);
      setStatus(tagNote(mixedMode
        ? (wasEmpty ? MESSAGES.mixedFilled : MESSAGES.mixedRefreshed)
        : (wasEmpty ? MESSAGES.filled : MESSAGES.refreshed)));
      return true;
    }

    // Hand-over from the learning app ("Создать занятие"): the topics the learner chose
    // there prepare the usual editable request and its library tags. Nothing is generated and
    // the saved Study Context is not changed. Topics are validated against the catalog.
    //   { lessonNumber, topicIds }                 an ordinary lesson request
    //   { currentTopicIds, reviewTopicIds }        a Mixed Review
    function prepareFromHandoff(handoff) {
      const data = handoff && typeof handoff === "object" ? handoff : {};
      const mixed = Array.isArray(data.currentTopicIds);
      const currentIds = mixed ? data.currentTopicIds : (Array.isArray(data.topicIds) ? data.topicIds : []);
      const reviewIds = mixed && Array.isArray(data.reviewTopicIds) ? data.reviewTopicIds : [];
      if (!state.catalog) {
        setError(MESSAGES.catalogUnavailable);
        return false;
      }
      const currentTopics = currentIds.map(function (id) { return state.catalog.getTopic(id); });
      const lesson = mixed ? (currentTopics[0] && currentTopics[0].lessonNumber) : data.lessonNumber;
      const usable = currentTopics.length > 0
        && currentTopics.every(function (topic) { return topic && topic.lessonNumber === lesson; })
        && reviewIds.every(function (id) { return state.catalog.getTopic(id); });
      if (!usable) {
        setError(MESSAGES.handoffInvalid);
        return false;
      }
      const prepared = prepareRequest(mixed ? "mixed" : "practice", {
        currentLesson: lesson,
        currentLessonStatus: "studying",
        currentFocusTopicIds: currentIds,
        reviewTopicIds: reviewIds,
        legacyFocusText: [],
        languageForCues: "ru"
      });
      if (prepared) {
        // An ordinary request with no standalone grammar target saves no library tags: say so.
        const untagged = !mixed && !currentTopics.some(function (topic) { return topic.kind === "target"; });
        setStatus(untagged ? MESSAGES.handoff + " " + MESSAGES.notTagged : MESSAGES.handoff);
      }
      return prepared;
    }

    function practiceCurrentLesson() { prepareRequest("practice"); }
    function practiceMixedReview() { prepareRequest("mixed"); }

    el.editBtn.addEventListener("click", openEditor);
    el.cancelBtn.addEventListener("click", function () {
      setError("");
      setStatus("");
      closeEditor();
      render();
    });
    el.saveBtn.addEventListener("click", save);
    el.lessonInput.addEventListener("input", onLessonInputChanged);
    el.searchInput.addEventListener("input", refreshPicker);
    el.previewToggle.addEventListener("change", refreshPicker);
    el.practiceBtn.addEventListener("click", practiceCurrentLesson);
    el.mixedBtn.addEventListener("click", practiceMixedReview);

    return {
      load: load,
      getState: function () { return { context: state.context, isSeed: state.isSeed, lastPreparedText: state.lastPreparedText }; },
      practiceCurrentLesson: practiceCurrentLesson,
      practiceMixedReview: practiceMixedReview,
      prepareFromHandoff: prepareFromHandoff,
      // The visible summary for topic ids restored from a saved episode, or null.
      describeMixedReview: function (ids) { return describeMixedReviewIds(ids, state.catalog); },
      // The visible summary for a study selection restored from a saved episode, or null.
      describeStudySelection: function (selection) { return describeStudySelection(selection, state.catalog); }
    };
  }

  const api = {
    DEFAULT_PRACTICE_FORMAT: DEFAULT_PRACTICE_FORMAT,
    DEFAULT_PRACTICE_LENGTH: DEFAULT_PRACTICE_LENGTH,
    MESSAGES: MESSAGES,
    parseFocusInput: parseFocusInput,
    formatFocus: formatFocus,
    indexCatalog: indexCatalog,
    describeStudyContext: describeStudyContext,
    buildPracticeRequest: buildPracticeRequest,
    buildStudySelection: buildStudySelection,
    describeStudySelection: describeStudySelection,
    mixedReviewState: mixedReviewState,
    buildMixedReviewRequest: buildMixedReviewRequest,
    describeMixedReviewIds: describeMixedReviewIds,
    topicMatchesSearch: topicMatchesSearch,
    planFormUpdate: planFormUpdate,
    createStudyContextController: createStudyContextController
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  globalScope.StudyContext = api;
})(typeof window !== "undefined" ? window : globalThis);
