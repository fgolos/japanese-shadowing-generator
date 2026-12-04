const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");

const { createCloudFixture, ownerHeaders, commitPending } = require("./support/cloudFixture");
const { createAppServer } = require("../../server/index");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createConfiguredPlannedEpisodeRuntime } = require("../../server/generation/plannedEpisodeRuntime");
const { createMockEpisodePlanner } = require("../../server/generation/mockEpisodePlanner");
const { createPlannedGenerationExecutor } = require("../../server/generation/plannedGenerationExecutor");
const { createPlannedEpisodeGenerationOrchestrator } = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { PRACTICE_FORMAT_IDS, AUTO_PRACTICE_FORMAT } = require("../../server/generation/episodePracticeFormatRegistry");
const { FORMAT_TO_CANONICAL_EPISODE_TYPE } = require("../../server/generation/plannedGenerationInputContract");
const {
  EPISODE_PLAN_SCHEMA_VERSION,
  GROUNDING_MODES
} = require("../../server/generation/episodePlanContract");
const {
  buildMockGrammarProfile,
  buildMockLessonContent,
  buildMockSemanticReview
} = require("../../server/generation/guidedGrammarMockContent");

// ---------------------------------------------------------------------------
// Shared offline fixtures
// ---------------------------------------------------------------------------

const EPISODE_PREVIEW_SYNTHESIS_OPTIONS = {
  defaults: { locale: "ja-JP", outputFormat: "riff-24khz-16bit-mono-pcm", synthesisSettingsVersion: 1 },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" },
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" }
  }
};

const PNG_1X1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const VALID_IMAGE = { mimeType: "image/png", dataUrl: PNG_1X1 };

// A deterministic Pass-1 adapter for the real progressive_sentence_drill branch.
const PROGRESSIVE_WISH_PREDICATES = [
  "電車が時間どおりに来る",
  "会議が予定どおりに終わる",
  "天気が晴れる",
  "資料が今日中に完成する",
  "予約が取れる",
  "荷物が明日届く",
  "試験の結果がいい",
  "店がまだ開いている",
  "バスがすぐ来る",
  "静かな席に座れる",
  "発表がうまくいく",
  "渋滞が少ない",
  "友だちが参加できる",
  "体調が早く良くなる",
  "予算内で買える",
  "操作が簡単に終わる",
  "連絡が早く来る"
];

function buildProgressivePass1Adapter() {
  const sentencePairs = PROGRESSIVE_WISH_PREDICATES.slice(0, 8).map((predicate, index) => ({
    russianMeaning: `Надеюсь, пункт ${index + 1} пройдёт хорошо.`,
    japaneseSentence: `${predicate}といいですね。`,
    targetEvidenceSpansJa: ["といい"],
    estimatedJapaneseSpeechDurationMs: 2500 + index
  }));
  return {
    mode: "real",
    generatePass1: async () => ({
      rawOutput: JSON.stringify({ sentencePairs, diagnostics: ["provider_ok"], warnings: [] })
    }),
    // The guided grammar lesson runs offline through the same deterministic
    // mock content builders the mock provider adapter uses, so this injected
    // adapter stays usable for every format in the matrix.
    analyzeGuidedGrammar: async (request) => ({
      rawOutput: JSON.stringify(buildMockGrammarProfile(request && request.request))
    }),
    generateGuidedGrammarLessonContent: async (request) => {
      const profile = request && request.profile
        ? request.profile
        : buildMockGrammarProfile(request && request.request);
      return { rawOutput: JSON.stringify(buildMockLessonContent(profile)) };
    },
    reviewGuidedGrammarLesson: async () => ({
      rawOutput: JSON.stringify(buildMockSemanticReview())
    }),
    reviewProgressiveGrammarDrill: async ({ items }) => ({
      rawOutput: JSON.stringify(items.map((item) => ({
        id: item.id,
        valid: true,
        checks: {
          requestedGrammarUsedCorrectly: true,
          evidenceSpansAccurate: true,
          requestedVariantOrNuancePreserved: true,
          naturalJapanese: true,
          russianMeaningAligned: true,
          learnerLevelAppropriate: true
        },
        reason: null
      })))
    })
  };
}

// Real audio generator running in mock speech mode (no network, no paid call).
const audioGenerator = async (scaffoldingResult, audioOptions) => {
  const { generatePodcastDrillAudioPackage } = require("../../server/generation/generatePodcastDrillAudioPackage");
  return generatePodcastDrillAudioPackage(scaffoldingResult, audioOptions);
};

function emptyMaterial() {
  return { grammarPoints: [], vocabulary: [], examples: [], instructions: [] };
}

function buildBrief(format) {
  switch (format) {
    case PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL:
      return {
        kind: format,
        learningTarget: "te-form",
        transformationDimension: "tense",
        sourceMaterialSummary: "supplied sentences",
        generationConstraints: ["keep it natural"]
      };
    case PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE:
      return {
        kind: format,
        scenario: "ordering coffee",
        communicativeObjective: "make a request",
        targetLanguageOrMaterial: "polite requests",
        generationConstraints: ["two speakers"]
      };
    case PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL:
      return {
        kind: format,
        productionObjective: "say conditional and concessive sentences without help",
        targetLanguageOrMaterial: "conditional and concessive sentences",
        learnerScope: "beginner who has finished lessons 1-24",
        generationConstraints: ["everyday situations"]
      };
    case PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON:
      return {
        kind: format,
        grammarFocus: "\u306f and \u304c",
        lessonScopeSummary: "topic marking versus subject marking",
        sourceMaterialNotes: ["learner asked for a contrast lesson"],
        generationConstraints: ["contrast both particles"]
      };
    case PRACTICE_FORMAT_IDS.VOCABULARY_DRILL:
      return {
        kind: format,
        vocabularySelectionObjective: "review supplied terms",
        suppliedVocabularyItems: [{ value: "term-a", mode: "exact_term" }],
        topicOrSourceScope: "fruit",
        generationConstraints: ["use each term"]
      };
    case PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL:
    default:
      return {
        kind: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
        targetStructureOrGoal: "build sentences",
        progressionObjective: "increase length",
        sourceMaterialSummary: "supplied grammar point",
        generationConstraints: ["one structure"]
      };
  }
}

function buildPlan(requestedPracticeFormat, selectedPracticeFormat) {
  // A vocabulary drill that supplies authoritative terms is source_bound; every
  // other fixture format is topic_inspired. The origin/mode grounding matrix now
  // rejects supplied_source vocabulary under topic_inspired, so the plan's
  // grounding mode must agree with the brief it carries.
  const groundingMode = selectedPracticeFormat === PRACTICE_FORMAT_IDS.VOCABULARY_DRILL
    ? GROUNDING_MODES.SOURCE_BOUND
    : GROUNDING_MODES.TOPIC_INSPIRED;
  return {
    schemaVersion: EPISODE_PLAN_SCHEMA_VERSION,
    requestedPracticeFormat,
    selectedPracticeFormat,
    selectionReason: "Selected because it fits the interpreted goal.",
    confidence: 0.8,
    interpretedGoal: "Practise the interpreted goal.",
    groundingMode,
    observedMaterial: emptyMaterial(),
    generatedSupportingMaterial: emptyMaterial(),
    generationBrief: buildBrief(selectedPracticeFormat)
  };
}

// An injected "AI" planner that returns a fixture plan honoring the requested
// format, or selecting dialogue_practice for an auto request. This stands in for
// the real AI planner without any network call.
function injectedPlanner(autoSelectedFormat) {
  const calls = { count: 0 };
  return {
    calls,
    planEpisode(normalizedRequest) {
      calls.count += 1;
      const requested = normalizedRequest.practiceFormat;
      const selected = requested === AUTO_PRACTICE_FORMAT ? autoSelectedFormat : requested;
      const { validateEpisodePlan } = require("../../server/generation/episodePlanContract");
      const validation = validateEpisodePlan(buildPlan(requested, selected));
      if (!validation.ok) {
        return { ok: false, errorCodes: validation.errorCodes, userMessage: "bad fixture" };
      }
      return { ok: true, plan: validation.plan };
    }
  };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

async function httpRequest(port, method, route, body) {
  const headers = method === "POST" ? await ownerHeaders(port) : {};
  return new Promise((resolve, reject) => {
    const req = require("node:http").request(
      {
        host: "127.0.0.1",
        port,
        path: route,
        method,
        headers
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      }
    );
    req.on("error", reject);
    if (typeof body !== "undefined") req.write(body);
    req.end();
  });
}

async function withTempDirs(fn) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "phase4-e2e-"));
  const artifactRoot = path.join(base, "artifacts");
  const libraryRoot = path.join(base, "library");
  await fsp.mkdir(artifactRoot, { recursive: true });
  await fsp.mkdir(libraryRoot, { recursive: true });
  try {
    await fn({ artifactRoot, libraryRoot });
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
}

// Build a server whose universal route uses the ACTUAL finalized generation
// service (mock generation, mock speech), real artifact store, real library
// store, and the real orchestrator/adapter/executor over the supplied planner.
async function buildServerOptions({ artifactRoot, libraryRoot, planner, env }) {
  const artifactStore = createArtifactStore({ artifactRoot });
  const libraryStore = createLibraryStore({ libraryRoot });
  const cloud = await createCloudFixture(path.dirname(libraryRoot), libraryStore);

  const generationService = createGenerateLessonService(env, {
    adapter: buildProgressivePass1Adapter(),
    episodeMode: "podcast_drill_real",
    episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
    artifactStore,
    podcastDrillAudioGenerator: audioGenerator
  });

  const executor = createPlannedGenerationExecutor({ generationService });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });
  const runtime = createConfiguredPlannedEpisodeRuntime({
    env: { EPISODE_PLANNER_MODE: "ai" },
    generationService,
    planner,
    executor,
    orchestrator
  });

  // Wire the real generation service into the current universal injection seam
  // (episodeGenerationService), plus the same artifact and library store the
  // universal route persists into.
  return {
    ...cloud,
    env: { APP_MODE: "mock" },
    episodeGenerationService: generationService,
    artifactStore,
    libraryStore,
    plannedEpisodeRuntime: runtime
  };
}

function buildUniversalRequest(format) {
  if (format === PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL) {
    return { input: { images: [VALID_IMAGE] }, practiceFormat: format, targetDurationSec: 420 };
  }
  if (format === PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL || format === PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL) {
    // The deterministic injected Pass-1 adapter supplies the normal (8-pair)
    // content volume, so drive the request at the matching normal length.
    return { input: { text: "Practice the target structure." }, practiceFormat: format, targetDurationSec: 300 };
  }
  return { input: { text: "Practice the target structure." }, practiceFormat: format, targetDurationSec: 420 };
}

// ---------------------------------------------------------------------------
// Tests: each explicit format through the new runtime/API path.
// ---------------------------------------------------------------------------

// Transformation and vocabulary drills are retired from the product: see learner-format-policy.test.js.
const EXPLICIT_FORMATS = [
  PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
  PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
  PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON,
  PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL
];

// dialogue_practice, vocabulary_drill, and transformation_drill are
// self-consistent in pure offline mock generation mode. progressive_sentence_drill
// runs through its real provider branch driven by the deterministic injected
// Pass-1 adapter (still offline, no network), matching the existing finalized
// progressive integration coverage.
function generationEnvForFormat(format) {
  if (format === PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL) {
    return { GENERATION_MODE: "real", SPEECH_MODE: "mock" };
  }
  return { GENERATION_MODE: "mock", SPEECH_MODE: "mock" };
}

for (const format of EXPLICIT_FORMATS) {
  test(`universal pipeline produces a real ${format} episode end to end`, async () => {
    await withTempDirs(async ({ artifactRoot, libraryRoot }) => {
      const planner = injectedPlanner(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
      const options = await buildServerOptions({
        artifactRoot,
        libraryRoot,
        planner,
        env: generationEnvForFormat(format)
      });
      const server = createAppServer(options);
      await new Promise((resolve) => server.listen(0, resolve));
      const port = server.address().port;
      try {
        const res = await httpRequest(
          port,
          "POST",
          "/api/generate-episode",
          JSON.stringify(buildUniversalRequest(format))
        );
        assert.equal(res.statusCode, 200, res.body);
        const payload = JSON.parse(res.body);

        // Generated episode is valid and matches the selected format.
        assert.equal(payload.status, "ok");
        assert.equal(payload.generationResult.kind, "episode_v1_podcast_drill_real");
        assert.equal(
          payload.generationResult.episode.episode_type,
          FORMAT_TO_CANONICAL_EPISODE_TYPE[format]
        );
        assert.equal(payload.validationMeta.selectedPracticeFormat, format);
        assert.equal(payload.validationMeta.plannerMode, "ai");

        // Audio package exists in mock speech mode; artifacts exist on disk.
        assert.ok(payload.audio, "audio must be present in mock speech mode");
        const requestId = payload.requestId;
        assert.ok(requestId, "requestId is required");
        assert.ok(fs.existsSync(path.join(artifactRoot, requestId, "lesson.mp3")));
        assert.ok(fs.existsSync(path.join(artifactRoot, requestId, "lesson.txt")));

        // Planner called once; finalized service produced one episode.
        assert.equal(planner.calls.count, 1);

        // Saved library entry exists and can be loaded as a playable episode.
        await commitPending(options.cloudLibraryService);
        const listRes = await httpRequest(port, "GET", "/api/library/episodes");
        const listPayload = JSON.parse(listRes.body);
        assert.equal(listPayload.status, "ok");
        assert.equal(listPayload.episodes.length, 1);
        const lessonId = listPayload.episodes[0].id;

        const lessonRes = await httpRequest(port, "GET", `/api/library/lessons/${encodeURIComponent(lessonId)}`);
        assert.equal(lessonRes.statusCode, 200, lessonRes.body);
        const lessonPayload = JSON.parse(lessonRes.body);
        assert.equal(lessonPayload.status, "ok");
        assert.equal(lessonPayload.generationResult.episode.episode_type, FORMAT_TO_CANONICAL_EPISODE_TYPE[format]);
        assert.ok(lessonPayload.audio && lessonPayload.audio.base64, "saved episode must be playable");

        if (format === PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE) {
          // Dialogue Practice narrates in Russian only: the exported script has
          // Russian cues, no English narrator, and the synthesis plan routes every
          // Russian step to the Russian Azure voice from the production voice map.
          const script = fs.readFileSync(path.join(artifactRoot, requestId, "lesson.txt"), "utf8");
          assert.match(script, /\[RU\]/, "exported script must contain Russian narration");
          assert.equal(script.includes("[EN]"), false);

          const steps = payload.generationResult.episode.sections.flatMap((section) => section.steps);
          assert.equal(steps.some((step) => step.role === "narrator_en"), false);
          assert.ok(steps.some((step) => step.role === "narrator_ru"));

          const russianRequests = payload.generationResult.synthesisPlan.synthesisRequests
            .filter((request) => request.role === "narrator_ru");
          assert.ok(russianRequests.length > 0);
          for (const request of russianRequests) {
            assert.equal(request.voice, "ru-RU-SvetlanaNeural");
            assert.equal(request.locale, "ru-RU");
          }
        }

        if (format === PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL) {
          const script = fs.readFileSync(path.join(artifactRoot, requestId, "lesson.txt"), "utf8");
          assert.match(script, /\[RU\]/, "exported script must contain Russian narration");
          assert.equal(script.includes("[EN]"), false);

          const episode = payload.generationResult.episode;
          const steps = episode.sections.flatMap((section) => section.steps);
          assert.equal(steps.some((step) => step.role === "narrator_en"), false);

          // Normal length: ten unique production items, each with its own silent window.
          const windows = episode.sections[1].steps.filter((step) => step.interaction === "answer");
          assert.equal(windows.length, 10);
          assert.ok(windows.every((step) => step.pauseAfterMs >= 5000 && step.pauseAfterMs <= 10000));

          // The Russian narrator uses the Russian voice; every Japanese model uses
          // the same Japanese voice, so the voice cannot signal an answer.
          const requests = payload.generationResult.synthesisPlan.synthesisRequests;
          for (const request of requests.filter((entry) => entry.role === "narrator_ru")) {
            assert.equal(request.voice, "ru-RU-SvetlanaNeural");
            assert.equal(request.locale, "ru-RU");
          }
          const japaneseVoices = new Set(requests.filter((entry) => /_ja$/.test(entry.role)).map((entry) => entry.voice));
          assert.equal(japaneseVoices.size, 1);
        }

        if (format === PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON) {
          // The guided lesson must reach a real MP3 artifact, keep its Russian
          // narration in the exported script, and persist the analyzed grammar
          // profile alongside the stored lesson.
          const mp3 = fs.readFileSync(path.join(artifactRoot, requestId, "lesson.mp3"));
          assert.ok(mp3.length > 0, "guided lesson must produce non-empty MP3 bytes");

          const script = fs.readFileSync(path.join(artifactRoot, requestId, "lesson.txt"), "utf8");
          assert.match(script, /[\u0400-\u04FF]/, "exported script must contain Russian narration");
          assert.equal(script.includes("narrator_en"), false);

          const roles = new Set(
            payload.generationResult.episode.sections
              .flatMap((section) => section.steps)
              .map((step) => step.role)
          );
          assert.ok(roles.has("narrator_ru"), "guided lesson must use the Russian narrator role");
          assert.equal(roles.has("narrator_en"), false);

          assert.ok(
            payload.generationResult.diagnostics.guidedGrammarProfile,
            "the analyzed grammar profile must be returned in generation diagnostics"
          );
          const storedProfile = lessonPayload.generationResult.diagnostics.guidedGrammarProfile;
          assert.ok(storedProfile, "the analyzed grammar profile must be persisted with the lesson");
          assert.equal(storedProfile.schemaVersion, "grammar_profile_v1");
          assert.ok(Array.isArray(storedProfile.targets) && storedProfile.targets.length > 0);
        }
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Test: one Auto request whose injected AI plan selects a format.
// ---------------------------------------------------------------------------

test("an Auto universal request lets the injected planner select the format", async () => {
  await withTempDirs(async ({ artifactRoot, libraryRoot }) => {
    const planner = injectedPlanner(PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
    const options = await buildServerOptions({
      artifactRoot,
      libraryRoot,
      planner,
      env: { GENERATION_MODE: "mock", SPEECH_MODE: "mock" }
    });
    const server = createAppServer(options);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    try {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-episode",
        JSON.stringify({ input: { text: "I want to order coffee politely." }, practiceFormat: "auto", targetDurationSec: 420 })
      );
      assert.equal(res.statusCode, 200, res.body);
      const payload = JSON.parse(res.body);
      // The planner chose dialogue_practice for auto.
      assert.equal(payload.validationMeta.requestedPracticeFormat, "auto");
      assert.equal(payload.validationMeta.selectedPracticeFormat, PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE);
      assert.equal(
        payload.generationResult.episode.episode_type,
        FORMAT_TO_CANONICAL_EPISODE_TYPE[PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]
      );
      assert.equal(planner.calls.count, 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

test("an Auto request whose plan selects active_production_drill reaches that generator", async () => {
  await withTempDirs(async ({ artifactRoot, libraryRoot }) => {
    const planner = injectedPlanner(PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL);
    const options = await buildServerOptions({
      artifactRoot,
      libraryRoot,
      planner,
      env: { GENERATION_MODE: "mock", SPEECH_MODE: "mock" }
    });
    const server = createAppServer(options);
    await new Promise((resolve) => server.listen(0, resolve));
    try {
      const res = await httpRequest(
        server.address().port,
        "POST",
        "/api/generate-episode",
        JSON.stringify({ input: { text: "Хочу тренироваться говорить сам." }, practiceFormat: "auto", targetDurationSec: 300 })
      );
      assert.equal(res.statusCode, 200, res.body);
      const payload = JSON.parse(res.body);
      assert.equal(payload.validationMeta.selectedPracticeFormat, PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL);
      assert.equal(payload.generationResult.episode.episode_type, "active_production_drill");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// ---------------------------------------------------------------------------
// Test: the universal route never consults the content-source router.
// ---------------------------------------------------------------------------

test("the universal route does not consult the content-source router", () => {
  // The route source must not reference the legacy router helpers in the
  // universal request path. (resolveGenerationInput/isTextbookRequestLike belong
  // to the legacy /api/generate-lesson route only.)
  const source = fs.readFileSync(path.join(__dirname, "..", "..", "server", "index.js"), "utf8");
  const universalRouteIndex = source.indexOf('"/api/generate-episode"');
  assert.ok(universalRouteIndex > 0, "universal route must exist");
  // Within the universal route block, ensure no router call appears before the
  // next route or the end of the handler.
  const afterUniversal = source.slice(universalRouteIndex, universalRouteIndex + 4000);
  assert.ok(!afterUniversal.includes("resolveGenerationInput("));
  assert.ok(!afterUniversal.includes("isTextbookRequestLike("));
});
