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
  listEnabledPracticeFormats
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
  // Image coverage is part of every standard baseline run: all 24 cases are
  // enabled, including the six image-bearing cases backed by synthetic fixtures.
  assert.equal(enabled.length, 24);
  assert.equal(disabled.length, 0);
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

test("a corpus may request exactly the formats the registry has enabled", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "form.png"), TINY_PNG);
  const loadWithFormat = (practiceFormat) => loadCorpus(writeCorpus(dir, minimalCorpus([
    { id: "format-case", title: "A", input: { text: "x", imagePaths: ["./form.png"] }, practiceFormat }
  ])));

  // Read from the registry itself, so enabling a format in the app is all it
  // takes for the evaluator to accept it.
  const enabledIds = listEnabledPracticeFormats().map((entry) => entry.id);
  assert.ok(enabledIds.includes("guided_grammar_lesson"));
  for (const practiceFormat of enabledIds) {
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

test("enabled transformation_drill requires at least one source image", () => {
  const dir = tempDir();
  const imagePath = path.join(dir, "form.png");
  fs.writeFileSync(imagePath, TINY_PNG);

  // Text-only is rejected.
  const textOnly = loadCorpus(writeCorpus(dir, minimalCorpus([
    { id: "tx-text", title: "A", input: { text: "x" }, practiceFormat: "transformation_drill" }
  ])));
  assert.equal(textOnly.ok, false);
  assert.ok(textOnly.errors.some((e) => /transformation_drill/i.test(e) && /image/i.test(e)));

  // Several images are accepted, like every other practice format.
  const second = path.join(dir, "form2.png");
  fs.writeFileSync(second, TINY_PNG);
  const multiImage = loadCorpus(writeCorpus(dir, minimalCorpus([
    { id: "tx-multi", title: "A", input: { imagePaths: ["./form.png", "./form2.png"] }, practiceFormat: "transformation_drill" }
  ])));
  assert.equal(multiImage.ok, true, JSON.stringify(multiImage.errors));

  // One image is accepted.
  const single = loadCorpus(writeCorpus(dir, minimalCorpus([
    { id: "tx-single", title: "A", input: { imagePaths: ["./form.png"] }, practiceFormat: "transformation_drill" }
  ])));
  assert.equal(single.ok, true, JSON.stringify(single.errors));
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
