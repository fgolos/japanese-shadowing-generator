const test = require("node:test");
const assert = require("node:assert/strict");

const {
  expandEpisodePlaybackInstances,
  EPISODE_PLAYBACK_INSTANCE_ERROR_CODE
} = require("../../server/generation/episodePlaybackInstanceExpander");

const STEP_TEXT = "\u4eca\u65e5\u306f\u9031\u672b\u306e\u4e88\u5b9a\u3092\u8a71\u3057\u307e\u3059\u3002";
const STEP_KANA = "\u304d\u3087\u3046\u306f\u3057\u3085\u3046\u307e\u3064\u306e\u3088\u3066\u3044\u3092\u306f\u306a\u3057\u307e\u3059\u3002";
const STEP_SPEECH_TEXT = "\u304d\u3087\u3046\u306f\u3057\u3085\u3046\u307e\u3064\u306e\u3088\u3066\u3044\u3092\u306f\u306a\u3057\u307e\u3059";

function buildPlaybackSteps() {
  return [
    {
      stepId: "step-1",
      sectionId: "sec-1",
      sectionType: "vocabulary_warmup",
      playbackOrder: 0,
      role: "speaker_female_ja",
      text: STEP_TEXT,
      speechText: null,
      pronunciation_kana: STEP_KANA,
      repeatCount: 2,
      pauseAfterMs: 500,
      synthesisSpeed: 0.95,
      interaction: "repeat",
      expectsLearnerResponse: true
    },
    {
      stepId: "step-2",
      sectionId: "sec-2",
      sectionType: "flowing_dialogue",
      playbackOrder: 1,
      role: "narrator_en",
      text: "Repeat once.",
      speechText: "  Repeat once for timing.  ",
      pronunciation_kana: "\u30ea\u30d4\u30fc\u30c8",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 1,
      interaction: "listen",
      expectsLearnerResponse: false
    }
  ];
}

test("repeatCount expansion creates one instance per occurrence", () => {
  const instances = expandEpisodePlaybackInstances(buildPlaybackSteps());

  assert.equal(instances.length, 3);
  assert.equal(instances.filter((item) => item.sourceStepId === "step-1").length, 2);
  assert.equal(instances.filter((item) => item.sourceStepId === "step-2").length, 1);
});

test("stable instance id format is stepId__occurrence", () => {
  const instances = expandEpisodePlaybackInstances(buildPlaybackSteps());

  assert.deepEqual(
    instances.map((item) => item.instanceId),
    ["step-1__1", "step-1__2", "step-2__1"]
  );
});

test("playbackIndex is global and zero-based", () => {
  const instances = expandEpisodePlaybackInstances(buildPlaybackSteps());

  assert.deepEqual(
    instances.map((item) => item.playbackIndex),
    [0, 1, 2]
  );
});

test("role, display text, and speakableText are preserved", () => {
  const instances = expandEpisodePlaybackInstances(buildPlaybackSteps());
  const first = instances[0];

  assert.equal(first.sourceStepId, "step-1");
  assert.equal(first.sectionId, "sec-1");
  assert.equal(first.sectionType, "vocabulary_warmup");
  assert.equal(first.occurrence, 1);
  assert.equal(first.role, "speaker_female_ja");
  assert.equal(first.text, STEP_TEXT);
  assert.equal(first.speakableText, STEP_KANA);
  assert.equal(first.pauseAfterMs, 500);
  assert.equal(first.synthesisSpeed, 0.95);
  assert.equal(first.interaction, "repeat");
  assert.equal(first.expectsLearnerResponse, true);
});

test("speechText and pronunciation_kana are resolved through resolver rules", () => {
  const instances = expandEpisodePlaybackInstances(buildPlaybackSteps());

  assert.equal(instances[0].speakableText, STEP_KANA);
  assert.equal(instances[2].speakableText, "Repeat once for timing.");
});

test("duplicate source step ids fail clearly", () => {
  const steps = buildPlaybackSteps();
  steps[1].stepId = "step-1";

  assert.throws(
    () => expandEpisodePlaybackInstances(steps),
    (error) => {
      assert.equal(error && error.code, EPISODE_PLAYBACK_INSTANCE_ERROR_CODE);
      return /duplicate source step id/i.test(String(error && error.message));
    }
  );
});

test("invalid repeatCount fails clearly", () => {
  const steps = buildPlaybackSteps();
  steps[0].repeatCount = 0;

  assert.throws(
    () => expandEpisodePlaybackInstances(steps),
    (error) => {
      assert.equal(error && error.code, EPISODE_PLAYBACK_INSTANCE_ERROR_CODE);
      return /repeatCount/i.test(String(error && error.message));
    }
  );
});

test("empty speakable text fails clearly", () => {
  const steps = buildPlaybackSteps();
  steps[0].speechText = "   ";
  steps[0].pronunciation_kana = "\t";
  steps[0].text = "";

  assert.throws(
    () => expandEpisodePlaybackInstances(steps),
    (error) => {
      assert.equal(error && error.code, EPISODE_PLAYBACK_INSTANCE_ERROR_CODE);
      return /speakable text/i.test(String(error && error.message));
    }
  );
});
