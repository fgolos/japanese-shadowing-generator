"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  loadCorpus,
  normalizeCase,
  buildImageDescriptor,
  mimeTypeForPath,
  CORPUS_SCHEMA_VERSION
} = require("../src/corpusLoader");
const {
  listPracticeFormats,
  listLearnerPracticeFormats
} = require("../../server/generation/episodePracticeFormatRegistry");

const BASELINE_CORPUS = path.join(__dirname, "..", "corpus", "phase6-baseline.json");

// 1x1 transparent PNG.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "corpus-test-"));
}

function minimalCorpus(cases) {
  return {
    schemaVersion: CORPUS_SCHEMA_VERSION,
    name: "test corpus",
    learnerProfile: { levelDescription: "Genki II L16", knownLanguages: ["English"], goal: "shadowing" },
    cases
  };
}

function writeCorpus(dir, corpus) {
  const filePath = path.join(dir, "corpus.json");
  fs.writeFileSync(filePath, JSON.stringify(corpus, null, 2), "utf8");
  return filePath;
}

test("baseline corpus loads and validates", () => {
  const result = loadCorpus(BASELINE_CORPUS);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(Array.isArray(result.corpus.cases));
  assert.ok(result.corpus.cases.length >= 20);
});

test("baseline corpus has expected enabled / disabled split", () => {
  const result = loadCorpus(BASELINE_CORPUS);
  const enabled = result.corpus.cases.filter((c) => c.enabled !== false);
  const disabled = result.corpus.cases.filter((c) => c.enabled === false);
  // 16 cases are evaluated (Auto, Dialogue Practice, Progressive Sentence Drill). The eight
  // Transformation Drill and Vocabulary Drill cases are retired (issue #36): kept as historical
  // records, disabled, each with a reason. Before #36 all 24 were enabled.
  assert.equal(enabled.length, 16);
  assert.equal(disabled.length, 8);
  assert.ok(disabled.every((c) => ["transformation_drill", "vocabulary_drill"].includes(c.practiceFormat)));
  assert.ok(disabled.every((c) => typeof c.disabledReason === "string" && c.disabledReason.length > 0));
  assert.ok(enabled.every((c) => ["auto", "dialogue_practice", "progressive_sentence_drill", "active_production_drill", "guided_grammar_lesson"].includes(c.practiceFormat)));
});

test("rejects duplicate case ids", () => {
  const dir = tempDir();
  const corpus = minimalCorpus([
    { id: "dup-case", title: "A", input: { text: "x" }, practiceFormat: "auto" },
    { id: "dup-case", title: "B", input: { text: "y" }, practiceFormat: "auto" }
  ]);
  const result = loadCorpus(writeCorpus(dir, corpus));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => /Duplicate case id/.test(e)));
});

test("rejects invalid practice format", () => {
  const dir = tempDir();
  const corpus = minimalCorpus([
    { id: "bad-format", title: "A", input: { text: "x" }, practiceFormat: "not_a_format" }
  ]);
  const result = loadCorpus(writeCorpus(dir, corpus));
  assert.equal(result.ok, false);
});

test("an enabled corpus case may request Auto or a format the learner is offered", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "form.png"), TINY_PNG);
  const loadWithFormat = (practiceFormat) => loadCorpus(writeCorpus(dir, minimalCorpus([
    { id: "format-case", title: "A", input: { text: "x", imagePaths: ["./form.png"] }, practiceFormat }
  ])));

  // Read from the registry itself, so offering a format in the app is all it takes for the
  // evaluator to accept it. Retired formats are enabled in the registry but not offered.
  const learnerIds = listLearnerPracticeFormats().map((entry) => entry.id);
  assert.deepEqual(learnerIds.slice().sort(), ["active_production_drill", "dialogue_practice", "guided_grammar_lesson", "progressive_sentence_drill"]);
  for (const practiceFormat of ["auto", ...learnerIds]) {
    const result = loadWithFormat(practiceFormat);
    assert.equal(result.ok, true, `${practiceFormat}: ${JSON.stringify(result.errors)}`);
  }

  const disabled = listPracticeFormats().find((entry) => entry.enabled !== true);
  const rejected = loadWithFormat(disabled.id);
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.some((e) => e.includes(disabled.id) && /not an enabled practice format/.test(e)));
});

test("expectation ids are checked against the production definitions", () => {
  const dir = tempDir();
  const loadWithExpectations = (expectations) => loadCorpus(writeCorpus(dir, minimalCorpus([
    { id: "expectation-case", title: "A", input: { text: "x" }, practiceFormat: "auto", expectations }
  ])));

  const valid = loadWithExpectations({
    allowedSelectedPracticeFormats: ["guided_grammar_lesson", "dialogue_practice"],
    allowedGroundingModes: ["topic_inspired"]
  });
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));

  // "auto" can be requested but is never a format the planner selects.
  const autoSelected = loadWithExpectations({ allowedSelectedPracticeFormats: ["auto"] });
  assert.equal(autoSelected.ok, false);
  assert.ok(autoSelected.errors.some((e) => /allowedSelectedPracticeFormats/.test(e)));

  const unknownMode = loadWithExpectations({ allowedGroundingModes: ["made_up_mode"] });
  assert.equal(unknownMode.ok, false);
  assert.ok(unknownMode.errors.some((e) => /allowedGroundingModes/.test(e)));
});

test("rejects invalid duration", () => {
  const dir = tempDir();
  const corpus = minimalCorpus([
    { id: "bad-duration", title: "A", input: { text: "x" }, practiceFormat: "auto", targetDurationSec: 240 }
  ]);
  const result = loadCorpus(writeCorpus(dir, corpus));
  assert.equal(result.ok, false);
});

test("enabled case referencing a missing image is an error", () => {
  const dir = tempDir();
  const corpus = minimalCorpus([
    { id: "missing-image", title: "A", input: { imagePaths: ["./does-not-exist.png"] }, practiceFormat: "auto" }
  ]);
  const result = loadCorpus(writeCorpus(dir, corpus));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => /missing image/.test(e)));
});

test("disabled case referencing a missing image is allowed", () => {
  const dir = tempDir();
  const corpus = minimalCorpus([
    { id: "disabled-image", title: "A", enabled: false, input: { imagePaths: ["./does-not-exist.png"] }, practiceFormat: "auto" }
  ]);
  const result = loadCorpus(writeCorpus(dir, corpus));
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("retired formats cannot be enabled in a corpus, but stay valid as disabled historical cases", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "form.png"), TINY_PNG);

  for (const practiceFormat of ["transformation_drill", "vocabulary_drill"]) {
    // Enabled: rejected with an explanation, never quietly swapped for another format.
    const enabled = loadCorpus(writeCorpus(dir, minimalCorpus([
      { id: "retired-on", title: "A", input: { text: "x", imagePaths: ["./form.png"] }, practiceFormat }
    ])));
    assert.equal(enabled.ok, false, practiceFormat);
    assert.ok(enabled.errors.some((e) => e.includes(practiceFormat) && /retired and cannot be enabled/.test(e)), JSON.stringify(enabled.errors));

    // Disabled with a reason: kept as a historical record and valid.
    const historical = loadCorpus(writeCorpus(dir, minimalCorpus([
      { id: "retired-off", title: "A", enabled: false, disabledReason: "Retired format.", input: { text: "x" }, practiceFormat }
    ])));
    assert.equal(historical.ok, true, JSON.stringify(historical.errors));
    assert.equal(historical.corpus.cases[0].practiceFormat, practiceFormat, "the historical format is preserved as written");
  }
});

test("buildImageDescriptor produces metadata, sha256 and a data url", () => {
  const dir = tempDir();
  const imagePath = path.join(dir, "tiny.png");
  fs.writeFileSync(imagePath, TINY_PNG);
  const descriptor = buildImageDescriptor(imagePath);
  assert.equal(descriptor.name, "tiny.png");
  assert.equal(descriptor.mimeType, "image/png");
  assert.equal(descriptor.byteLength, TINY_PNG.length);
  assert.match(descriptor.sha256, /^[0-9a-f]{64}$/);
  assert.match(descriptor.dataUrl, /^data:image\/png;base64,/);
});

test("mimeTypeForPath maps known extensions", () => {
  assert.equal(mimeTypeForPath("a.png"), "image/png");
  assert.equal(mimeTypeForPath("a.jpg"), "image/jpeg");
  assert.equal(mimeTypeForPath("a.unknown"), "application/octet-stream");
});

test("normalizeCase applies corpus defaults", () => {
  const corpus = minimalCorpus([]);
  corpus.defaults = { targetDurationSec: 420, repetitions: 2 };
  const normalized = normalizeCase(corpus, { id: "c", title: "t", input: { text: "x" }, practiceFormat: "auto" });
  assert.equal(normalized.targetDurationSec, 420);
  assert.equal(normalized.repetitions, 2);
  assert.equal(normalized.enabled, true);
});
