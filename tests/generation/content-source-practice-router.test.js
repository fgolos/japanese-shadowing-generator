const test = require("node:test");
const assert = require("node:assert/strict");

const {
  CONTENT_SOURCES,
  PRACTICE_FORMATS,
  isTextbookRequestLike,
  resolveGenerationInput
} = require("../../server/generation/contentSourcePracticeRouter");

test("legacy mapping: progressive_grammar_drill_real -> manual_grammar_point + progressive_sentence_drill", () => {
  const result = resolveGenerationInput({
    generationFormat: "progressive_grammar_drill_real",
    topic: "〜たり〜たりする"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.contentSource, CONTENT_SOURCES.MANUAL_GRAMMAR_POINT);
  assert.equal(result.normalizedRequest.practiceFormat, PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "progressive_grammar_drill");
});

test("legacy mapping: podcast_drill_real -> free_topic + dialogue_practice", () => {
  const result = resolveGenerationInput({
    generationFormat: "podcast_drill_real",
    topic: "weekend"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.contentSource, CONTENT_SOURCES.FREE_TOPIC);
  assert.equal(result.normalizedRequest.practiceFormat, PRACTICE_FORMATS.DIALOGUE_PRACTICE);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "dialogue_practice");
});

test("legacy mapping: textbook_exercise_drill_real -> textbook_screenshot + transformation_drill", () => {
  const result = resolveGenerationInput({
    generationFormat: "textbook_exercise_drill_real",
    image: { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.contentSource, CONTENT_SOURCES.TEXTBOOK_SCREENSHOT);
  assert.equal(result.normalizedRequest.practiceFormat, PRACTICE_FORMATS.TRANSFORMATION_DRILL);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "transformation_drill");
});

test("supported new combination routes textbook screenshot transformation drill", () => {
  const result = resolveGenerationInput({
    contentSource: "textbook_screenshot",
    practiceFormat: "transformation_drill",
    image: { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "transformation_drill");
});

test("supported new combination routes manual grammar progressive sentence drill", () => {
  const result = resolveGenerationInput({
    contentSource: "manual_grammar_point",
    practiceFormat: "progressive_sentence_drill",
    grammarTarget: "〜たり〜たりする"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "progressive_grammar_drill");
});

test("supported new combination routes free topic dialogue practice", () => {
  const result = resolveGenerationInput({
    contentSource: "free_topic",
    practiceFormat: "dialogue_practice",
    topic: "daily routines"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "dialogue_practice");
});

test("auto resolves textbook source to transformation drill with reason", () => {
  const result = resolveGenerationInput({
    contentSource: "textbook_screenshot",
    practiceFormat: "auto",
    image: { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.requestedPracticeFormat, "auto");
  assert.equal(result.normalizedRequest.practiceFormat, "transformation_drill");
  assert.ok(String(result.responseMetadata.recommendationReason || "").length > 0);
});

test("auto resolves manual grammar source to progressive sentence drill", () => {
  const result = resolveGenerationInput({
    contentSource: "manual_grammar_point",
    practiceFormat: "auto",
    grammarTarget: "〜たり〜たりする"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.practiceFormat, "progressive_sentence_drill");
});

test("auto resolves free topic source to dialogue practice", () => {
  const result = resolveGenerationInput({
    contentSource: "free_topic",
    practiceFormat: "auto",
    topic: "travel"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.practiceFormat, "dialogue_practice");
});

test("incompatible combination is rejected", () => {
  const result = resolveGenerationInput({
    contentSource: "manual_grammar_point",
    practiceFormat: "dialogue_practice",
    grammarTarget: "〜たい"
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, ["UNSUPPORTED_SOURCE_PRACTICE_COMBINATION"]);
});

test("manual vocabulary + vocabulary drill is supported", () => {
  const result = resolveGenerationInput({
    contentSource: "manual_vocabulary_list",
    practiceFormat: "vocabulary_drill",
    vocabularyTerms: "買い物\n値段\n支払う"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "vocabulary_drill");
});

test("free topic + vocabulary drill is supported", () => {
  const result = resolveGenerationInput({
    contentSource: "free_topic",
    practiceFormat: "vocabulary_drill",
    topic: "shopping"
  });

  assert.equal(result.ok, true);
  assert.equal(result.normalizedRequest.canonicalEpisodeType, "vocabulary_drill");
});

test("textbook source requires image", () => {
  const result = resolveGenerationInput({
    contentSource: "textbook_screenshot",
    practiceFormat: "transformation_drill"
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, ["TEXTBOOK_IMAGE_REQUIRED"]);
});

test("manual grammar source requires grammar point", () => {
  const result = resolveGenerationInput({
    contentSource: "manual_grammar_point",
    practiceFormat: "progressive_sentence_drill",
    grammarTarget: "   "
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, ["INPUT_GRAMMAR_POINT_REQUIRED"]);
});

test("free topic source requires topic", () => {
  const result = resolveGenerationInput({
    contentSource: "free_topic",
    practiceFormat: "dialogue_practice",
    topic: ""
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, ["INPUT_TOPIC_REQUIRED"]);
});

test("textbook-like body detection supports canonical and legacy fields", () => {
  assert.equal(isTextbookRequestLike({ contentSource: "textbook_screenshot" }), true);
  assert.equal(isTextbookRequestLike({ generationFormat: "textbook_exercise_drill_real" }), true);
  assert.equal(isTextbookRequestLike({ canonicalEpisodeType: "textbook_exercise_drill" }), true);
  assert.equal(isTextbookRequestLike({ canonicalEpisodeType: "transformation_drill" }), true);
  assert.equal(isTextbookRequestLike({ contentSource: "free_topic" }), false);
});
