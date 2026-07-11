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
const {
  MAX_PAUSE_MS,
  MAX_PRACTICE_PASSES
} = require("../../server/generation/episodeDurationBudgeter");
const { generatePodcastDrillAudioPackage } = require("../../server/generation/generatePodcastDrillAudioPackage");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");

// Stage B2 acceptance: measured (post-synthesis) duration recalibration. All
// fixtures are fully offline (no Azure, no network). Measured durations are
// injected directly (or derived from mock WAVs) so the recalibration path is
// exercised without a second speech-provider call.

const ROLE_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

const PROGRESSIVE_SENTENCE_PAIRS = Array.from({ length: 8 }).map((_, i) => ({
  englishMeaning: `On weekends I do various things (${i + 1}).`,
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

function compose(targetDurationSec, sentencePairs) {
  return composeEpisodeScaffolding(buildEpisode(sentencePairs), ROLE_OPTIONS, { targetDurationSec });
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

function calibrateFrom(initial, synthesizedByKey, targetDurationSec) {
  return calibrateEpisodeDurationFromSynthesis({
    sourcePlaybackSteps: initial.durationBudgetSourcePlaybackSteps,
    initialPlaybackSteps: initial.playbackSteps,
    initialPlaybackInstances: initial.playbackInstances,
    initialSynthesisPlan: initial.synthesisPlan,
    synthesizedByKey,
    targetDurationSec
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

test("measured rebudget corrects a deliberately wrong pre-synthesis estimate without a second synthesis call", () => {
  const targetDurationSec = 300;
  const initial = compose(targetDurationSec);

  // The deterministic pre-synthesis estimate under-predicts real speech length.
  // Inject a measured duration far larger than any per-utterance estimate so the
  // measured budget must choose FEWER practice passes to hit the same target.
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 6000);

  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);
  const budget = calibration.measuredDurationBudget;

  assert.equal(budget.basis, "measured_synthesis");
  assert.equal(budget.schemaVersion, "duration_budget_v1");
  assert.equal(budget.missingMeasurementCount, 0, "every unique request had a measurement");
  assert.ok(budget.measuredSpeechItemCount > 0, "at least one measured speech item");
  assert.ok(budget.estimatedToMeasuredSpeechRatio > 1, "measured speech is longer than the estimate");

  // The wrong estimate is corrected: the plan is replanned and uses fewer passes.
  assert.equal(budget.replanApplied, true, "recalibration changed the plan");
  assert.ok(
    budget.passCount < initial.durationBudget.passCount,
    `measured passes (${budget.passCount}) should be fewer than estimated passes (${initial.durationBudget.passCount})`
  );
  assert.ok(budget.ratio >= 0.7, `measured ratio ${budget.ratio} should not starve below 0.7`);

  // No second synthesis call: every measured identity is drawn from the initial keys.
  const initialKeys = initialKeySet(initial);
  for (const link of calibration.synthesisPlan.instanceToSynthesis) {
    assert.ok(initialKeys.has(link.synthesisKey), "instance maps to an already-synthesized key");
  }
  for (const request of calibration.synthesisPlan.synthesisRequests) {
    assert.ok(initialKeys.has(request.synthesisKey), "request reuses an already-synthesized key");
  }
});

test("measured rebudget never introduces an unsynthesized identity", () => {
  const targetDurationSec = 300;
  const initial = compose(targetDurationSec);
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 2500);

  // Happy path: measured plan identities are a strict subset of the initial keys.
  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);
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
      synthesizedByKey,
      targetDurationSec
    }),
    (error) => error && error.code === CALIBRATION_ERROR_CODE,
    "missing identity must fail closed"
  );
});

test("measured rebudget preserves the canonical episode and unique teaching content", () => {
  const targetDurationSec = 300;
  const initial = compose(targetDurationSec);
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 3000);

  const referenceEpisode = JSON.parse(JSON.stringify(initial.episode));
  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);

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

test("unreachable duration succeeds with a limited warning and no silence filler", () => {
  const targetDurationSec = 420;
  // A single-pair episode is too small to reach the longest band even at the
  // maximum number of practice passes with bounded pauses.
  const initial = compose(targetDurationSec, PROGRESSIVE_SENTENCE_PAIRS.slice(0, 1));

  // Measured durations far shorter than the target: even the maximum number of
  // whole practice passes and bounded pauses cannot reach the band.
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 50);

  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);
  const budget = calibration.measuredDurationBudget;

  assert.equal(budget.status, "limited", "unreachable target is reported as limited");
  assert.ok(
    budget.warnings.includes("DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS"),
    "must warn that the target is unreachable within limits"
  );
  assert.equal(budget.passCount, MAX_PRACTICE_PASSES, "levers are pushed to the maximum pass count");

  // No silence filler: pauses stay bounded and the unique content is unchanged.
  for (const step of calibration.playbackSteps) {
    if (Number.isFinite(step.pauseAfterMs)) {
      assert.ok(step.pauseAfterMs <= MAX_PAUSE_MS, "pauses never exceed the bounded maximum");
    }
  }
  assert.deepEqual(
    [...contentSet(calibration.playbackSteps)].sort(),
    [...contentSet(initial.durationBudgetSourcePlaybackSteps)].sort(),
    "unreachable duration must not pad with invented content"
  );
});

test("audio package recalibrates and synthesizes each unique request exactly once", async () => {
  const targetDurationSec = 300;
  const initial = compose(targetDurationSec);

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
  const targetDurationSec = 300;
  const initial = compose(targetDurationSec);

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
  const targetDurationSec = 300;
  const initial = compose(targetDurationSec);

  // Precondition: at this target the estimated budget adds practice passes, so the
  // budgeted plan actually used differs from the pre-budget source plan.
  assert.ok(initial.durationBudget.passCount > 1, "estimated budget adds practice passes");

  // Remove the resolved target so measured recalibration legitimately cannot run.
  const input = { ...initial };
  delete input.durationBudget;

  const pkg = await generatePodcastDrillAudioPackage(input, {
    synthesize: (request) => synthesizeMockSpeechWav(request)
  });

  assert.equal(pkg.measuredDurationBudget.status, "unavailable", "calibration is legitimately unavailable");
  assert.deepEqual(pkg.measuredDurationBudget.warnings, [], "unavailable status carries no exception prose");

  // finalPlaybackSteps must equal the plan actually used to expand playback
  // instances, assemble audio, and build sync — i.e. the initial budgeted plan.
  assert.deepEqual(pkg.finalPlaybackSteps, initial.playbackSteps, "final plan is the budgeted plan actually used");
  assert.deepEqual(pkg.playbackInstances, initial.playbackInstances, "instances match the budgeted plan");

  // And it must NOT be the pre-budget source plan when the two differ.
  assert.notDeepEqual(
    initial.playbackSteps,
    initial.durationBudgetSourcePlaybackSteps,
    "budgeted plan differs from the pre-budget source plan"
  );
  assert.notDeepEqual(
    pkg.finalPlaybackSteps,
    initial.durationBudgetSourcePlaybackSteps,
    "final plan is not the pre-budget source plan"
  );
});

test("measured budget reports applied when replanApplied is true", () => {
  const targetDurationSec = 300;
  const initial = compose(targetDurationSec);

  // Find a uniform measured speech duration where a single measured pass lands
  // inside the target band, so the measured budgeter applies no explicit lever,
  // yet the plan still changes from the multi-pass estimate (replan applied).
  let found = null;
  for (let d = 500; d <= 60000 && !found; d += 100) {
    const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => d);
    const budget = calibrateFrom(initial, synthesizedByKey, targetDurationSec).measuredDurationBudget;
    if (budget.appliedStrategy.length === 0 && budget.replanApplied === true) {
      found = budget;
    }
  }

  assert.ok(found, "a measured scenario with an empty lever set but a changed plan must exist");
  assert.equal(found.passCount, 1, "the changed plan is a single measured pass");
  assert.equal(found.replanApplied, true, "the plan changed versus the estimate");
  assert.deepEqual(found.appliedStrategy, [], "no explicit budgeting lever was applied");
  assert.equal(found.status, "applied", "a changed plan is reported as applied, never unchanged");
});

test("measured budget reports limited when final projection remains outside target band", () => {
  const targetDurationSec = 180;
  const initial = compose(targetDurationSec);

  // Measured durations so long that even a single mandatory pass overshoots the top
  // of the target band; no bounded lever can shorten it and no silence is added.
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 60000);
  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);
  const budget = calibration.measuredDurationBudget;

  assert.equal(budget.status, "limited", "an out-of-band projection is reported as limited");
  assert.ok(
    budget.warnings.includes("DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS"),
    "must warn that the target is unreachable within limits (above band)"
  );
  assert.equal(budget.passCount, 1, "cannot drop below a single mandatory pass");
  assert.ok(
    budget.projectedAfterSec > budget.targetMaxSec,
    `projection ${budget.projectedAfterSec}s must exceed the band max ${budget.targetMaxSec}s`
  );

  // No silence filler: pauses stay bounded and the unique content is unchanged.
  for (const step of calibration.playbackSteps) {
    if (Number.isFinite(step.pauseAfterMs)) {
      assert.ok(step.pauseAfterMs <= MAX_PAUSE_MS, "pauses never exceed the bounded maximum");
    }
  }
  assert.deepEqual(
    [...contentSet(calibration.playbackSteps)].sort(),
    [...contentSet(initial.durationBudgetSourcePlaybackSteps)].sort(),
    "above-band handling must not pad with invented content"
  );
});

test("measured budget reports limited when below target band even without maxing practice passes", () => {
  const targetDurationSec = 420;
  // Six sentence pairs at a measured 4s/utterance: the shared budget policy settles
  // on three whole practice passes (well under MAX_PRACTICE_PASSES) and neither an
  // extra pass (it would breach the hard-over guard) nor the repeat/pause levers can
  // close the remaining gap, so the projection stays just below the band minimum.
  const initial = compose(targetDurationSec, PROGRESSIVE_SENTENCE_PAIRS.slice(0, 6));
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 4000);
  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);
  const budget = calibration.measuredDurationBudget;

  assert.ok(
    budget.projectedAfterSec < budget.targetMinSec,
    `projection ${budget.projectedAfterSec}s must fall below the band minimum ${budget.targetMinSec}s`
  );
  assert.ok(
    budget.passCount < MAX_PRACTICE_PASSES,
    `pass count ${budget.passCount} must be below the maximum ${MAX_PRACTICE_PASSES}`
  );
  assert.equal(budget.status, "limited", "a below-band projection is reported as limited");
  assert.ok(
    budget.warnings.includes("DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS"),
    "must warn that the target is unreachable within limits (below band)"
  );

  // No silence filler: pauses stay bounded and the unique content is unchanged.
  for (const step of calibration.playbackSteps) {
    if (Number.isFinite(step.pauseAfterMs)) {
      assert.ok(step.pauseAfterMs <= MAX_PAUSE_MS, "pauses never exceed the bounded maximum");
    }
  }
  assert.deepEqual(
    [...contentSet(calibration.playbackSteps)].sort(),
    [...contentSet(initial.durationBudgetSourcePlaybackSteps)].sort(),
    "below-band handling must not pad with invented content"
  );
});

test("measured budget reports limited when above target band even after bounded compression", () => {
  const targetDurationSec = 300;
  // Three sentence pairs at a measured 14s/utterance: the policy settles on two whole
  // passes (not the single-pass floor) and, even after bounded pause compression, the
  // projection remains above the band maximum. The limited decision must not depend on
  // the pass count being floored.
  const initial = compose(targetDurationSec, PROGRESSIVE_SENTENCE_PAIRS.slice(0, 3));
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 14000);
  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);
  const budget = calibration.measuredDurationBudget;

  assert.ok(
    budget.projectedAfterSec > budget.targetMaxSec,
    `projection ${budget.projectedAfterSec}s must exceed the band max ${budget.targetMaxSec}s`
  );
  assert.ok(budget.passCount > 1, `pass count ${budget.passCount} must not be floored to a single pass`);
  assert.equal(budget.status, "limited", "an above-band projection is reported as limited");
  assert.ok(
    budget.warnings.includes("DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS"),
    "must warn that the target is unreachable within limits (above band)"
  );

  // No silence filler: pauses stay bounded and the unique content is unchanged.
  for (const step of calibration.playbackSteps) {
    if (Number.isFinite(step.pauseAfterMs)) {
      assert.ok(step.pauseAfterMs <= MAX_PAUSE_MS, "pauses never exceed the bounded maximum");
    }
  }
  assert.deepEqual(
    [...contentSet(calibration.playbackSteps)].sort(),
    [...contentSet(initial.durationBudgetSourcePlaybackSteps)].sort(),
    "above-band handling must not pad with invented content"
  );
});

test("measured budget keeps applied only when final projection is inside target band", () => {
  const targetDurationSec = 300;
  // Seven sentence pairs at a measured 0.5s/utterance: the policy replans to four whole
  // practice passes and the measured projection lands inside the target band, so the
  // outcome must remain a clean "applied" replan with no unreachable warning.
  const initial = compose(targetDurationSec, PROGRESSIVE_SENTENCE_PAIRS.slice(0, 7));
  const synthesizedByKey = synthesizeAll(initial.synthesisPlan, () => 500);
  const calibration = calibrateFrom(initial, synthesizedByKey, targetDurationSec);
  const budget = calibration.measuredDurationBudget;

  assert.ok(
    budget.projectedAfterSec >= budget.targetMinSec && budget.projectedAfterSec <= budget.targetMaxSec,
    `projection ${budget.projectedAfterSec}s must fall inside [${budget.targetMinSec}, ${budget.targetMaxSec}]`
  );
  assert.equal(budget.replanApplied, true, "the measured plan changed versus the estimate");
  assert.equal(budget.status, "applied", "an in-band changed plan stays applied");
  assert.equal(
    budget.warnings.includes("DURATION_TARGET_UNREACHABLE_WITHIN_LIMITS"),
    false,
    "an in-band projection must not warn about being unreachable"
  );
});
