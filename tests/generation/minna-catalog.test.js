"use strict";

// The Minna no Nihongo grammar catalog: schema checks, provenance and the
// verified/pending distinction. The shipped data is validated by the same rules a
// future edit will have to pass.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  validateMinnaCatalog,
  loadMinnaCatalog,
  indexCatalog,
  getMinnaCatalog,
  DEFAULT_CATALOG_PATH
} = require("../../server/minnaCatalog");

const shipped = JSON.parse(fs.readFileSync(DEFAULT_CATALOG_PATH, "utf8"));

function clone() {
  return JSON.parse(JSON.stringify(shipped));
}

function problemsOf(mutate) {
  const catalog = clone();
  mutate(catalog);
  return validateMinnaCatalog(catalog);
}

test("the shipped catalog passes every schema rule", () => {
  assert.deepEqual(validateMinnaCatalog(shipped), []);
  assert.doesNotThrow(() => loadMinnaCatalog());
  assert.equal(getMinnaCatalog().catalog.lessons.length, 50);
});

test("lessons 1-50 appear once, in order, and every topic id is unique and carries its lesson number", () => {
  assert.deepEqual(shipped.lessons.map((lesson) => lesson.lessonNumber), Array.from({ length: 50 }, (_, i) => i + 1));
  const ids = shipped.lessons.flatMap((lesson) => lesson.topics.map((topic) => ({ id: topic.id, lesson: lesson.lessonNumber })));
  assert.equal(new Set(ids.map((entry) => entry.id)).size, ids.length);
  for (const { id, lesson } of ids) {
    assert.match(id, new RegExp(`^mn-${lesson}-[a-z0-9]+(-[a-z0-9]+)*$`), id);
  }
});

test("the Lesson 25 demonstration matches the issue: stable ids, roles and the grammar page numbers", () => {
  const lesson = shipped.lessons[24];
  assert.equal(lesson.status, "verified");
  assert.deepEqual(
    lesson.topics.map((topic) => [topic.id, topic.kind]),
    [
      ["mn-25-tara", "target"],
      ["mn-25-temo", "target"],
      ["mn-25-moshi", "supporting"],
      ["mn-25-subordinate-subject", "usage_rule"]
    ]
  );
  assert.deepEqual(lesson.topics[0].tocItems, [1, 2], "both book items about \uFF5E\u305F\u3089 are one topic");
  assert.equal(lesson.topics[0].ja, "\uFF5E\u305F\u3089");
  assert.equal(lesson.topics[1].ja, "\uFF5E\u3066\u3082");
  assert.equal(lesson.topics[2].ja, "\u3082\u3057");
  assert.equal("ja" in lesson.topics[3], false, "a Russian-only heading has no Japanese label");
  assert.deepEqual(lesson.topics.map((topic) => [topic.verification, topic.grammarPdfPage]), [
    ["grammar_page", 181], ["grammar_page", 182], ["grammar_page", 182], ["grammar_page", 182]
  ]);
  assert.deepEqual(lesson.topics[2].relatedTopicIds, ["mn-25-tara"]);
});

test("every verified topic cites its source; the two volumes cover lessons 1-25 and 26-50", () => {
  const sources = new Map(shipped.sources.map((source) => [source.id, source]));
  assert.equal(sources.size, 2);
  for (const lesson of shipped.lessons) {
    if (lesson.status !== "verified") {
      continue;
    }
    const range = sources.get(lesson.source.sourceId).lessonRange;
    assert.ok(lesson.lessonNumber >= range[0] && lesson.lessonNumber <= range[1], `lesson ${lesson.lessonNumber}`);
    assert.ok(lesson.source.contentsPdfPage > 0 && lesson.source.lessonStartPrintedPage > 0);
    assert.ok(lesson.topics.length > 0);
    for (const topic of lesson.topics) {
      assert.ok(topic.tocItems.length > 0, topic.id);
      assert.ok(["contents_listing", "grammar_page"].includes(topic.verification), topic.id);
    }
  }
});

test("only topics whose grammar page was actually read claim grammar_page verification", () => {
  const pageVerified = shipped.lessons.flatMap((lesson) => lesson.topics
    .filter((topic) => topic.verification === "grammar_page")
    .map((topic) => topic.id));
  assert.deepEqual(pageVerified, ["mn-25-tara", "mn-25-temo", "mn-25-moshi", "mn-25-subordinate-subject"]);
  assert.equal(shipped.transcription.reviewedByOwner, false);
  assert.equal(shipped.transcription.kindIsEditorial, true);
});

test("labels are bounded and a Japanese label always contains Japanese text", () => {
  for (const lesson of shipped.lessons) {
    for (const topic of lesson.topics) {
      assert.ok(topic.ru.length > 0 && topic.ru.length <= 200, topic.id);
      if (topic.ja !== undefined) {
        assert.match(topic.ja, /[\u3040-\u30FF\u4E00-\u9FFF]/, topic.id);
        assert.ok(topic.ja.length <= 200, topic.id);
      }
    }
  }
});

test("the lookup index finds topics by id with their lesson, and knows nothing about invented ids", () => {
  const index = getMinnaCatalog();
  assert.equal(index.getTopic("mn-25-moshi").lessonNumber, 25);
  assert.equal(index.getTopic("mn-25-moshi").kind, "supporting");
  assert.equal(index.getTopic("mn-25-invented"), null);
  assert.equal(index.getLesson(25).topics.length, 4);
  assert.ok(index.getTopic("mn-1-wa-desu").order < index.getTopic("mn-25-tara").order, "catalog order is stable");
});

// ---------------------------------------------------------------------------
// The validator rejects what a careless edit could introduce
// ---------------------------------------------------------------------------

test("a pending lesson is valid only when it lists nothing, and its topics are then unknown to the index", () => {
  const catalog = clone();
  catalog.lessons[39] = { lessonNumber: 40, status: "pending", topics: [] };
  assert.deepEqual(validateMinnaCatalog(catalog), []);
  const index = indexCatalog(catalog);
  assert.equal(index.getLesson(40).status, "pending");
  assert.equal(index.getTopic("mn-40-anything"), null);

  assert.ok(problemsOf((c) => { c.lessons[39] = { ...c.lessons[39], status: "pending" }; }).some((p) => /pending lesson must have no topics/.test(p)));
  const invented = clone();
  invented.lessons[39] = { lessonNumber: 40, status: "pending", topics: [shipped.lessons[39].topics[0]] };
  assert.ok(validateMinnaCatalog(invented).some((p) => /pending lesson must have no topics/.test(p)));
});

test("a verified lesson needs a real source reference, topics and a gap-free list of book items", () => {
  assert.ok(problemsOf((c) => { delete c.lessons[4].source; }).some((p) => /needs a source reference/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[4].source.sourceId = "nope"; }).some((p) => /unknown sourceId/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[30].source.sourceId = c.sources[0].id; }).some((p) => /does not cover this lesson/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[4].topics = []; }).some((p) => /1 to 12 topics/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[4].topics[1].tocItems = [9]; }).some((p) => /without gaps/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[4].topics[1].tocItems = c.lessons[4].topics[0].tocItems; }).some((p) => /claimed by more than one topic/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[5].source.lessonStartPrintedPage = 1; }).some((p) => /start pages must increase/.test(p)));
});

test("duplicate or malformed topic ids, wrong lesson numbers and unknown fields are rejected", () => {
  assert.ok(problemsOf((c) => { c.lessons[1].topics[0].id = c.lessons[0].topics[0].id; }).some((p) => /id must look like mn-2-|duplicate/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[1].topics[0].id = "mn-3-wrong-lesson"; }).some((p) => /id must look like mn-2-/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[1].topics[0].id = "MN-2-Upper"; }).some((p) => /id must look like/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[1].topics[1].id = c.lessons[1].topics[0].id; }).some((p) => /duplicate topic id/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[1].topics[0].mastery = 1; }).some((p) => /unknown field mastery/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[1].level = "N5"; }).some((p) => /unknown field level/.test(p)));
  assert.ok(problemsOf((c) => { c.cefr = "A1"; }).some((p) => /Unknown catalog field/.test(p)));
});

test("lesson order, count and course are enforced", () => {
  assert.ok(problemsOf((c) => { c.lessons.pop(); }).some((p) => /every lesson from 1 to 50/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[2].lessonNumber = 4; }).some((p) => /in order/.test(p)));
  assert.ok(problemsOf((c) => { c.course = "genki"; }).some((p) => /course must be/.test(p)));
  assert.ok(problemsOf((c) => { c.schemaVersion = 2; }).some((p) => /schemaVersion/.test(p)));
});

test("labels, kinds, hints, ja and related topics are validated", () => {
  assert.ok(problemsOf((c) => { c.lessons[0].topics[0].kind = "grammar"; }).some((p) => /kind must be one of/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[0].topics[0].ru = ""; }).some((p) => /ru label/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[0].topics[0].ru = "x".repeat(201); }).some((p) => /ru label/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[0].topics[0].ja = "only latin"; }).some((p) => /ja must be a short label containing Japanese/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[24].topics[2].hint = "x".repeat(301); }).some((p) => /hint/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[24].topics[2].relatedTopicIds = ["mn-1-wa-desu"]; }).some((p) => /relatedTopicIds/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[24].topics[2].relatedTopicIds = ["mn-25-moshi"]; }).some((p) => /relatedTopicIds/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[0].topics[0].verification = "grammar_page"; }).some((p) => /grammarPdfPage is required/.test(p)));
  assert.ok(problemsOf((c) => { c.lessons[24].topics[0].verification = "contents_listing"; }).some((p) => /grammarPdfPage is required/.test(p)));
});

test("loading a bad file fails loudly with every problem listed instead of serving a partial curriculum", () => {
  const bad = clone();
  bad.lessons[0].topics[0].kind = "grammar";
  bad.lessons[1].topics[0].ru = "";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minna-catalog-"));
  try {
    const file = path.join(dir, "bad.json");
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.throws(() => loadMinnaCatalog(file), (error) => /Invalid Minna catalog/.test(error.message)
      && /kind must be one of/.test(error.message)
      && /ru label/.test(error.message));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
