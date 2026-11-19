"use strict";

// Study Context v1, browser side: the pure helpers.

const test = require("node:test");
const assert = require("node:assert/strict");

const StudyContext = require("../scripts/study-context.js");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";

function context(overrides) {
  return {
    schemaVersion: 1,
    course: "minna_no_nihongo_2nd",
    currentLesson: 25,
    currentLessonStatus: "studying",
    encounteredThrough: 24,
    currentGrammarFocus: [TARA, TEMO],
    languageForCues: "ru",
    ...overrides
  };
}

test("the card summary shows course, lesson, status and focus", () => {
  assert.equal(StudyContext.describeStudyContext(context()), `Minna no Nihongo \u00B7 Lesson 25 (studying) \u00B7 ${TARA} / ${TEMO}`);
  assert.equal(
    StudyContext.describeStudyContext(context({ currentGrammarFocus: [] })),
    "Minna no Nihongo \u00B7 Lesson 25 (studying) \u00B7 no grammar focus set"
  );
});

test("focus input is split mechanically on commas, slashes and new lines, with nothing recognised or added", () => {
  assert.deepEqual(StudyContext.parseFocusInput(`${TARA}, ${TEMO}`), [TARA, TEMO]);
  assert.deepEqual(StudyContext.parseFocusInput(`${TARA} / ${TEMO}`), [TARA, TEMO]);
  assert.deepEqual(StudyContext.parseFocusInput(`${TARA}\u3001${TEMO}\n  `), [TARA, TEMO]);
  assert.deepEqual(StudyContext.parseFocusInput("  "), []);
  assert.deepEqual(StudyContext.parseFocusInput("any   words\tI type"), ["any words I type"]);
});

test("the prepared request states the focus, the encountered range, the limit and that it is not a textbook excerpt", () => {
  const result = StudyContext.buildPracticeRequest(context());
  assert.equal(result.ok, true);
  const text = result.text;
  assert.match(text, /lesson 25/);
  assert.ok(text.includes(`Grammar focus: ${TARA}, ${TEMO}.`));
  assert.match(text, /lessons 1\u201324 encountered, not necessarily mastered; currently studying lesson 25/);
  assert.match(text, /lessons up to 25 only, and do not use structures from later lessons/);
  assert.match(text, /my own report, not a textbook excerpt/);
  assert.match(text, /Russian for meanings, cues and explanations/);
  assert.match(text, /Goal: speak and understand/);
  // It never claims mastery or completion, never names a later lesson, never names a default level.
  assert.equal(/master(?!ed\b)|completed|finished/i.test(text), false);
  assert.equal(/lesson 2[6-9]|lesson [3-5]\d/.test(text), false);
  assert.equal(/genki/i.test(text), false);
});

test("the request only ever contains the focus the learner typed: no grammar is added for any lesson number", () => {
  const japanese = /[\u3040-\u30FF\u4E00-\u9FFF\uFF5E]/g;
  for (const lesson of [1, 2, 10, 24, 25, 26, 37, 50]) {
    const focus = ["learner typed focus"];
    const text = StudyContext.buildPracticeRequest(context({ currentLesson: lesson, encounteredThrough: lesson - 1, currentGrammarFocus: focus })).text;
    assert.deepEqual(text.match(japanese) || [], [], `lesson ${lesson} must not add Japanese grammar`);
    assert.ok(text.includes("Grammar focus: learner typed focus."));
    assert.ok(text.includes(`lessons up to ${lesson} only`));
  }
});

test("the encountered wording is truthful at the edges", () => {
  assert.match(
    StudyContext.buildPracticeRequest(context({ currentLesson: 1, encounteredThrough: 0 })).text,
    /no earlier lessons recorded as encountered; currently studying lesson 1/
  );
  assert.match(
    StudyContext.buildPracticeRequest(context({ currentLesson: 2, encounteredThrough: 1 })).text,
    /lesson 1 encountered, not necessarily mastered/
  );
  // A lesson moved forward without moving 'encountered' says exactly what was recorded.
  assert.match(
    StudyContext.buildPracticeRequest(context({ currentLesson: 26, encounteredThrough: 24 })).text,
    /lessons 1\u201324 encountered, not necessarily mastered; currently studying lesson 26/
  );
});

test("without a focus there is no request: the lesson shortcut asks for one", () => {
  assert.deepEqual(StudyContext.buildPracticeRequest(context({ currentGrammarFocus: [] })), { ok: false, reason: "focus_required" });
  assert.deepEqual(StudyContext.buildPracticeRequest(null), { ok: false, reason: "focus_required" });
  assert.deepEqual(StudyContext.planFormUpdate({ context: context({ currentGrammarFocus: [] }), text: "" }), {
    action: "refused",
    reason: "focus_required"
  });
});

test("planFormUpdate: an empty form is filled with the default format; unedited prepared text is refreshed; edits are kept", () => {
  const prepared = StudyContext.buildPracticeRequest(context()).text;

  assert.deepEqual(StudyContext.planFormUpdate({ context: context(), text: "   " }), { action: "fill", text: prepared, setFormat: true });

  // Clicking again with the prepared text untouched adds nothing.
  assert.deepEqual(
    StudyContext.planFormUpdate({ context: context(), text: prepared, lastPreparedText: prepared }),
    { action: "unchanged", text: prepared }
  );

  // The lesson changed and the text is still the old prepared one: it is replaced, the format is left alone.
  const moved = context({ currentLesson: 26, encounteredThrough: 25, currentGrammarFocus: ["new focus"] });
  const refreshed = StudyContext.planFormUpdate({ context: moved, text: prepared, lastPreparedText: prepared });
  assert.equal(refreshed.action, "fill");
  assert.equal(refreshed.setFormat, false);
  assert.match(refreshed.text, /lesson 26/);
  assert.equal(refreshed.text.includes(TARA), false);

  // Anything else was written or edited by the learner and wins.
  assert.deepEqual(
    StudyContext.planFormUpdate({ context: moved, text: `${prepared}\nMy own extra line.`, lastPreparedText: prepared }),
    { action: "kept", text: `${prepared}\nMy own extra line.` }
  );
  assert.equal(StudyContext.planFormUpdate({ context: moved, text: "Ordering coffee.", lastPreparedText: null }).action, "kept");
});

test("repeated preparation never stacks the request twice", () => {
  const prepared = StudyContext.buildPracticeRequest(context()).text;
  let text = "";
  let last = null;
  for (let click = 0; click < 4; click += 1) {
    const plan = StudyContext.planFormUpdate({ context: context(), text, lastPreparedText: last });
    if (plan.action === "fill") {
      text = plan.text;
      last = plan.text;
    }
  }
  assert.equal(text, prepared);
  assert.equal(text.split("Practice my current").length - 1, 1);
});
