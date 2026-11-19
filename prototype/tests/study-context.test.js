"use strict";

// Study Context, browser side: the pure helpers, driven by the real catalog data.

const test = require("node:test");
const assert = require("node:assert/strict");

const StudyContext = require("../scripts/study-context.js");
const catalogData = require("../../server/data/minna-catalog.json");

const TARA = "\uFF5E\u305F\u3089";
const TEMO = "\uFF5E\u3066\u3082";
const MOSHI = "\u3082\u3057";

const catalog = StudyContext.indexCatalog(catalogData);

function context(overrides) {
  return {
    schemaVersion: 2,
    course: "minna_no_nihongo_2nd",
    currentLesson: 25,
    currentLessonStatus: "studying",
    currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
    reviewTopicIds: [],
    legacyFocusText: [],
    languageForCues: "ru",
    ...overrides
  };
}

test("the card summary shows course, lesson, status, selected topics and the review count", () => {
  assert.equal(
    StudyContext.describeStudyContext(context(), catalog),
    `Minna no Nihongo \u00B7 Lesson 25 (studying) \u00B7 ${TARA}, ${TEMO}`
  );
  assert.equal(
    StudyContext.describeStudyContext(context({ currentFocusTopicIds: [], legacyFocusText: ["my own"], reviewTopicIds: ["mn-3-1"] }), catalog),
    "Minna no Nihongo \u00B7 Lesson 25 (studying) \u00B7 my own \u00B7 Review: 1 topic"
  );
  assert.equal(
    StudyContext.describeStudyContext(context({ currentFocusTopicIds: [] }), catalog),
    "Minna no Nihongo \u00B7 Lesson 25 (studying) \u00B7 no topics selected"
  );
});

test("typed focus is split mechanically on commas, slashes and new lines, with nothing recognised or added", () => {
  assert.deepEqual(StudyContext.parseFocusInput(`${TARA}, ${TEMO}`), [TARA, TEMO]);
  assert.deepEqual(StudyContext.parseFocusInput(`${TARA} / ${TEMO}`), [TARA, TEMO]);
  assert.deepEqual(StudyContext.parseFocusInput(`${TARA}\u3001${TEMO}\n  `), [TARA, TEMO]);
  assert.deepEqual(StudyContext.parseFocusInput("  "), []);
  assert.deepEqual(StudyContext.parseFocusInput("any   words\tI type"), ["any words I type"]);
});

test("the prepared request lists the selected targets, the derived exposure, the limit and that it is not a textbook excerpt", () => {
  const result = StudyContext.buildPracticeRequest(context(), catalog);
  assert.equal(result.ok, true);
  const text = result.text;
  assert.match(text, /lesson 25/);
  assert.ok(text.includes(`Grammar targets to practise: ${TARA} (`));
  assert.ok(text.includes(`${TEMO} (`));
  assert.match(text, /lessons 1\u201324 encountered, not necessarily mastered; currently studying lesson 25/);
  assert.match(text, /lessons up to 25 only, and do not use structures from later lessons/);
  assert.match(text, /my own report, not a textbook excerpt/);
  assert.match(text, /Russian for meanings, cues and explanations/);
  assert.match(text, /Goal: speak and understand/);
  assert.match(text, /Catalog topic ids \(reference\): mn-25-tara, mn-25-temo\./);
  // No supporting or usage-rule section when none was ticked.
  assert.equal(/Supporting words|Usage rules|No stand-alone/.test(text), false);
  // It never claims mastery or completion, never names a later lesson, never names a default level.
  assert.equal(/master(?!ed\b)|completed|finished/i.test(text), false);
  assert.equal(/lesson 2[6-9]|lesson [3-5]\d/.test(text), false);
  assert.equal(/genki/i.test(text), false);
});

test("supporting words and usage rules are kept apart from targets and never framed as stand-alone drills", () => {
  const all = StudyContext.buildPracticeRequest(
    context({ currentFocusTopicIds: ["mn-25-tara", "mn-25-temo", "mn-25-moshi", "mn-25-subordinate-subject"] }),
    catalog
  ).text;
  const targets = all.split("\n").find((line) => line.startsWith("Grammar targets"));
  const supporting = all.split("\n").find((line) => line.startsWith("Supporting words"));
  const rules = all.split("\n").find((line) => line.startsWith("Usage rules"));
  assert.ok(targets.includes(TARA) && targets.includes(TEMO) && !targets.includes(MOSHI));
  assert.ok(supporting.includes(MOSHI) && /never make them a stand-alone drill/.test(supporting));
  assert.ok(rules && /do not drill them as isolated items/.test(rules));

  // Selecting only a supporting word still prepares a request, and says so plainly.
  const alone = StudyContext.buildPracticeRequest(context({ currentFocusTopicIds: ["mn-25-moshi"] }), catalog).text;
  assert.equal(alone.includes("Grammar targets to practise"), false);
  assert.ok(alone.includes(MOSHI));
  assert.match(alone, /No stand-alone grammar target is selected/);
});

test("the pedagogical kind comes from the catalog data, never from guessing at the text", () => {
  const custom = StudyContext.indexCatalog({
    lessons: [{
      lessonNumber: 1,
      status: "verified",
      topics: [{ id: "mn-1-x", ja: MOSHI, ru: "метка", kind: "target" }]
    }]
  });
  const text = StudyContext.buildPracticeRequest(
    context({ currentLesson: 1, currentFocusTopicIds: ["mn-1-x"] }),
    custom
  ).text;
  assert.ok(text.includes(`Grammar targets to practise: ${MOSHI}`), "a topic the data calls a target is a target");
  assert.equal(text.includes("Supporting words"), false);
});

test("typed free text is passed through as the learner's own focus and nothing is added for it", () => {
  const japanese = /[\u3040-\u30FF\u4E00-\u9FFF\uFF5E]/g;
  for (const lesson of [1, 2, 10, 24, 25, 26, 37, 50]) {
    const text = StudyContext.buildPracticeRequest(
      context({ currentLesson: lesson, currentFocusTopicIds: [], legacyFocusText: ["learner typed focus"] }),
      catalog
    ).text;
    assert.deepEqual(text.match(japanese) || [], [], `lesson ${lesson} must not add Japanese grammar`);
    assert.ok(text.includes("Other focus I typed myself: learner typed focus."));
    assert.ok(text.includes(`lessons up to ${lesson} only`));
    assert.equal(text.includes("Catalog topic ids"), false);
  }
});

test("exposure wording is derived from the lesson number and truthful at the edges", () => {
  const request = (lesson) => StudyContext.buildPracticeRequest(
    context({ currentLesson: lesson, currentFocusTopicIds: [], legacyFocusText: ["x"] }),
    catalog
  ).text;
  assert.match(request(1), /no earlier lessons; currently studying lesson 1/);
  assert.match(request(2), /lesson 1 encountered, not necessarily mastered; currently studying lesson 2/);
  assert.match(request(26), /lessons 1\u201325 encountered, not necessarily mastered; currently studying lesson 26/);
});

test("without a usable selection there is no request: the lesson shortcut asks for one", () => {
  assert.deepEqual(
    StudyContext.buildPracticeRequest(context({ currentFocusTopicIds: [] }), catalog),
    { ok: false, reason: "focus_required" }
  );
  // Ids the catalog does not know are ignored, so they cannot produce an empty-looking request.
  assert.deepEqual(
    StudyContext.buildPracticeRequest(context({ currentFocusTopicIds: ["mn-25-unknown"] }), catalog),
    { ok: false, reason: "focus_required" }
  );
  assert.deepEqual(StudyContext.buildPracticeRequest(null, catalog), { ok: false, reason: "focus_required" });
  assert.deepEqual(
    StudyContext.planFormUpdate({ context: context({ currentFocusTopicIds: [] }), catalogIndex: catalog, text: "" }),
    { action: "refused", reason: "focus_required" }
  );
});

test("planFormUpdate: an empty form is filled with the default format; unedited prepared text is refreshed; edits are kept", () => {
  const prepared = StudyContext.buildPracticeRequest(context(), catalog).text;
  const plan = (overrides) => StudyContext.planFormUpdate({ catalogIndex: catalog, context: context(), ...overrides });

  assert.deepEqual(plan({ text: "   " }), { action: "fill", text: prepared, setFormat: true });

  // Clicking again with the prepared text untouched adds nothing.
  assert.deepEqual(plan({ text: prepared, lastPreparedText: prepared }), { action: "unchanged", text: prepared });

  // The selection changed and the text is still the old prepared one: it is replaced, the format is left alone.
  const changed = context({ currentFocusTopicIds: ["mn-25-tara"] });
  const refreshed = plan({ context: changed, text: prepared, lastPreparedText: prepared });
  assert.equal(refreshed.action, "fill");
  assert.equal(refreshed.setFormat, false);
  assert.equal(refreshed.text.includes(TEMO), false);

  // Anything else was written or edited by the learner and wins.
  assert.deepEqual(
    plan({ context: changed, text: `${prepared}\nMy own extra line.`, lastPreparedText: prepared }),
    { action: "kept", text: `${prepared}\nMy own extra line.` }
  );
  assert.equal(plan({ context: changed, text: "Ordering coffee.", lastPreparedText: null }).action, "kept");
});

test("repeated preparation never stacks the request twice", () => {
  const prepared = StudyContext.buildPracticeRequest(context(), catalog).text;
  let text = "";
  let last = null;
  for (let click = 0; click < 4; click += 1) {
    const plan = StudyContext.planFormUpdate({ context: context(), catalogIndex: catalog, text, lastPreparedText: last });
    if (plan.action === "fill") {
      text = plan.text;
      last = plan.text;
    }
  }
  assert.equal(text, prepared);
  assert.equal(text.split("Practice my current").length - 1, 1);
});

test("picker search matches labels, aliases, ids and the lesson number, and matches everything when empty", () => {
  const tara = catalog.getTopic("mn-25-tara");
  assert.equal(StudyContext.topicMatchesSearch(tara, 25, ""), true);
  assert.equal(StudyContext.topicMatchesSearch(tara, 25, "  "), true);
  assert.equal(StudyContext.topicMatchesSearch(tara, 25, "\u305F\u3089"), true);
  assert.equal(StudyContext.topicMatchesSearch(tara, 25, "mn-25-tara"), true);
  assert.equal(StudyContext.topicMatchesSearch(tara, 25, "25"), true);
  assert.equal(StudyContext.topicMatchesSearch(tara, 25, "\u3066\u3082"), false);
  // The book's headings are spaced differently from how they are typed.
  const koto = catalog.getTopic("mn-19-koto-ga-arimasu");
  assert.equal(StudyContext.topicMatchesSearch(koto, 19, "\u3053\u3068\u304C\u3042\u308A\u307E\u3059"), true);
  assert.equal(StudyContext.topicMatchesSearch(koto, 19, "\u3053\u3068\u304C \u3042\u308A\u307E\u3059"), true);
});
