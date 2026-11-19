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
    supporting: "supporting word",
    usage_rule: "usage rule"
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
    return COURSE_NAME + " \u00B7 Lesson " + context.currentLesson + " (" + context.currentLessonStatus + ") \u00B7 "
      + (labels.length > 0 ? labels.join(", ") : "no topics selected")
      + (reviewCount > 0 ? " \u00B7 Review: " + reviewCount + (reviewCount === 1 ? " topic" : " topics") : "");
  }

  // Prior exposure is derived from the lesson number. It is never stored and never
  // means mastery.
  function describeExposure(context) {
    const through = context.currentLesson - 1;
    if (through < 1) {
      return "no earlier lessons";
    }
    return (through === 1 ? "lesson 1" : "lessons 1\u2013" + through) + " encountered, not necessarily mastered";
  }

  function describeTopic(topic) {
    const label = topic.ja ? topic.ja + " (" + topic.ru + ")" : topic.ru;
    return topic.hint ? label + " \u2014 " + topic.hint : label;
  }

  // The request text for the existing form. Format-neutral on purpose, so switching
  // the practice format never needs the text to change. Targets, supporting words
  // and usage rules are listed separately so that a supporting word or a usage rule
  // is never turned into a stand-alone drill. Returns { ok: true, text } or
  // { ok: false, reason: "focus_required" }.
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

    const lines = ["Practice my current " + COURSE_NAME + " lesson (2nd edition): lesson " + lesson + "."];
    if (targets.length > 0) {
      lines.push("Grammar targets to practise: " + targets.map(describeTopic).join("; ") + ".");
    }
    if (supporting.length > 0) {
      lines.push("Supporting words (use them naturally inside complete sentences; never make them a stand-alone drill): "
        + supporting.map(describeTopic).join("; ") + ".");
    }
    if (rules.length > 0) {
      lines.push("Usage rules (show them in natural complete sentences; do not drill them as isolated items): "
        + rules.map(describeTopic).join("; ") + ".");
    }
    if (typed.length > 0) {
      lines.push("Other focus I typed myself: " + typed.join(", ") + ".");
    }
    if (targets.length === 0 && typed.length === 0) {
      lines.push("No stand-alone grammar target is selected, so build natural sentences around the items above instead of drilling any of them on its own.");
    }
    lines.push(
      "My course position (my own report, not a textbook excerpt): " + describeExposure(context)
        + "; currently studying lesson " + lesson + ".",
      "Scope: use grammar and vocabulary from lessons up to " + lesson
        + " only, and do not use structures from later lessons. Outside the focus, prefer grammar I already know from the earlier lessons.",
      "Use natural, everyday spoken Japanese, and Russian for meanings, cues and explanations wherever the format supports it.",
      "Goal: speak and understand the focus grammar fluently in everyday situations."
    );
    if (topics.length > 0) {
      lines.push("Catalog topic ids (reference): " + topics.map(function (topic) { return topic.id; }).join(", ") + ".");
    }
    return { ok: true, text: lines.join("\n") };
  }

  // Decide what "Practice current lesson" does to the form. The learner's edits
  // always win:
  // - empty form: fill the text and select the default format and length;
  // - the text is still exactly what was prepared before: refresh it (a no-op when
  //   nothing changed) and leave the chosen format and length alone;
  // - anything else was typed or edited by the learner: change nothing.
  function planFormUpdate(input) {
    const source = input && typeof input === "object" ? input : {};
    const request = buildPracticeRequest(source.context, source.catalogIndex);
    if (!request.ok) {
      return { action: "refused", reason: request.reason };
    }
    const text = String(source.text || "");
    if (text.trim() === "") {
      return { action: "fill", text: request.text, setFormat: true };
    }
    if (typeof source.lastPreparedText === "string" && text === source.lastPreparedText) {
      return text === request.text
        ? { action: "unchanged", text: request.text }
        : { action: "fill", text: request.text, setFormat: false };
    }
    return { action: "kept", text: text };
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
    focusRequired: "Select at least one topic of the current lesson (press Edit) to use the lesson shortcut. A lesson number alone does not say what to practise.",
    filled: "Request prepared below. Edit it if you like, then press Generate Episode. Nothing has been generated yet.",
    refreshed: "Request updated for the current lesson. Nothing has been generated yet.",
    unchanged: "The request is already prepared for the current lesson.",
    kept: "Your request already has text, so it was left as you wrote it. Clear the field to prepare the current lesson again.",
    reusing: "You are reusing a saved episode's inputs. Press New to start a fresh request first.",
    unavailable: "Study context is unavailable.",
    catalogUnavailable: "The topic catalog could not be loaded, so topics cannot be picked right now.",
    saved: "Saved. Nothing has been generated.",
    lessonChanged: "The lesson changed, so the previous lesson's topics are no longer selected. Pick this lesson's topics. Earlier lessons are not marked as completed or mastered.",
    migrated: "Your saved study context was upgraded: \"lessons encountered\" is now derived from the current lesson, and your typed focus was kept (exact matches became topics). Press Edit and Save to store it."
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
        setError(error.message + (state.recoverable ? " Press Edit and Save to replace it; a copy of the unreadable file is kept." : ""));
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
        heading.textContent = "Lesson " + lesson.lessonNumber + " \u00B7 "
          + (lesson.status === "verified" ? count + (count === 1 ? " topic" : " topics") : "not yet verified");
        section.appendChild(heading);

        if (lesson.status !== "verified") {
          const note = doc.createElement("p");
          note.className = "help-text";
          note.textContent = "The topics of this lesson have not been verified against the textbook yet, so none are listed.";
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
      el.selectionCount.textContent = selection.focus.length + " selected for practice, "
        + selection.review.length + " earlier " + (selection.review.length === 1 ? "topic" : "topics") + " kept for review.";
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
      el.focusInput.placeholder = "e.g. something you want to practise that is not listed";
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
        setError("The lesson must be a whole number from " + MIN_LESSON + " to " + MAX_LESSON + ".");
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
        setError(error.message);
      } finally {
        state.saving = false;
        el.saveBtn.disabled = false;
      }
    }

    function practiceCurrentLesson() {
      setError("");
      if (!state.context) {
        setError(MESSAGES.unavailable);
        return;
      }
      if (!state.catalog) {
        setError(MESSAGES.catalogUnavailable);
        return;
      }
      if (typeof form.isBusy === "function" && form.isBusy()) {
        return;
      }
      if (typeof form.isReusing === "function" && form.isReusing()) {
        setStatus(MESSAGES.reusing);
        return;
      }
      const plan = planFormUpdate({
        context: state.context,
        catalogIndex: state.catalog,
        text: form.getText(),
        lastPreparedText: state.lastPreparedText
      });
      if (plan.action === "refused") {
        setStatus(MESSAGES.focusRequired);
        return;
      }
      if (plan.action === "kept") {
        setStatus(MESSAGES.kept);
        return;
      }
      if (plan.action === "unchanged") {
        setStatus(MESSAGES.unchanged);
        return;
      }
      const wasEmpty = String(form.getText() || "").trim() === "";
      form.setText(plan.text);
      state.lastPreparedText = plan.text;
      if (plan.setFormat) {
        form.setFormat(DEFAULT_PRACTICE_FORMAT);
        form.setLength(DEFAULT_PRACTICE_LENGTH);
      }
      setStatus(wasEmpty ? MESSAGES.filled : MESSAGES.refreshed);
    }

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

    return {
      load: load,
      getState: function () { return { context: state.context, isSeed: state.isSeed, lastPreparedText: state.lastPreparedText }; },
      practiceCurrentLesson: practiceCurrentLesson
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
    topicMatchesSearch: topicMatchesSearch,
    planFormUpdate: planFormUpdate,
    createStudyContextController: createStudyContextController
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  globalScope.StudyContext = api;
})(typeof window !== "undefined" ? window : globalThis);
