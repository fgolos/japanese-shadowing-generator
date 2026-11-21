"use strict";

// Home "what to create next": the pure suggestion logic (prototype/app/next-ideas.js) on the real
// Minna catalog and on lean library records shaped like the server's. No DOM, no network.

const test = require("node:test");
const assert = require("node:assert/strict");

const { suggestNext, pickByGap, lessonsPhrase } = require("../app/next-ideas.js");
const { getMinnaCatalog } = require("../../server/minnaCatalog");

const catalog = getMinnaCatalog().catalog;
const topics = new Map();
const lessons = [];
for (const lesson of catalog.lessons) {
  for (const topic of lesson.topics || []) topics.set(topic.id, { ...topic, lessonNumber: lesson.lessonNumber });
  if ((lesson.topics || []).length > 0) lessons.push({ lessonNumber: lesson.lessonNumber, topics: lesson.topics });
}

const CONTEXT = { currentLesson: 25, currentFocusTopicIds: ["mn-25-tara", "mn-25-temo"], reviewTopicIds: [] };
const record = (overrides) => ({ id: "r", studyReady: true, goal: "speak", requestedTopicIds: [], ...overrides });
const run = (input) => suggestNext({ context: CONTEXT, topics, lessons, records: [], ...input });
const byId = (result) => Object.fromEntries(result.ideas.map((idea) => [idea.id, idea]));

test("an empty library still gives up to three distinct ideas, each with a Russian title, a reason and a prepared request", () => {
  const { ideas } = run({});
  assert.ok(ideas.length >= 2 && ideas.length <= 3);
  assert.deepEqual([...new Set(ideas.map((idea) => idea.kind))].sort(), ideas.map((idea) => idea.kind).sort(), "no kind twice");
  for (const idea of ideas) {
    assert.match(idea.title, /\p{Script=Cyrillic}/u);
    assert.match(idea.why, /\p{Script=Cyrillic}/u);
    assert.ok(idea.selection && (idea.selection.topicIds || idea.selection.mixedReview));
  }
  const ideasById = byId({ ideas });
  assert.deepEqual(ideasById.current.selection, { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] });
  assert.equal(ideasById.current.title, "Практика урока 25");
  assert.deepEqual(ideasById.current.topicGroups, [{ label: "Темы", topics: ["～たら", "～ても"] }]);
  assert.equal(ideasById.current.why, "Занятий, созданных по этим темам, ещё нет.");
  assert.equal(ideasById.dialogue.format, "dialogue_practice");
  assert.equal(ideasById.dialogue.title, "Диалог по уроку 25");
  assert.deepEqual(ideasById.dialogue.selection.topicIds, ["mn-25-tara", "mn-25-temo"]);
});

test("a title is short and names lessons, never grammar patterns; every chosen topic is still listed under it", () => {
  const contexts = [
    CONTEXT,
    { ...CONTEXT, reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-kuremasu", "mn-24-te-form-give-receive"] },
    { currentLesson: 25, currentFocusTopicIds: [], reviewTopicIds: ["mn-23-toki-tense", "mn-24-kuremasu", "mn-24-wa-ga-v"] }
  ];
  let checked = 0;
  for (const context of contexts) {
    for (const idea of run({ context }).ideas.filter((entry) => entry.kind !== "setup")) {
      assert.ok(idea.title.length <= 40, `short: ${idea.title}`);
      assert.doesNotMatch(idea.title, /[\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF]|:/u, `no grammar pattern in the heading: ${idea.title}`);
      assert.match(idea.title, /урок(а|у|ов) \d+/, idea.title);
      // Nothing is hidden by the shorter heading: the listed topics are exactly the ones the request is built from.
      const listed = idea.topicGroups.flatMap((group) => group.topics);
      const full = idea.topicIds.map((id) => topics.get(id).ja || topics.get(id).ru);
      assert.equal(listed.length, full.length, idea.title);
      listed.forEach((label, index) => assert.ok(full[index].startsWith(label.replace(/…$/, "")), `${label} is ${full[index]}`));
      assert.ok(idea.topicGroups.every((group) => /\p{Script=Cyrillic}/u.test(group.label)));
      checked += 1;
    }
  }
  assert.ok(checked >= 7);
});

test("lesson numbers in a title: one lesson, a run of consecutive lessons as a range, anything else as a list", () => {
  assert.equal(lessonsPhrase([24]), "урока 24");
  assert.equal(lessonsPhrase([25, 24]), "уроков 24–25");
  assert.equal(lessonsPhrase([23, 25, 24, 23]), "уроков 23–25");
  assert.equal(lessonsPhrase([23, 25]), "уроков 23 и 25", "a gap is not papered over with a range");
  assert.equal(lessonsPhrase([20, 23, 25]), "уроков 20, 23 и 25");
});

test("a topic counts as covered only through a study-ready episode that was CREATED with it, so only the other topic is a gap", () => {
  const records = [record({ requestedTopicIds: ["mn-25-tara"] })];
  const current = byId(run({ records })).current;
  assert.equal(current.gapCount, 1);
  assert.match(current.why, /по теме ～ても/);
  assert.doesNotMatch(current.why, /～たら/, "the topic that already has an episode is not named as a gap");

  // A mock tone, or a text-only scaffold, is never coverage, whatever topics it carries.
  const tests = [record({ studyReady: false, requestedTopicIds: ["mn-25-tara", "mn-25-temo"] })];
  assert.equal(byId(run({ records: tests })).current.gapCount, 2);
});

test("wording never claims the grammar was proven: it says 'chosen at creation', not 'learned' or 'covered'", () => {
  const all = run({ records: [record({ requestedTopicIds: ["mn-25-tara", "mn-25-temo"] })] }).ideas;
  for (const idea of all) assert.doesNotMatch(idea.why + idea.title, /выучен|освоен|усвоен|покрыт/i);
});

test("an idea without a gap (the topics already have recordings) says so and sorts behind ideas that fill a gap", () => {
  const records = [
    record({ id: "a", requestedTopicIds: ["mn-25-tara", "mn-25-temo"] }),
    record({ id: "b", goal: "dialogue", requestedTopicIds: ["mn-25-tara", "mn-25-temo"] })
  ];
  const { ideas } = run({ records });
  const current = ideas.find((idea) => idea.id === "current");
  const dialogue = ideas.find((idea) => idea.id === "dialogue");
  assert.equal(current.gapCount, 0);
  assert.match(current.why, /уже есть готовые занятия \(2\)/);
  assert.match(dialogue.why, /Диалоги по этим темам уже есть \(1\)/);
  assert.equal(ideas[0].id, "review", "the earlier-lesson gap comes first");
  assert.ok(ideas.indexOf(current) > 0 && ideas.indexOf(dialogue) > 0);
});

test("chosen review topics make a Mixed Review idea: the current targets plus the least-recorded earlier ones", () => {
  const context = { ...CONTEXT, reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-kuremasu", "mn-23-ga-adj"] };
  const records = [record({ requestedTopicIds: ["mn-23-toki-tense", "mn-24-kuremasu", "mn-23-ga-adj"] })];
  const review = byId(run({ context, records })).review;
  assert.equal(review.kind, "review");
  assert.deepEqual(review.selection, {
    mixedReview: { currentTopicIds: ["mn-25-tara", "mn-25-temo"], reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional"] }
  });
  assert.equal(review.title, "Повторение уроков 23 и 25");
  assert.deepEqual(review.topicGroups.map((group) => [group.label, group.topics.length]), [["Прошлые темы", 2], ["Урок 25", 2]]);
  assert.match(review.why, /Занятий, созданных по теме V-словарная форма と、～, ещё нет/);
  assert.match(review.why, /смешает их с темами урока 25/);
  assert.equal(review.gapCount, 1);
});

test("with no review topics chosen, the nearest earlier lesson is offered and the reason says it is a fallback", () => {
  const review = byId(run({})).review;
  assert.equal(review.selection.lessonNumber, 24);
  assert.deepEqual(review.selection.topicIds, ["mn-24-kuremasu", "mn-24-te-form-give-receive", "mn-24-wa-ga-v"]);
  assert.match(review.why, /пока не отметили темы для повторения/);
  assert.match(review.why, /«Изменить»/);
});

test("review topics without a grammar target in the current lesson give an ordinary review of ONE lesson, and ask for the current topics", () => {
  const context = { currentLesson: 25, currentFocusTopicIds: [], reviewTopicIds: ["mn-23-toki-tense", "mn-24-kuremasu", "mn-24-wa-ga-v"] };
  const { ideas } = run({ context });
  assert.equal(ideas[0].kind, "setup", "the missing current topics are asked for first");
  assert.equal(ideas[0].href, "#/practice/lesson");
  const review = ideas.find((idea) => idea.id === "review");
  assert.equal(review.selection.mixedReview, undefined);
  assert.equal(new Set(review.selection.topicIds.map((id) => topics.get(id).lessonNumber)).size, 1, "one request covers one lesson");
  assert.equal(review.selection.lessonNumber, 24, "the nearer lesson wins a tie");
});

test("a focus of only supporting words or usage rules is explained, not turned into a drill", () => {
  const { ideas } = run({ context: { currentLesson: 25, currentFocusTopicIds: ["mn-25-moshi", "mn-25-subordinate-subject"], reviewTopicIds: [] } });
  assert.equal(ideas.find((idea) => idea.id === "current"), undefined);
  assert.match(ideas[0].why, /слова-помощники и правила/);
});

test("a missing Study Context, or a lesson the catalog has no topics for, gives one honest setup step and invents nothing", () => {
  const none = suggestNext({ context: null, topics, lessons, records: [] });
  assert.equal(none.ideas.length, 1);
  assert.deepEqual([none.ideas[0].kind, none.ideas[0].href], ["setup", "/create"]);
  const missingLesson = suggestNext({ context: { currentLesson: 999, currentFocusTopicIds: [], reviewTopicIds: [] }, topics, lessons, records: [] });
  assert.equal(missingLesson.ideas.length, 1);
  assert.match(missingLesson.ideas[0].title, /Для урока 999 в каталоге ещё нет тем/);
  assert.equal(suggestNext({}).ideas.length, 1);
});

test("a catalog that failed to load is reported as that, not as a lesson without topics", () => {
  const result = suggestNext({ context: CONTEXT, topics: new Map(), lessons: [], records: [], catalogLoaded: false });
  assert.equal(result.ideas.length, 1);
  assert.equal(result.ideas[0].id, "setup-catalog");
  assert.match(result.ideas[0].title, /Каталог тем не загрузился/);
  assert.doesNotMatch(result.ideas[0].title + result.ideas[0].why, /ещё нет тем|не придумывает/);
});

test("a starter (unsaved) Study Context is flagged, and the input is never changed", () => {
  const input = { context: { ...CONTEXT }, topics, lessons, records: [record({ requestedTopicIds: ["mn-25-tara"] })], isSeed: true };
  const before = JSON.stringify([input.context, input.records]);
  const result = suggestNext(input);
  assert.match(result.notes[0], /стартовые/);
  assert.equal(JSON.stringify([input.context, input.records]), before);
  assert.deepEqual(suggestNext(input), result, "same input, same ideas");
});

test("gap picking: gaps first, at least the floor, catalog order kept, never above the maximum", () => {
  const list = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  const counts = new Map([["a", 3], ["b", 0], ["c", 1], ["d", 0], ["e", 5]]);
  assert.deepEqual(pickByGap(list, counts, 3, 2).chosen.map((t) => t.id), ["b", "d"], "two gaps already meet the floor of two");
  assert.deepEqual(pickByGap(list, new Map([["a", 4], ["b", 0], ["c", 1], ["d", 2], ["e", 5]]), 3, 2).chosen.map((t) => t.id), ["b", "c"], "the floor adds the least-recorded next topic");
  assert.deepEqual(pickByGap(list, counts, 3, 2).gaps.map((t) => t.id), ["b", "d"]);
  assert.equal(pickByGap(list, new Map([["a", 0], ["b", 0], ["c", 0], ["d", 0], ["e", 0]]), 3, 2).chosen.length, 3);
  assert.equal(pickByGap(list.slice(0, 1), new Map(), 3, 2).chosen.length, 1);
});
