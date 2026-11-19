"use strict";

// Study Context v1, browser side.
//
// A small card on the Generate Episode page that shows where the learner is in the
// Minna no Nihongo course, lets them edit it, and PREPARES the existing generate
// form from it. Everything here is explicit and inspectable:
//
// - "Practice current lesson" only fills the visible, editable request text (and
//   selects Active Production Drill at Normal length when the form is empty). It
//   never calls the generation API; the learner still presses Generate.
// - The prepared text is ordinary request text in the existing form. Nothing is
//   injected into requests the learner did not prepare.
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

  // Focus items are separated by commas, Japanese commas, semicolons, slashes or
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

  // "Minna no Nihongo · Lesson 25 (studying) · ～たら / ～ても"
  function describeStudyContext(context) {
    if (!context) {
      return "";
    }
    const focus = formatFocus(context.currentGrammarFocus);
    return COURSE_NAME + " \u00B7 Lesson " + context.currentLesson + " (" + context.currentLessonStatus + ") \u00B7 "
      + (focus || "no grammar focus set");
  }

  function describeEncountered(context) {
    const through = context.encounteredThrough;
    if (!through) {
      return "no earlier lessons recorded as encountered";
    }
    return (through === 1 ? "lesson 1" : "lessons 1\u2013" + through) + " encountered, not necessarily mastered";
  }

  // The request text for the existing form. Format-neutral on purpose, so switching
  // the practice format never needs the text to change. Returns
  // { ok: true, text } or { ok: false, reason: "focus_required" }.
  function buildPracticeRequest(context) {
    if (!context || !Array.isArray(context.currentGrammarFocus) || context.currentGrammarFocus.length === 0) {
      return { ok: false, reason: "focus_required" };
    }
    const lesson = context.currentLesson;
    const lines = [
      "Practice my current " + COURSE_NAME + " lesson (2nd edition): lesson " + lesson + ".",
      "Grammar focus: " + context.currentGrammarFocus.join(", ") + ".",
      "My course position (my own report, not a textbook excerpt): " + describeEncountered(context)
        + "; currently studying lesson " + lesson + ".",
      "Scope: use grammar and vocabulary from lessons up to " + lesson
        + " only, and do not use structures from later lessons. Outside the focus, prefer grammar I already know from the earlier lessons.",
      "Use natural, everyday spoken Japanese, and Russian for meanings, cues and explanations wherever the format supports it.",
      "Goal: speak and understand the focus grammar fluently in everyday situations."
    ];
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
    const request = buildPracticeRequest(source.context);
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

  const MESSAGES = Object.freeze({
    focusRequired: "Add a grammar focus for this lesson to use the lesson shortcut. A lesson number alone does not say what to practise.",
    filled: "Request prepared below. Edit it if you like, then press Generate Episode. Nothing has been generated yet.",
    refreshed: "Request updated for the current lesson. Nothing has been generated yet.",
    unchanged: "The request is already prepared for the current lesson.",
    kept: "Your request already has text, so it was left as you wrote it. Clear the field to prepare the current lesson again.",
    reusing: "You are reusing a saved episode's inputs. Press New to start a fresh request first.",
    unavailable: "Study context is unavailable.",
    saved: "Saved. Nothing has been generated.",
    lessonChanged: "The lesson changed, so the grammar focus was cleared. Enter this lesson's focus. Earlier lessons are not marked as completed or mastered."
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
      encounteredInput: doc.getElementById("studyContextEncounteredInput"),
      focusInput: doc.getElementById("studyContextFocusInput"),
      saveBtn: doc.getElementById("studyContextSaveBtn"),
      cancelBtn: doc.getElementById("studyContextCancelBtn"),
      status: doc.getElementById("studyContextStatus"),
      error: doc.getElementById("studyContextError")
    };

    const state = {
      context: null,
      isSeed: false,
      loaded: false,
      // The saved file could not be read. Saving a new context is still allowed (the
      // server keeps a copy of the unreadable file), so the editor stays available.
      recoverable: false,
      saving: false,
      lastPreparedText: null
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
      el.summary.textContent = context ? describeStudyContext(context) : MESSAGES.unavailable;
      el.seedNote.hidden = !(context && state.isSeed);
      const hasFocus = Boolean(context && context.currentGrammarFocus.length > 0);
      el.practiceBtn.disabled = !context || !hasFocus;
      el.editBtn.disabled = !context && !state.recoverable;
      if (context && !hasFocus) {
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

    async function request(method, body) {
      if (!fetchImpl) {
        throw new Error("fetch is unavailable");
      }
      const init = { method: method };
      if (body !== undefined) {
        init.headers = { "Content-Type": "application/json" };
        init.body = JSON.stringify(body);
      }
      const response = await fetchImpl("/api/study-context", init);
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
      try {
        applyPayload(await request("GET"));
      } catch (error) {
        state.context = null;
        state.loaded = true;
        state.recoverable = error.errorCode === "STUDY_CONTEXT_CORRUPT";
        render();
        setError(error.message + (state.recoverable ? " Press Edit and Save to replace it; a copy of the unreadable file is kept." : ""));
      }
    }

    function openEditor() {
      if (!state.context && !state.recoverable) {
        return;
      }
      setError("");
      // With an unreadable file there is nothing to start from: the learner fills it in.
      el.lessonInput.value = state.context ? String(state.context.currentLesson) : "";
      el.encounteredInput.value = state.context ? String(state.context.encounteredThrough) : "";
      el.focusInput.value = state.context ? formatFocus(state.context.currentGrammarFocus) : "";
      el.focusInput.placeholder = "e.g. a grammar point you are studying";
      el.editor.hidden = false;
      el.editBtn.hidden = true;
      el.lessonInput.focus();
    }

    function closeEditor() {
      el.editor.hidden = true;
      el.editBtn.hidden = false;
    }

    // Changing the lesson never carries the previous lesson's focus along, and it
    // never marks anything completed. "Encountered" is left exactly as typed (editing
    // a lesson digit by digit passes through other numbers); Save checks it against
    // the lesson and says what to fix.
    function onLessonInputChanged() {
      if (!state.context) {
        return;
      }
      const lesson = toInteger(el.lessonInput.value);
      if (!Number.isInteger(lesson)) {
        return;
      }
      const savedFocusText = formatFocus(state.context.currentGrammarFocus);
      if (lesson !== state.context.currentLesson) {
        if (el.focusInput.value === savedFocusText) {
          el.focusInput.value = "";
        }
        el.focusInput.placeholder = "Enter the grammar focus for lesson " + lesson;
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
      const lesson = toInteger(el.lessonInput.value);
      const encountered = toInteger(el.encounteredInput.value);
      if (!Number.isInteger(lesson) || lesson < MIN_LESSON || lesson > MAX_LESSON) {
        setError("The lesson must be a whole number from " + MIN_LESSON + " to " + MAX_LESSON + ".");
        return;
      }
      if (!Number.isInteger(encountered) || encountered < 0 || encountered >= lesson) {
        setError("Lessons encountered must be a whole number from 0 to " + (lesson - 1) + ".");
        return;
      }
      state.saving = true;
      el.saveBtn.disabled = true;
      try {
        const payload = await request("PUT", {
          currentLesson: lesson,
          encounteredThrough: encountered,
          currentGrammarFocus: parseFocusInput(el.focusInput.value)
        });
        applyPayload(payload);
        closeEditor();
        setError("");
        setStatus(payload.studyContext.currentGrammarFocus.length > 0 ? MESSAGES.saved : MESSAGES.saved + " " + MESSAGES.focusRequired);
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
      if (typeof form.isBusy === "function" && form.isBusy()) {
        return;
      }
      if (typeof form.isReusing === "function" && form.isReusing()) {
        setStatus(MESSAGES.reusing);
        return;
      }
      const plan = planFormUpdate({
        context: state.context,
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
    describeStudyContext: describeStudyContext,
    buildPracticeRequest: buildPracticeRequest,
    planFormUpdate: planFormUpdate,
    createStudyContextController: createStudyContextController
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  globalScope.StudyContext = api;
})(typeof window !== "undefined" ? window : globalThis);
