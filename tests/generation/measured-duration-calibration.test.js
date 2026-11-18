const test = require("node:test");
const assert = require("node:assert/strict");

const { buildProgressiveGrammarDrillEpisode } = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
const { composeEpisodeScaffolding } = require("../../server/generation/episodeScaffoldingComposer");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const {
  calibrateEpisodeDurationFromSynthesis,
  measuredSpeechMs,
  CALIBRATION_ERROR_CODE
} = require("../../server/generation/measuredDurationCalibration");
const { generatePodcastDrillAudioPackage } = require("../../server/generation/generatePodcastDrillAudioPackage");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");

// Stage B2 acceptance: measured (post-synthesis) duration recalibration. The
// exact-minute-duration target model and the whole-practice replay-pass product
// model have both been REMOVED. Measured recalibration is now purely
// OBSERVATIONAL: it re-estimates the SAME single-pass content using measured
// speech durations, never duplicating steps into replay passes and never
// comparing the projection to a runtime target band. All fixtures are fully
// offline (no Azure, no network).

const ROLE_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

const PROGRESSIVE_SENTENCE_PAIRS = Array.from({ length: 8 }).map((_, i) => ({
  russianMeaning: `По выходным я занимаюсь разными делами (${i + 1}).`,
  japaneseSentence: `毎日勉強したり、復習したり、記録したりします${"あ".repeat(i)}。`,
  targetEvidenceSpansJa: ["たり"],
  estimatedJapaneseSpeechDurationMs: 2300 + (i * 80)
}));

function buildEpisode(sentencePairs = PROGRESSIVE_SENTENCE_PAIRS) {
  return buildProgressiveGrammarDrillEpisode({
    topic: "週末",
    grammarTarget: "〜たり〜たりする",
    learnerLevel: "genki_16",
    sentencePairs
  });
}

function compose(sentencePairs) {
  return composeEpisodeScaffolding(buildEpisode(sentencePairs), ROLE_OPTIONS);
}

// Build a synthesizedByKey map from an initial synthesis plan, assigning each
// unique request a measured duration via durationForRequest(request).
function synthesizeAll(plan, durationForRequest) {
  const byKey = {};
  for (const request of plan.synthesisRequests) {
    byKey[request.synthesisKey] = {
      synthesisKey: request.synthesisKey,
      durationMs: durationForRequest(request)
    };
  }
  return byKey;
}

function calibrateFrom(initial, synthesizedByKey) {
  return calibrateEpisodeDurationFromSynthesis({
    sourcePlaybackSteps: initial.durationBudgetSourcePlaybackSteps,
    initialPlaybackSteps: initial.playbackSteps,
    initialPlaybackInstances: initial.playbackInstances,
    initialSynthesisPlan: initial.synthesisPlan,
    synthesizedByKey
  });
}

// Unique practice content = the set of distinct role::speakable utterances.
function contentSet(steps) {
  const set = new Set();
  for (const step of steps) {
    const text = (step.speechText && String(step.speechText).trim())
      || String((step && step.text) || "").trim();
    if (text) {
      set.add(`${step.role || ""}::${text}`);
    }
  }
  return set;
}

function initialKeySet(initial) {
  return new Set(initial.synthesisPlan.synthesisRequests.map((request) => request.synthesisKey));
}

test("measured speech duration derivation honours provider result shapes", () => {
  assert.equal(measuredSpeechMs({ durationMs: 1234 }), 1234, "top-level durationMs (mock)");
  assert.equal(measuredSpeechMs({ diagnostics: { durationMs: 5678 } }), 5678, "diagnostics durationMs (azure)");
  assert.equal(Number.isNaN(measuredSpeechMs({})), true, "no measurement -> NaN");
  assert.equal(Number.isNaN(measuredSpeechMs(null)), true, "no result -> NaN");
});

test("measured rebudget re-estimates using measured durations without a second synthesis call", () => {
  const initial = compose();

  // The deterministic pre-synthesis estimate under-predicts real speech length.
  // Inject a measured duration far larger than any per-utterance estimate.
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 6000);

  const calibration = calibrateFrom(initial, synthesizedByKey);
  const budget = calibration.measuredDurationBudget;

  assert.equal(budget.basis, "measured_synthesis");
  assert.equal(budget.status, "observational");
  assert.equal(budget.schemaVersion, "duration_budget_v1");
  assert.equal(budget.missingMeasurementCount, 0, "every unique request had a measurement");
  assert.ok(budget.measuredSpeechItemCount > 0, "at least one measured speech item");
  assert.ok(budget.estimatedToMeasuredSpeechRatio > 1, "measured speech is longer than the estimate");

  // Observational: exactly one pass over the content, no budgeting lever, and the
  // step order/content is unchanged so no replan is triggered.
  assert.equal(budget.passCount, 1, "observation never adds practice passes");
  assert.deepEqual(budget.appliedStrategy, [], "no budgeting lever is applied");
  assert.equal(budget.replanApplied, false, "unchanged single-pass content triggers no replan");
  assert.deepEqual(budget.warnings, [], "complete measurements carry no warnings");
  assert.equal(budget.ratio, undefined, "no runtime target ratio is reported");
  assert.equal(budget.targetMaxSec, undefined, "no target band is reported");

  // No second synthesis call: every measured identity is drawn from the initial keys.
  const initialKeys = initialKeySet(initial);
  for (const link of calibration.synthesisPlan.instanceToSynthesis) {
    assert.ok(initialKeys.has(link.synthesisKey), "instance maps to an already-synthesized key");
  }
  for (const request of calibration.synthesisPlan.synthesisRequests) {
    assert.ok(initialKeys.has(request.synthesisKey), "request reuses an already-synthesized key");
  }
});

test("episode sync contains no pass-suffixed source step ids", () => {
  // The whole-practice replay-pass product model has been removed. Measured
  // recalibration must therefore never emit a `__pN` replay-suffixed source step
  // id into the playback instances or the synthesis link map (the sync inputs).
  const initial = compose();
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 3200);
  const calibration = calibrateFrom(initial, synthesizedByKey);

  for (const step of calibration.playbackSteps) {
    assert.ok(
      !/__p\d+$/.test(String(step.stepId)),
      `playback step id ${step.stepId} must not carry a replay-pass suffix`
    );
  }
  for (const instance of calibration.playbackInstances) {
    assert.ok(
      !/__p\d+$/.test(String(instance.sourceStepId)),
      `sync instance sourceStepId ${instance.sourceStepId} must not carry a replay-pass suffix`
    );
  }
  // The distinct source step ids feeding the synthesis link map are all base ids.
  const sourceStepIds = new Set(calibration.playbackInstances.map((instance) => instance.sourceStepId));
  for (const id of sourceStepIds) {
    assert.equal(String(id).replace(/__p\d+$/, ""), id, "every sync source step id is a base id");
  }
  assert.equal(calibration.measuredDurationBudget.passCount, 1, "exactly one pass over the content");
});

test("measured rebudget never introduces an unsynthesized identity", () => {
  const initial = compose();
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 2500);

  // Happy path: measured plan identities are a strict subset of the initial keys.
  const calibration = calibrateFrom(initial, synthesizedByKey);
  const initialKeys = initialKeySet(initial);
  const measuredKeys = new Set(calibration.synthesisPlan.synthesisRequests.map((r) => r.synthesisKey));
  for (const key of measuredKeys) {
    assert.ok(initialKeys.has(key), "measured key must exist in the initial synthesis plan");
  }

  // Fail-closed: if the initial plan is missing the mapping for one source step,
  // recalibration must throw rather than invent a new synthesis request. Remove
  // every link for the first source step id to drop its identity from the map.
  const firstInstance = initial.playbackInstances[0];
  const droppedSourceStepId = firstInstance.sourceStepId;
  const droppedInstanceIds = new Set(
    initial.playbackInstances
      .filter((instance) => instance.sourceStepId === droppedSourceStepId)
      .map((instance) => instance.instanceId)
  );
  const tamperedPlan = {
    synthesisRequests: initial.synthesisPlan.synthesisRequests,
    instanceToSynthesis: initial.synthesisPlan.instanceToSynthesis.filter(
      (link) => !droppedInstanceIds.has(link.instanceId)
    )
  };

  assert.throws(
    () => calibrateEpisodeDurationFromSynthesis({
      sourcePlaybackSteps: initial.durationBudgetSourcePlaybackSteps,
      initialPlaybackSteps: initial.playbackSteps,
      initialPlaybackInstances: initial.playbackInstances,
      initialSynthesisPlan: tamperedPlan,
      synthesizedByKey
    }),
    (error) => error && error.code === CALIBRATION_ERROR_CODE,
    "missing identity must fail closed"
  );
});

test("measured rebudget preserves the canonical episode and unique teaching content", () => {
  const initial = compose();
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 3000);

  const referenceEpisode = JSON.parse(JSON.stringify(initial.episode));
  const calibration = calibrateFrom(initial, synthesizedByKey);

  // Calibration operates on playback artefacts only; it never returns or mutates
  // the canonical episode.
  assert.equal("episode" in calibration, false, "calibration never emits an episode");
  assert.deepEqual(initial.episode, referenceEpisode, "canonical episode must be untouched");
  assert.ok(validateEpisodeV1(initial.episode).valid, "canonical episode remains valid");

  // The unique teaching content is identical to the pre-budget source content.
  assert.deepEqual(
    [...contentSet(calibration.playbackSteps)].sort(),
    [...contentSet(initial.durationBudgetSourcePlaybackSteps)].sort(),
    "recalibration must not invent, drop, or rewrite unique teaching content"
  );

  // Playback step ids remain globally unique after any pass duplication.
  const stepIds = calibration.playbackSteps.map((step) => step.stepId);
  assert.equal(new Set(stepIds).size, stepIds.length, "playback step ids must be unique");
});

test("audio package recalibrates and synthesizes each unique request exactly once", async () => {
  const initial = compose();

  // Count synthesis calls per key; return real mock WAVs so ffmpeg assembly runs.
  const callsByKey = new Map();
  const synthesize = (request) => {
    callsByKey.set(request.synthesisKey, (callsByKey.get(request.synthesisKey) || 0) + 1);
    return synthesizeMockSpeechWav(request);
  };

  const pkg = await generatePodcastDrillAudioPackage(initial, { synthesize });

  // Every unique request is synthesized exactly once even though recalibration
  // rebuilds the playback plan afterwards.
  const uniqueCount = initial.synthesisPlan.synthesisRequests.length;
  assert.equal(callsByKey.size, uniqueCount, "each unique request appears once");
  for (const [key, count] of callsByKey.entries()) {
    assert.equal(count, 1, `request ${key} synthesized exactly once`);
  }

  // Measured budget is present and reuses the initial identities.
  assert.ok(pkg.measuredDurationBudget, "measured budget present");
  assert.equal(pkg.measuredDurationBudget.basis, "measured_synthesis");
  assert.ok(Array.isArray(pkg.finalPlaybackSteps), "final playback steps present");
  assert.ok(pkg.finalSynthesisPlan && Array.isArray(pkg.finalSynthesisPlan.synthesisRequests), "final synthesis plan present");

  const initialKeys = initialKeySet(initial);
  for (const request of pkg.finalSynthesisPlan.synthesisRequests) {
    assert.ok(initialKeys.has(request.synthesisKey), "final plan reuses already-synthesized keys");
  }
});

test("audio package fails closed when measured calibration references an unsynthesized identity", async () => {
  const initial = compose();

  // Drop the initial synthesis links for the first source step so its identity is
  // absent from the recalibration map. Synthesis still succeeds for every request;
  // only the measured recalibration hits the missing identity and must fail closed.
  const firstInstance = initial.playbackInstances[0];
  const droppedSourceStepId = firstInstance.sourceStepId;
  const droppedInstanceIds = new Set(
    initial.playbackInstances
      .filter((instance) => instance.sourceStepId === droppedSourceStepId)
      .map((instance) => instance.instanceId)
  );
  const tamperedInput = {
    ...initial,
    synthesisPlan: {
      ...initial.synthesisPlan,
      instanceToSynthesis: initial.synthesisPlan.instanceToSynthesis.filter(
        (link) => !droppedInstanceIds.has(link.instanceId)
      )
    }
  };

  // Count synthesis calls per key; a fail-closed calibration must NOT trigger a
  // second synthesis pass.
  const callsByKey = new Map();
  const synthesize = (request) => {
    callsByKey.set(request.synthesisKey, (callsByKey.get(request.synthesisKey) || 0) + 1);
    return synthesizeMockSpeechWav(request);
  };

  let thrown = null;
  try {
    await generatePodcastDrillAudioPackage(tamperedInput, { synthesize });
    assert.fail("expected a fail-closed calibration error");
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown, "an error must be thrown");
  assert.equal(thrown.code, CALIBRATION_ERROR_CODE, "stable calibration error code is propagated");
  assert.equal(
    thrown.message,
    "Measured duration calibration failed a required invariant.",
    "the surfaced error carries a fixed, safe message"
  );

  // No second synthesis call occurred: each unique request was synthesized once.
  for (const [key, count] of callsByKey.entries()) {
    assert.equal(count, 1, `request ${key} synthesized at most once`);
  }

  // The surfaced error leaks no synthesis key, source step id/instance id, speech
  // text, provider output, voice name, or internal exception prose.
  const serialized = `${thrown.message} ${thrown.stack || ""} ${JSON.stringify(thrown.diagnostics || "")}`;
  const forbidden = new Set();
  for (const request of initial.synthesisPlan.synthesisRequests) {
    forbidden.add(request.synthesisKey);
    if (request.text) forbidden.add(request.text);
    if (request.voice) forbidden.add(request.voice);
  }
  for (const instance of initial.playbackInstances) {
    forbidden.add(instance.sourceStepId);
    forbidden.add(instance.instanceId);
  }
  forbidden.add("unsynthesized");
  for (const secret of forbidden) {
    if (typeof secret === "string" && secret.length > 0) {
      assert.equal(
        serialized.includes(secret),
        false,
        `error must not leak "${secret.substring(0, 24)}"`
      );
    }
  }
});

test("audio package unavailable calibration keeps final playback plan consistent", async () => {
  const initial = compose();

  // In the observational model the budgeted plan equals the pre-budget source plan
  // (no replay passes are ever added), so the final plan is simply the plan used.
  const input = { ...initial };
  // Remove the pre-budget source so measured recalibration legitimately cannot run.
  delete input.durationBudgetSourcePlaybackSteps;

  const pkg = await generatePodcastDrillAudioPackage(input, {
    synthesize: (request) => synthesizeMockSpeechWav(request)
  });

  assert.equal(pkg.measuredDurationBudget.status, "unavailable", "calibration is legitimately unavailable");
  assert.deepEqual(pkg.measuredDurationBudget.warnings, [], "unavailable status carries no exception prose");

  // finalPlaybackSteps must equal the plan actually used to expand playback
  // instances, assemble audio, and build sync — i.e. the initial budgeted plan.
  assert.deepEqual(pkg.finalPlaybackSteps, initial.playbackSteps, "final plan is the budgeted plan actually used");
  assert.deepEqual(pkg.playbackInstances, initial.playbackInstances, "instances match the budgeted plan");
});

test("measured budget is observational: single pass, no lever, no target band", () => {
  const initial = compose();
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 2000);
  const budget = calibrateFrom(initial, synthesizedByKey).measuredDurationBudget;

  assert.equal(budget.status, "observational", "measured budget is always observational");
  assert.equal(budget.passCount, 1, "exactly one pass over the content");
  assert.deepEqual(budget.appliedStrategy, [], "no budgeting lever is ever applied");
  assert.equal(budget.replanApplied, false, "unchanged single-pass content triggers no replan");
  assert.deepEqual(budget.warnings, [], "complete measurements carry no warnings");
  assert.equal(budget.targetMinSec, undefined, "no target band minimum is reported");
  assert.equal(budget.targetMaxSec, undefined, "no target band maximum is reported");
  assert.equal(budget.ratio, undefined, "no runtime target ratio is reported");
  assert.ok(Number.isFinite(budget.projectedAfterSec), "a finite measured projection is reported");
  assert.equal(budget.projectedAfterSec, budget.estimatedDurationSec, "projection mirrors the observed estimate");
});

test("measured budget warns only when measurements are incomplete", () => {
  const initial = compose();
  // Provide measurements for none of the requests: every request is missing.
  const budget = calibrateFrom(initial, {}).measuredDurationBudget;

  assert.equal(budget.status, "observational", "incomplete data is still observational, never limited");
  assert.ok(budget.missingMeasurementCount > 0, "missing measurements are counted");
  assert.deepEqual(
    budget.warnings,
    ["DURATION_MEASURED_DATA_INCOMPLETE"],
    "incomplete measured data raises the single documented warning"
  );
});
