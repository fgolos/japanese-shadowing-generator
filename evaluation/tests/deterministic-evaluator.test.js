"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  evaluateEpisode,
  countLearnerResponseWindows,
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

test("a guided grammar lesson is a canonical format with its own episode type", () => {
  const input = buildPassingInput();
  input.response.validationMeta.requestedPracticeFormat = "guided_grammar_lesson";
  input.response.validationMeta.selectedPracticeFormat = "guided_grammar_lesson";
  input.response.generationResult.episode.episode_type = "guided_grammar_lesson";
  const result = evaluateEpisode(input);
  assert.equal(result.failureCount, 0, JSON.stringify(result.checks.filter((c) => c.status === STATUS.FAIL)));

  // The episode type is still checked against the selected format.
  input.response.generationResult.episode.episode_type = "dialogue_practice";
  const mismatched = evaluateEpisode(input);
  assert.ok(mismatched.checks.some((c) => c.id === "canonical_episode_type_matches" && c.status === STATUS.FAIL));
});

function step(role, interaction, pauseAfterMs, expectsLearnerResponse) {
  return { role, interaction, pauseAfterMs, expectsLearnerResponse };
}

// One section holding every kind of learner response window, plus steps that
// must not be counted.
function episodeWithResponseWindows() {
  return {
    episode_type: "guided_grammar_lesson",
    sections: [{
      id: "sec1",
      steps: [
        // Cue, silence, then the Japanese model answer: independent production.
        step("narrator_ru", "answer", 6000, true),
        step("speaker_female_ja", "listen", 600, false),
        step("narrator_ru", "answer", 4200, true),
        step("speaker_male_ja", "listen", 600, false),
        // Japanese, silence, then narration: the learner says the meaning.
        step("speaker_female_ja", "answer", 3000, true),
        step("narrator_ru", "listen", 600, false),
        // The learner has already heard what they say.
        step("speaker_male_ja", "repeat", 4000, true),
        step("speaker_male_ja", "shadow", 3000, true),
        // Not windows: no response expected, or no silence to respond in.
        step("speaker_female_ja", "shadow", 250, false),
        step("narrator_ru", "answer", 0, true),
        step("speaker_female_ja", "listen", 0, false)
      ]
    }]
  };
}

test("learner response windows are counted by what the learner is asked to do", () => {
  assert.deepEqual(countLearnerResponseWindows(episodeWithResponseWindows()), {
    japaneseProduction: 2,
    comprehension: 1,
    repeat: 1,
    shadow: 1,
    shortestJapaneseProductionMs: 4200
  });
});

test("a case that needs independent production fails on a repeat-only episode", () => {
  const repeatOnly = {
    episode_type: "dialogue_practice",
    sections: [{
      id: "sec1",
      steps: [
        // The meaning is followed at once by the Japanese the learner repeats.
        step("narrator_en", "listen", 0, false),
        step("speaker_female_ja", "repeat", 3000, true),
        step("speaker_female_ja", "shadow", 2500, true)
      ]
    }]
  };
  const input = buildPassingInput({ expectations: { minJapaneseProductionWindows: 1 } });
  input.response.generationResult.episode = repeatOnly;
  const result = evaluateEpisode(input);
  const check = result.checks.find((c) => c.id === "japanese_production_windows_expected");
  assert.equal(check.status, STATUS.FAIL);
  assert.equal(result.metrics.japaneseProductionWindowCount, 0);
  assert.equal(result.metrics.repeatWindowCount, 1);

  // Without the expectation the same episode is not penalised: repeat-only
  // formats are legitimate, the count is simply reported.
  const unconstrained = buildPassingInput();
  unconstrained.response.generationResult.episode = repeatOnly;
  const neutral = evaluateEpisode(unconstrained);
  assert.equal(neutral.checks.find((c) => c.id === "japanese_production_windows_expected").status, STATUS.SKIP);
  assert.equal(neutral.status, STATUS.PASS);
});

test("content expectations are not judged against mock generation", () => {
  const expectations = { requiredStrings: ["映画館"], forbiddenStrings: ["えいがを"] };
  const result = evaluateEpisode(buildPassingInput({ expectations, generationMode: "mock" }));
  for (const id of ["required_strings_present", "forbidden_strings_absent"]) {
    const check = result.checks.find((c) => c.id === id);
    assert.equal(check.status, STATUS.SKIP, id);
    assert.match(check.message, /mock generation/);
  }
  assert.equal(result.failureCount, 0);

  // Real generation is still held to them.
  const real = evaluateEpisode(buildPassingInput({ expectations, generationMode: "real" }));
  assert.equal(real.checks.find((c) => c.id === "required_strings_present").status, STATUS.FAIL);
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

test("a failed generation produces a deterministic fail, never missing", () => {
  const result = evaluateEpisode({
    response: {
      status: "error",
      retryable: false,
      errorCodes: ["PROVIDER_ERROR"],
      userMessage: "Internal server error"
    },
    orchestrationStage: "generation",
    scriptText: ""
  });
  assert.equal(result.status, STATUS.FAIL);
  assert.equal(result.generationSucceeded, false);
  // The hard generation gate fails, never reported as "missing".
  const gate = result.checks.find((c) => c.id === "generation_succeeded");
  assert.equal(gate.status, STATUS.FAIL);
  assert.deepEqual(gate.actual.errorCodes, ["PROVIDER_ERROR"]);
  assert.equal(gate.actual.orchestrationStage, "generation");
  // Episode/audio/sync/library checks are skipped, not a wall of failures.
  const selected = result.checks.find((c) => c.id === "selected_format_canonical");
  assert.equal(selected.status, STATUS.SKIP);
  const audio = result.checks.find((c) => c.id === "audio_artifact_non_zero");
  assert.equal(audio.status, STATUS.SKIP);
  // Only the generation gate (and any privacy leak) counts as a failure.
  assert.equal(result.failureCount, 1);
  assert.equal(result.warningCount, 0);
  // Error codes and stage are preserved in metrics for the dashboard/report.
  assert.deepEqual(result.metrics.errorCodes, ["PROVIDER_ERROR"]);
  assert.equal(result.metrics.orchestrationStage, "generation");
  // No diagnostics supplied -> failureDiagnostics defaults to null.
  assert.equal(result.metrics.failureDiagnostics, null);
});

test("failed generation diagnostics are sanitized into metrics", () => {
  const result = evaluateEpisode({
    response: {
      status: "error",
      errorCodes: ["PLANNED_ORCHESTRATION_EXECUTION_FAILED", "EXEC_X"],
      orchestrationStage: "execution",
      diagnostics: {
        component: "generation",
        stage: "episode_podcast_drill_real",
        generatorId: "dialogue_practice",
        selectedPracticeFormat: "dialogue_practice",
        canonicalEpisodeType: "dialogue_practice",
        attemptCount: 3,
        errorCodes: ["EXEC_X"],
        validationCodes: ["DURATION_BAND_LOW"],
        validationErrors: ["Drill line 3 exceeded the maximum length."],
        retryable: true,
        provider: { apiSurface: "chat_completions", httpStatus: 503, finishReason: "length" },
        // Sensitive material that must never reach the metrics.
        systemPrompt: "you are a helpful assistant",
        thumbnail: "data:image/png;base64,SECRET"
      }
    },
    orchestrationStage: "execution",
    scriptText: ""
  });
  assert.equal(result.status, STATUS.FAIL);
  assert.deepEqual(result.metrics.failureDiagnostics, {
    component: "generation",
    stage: "episode_podcast_drill_real",
    generatorId: "dialogue_practice",
    selectedPracticeFormat: "dialogue_practice",
    canonicalEpisodeType: "dialogue_practice",
    attemptCount: 3,
    errorCodes: ["EXEC_X"],
    validationCodes: ["DURATION_BAND_LOW"],
    validationErrors: ["Drill line 3 exceeded the maximum length."],
    retryable: true,
    provider: { apiSurface: "chat_completions", httpStatus: 503, finishReason: "length" }
  });
  assert.ok(!JSON.stringify(result.metrics).includes("SECRET"));
  assert.ok(!JSON.stringify(result.metrics).includes("helpful assistant"));
});

test("a successful generation carries failureDiagnostics: null", () => {
  const result = evaluateEpisode(buildPassingInput());
  assert.equal(result.metrics.failureDiagnostics, null);
});

test("a failed generation that also leaks internals fails privacy too", () => {
  const result = evaluateEpisode({
    response: {
      status: "error",
      errorCodes: ["ADAPTATION_FAILED"],
      episodePlan: { secret: "plan" }
    },
    orchestrationStage: "adaptation",
    scriptText: ""
  });
  assert.equal(result.status, STATUS.FAIL);
  const privacy = result.checks.find((c) => c.id === "response_privacy");
  assert.equal(privacy.status, STATUS.FAIL);
  assert.equal(result.failureCount, 2);
});

test("a long safe promptTopicLine does not trigger a privacy failure", () => {
  const input = buildPassingInput();
  input.response.validationMeta.promptTopicLine =
    "requestedTopic: " + "とても ながい トピックの せつめいが ここに つづきます。".repeat(8);
  const result = evaluateEpisode(input);
  const privacy = result.checks.find((c) => c.id === "response_privacy");
  assert.equal(privacy.status, STATUS.PASS, JSON.stringify(privacy.actual));
});

test("provider prompts, planner internals and image URLs each fail privacy", () => {
  for (const mutate of [
    (r) => { r.providerPrompt = "x".repeat(500); },
    (r) => { r.systemPrompt = "you are..."; },
    (r) => { r.userPrompt = "translate..."; },
    (r) => { r.rawPrompt = "..."; },
    (r) => { r.plannedGenerationInput = { foo: 1 }; },
    (r) => { r.normalizedRequest = { input: "x" }; },
    (r) => { r.generationResult.episodePlan = { plan: 1 }; },
    (r) => { r.input = { images: [{ data: "AAAA" }] }; },
    (r) => { r.thumbnail = "data:image/png;base64,AAAA"; }
  ]) {
    const input = buildPassingInput();
    mutate(input.response);
    const result = evaluateEpisode(input);
    const privacy = result.checks.find((c) => c.id === "response_privacy");
    assert.equal(privacy.status, STATUS.FAIL, `expected privacy failure for ${mutate}`);
  }
});
