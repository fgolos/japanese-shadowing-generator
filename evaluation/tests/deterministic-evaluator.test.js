"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  evaluateEpisode,
  countJapaneseChars,
  findResponseLeaks,
  STATUS
} = require("../src/deterministicEvaluator");

// Ten distinct Japanese sentences (>= 200 chars, >= 120 Japanese chars, all unique).
const JAPANESE_LINES = [
  "きのうは ともだちと えいがを みに いきました。",
  "あたらしい レストランで ばんごはんを たべました。",
  "あめが ふって いたので かさを もって でかけました。",
  "でんしゃが おくれて かいぎに ちこくしました。",
  "しゅうまつに かぞくと こうえんへ さんぽに いきました。",
  "にほんごの べんきょうを まいにち つづけて います。",
  "あたらしい たんごを ノートに かいて おぼえます。",
  "らいねん にほんへ りょこうに いきたいと おもいます。",
  "あさ はやく おきて さんぽを するのが すきです。",
  "ともだちに てがみを かいて ポストに いれました。"
];

const SCRIPT_TEXT = JAPANESE_LINES.join("\n");

function buildSyncInstances() {
  return [
    { instanceId: "i1", sourceStepId: "s1", startMs: 0, speechEndMs: 1500, endMs: 2000 },
    { instanceId: "i2", sourceStepId: "s2", startMs: 2000, speechEndMs: 3500, endMs: 4000 },
    { instanceId: "i3", sourceStepId: "s3", startMs: 4000, speechEndMs: 5500, endMs: 6000 }
  ];
}

function buildPassingInput(overrides) {
  const base = {
    response: {
      status: "ok",
      requestId: "req-1",
      lessonId: "lesson-1",
      validationMeta: {
        requestedPracticeFormat: "dialogue_practice",
        selectedPracticeFormat: "dialogue_practice",
        canonicalEpisodeType: "dialogue_practice",
        groundingMode: "source_plus_generated",
        plannerConfidence: 0.85
      },
      generationResult: {
        kind: "podcast_drill",
        episode: { episode_type: "dialogue_practice", sections: [{ id: "sec1" }, { id: "sec2" }] }
      },
      sync: { sampleRate: 24000, durationMs: 300000, instances: buildSyncInstances() }
    },
    savedLibraryResponse: { status: "ok", audio: { base64: "QUJD", byteLength: 3, contentType: "audio/mpeg" } },
    expectations: {},
    targetDurationSec: 300,
    audioByteLength: 4096,
    scriptText: SCRIPT_TEXT,
    elapsedGenerationMs: 12000
  };
  return { ...base, ...(overrides || {}) };
}

test("countJapaneseChars counts kana and kanji only", () => {
  assert.ok(countJapaneseChars("きのう 映画") >= 5);
  assert.equal(countJapaneseChars("hello world"), 0);
});

test("a well-formed episode passes with no failures or warnings", () => {
  const result = evaluateEpisode(buildPassingInput());
  const failing = result.checks.filter((c) => c.status === STATUS.FAIL);
  const warning = result.checks.filter((c) => c.status === STATUS.WARNING);
  assert.equal(result.status, STATUS.PASS, JSON.stringify({ failing, warning }));
  assert.equal(result.failureCount, 0);
  assert.equal(result.warningCount, 0);
});

test("low planner confidence yields a warning but not a failure", () => {
  const input = buildPassingInput();
  input.response.validationMeta.plannerConfidence = 0.4;
  const result = evaluateEpisode(input);
  assert.equal(result.status, STATUS.WARNING);
  assert.equal(result.failureCount, 0);
  assert.ok(result.checks.some((c) => c.id === "planner_confidence_warning" && c.status === STATUS.WARNING));
});

test("non-canonical selected format is a hard failure", () => {
  const input = buildPassingInput();
  input.response.validationMeta.selectedPracticeFormat = "auto";
  const result = evaluateEpisode(input);
  assert.equal(result.status, STATUS.FAIL);
  assert.ok(result.checks.some((c) => c.id === "selected_format_canonical" && c.status === STATUS.FAIL));
});

test("explicit requested format must equal selected format", () => {
  const input = buildPassingInput();
  input.response.validationMeta.requestedPracticeFormat = "vocabulary_drill";
  const result = evaluateEpisode(input);
  assert.ok(result.checks.some((c) => c.id === "requested_equals_selected_when_explicit" && c.status === STATUS.FAIL));
});

test("malformed response does not throw and reports failure", () => {
  const result = evaluateEpisode({ response: null, scriptText: "" });
  assert.equal(result.status, STATUS.FAIL);
  assert.ok(result.failureCount > 0);
});

test("non-monotonic sync timing fails the monotonicity check", () => {
  const input = buildPassingInput();
  input.response.sync.instances = [
    { instanceId: "i1", sourceStepId: "s1", startMs: 4000, speechEndMs: 4500, endMs: 5000 },
    { instanceId: "i2", sourceStepId: "s2", startMs: 1000, speechEndMs: 1500, endMs: 2000 }
  ];
  const result = evaluateEpisode(input);
  assert.ok(result.checks.some((c) => c.id === "sync_instances_monotonic" && c.status === STATUS.FAIL));
});

test("invalid within-instance ordering fails the ordering check", () => {
  const input = buildPassingInput();
  input.response.sync.instances = [
    { instanceId: "i1", sourceStepId: "s1", startMs: 2000, speechEndMs: 1500, endMs: 1000 }
  ];
  const result = evaluateEpisode(input);
  assert.ok(result.checks.some((c) => c.id === "sync_ordering_within_instances" && c.status === STATUS.FAIL));
});

test("required and forbidden strings are enforced", () => {
  const input = buildPassingInput({ expectations: { requiredStrings: ["映画館"], forbiddenStrings: ["えいがを"] } });
  const result = evaluateEpisode(input);
  assert.ok(result.checks.some((c) => c.id === "required_strings_present" && c.status === STATUS.FAIL));
  assert.ok(result.checks.some((c) => c.id === "forbidden_strings_absent" && c.status === STATUS.FAIL));
});

test("response privacy leak is detected", () => {
  const input = buildPassingInput();
  input.response.episodePlan = { secret: "plan" };
  input.response.generationResult.normalizedRequest = { input: "x" };
  const result = evaluateEpisode(input);
  const check = result.checks.find((c) => c.id === "response_privacy");
  assert.equal(check.status, STATUS.FAIL);
  assert.ok(Array.isArray(check.actual) && check.actual.length >= 2);
});

test("findResponseLeaks flags image data urls", () => {
  const leaks = findResponseLeaks({ foo: { bar: "data:image/png;base64,AAAA" } });
  assert.ok(leaks.some((l) => /image data URL/.test(l)));
});

test("library save failure fails the playable checks", () => {
  const input = buildPassingInput({ savedLibraryResponse: { status: "error", audio: { base64: "" } } });
  const result = evaluateEpisode(input);
  assert.ok(result.checks.some((c) => c.id === "library_save_succeeds" && c.status === STATUS.FAIL));
  assert.ok(result.checks.some((c) => c.id === "library_playable" && c.status === STATUS.FAIL));
});
