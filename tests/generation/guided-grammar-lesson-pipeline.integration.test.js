const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES
} = require("../../server/generation/episodePlanContract");
const {
  adaptEpisodePlanToGenerationInput
} = require("../../server/generation/episodePlanToGenerationInputAdapter");
const {
  createPlannedGenerationExecutor
} = require("../../server/generation/plannedGenerationExecutor");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const {
  exportEpisodeScript,
  GUIDED_GRAMMAR_SECTION_TYPE_LABELS_RU
} = require("../../server/generation/episodeScriptExporter");
const {
  validateEpisodeV1,
  GUIDED_GRAMMAR_LESSON_SECTION_ORDER
} = require("../../server/generation/episodeV1Contract");

const GRAMMAR_FOCUS = "\u0447\u0430\u0441\u0442\u0438\u0446\u044b \u306f \u0438 \u304c";

const EPISODE_SYNTHESIS_OPTIONS = Object.freeze({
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
});

const EMPTY_MATERIAL = Object.freeze({
  grammarPoints: [],
  vocabulary: [],
  examples: [],
  instructions: []
});

function buildPlan() {
  return {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat: "guided_grammar_lesson",
    selectedPracticeFormat: "guided_grammar_lesson",
    selectionReason: "The learner asked for a guided grammar lesson.",
    confidence: 0.9,
    interpretedGoal: "Practise the requested particles.",
    groundingMode: GROUNDING_MODES.TOPIC_INSPIRED,
    observedMaterial: { ...EMPTY_MATERIAL },
    generatedSupportingMaterial: { ...EMPTY_MATERIAL },
    generationBrief: {
      kind: "guided_grammar_lesson",
      grammarFocus: GRAMMAR_FOCUS,
      lessonScopeSummary: "Basic topic and subject marking at beginner level.",
      generationConstraints: ["Stay inside the declared scope."]
    }
  };
}

async function runPipeline() {
  const requestResult = normalizeEpisodeInputRequest({
    input: { text: GRAMMAR_FOCUS },
    practiceFormat: "guided_grammar_lesson",
    targetDurationSec: 420
  });
  assert.equal(requestResult.ok, true);

  const adapted = adaptEpisodePlanToGenerationInput(requestResult.normalizedRequest, buildPlan());
  assert.equal(adapted.ok, true, JSON.stringify(adapted.errorCodes || []));

  const generationService = createGenerateLessonService(
    { GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: EPISODE_SYNTHESIS_OPTIONS
    }
  );
  const executor = createPlannedGenerationExecutor({ generationService });
  const executed = await executor.execute(adapted.plannedGenerationInput, {});
  assert.equal(executed.ok, true, JSON.stringify(executed.errorCodes || []));
  return executed.generationResult;
}

test("guided grammar pipeline: the universal endpoint contracts reach the deterministic builder", async () => {
  const payload = await runPipeline();
  assert.equal(payload.status, "ok");

  const episode = payload.generationResult.episode;
  assert.equal(episode.formatVersion, "episode_v1");
  assert.equal(episode.format, "podcast_drill");
  assert.equal(episode.episode_type, "guided_grammar_lesson");

  const validation = validateEpisodeV1(episode);
  assert.equal(validation.valid, true, JSON.stringify(validation.diagnostics || []));

  assert.deepEqual(
    episode.sections.map((section) => section.type),
    GUIDED_GRAMMAR_LESSON_SECTION_ORDER.slice()
  );
});

test("guided grammar pipeline: the validated grammar profile is returned with the artifacts", async () => {
  const payload = await runPipeline();
  const profile = payload.generationResult.diagnostics.guidedGrammarProfile;
  assert.ok(profile, "grammar profile is exposed with the generation artifacts");
  assert.equal(profile.schemaVersion, "grammar_profile_v1");
  assert.ok(profile.targets.length >= 1);
});

test("guided grammar pipeline: synthesis planning routes Russian through narrator_ru", async () => {
  const payload = await runPipeline();
  const requests = payload.generationResult.synthesisPlan.synthesisRequests;
  assert.ok(requests.length > 0);

  const russianRequests = requests.filter((request) => request.role === "narrator_ru");
  assert.ok(russianRequests.length > 0, "Russian narration is present");
  for (const request of russianRequests) {
    assert.equal(request.locale, "ru-RU");
    assert.equal(request.voice, "ru-RU-SvetlanaNeural");
  }

  assert.equal(
    requests.some((request) => request.role === "narrator_en"),
    false,
    "no English narrator is used"
  );

  const japaneseVoices = new Set(
    requests
      .filter((request) => request.role !== "narrator_ru")
      .map((request) => request.voice)
  );
  assert.ok(japaneseVoices.size >= 2, "dialogue speakers use distinct Japanese voices");
  for (const voice of japaneseVoices) {
    assert.match(voice, /^ja-JP-/);
  }
});

test("guided grammar pipeline: playback steps stay inside the pause contract", async () => {
  const payload = await runPipeline();
  const steps = payload.generationResult.playbackSteps;
  assert.ok(steps.length > 0);
  for (const step of steps) {
    assert.ok(step.pauseAfterMs >= 0 && step.pauseAfterMs <= 10000);
    if (step.expectsLearnerResponse) {
      assert.ok(step.pauseAfterMs >= 2000, "learner response windows meet the minimum");
    }
  }
});

test("guided grammar pipeline: the script export reuses the shared exporter", async () => {
  const payload = await runPipeline();
  const exported = exportEpisodeScript(payload.generationResult.episode);
  const text = exported.txtBuffer.toString("utf8");
  assert.ok(text.includes("[РУ]"), "Russian narration is labelled in the script export");
  assert.equal(/[A-Za-z]/.test(text), false, "guided lesson export contains no English or Latin metadata");
  for (const sectionId of GUIDED_GRAMMAR_LESSON_SECTION_ORDER) {
    const label = GUIDED_GRAMMAR_SECTION_TYPE_LABELS_RU[sectionId];
    assert.ok(label, `section ${sectionId} has an export label`);
    assert.ok(text.includes(label), `section label ${label} is exported`);
  }
});
