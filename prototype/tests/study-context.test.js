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
  const tags = StudyContext.buildStudySelection(context(), catalog);
  const plan = (overrides) => StudyContext.planFormUpdate({ catalogIndex: catalog, context: context(), ...overrides });

  assert.deepEqual(plan({ text: "   " }), { action: "fill", text: prepared, setFormat: true, studySelection: tags });

  // Clicking again with the prepared text untouched adds nothing.
  assert.deepEqual(plan({ text: prepared, lastPreparedText: prepared }), { action: "unchanged", text: prepared, studySelection: tags });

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

// ---------------------------------------------------------------------------
// Mixed Review (issue #25): eligibility, the prepared request and the explicit intent
// ---------------------------------------------------------------------------

const MIXED_CONTEXT = {
  currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"],
  reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-te-form-give-receive"]
};

test("Mixed Review needs a standalone target on each side, and says exactly what is missing", () => {
  const state = (overrides) => StudyContext.mixedReviewState(context(overrides), catalog);
  assert.equal(state(MIXED_CONTEXT).ok, true);

  // Seed-like selection: current topics but nothing from earlier lessons.
  const noReview = state({ reviewTopicIds: [] });
  assert.equal(noReview.ok, false);
  assert.equal(noReview.reason, "review_target_required");
  assert.match(noReview.message, /grammar target ticked from an earlier lesson/);

  const noCurrent = state({ ...MIXED_CONTEXT, currentFocusTopicIds: [] });
  assert.equal(noCurrent.reason, "current_target_required");
  assert.match(noCurrent.message, /target ticked in lesson 25/);

  const neither = state({ currentFocusTopicIds: [], reviewTopicIds: [] });
  assert.equal(neither.reason, "targets_required");

  // Supporting words and usage rules are not standalone targets.
  assert.equal(state({ ...MIXED_CONTEXT, currentFocusTopicIds: ["mn-25-moshi", "mn-25-subordinate-subject"] }).reason, "current_target_required");
  const onlyContextEarlier = state({ ...MIXED_CONTEXT, reviewTopicIds: ["mn-18-nakanaka", "mn-20-polite-vs-plain"] });
  assert.equal(onlyContextEarlier.reason, "review_target_required");
  assert.match(onlyContextEarlier.message, /supporting words and usage rules do not count/);

  assert.equal(StudyContext.mixedReviewState(null, catalog).ok, false);
});

test("the Mixed Review request lists current and earlier targets, keeps context topics apart and carries the explicit intent", () => {
  const prepared = StudyContext.buildMixedReviewRequest(context({
    ...MIXED_CONTEXT,
    currentFocusTopicIds: ["mn-25-tara", "mn-25-temo", "mn-25-moshi"],
    reviewTopicIds: [...MIXED_CONTEXT.reviewTopicIds, "mn-18-nakanaka"]
  }), catalog);
  assert.equal(prepared.ok, true);
  const lines = prepared.text.split("\n");
  const current = lines.find((line) => line.startsWith("Current lesson 25 grammar targets"));
  const earlier = lines.find((line) => line.startsWith("Earlier grammar targets to review"));
  const contextOnly = lines.find((line) => line.startsWith("Context only"));
  assert.ok(current.includes(TARA) && current.includes(TEMO) && !current.includes(MOSHI));
  assert.ok(earlier.includes("(lesson 23)") && earlier.includes("(lesson 24)") && !earlier.includes("\u306A\u304B\u306A\u304B"));
  assert.ok(contextOnly.includes(MOSHI) && contextOnly.includes("\u306A\u304B\u306A\u304B") && /never as stand-alone exercises/.test(contextOnly));
  assert.match(prepared.text, /about 40% of the items on the current lesson's targets and about 60% on the earlier targets, in an unpredictable order/);
  assert.match(prepared.text, /lessons 1\u201324 encountered, not necessarily mastered; currently studying lesson 25/);
  assert.match(prepared.text, /lessons up to 25 only, and do not use structures from later lessons/);
  assert.match(prepared.text, /my own report, not a textbook excerpt/);
  assert.match(prepared.text, /Catalog topic ids \(reference\): mn-25-tara, mn-25-temo, mn-25-moshi, mn-23-toki-tense/);
  assert.equal(/master(?!ed\b)|completed|finished|genki/i.test(prepared.text), false);
  assert.equal(/lesson 2[6-9]|lesson [3-5]\d/.test(prepared.text), false);

  // The intent is the ticked topics, in catalog order, plus the visible summary.
  assert.deepEqual(prepared.intent.currentTopicIds, ["mn-25-tara", "mn-25-temo", "mn-25-moshi"]);
  assert.deepEqual(prepared.intent.reviewTopicIds, [...MIXED_CONTEXT.reviewTopicIds, "mn-18-nakanaka"]);
  assert.ok(prepared.intent.summary.startsWith("Mixed Review will be generated from your saved topics. Current lesson: "));
  assert.ok(prepared.intent.summary.includes(TARA) && prepared.intent.summary.includes(TEMO));
  assert.match(prepared.intent.summary, /\[L23\]/);
  assert.match(prepared.intent.summary, /\(supporting word, context only\)/);
  assert.match(prepared.intent.summary, /4 items on the current lesson and 6 on earlier topics/);
  assert.match(prepared.intent.summary, /random selection/);
});

test("the Mixed Review request refuses without eligible targets, and invents no grammar", () => {
  const refused = StudyContext.buildMixedReviewRequest(context({ reviewTopicIds: [] }), catalog);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "review_target_required");
  const japanese = /[\u3040-\u30FF\u4E00-\u9FFF\uFF5E]/g;
  const text = StudyContext.buildMixedReviewRequest(context({
    currentFocusTopicIds: ["mn-25-tara"],
    reviewTopicIds: ["mn-3-koko-soko"]
  }), catalog).text;
  // Only catalog headings appear; no sentence or explanation is made up.
  assert.ok((text.match(japanese) || []).length > 0);
  assert.equal(/\u3002/.test(text), false, "no Japanese sentences");
});

test("planFormUpdate in mixed mode fills, refreshes and keeps like the practice shortcut, and carries the intent", () => {
  const mixedContext = context(MIXED_CONTEXT);
  const plan = (overrides) => StudyContext.planFormUpdate({ mode: "mixed", catalogIndex: catalog, context: mixedContext, ...overrides });
  const mixed = StudyContext.buildMixedReviewRequest(mixedContext, catalog);

  const fill = plan({ text: "" });
  assert.equal(fill.action, "fill");
  assert.equal(fill.setFormat, true);
  assert.equal(fill.text, mixed.text);
  assert.deepEqual(fill.intent, mixed.intent);

  assert.deepEqual(plan({ text: mixed.text, lastPreparedText: mixed.text }), { action: "unchanged", text: mixed.text, intent: mixed.intent });

  // The text is still the practice request: it is refreshed to the Mixed Review one.
  const practice = StudyContext.buildPracticeRequest(mixedContext, catalog).text;
  const refreshed = plan({ text: practice, lastPreparedText: practice });
  assert.equal(refreshed.action, "fill");
  assert.equal(refreshed.setFormat, false);
  assert.equal(refreshed.text, mixed.text);

  // The learner's own text wins and attaches no intent.
  const kept = plan({ text: "My own request.", lastPreparedText: practice });
  assert.deepEqual(kept, { action: "kept", text: "My own request." });

  // Not eligible: refused with the explanation.
  const refused = plan({ context: context({ reviewTopicIds: [] }), text: "" });
  assert.equal(refused.action, "refused");
  assert.match(refused.message, /earlier lesson/);

  // The practice mode is unchanged: it never carries an intent.
  const practicePlan = StudyContext.planFormUpdate({ catalogIndex: catalog, context: mixedContext, text: "" });
  assert.equal("intent" in practicePlan, false);
});

test("topic ids restored from a saved episode are described from the catalog, or not at all", () => {
  const summary = StudyContext.describeMixedReviewIds({
    currentTopicIds: MIXED_CONTEXT.currentFocusTopicIds,
    reviewTopicIds: MIXED_CONTEXT.reviewTopicIds
  }, catalog);
  assert.match(summary, /Current lesson: .*Earlier lessons: /);
  assert.equal(StudyContext.describeMixedReviewIds({ currentTopicIds: ["mn-25-tara"], reviewTopicIds: ["mn-99-nope"] }, catalog), null);
  assert.equal(StudyContext.describeMixedReviewIds({ currentTopicIds: "x", reviewTopicIds: [] }, catalog), null);
  assert.equal(StudyContext.describeMixedReviewIds(null, catalog), null);
});

test("the largest Mixed Review request the picker can build passes the existing input contract", () => {
  const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");
  const all = catalogData.lessons;
  const current = all[24].topics.map((topic) => topic.id);
  const earlier = all.slice(0, 24).flatMap((lesson) => lesson.topics.map((topic) => topic.id)).slice(0, 60);
  const built = StudyContext.buildMixedReviewRequest(context({ currentFocusTopicIds: current, reviewTopicIds: earlier }), catalog);
  assert.equal(built.ok, true);
  const result = normalizeEpisodeInputRequest({
    input: { text: built.text, images: [] },
    practiceFormat: "active_production_drill",
    mixedReview: { currentTopicIds: built.intent.currentTopicIds, reviewTopicIds: built.intent.reviewTopicIds }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
});