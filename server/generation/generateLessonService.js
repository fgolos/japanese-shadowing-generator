"use strict";

const crypto = require("node:crypto");
const { createProviderAdapter, stripMarkdownFence } = require("./providerAdapter");
const { composeEpisodeScaffolding } = require("./episodeScaffoldingComposer");
const { annotateEpisodeTextWithRuby, attachRubyAnnotationSummary } = require("./episodeRubyAnnotator");
const { buildPodcastDrillEpisode } = require("./podcastDrillEpisodeBuilder");
const { buildProgressiveGrammarDrillEpisode } = require("./progressiveGrammarDrillEpisodeBuilder");
const { createProgressiveGrammarDrillPass1Generator } = require("./progressiveGrammarDrillPass1Generator");
const { createPodcastDrillPass1Generator } = require("./podcastDrillPass1Generator");
const { createTextbookExerciseAnalyzer } = require("./textbookExerciseAnalyzer");
const { createTextbookExerciseDrillGenerator } = require("./textbookExerciseDrillGenerator");
const { createVocabularyDrillGenerator } = require("./vocabularyDrillGenerator");
const { createGuidedGrammarLessonGenerator } = require("./guidedGrammarLessonGenerator");
const { createActiveProductionDrillGenerator } = require("./activeProductionDrillGenerator");
const { assemblePass2Episode } = require("./podcastDrillPass2Assembler");
const { validateEpisodeV1 } = require("./episodeV1Contract");
const { generatePodcastDrillAudioPackage } = require("./generatePodcastDrillAudioPackage");
const { buildDurationReview } = require("./durationReview");
const { ERROR_CODES } = require("./constants");
const { enforceGrounding } = require("./groundingPolicy");
const { VOCABULARY_ITEM_ORIGINS } = require("./episodePlanContract");
const { resolvePracticeLength } = require("./drillCoreProfiles");
const {
  normalizeGenerationSettings,
  validateAndNormalizeGenerationSettings
} = require("./generationSettings");

const EPISODE_SCAFFOLDING_KIND = "episode_v1_scaffolding";
const EPISODE_PODCAST_DRILL_REAL_KIND = "episode_v1_podcast_drill_real";
const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_COMPOSITION_STAGES = [
  "episode_contract",
  "playback_step_adapter",
  "episode_duration_budget",
  "playback_instance_expander",
  "episode_synthesis_planner"
];

function createGenerateLessonService(env, options) {
  const adapter = (options && options.adapter) || createProviderAdapter(env);
  const episodeMode = (options && options.episodeMode) || null;
  const episodeComposer = (options && options.episodeComposer) || composeEpisodeScaffolding;
  const podcastDrillEpisodeBuilder = (options && options.podcastDrillEpisodeBuilder) || buildPodcastDrillEpisode;
  const progressiveGrammarDrillEpisodeBuilder = (options && options.progressiveGrammarDrillEpisodeBuilder)
    || buildProgressiveGrammarDrillEpisode;
  const podcastDrillPass1Generator = (options && options.podcastDrillPass1Generator)
    || createPodcastDrillPass1Generator(env, { adapter });
  const progressiveGrammarDrillPass1Generator = (options && options.progressiveGrammarDrillPass1Generator)
    || createProgressiveGrammarDrillPass1Generator(env, { adapter });
  const textbookExerciseAnalyzer = (options && options.textbookExerciseAnalyzer)
    || createTextbookExerciseAnalyzer(env, { adapter });
  const textbookExerciseDrillGenerator = (options && options.textbookExerciseDrillGenerator)
    || createTextbookExerciseDrillGenerator(env, { adapter });
  const vocabularyDrillGenerator = (options && options.vocabularyDrillGenerator)
    || createVocabularyDrillGenerator(env, { adapter });
  const guidedGrammarLessonGenerator = (options && options.guidedGrammarLessonGenerator)
    || createGuidedGrammarLessonGenerator(env, { adapter });
  const activeProductionDrillGenerator = (options && options.activeProductionDrillGenerator)
    || createActiveProductionDrillGenerator(env, { adapter });
  const podcastDrillPass2Assembler = (options && options.podcastDrillPass2Assembler)
    || { assemblePass2Episode };
  const podcastDrillAudioGenerator = (options && options.podcastDrillAudioGenerator)
    || generatePodcastDrillAudioPackage;
  const rubyAnnotator = (options && options.rubyAnnotator) || annotateEpisodeTextWithRuby;
  const artifactStore = (options && options.artifactStore) || null;
  const episodeSynthesisOptions = (options && options.episodeSynthesisOptions) || null;

  async function maybeAnnotateRuby(scaffoldingResult, generationInput) {
    if (!scaffoldingResult || !rubyAnnotator || typeof rubyAnnotator !== "function") {
      return scaffoldingResult;
    }
    // Mock generation never contacts a ruby provider. Record an explicit,
    // deterministic skipped_mock status instead of silently returning so
    // downstream diagnostics always carry a stable ruby summary.
    const rubyMode = String((adapter && adapter.mode) || env.GENERATION_MODE || "").trim().toLowerCase();
    if (rubyMode === "mock") {
      return attachRubyAnnotationSummary(scaffoldingResult, {
        candidateCount: 0,
        structurallyValidCount: 0,
        semanticallyApprovedCount: 0,
        appliedCount: 0,
        status: "skipped_mock",
        errorCode: null
      });
    }

    // Real mode ALWAYS runs the annotator — even when the adapter has no
    // generateRubyAnnotations method — so the annotator's provider-unavailable
    // path is reachable and reports an accurate candidate count.
    try {
      return await rubyAnnotator(scaffoldingResult, {
        adapter,
        mode: rubyMode,
        requestedTopic: String((generationInput && generationInput.requestedTopic) || "").trim()
      });
    } catch (_error) {
      // An annotator that throws must never fail the lesson or leak exception
      // prose. Preserve the plain-text scaffolding and record a stable internal
      // error status with zero applied ruby.
      return attachRubyAnnotationSummary(scaffoldingResult, {
        candidateCount: 0,
        structurallyValidCount: 0,
        semanticallyApprovedCount: 0,
        appliedCount: 0,
        status: "annotation_internal_error",
        errorCode: ERROR_CODES.RUBY_ANNOTATION_INTERNAL_ERROR
      });
    }
  }

  async function generateLesson(input, runtimeOptions) {
    const startMs = Date.now();
    const generationLog = [];
    const onProgress = runtimeOptions && typeof runtimeOptions.onProgress === "function"
      ? runtimeOptions.onProgress
      : null;
    const requestedDelayMs = Number(runtimeOptions && runtimeOptions.mockStageDelayMs);
    const generationMode = String(env.GENERATION_MODE || "mock").trim().toLowerCase();
    const mockStageDelayMs = generationMode === "mock"
      && Number.isFinite(requestedDelayMs)
      && requestedDelayMs > 0
      ? Math.round(requestedDelayMs)
      : 0;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const pushEntry = (stage) => {
      const entry = { stage, elapsedMs: Date.now() - startMs };
      generationLog.push(entry);
      if (onProgress) {
        try {
          onProgress(entry);
        } catch (_error) {
          // Keep generation resilient even if progress consumer fails.
        }
      }
    };
    const track = (stage) => {
      pushEntry(stage);
      // Deterministically surface the duration-budget lifecycle in the progress
      // log. The pre-synthesis (estimated) budget is finalised as part of episode
      // composition; the post-synthesis (measured) recalibration is finalised as
      // part of audio generation. Transcript-only paths never emit audio_generated
      // and therefore never emit duration_calibrated.
      if (stage === "episode_composed") {
        pushEntry("duration_budgeted");
      } else if (stage === "audio_generated") {
        pushEntry("duration_calibrated");
      }
    };
    const trackStage = async (stage) => {
      track(stage);
      if (mockStageDelayMs > 0) {
        await sleep(mockStageDelayMs);
      }
    };
    const result = await _runGeneration(input, trackStage);
    return Object.assign({}, result, { generationLog });
  }

  // Shared tail of the canonical formats that build a finished episode_v1 in their
  // own generator (guided grammar lesson, active production drill): validate the
  // episode contract, compose it, synthesize audio when an artifact store is
  // configured, and build the success or failure payload.
  async function finishCanonicalEpisode(generated, context, settings) {
    const { generationInput, baseMeta, trackStage, resolvedTargetDurationSec } = context;
    const { contractFailureCode, extraMeta } = settings;
    const contractValidation = validateEpisodeV1(generated.episode);
    if (!contractValidation.valid) {
      return buildEpisodePodcastDrillRealFailurePayload(
        baseMeta,
        contractFailureCode,
        "episode_contract",
        contractValidation.diagnostics || []
      );
    }

    await trackStage("script_generated");

    try {
      await trackStage("composing_episode");
      const scaffoldingResultRaw = await episodeComposer(
        generated.episode,
        resolveEpisodeSynthesisOptions({ episodeSynthesisOptions }),
        { targetDurationSec: resolvedTargetDurationSec }
      );
      const isSourceBoundOwnText = generated.episode.episode_type === "own_text_memorization";
      const scaffoldingResult = isSourceBoundOwnText
        ? scaffoldingResultRaw
        : await maybeAnnotateRuby(scaffoldingResultRaw, generationInput);
      if (isSourceBoundOwnText) {
        const finalContractValidation = validateEpisodeV1(scaffoldingResult && scaffoldingResult.episode);
        if (!finalContractValidation.valid) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            contractFailureCode,
            "episode_contract",
            finalContractValidation.diagnostics || []
          );
        }
      }
      await trackStage("episode_composed");

      if (artifactStore && typeof podcastDrillAudioGenerator === "function") {
        try {
          await trackStage("generating_audio");
          const audioPackage = await podcastDrillAudioGenerator(scaffoldingResult, {
            env,
            speechMode: env.SPEECH_MODE,
            speechProvider: env.SPEECH_PROVIDER,
            ffmpegPath: env.FFMPEG_PATH,
            ffprobePath: env.FFPROBE_PATH,
            mp3Bitrate: env.MP3_BITRATE
          });
          await trackStage("audio_generated");

          let artifactRecord;
          await trackStage("saving_artifacts");
          try {
            artifactRecord = await artifactStore.writeArtifacts({
              requestId: baseMeta.requestId,
              mp3Buffer: audioPackage.audio.mp3Buffer,
              scriptBuffer: audioPackage.script.txtBuffer,
              lessonTitle: scaffoldingResult.episode.title
            });
          } catch (_error) {
            await artifactStore.removeRequestArtifacts(baseMeta.requestId).catch(() => null);
            return buildEpisodePodcastDrillRealFailurePayload(
              baseMeta,
              ERROR_CODES.ARTIFACT_WRITE_FAILED,
              "artifact_write",
              ["Failed to write audio artifacts"],
              [],
              []
            );
          }

          return buildEpisodePodcastDrillRealSuccessPayloadWithAudio(
            scaffoldingResult,
            audioPackage,
            artifactRecord,
            baseMeta,
            {
              pass1Diagnostics: generated.diagnostics || [],
              pass1Warnings: generated.warnings || [],
              ...extraMeta
            }
          );
        } catch (audioError) {
          const audioErrorCode = (audioError && audioError.code) || ERROR_CODES.PACKAGE_GENERATION_FAILED;
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            audioErrorCode,
            "audio_generation",
            [String((audioError && audioError.message) || "Audio generation failed")],
            [],
            []
          );
        }
      }

      return buildEpisodePodcastDrillRealSuccessPayload(
        scaffoldingResult,
        baseMeta,
        {
          pass1Diagnostics: generated.diagnostics || [],
          pass1Warnings: generated.warnings || [],
          ...extraMeta
        }
      );
    } catch (error) {
      return buildEpisodePodcastDrillRealFailurePayload(
        baseMeta,
        (error && error.code) || ERROR_CODES.PROVIDER_ERROR,
        (error && error.stage) || "episode_scaffolding",
        [String((error && error.message) || "Episode scaffolding failed")],
        [],
        []
      );
    }
  }

  async function _runGeneration(input, trackStage) {
    const requestedTopic = String((input && (input.requestedTopic || input.topic)) || "").trim();
    const requestId = crypto.randomUUID();
    const settingsValidation = validateAndNormalizeGenerationSettings(input && input.settings);
    // The content volume is resolved from the RAW request so the legacy
    // top-level targetDurationSec mapping (180 -> short, 300 -> normal,
    // 420 -> long) is not shadowed by the concrete default the normalized
    // settings fill in ("long" since issue #82).
    const resolvedPracticeLength = resolvePracticeLength(input);
    const normalizedSettings = {
      ...(settingsValidation.ok
        ? settingsValidation.settings
        : normalizeGenerationSettings(undefined)),
      practiceLength: resolvedPracticeLength
    };
    const generationInput = {
      ...input,
      requestedTopic,
      topic: requestedTopic,
      canonicalEpisodeType: resolveCanonicalEpisodeType(input),
      settings: normalizedSettings
    };
    const resolvedTargetDurationSec = resolveTargetDurationSec(generationInput);

    const baseMeta = {
      requestId,
      requestedTopic,
      normalizedSettings,
      promptTopicLine: `requestedTopic: ${requestedTopic}`
    };

    if (!settingsValidation.ok) {
      return buildFailurePayload(
        baseMeta,
        [settingsValidation.code || ERROR_CODES.INVALID_GENERATION_SETTINGS],
        {
          retryable: false,
          userMessage: "Invalid generation settings."
        }
      );
    }

    await trackStage("validate_input");

    if (episodeMode === "scaffolding") {
      try {
        const episodeScaffoldingInput = resolveEpisodeScaffoldingInput(
          generationInput,
          podcastDrillEpisodeBuilder,
          progressiveGrammarDrillEpisodeBuilder
        );
        await trackStage("composing_episode");
        const scaffoldingResultRaw = await episodeComposer(
          episodeScaffoldingInput,
          resolveEpisodeSynthesisOptions(options),
          { targetDurationSec: resolvedTargetDurationSec }
        );
        const scaffoldingResult = await maybeAnnotateRuby(scaffoldingResultRaw, generationInput);
        await trackStage("episode_composed");
        return buildEpisodeScaffoldingSuccessPayload(scaffoldingResult, baseMeta);
      } catch (error) {
        return buildEpisodeScaffoldingFailurePayload(baseMeta, error);
      }
    }

    if (episodeMode === "podcast_drill_real") {
      // Grounding is an enforced execution contract. When the planner supplied a
      // grounding block, verify the mode is compatible with the format and its
      // supplied source items BEFORE any provider call. Fail closed on any
      // incompatibility with a stable, content-free code.
      const groundingGate = resolveGroundingGate(generationInput);
      if (!groundingGate.ok) {
        return buildEpisodePodcastDrillRealFailurePayload(
          baseMeta,
          groundingGate.errorCode,
          "grounding_enforcement",
          groundingGate.diagnostics || []
        );
      }
      if (groundingGate.applied) {
        baseMeta.grounding = {
          mode: groundingGate.effectiveMode,
          provenanceCounts: groundingGate.provenanceCounts,
          diagnostics: groundingGate.diagnostics
        };
      }
      if (
        generationInput.canonicalEpisodeType === "transformation_drill"
        || generationInput.canonicalEpisodeType === "textbook_exercise_drill"
      ) {
        const normalizedOptionalInstruction = normalizeOptionalText(generationInput.optionalInstruction);
        const resolvedTextbookTopic = requestedTopic || normalizedOptionalInstruction;
        const hasSourceImage = Boolean(generationInput.image)
          || (Array.isArray(generationInput.images) && generationInput.images.length >= 1);
        await trackStage("analyzing_textbook_exercise");
        const analysisResult = await textbookExerciseAnalyzer.analyze({
          image: generationInput.image,
          images: generationInput.images,
          optionalInstruction: normalizedOptionalInstruction,
          minimumConfidence: Number(env.TEXTBOOK_ANALYSIS_MIN_CONFIDENCE || 0.65),
          maxImageBytes: Number(env.TEXTBOOK_IMAGE_MAX_BYTES || 4 * 1024 * 1024)
        });

        if (!analysisResult.ok) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            analysisResult.errorCode || ERROR_CODES.TEXTBOOK_ANALYSIS_PROVIDER_ERROR,
            "textbook_exercise_analysis",
            analysisResult.diagnostics || []
          );
        }

        await trackStage("textbook_analyzed");
        await trackStage("generating_script");

        const drillResult = await textbookExerciseDrillGenerator.generate({
          analysis: analysisResult.analysis,
          topic: resolvedTextbookTopic,
          targetDurationSec: resolvedTargetDurationSec,
          practiceLength: resolvedPracticeLength,
          optionalInstruction: normalizedOptionalInstruction,
          transformationPatterns: generationInput.transformationPatterns,
          examplesPerPattern: generationInput.examplesPerPattern,
          requiredItemCount: generationInput.requiredItemCount,
          preferUserTopic: Boolean(resolvedTextbookTopic),
          // Image-derived worksheets are strictly source-bound: the analyzed
          // items are used verbatim with no second creative generation call.
          // Instruction-only requests keep the generative path.
          sourceBound: hasSourceImage
        });

        if (!drillResult.ok) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            drillResult.errorCode || ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
            "textbook_drill_generation",
            drillResult.diagnostics || []
          );
        }

        const contractValidation = validateEpisodeV1(drillResult.episode);
        if (!contractValidation.valid) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID,
            "episode_contract",
            contractValidation.diagnostics || []
          );
        }

        await trackStage("script_generated");

        try {
          await trackStage("composing_episode");
          const scaffoldingResultRaw = await episodeComposer(
            drillResult.episode,
            resolveEpisodeSynthesisOptions({ episodeSynthesisOptions }),
            { targetDurationSec: resolvedTargetDurationSec }
          );
          const scaffoldingResult = await maybeAnnotateRuby(scaffoldingResultRaw, generationInput);
          await trackStage("episode_composed");

          if (artifactStore && typeof podcastDrillAudioGenerator === "function") {
            try {
              await trackStage("generating_audio");
              const audioPackage = await podcastDrillAudioGenerator(scaffoldingResult, {
                env,
                speechMode: env.SPEECH_MODE,
                speechProvider: env.SPEECH_PROVIDER,
                ffmpegPath: env.FFMPEG_PATH,
                ffprobePath: env.FFPROBE_PATH,
                mp3Bitrate: env.MP3_BITRATE
              });
              await trackStage("audio_generated");

              let artifactRecord;
              await trackStage("saving_artifacts");
              try {
                artifactRecord = await artifactStore.writeArtifacts({
                  requestId: baseMeta.requestId,
                  mp3Buffer: audioPackage.audio.mp3Buffer,
                  scriptBuffer: audioPackage.script.txtBuffer,
                  lessonTitle: scaffoldingResult.episode.title
                });
              } catch (_error) {
                await artifactStore.removeRequestArtifacts(baseMeta.requestId).catch(() => null);
                return buildEpisodePodcastDrillRealFailurePayload(
                  baseMeta,
                  ERROR_CODES.ARTIFACT_WRITE_FAILED,
                  "artifact_write",
                  ["Failed to write audio artifacts"],
                  [],
                  []
                );
              }

              return buildEpisodePodcastDrillRealSuccessPayloadWithAudio(
                scaffoldingResult,
                audioPackage,
                artifactRecord,
                baseMeta,
                {
                  pass1Diagnostics: ["TEXTBOOK_ANALYSIS_OK", ...(drillResult.diagnostics || [])],
                  pass1Warnings: []
                }
              );
            } catch (audioError) {
              const audioErrorCode = (audioError && audioError.code) || ERROR_CODES.PACKAGE_GENERATION_FAILED;
              return buildEpisodePodcastDrillRealFailurePayload(
                baseMeta,
                audioErrorCode,
                "audio_generation",
                [String((audioError && audioError.message) || "Audio generation failed")],
                [],
                []
              );
            }
          }

          return buildEpisodePodcastDrillRealSuccessPayload(
            scaffoldingResult,
            baseMeta,
            {
              pass1Diagnostics: ["TEXTBOOK_ANALYSIS_OK", ...(drillResult.diagnostics || [])],
              pass1Warnings: []
            }
          );
        } catch (error) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            (error && error.code) || ERROR_CODES.PROVIDER_ERROR,
            (error && error.stage) || "episode_scaffolding",
            [String((error && error.message) || "Episode scaffolding failed")],
            [],
            []
          );
        }
      }

      if (generationInput.canonicalEpisodeType === "guided_grammar_lesson") {
        await trackStage("generating_script");
        const guidedResult = await guidedGrammarLessonGenerator.generate({
          topic: requestedTopic,
          grammarFocus: normalizeOptionalText(generationInput.grammarFocus)
            || normalizeOptionalText(generationInput.learnerBoundary && generationInput.learnerBoundary.grammarFocus)
            || requestedTopic,
          ...resolveLevelOrScope(generationInput),
          learnerBoundaryText: normalizeOptionalText(generationInput.learnerBoundaryText),
          sourceMaterial: normalizeOptionalText(generationInput.sourceMaterial),
          bannedConcepts: Array.isArray(generationInput.bannedConcepts) ? generationInput.bannedConcepts : [],
          targetDurationSec: resolvedTargetDurationSec,
          practiceLength: resolvedPracticeLength
        });

        if (!guidedResult.ok) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            guidedResult.errorCode || ERROR_CODES.GUIDED_GRAMMAR_LESSON_GENERATION_INVALID,
            guidedResult.stage || "guided_grammar_lesson_generation",
            guidedResult.diagnostics || []
          );
        }

        return finishCanonicalEpisode(
          guidedResult,
          { generationInput, baseMeta, trackStage, resolvedTargetDurationSec },
          {
            contractFailureCode: ERROR_CODES.GUIDED_GRAMMAR_LESSON_GENERATION_INVALID,
            extraMeta: { guidedGrammarProfile: guidedResult.grammarProfile || null }
          }
        );      }

      if (generationInput.canonicalEpisodeType === "active_production_drill") {
        await trackStage("generating_script");
        const activeResult = await activeProductionDrillGenerator.generate({
          topic: requestedTopic,
          grammarFocus: normalizeOptionalText(generationInput.grammarFocus) || requestedTopic,
          learnerBoundaryText: normalizeOptionalText(generationInput.learnerBoundaryText),
          bannedConcepts: Array.isArray(generationInput.bannedConcepts) ? generationInput.bannedConcepts : [],
          targetDurationSec: resolvedTargetDurationSec,
          practiceLength: resolvedPracticeLength,
          ...(generationInput.mixedReview ? { mixedReview: generationInput.mixedReview } : {})
        });

        if (!activeResult.ok) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            activeResult.errorCode || ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID,
            activeResult.stage || "active_production_drill_generation",
            activeResult.diagnostics || []
          );
        }

        return finishCanonicalEpisode(
          activeResult,
          { generationInput, baseMeta, trackStage, resolvedTargetDurationSec },
          { contractFailureCode: ERROR_CODES.ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID, extraMeta: {} }
        );      }

      if (generationInput.canonicalEpisodeType === "own_text_memorization") {
        await trackStage("generating_script");
        const episode = generationInput.generatorInput
          && generationInput.generatorInput.episode
          ? generationInput.generatorInput.episode
          : null;
        if (!episode) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            ERROR_CODES.PROVIDER_ERROR,
            "own_text_memorization_generation",
            ["The confirmed own-text episode is missing."]
          );
        }
        return finishCanonicalEpisode(
          { episode },
          { generationInput, baseMeta, trackStage, resolvedTargetDurationSec },
          { contractFailureCode: ERROR_CODES.PROVIDER_ERROR, extraMeta: {} }
        );
      }

      if (generationInput.canonicalEpisodeType === "vocabulary_drill") {
        await trackStage("generating_script");
        const vocabularyResult = await vocabularyDrillGenerator.generate({
          topic: requestedTopic,
          learnerLevel: normalizeOptionalText(generationInput.learnerLevel)
            || normalizeOptionalText(generationInput.settings && generationInput.settings.learnerLevel)
            || "intermediate",
          targetDurationSec: resolvedTargetDurationSec,
          practiceLength: resolvedPracticeLength,
          contentSource: normalizeOptionalText(generationInput.contentSource) || "free_topic",
          vocabularyTerms: normalizeOptionalText(generationInput.vocabularyTerms)
            || normalizeOptionalText(generationInput.manualVocabularyList)
            || normalizeOptionalText(generationInput.content)
            || "",
          // Forward the per-item modes whenever the planned input carried them so
          // requested_concept items keep their concept semantics through the real
          // execution path. Order is preserved; missing entries are never silently
          // defaulted to exact_term by this layer.
          ...(Object.prototype.hasOwnProperty.call(generationInput, "vocabularyItemModes")
            ? { vocabularyItemModes: generationInput.vocabularyItemModes }
            : {})
        });

        if (!vocabularyResult.ok) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            vocabularyResult.errorCode || ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
            "vocabulary_drill_generation",
            vocabularyResult.diagnostics || []
          );
        }

        const contractValidation = validateEpisodeV1(vocabularyResult.episode);
        if (!contractValidation.valid) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
            "episode_contract",
            contractValidation.diagnostics || []
          );
        }

        await trackStage("script_generated");

        try {
          await trackStage("composing_episode");
          const scaffoldingResultRaw = await episodeComposer(
            vocabularyResult.episode,
            resolveEpisodeSynthesisOptions({ episodeSynthesisOptions }),
            { targetDurationSec: resolvedTargetDurationSec }
          );
          const scaffoldingResult = await maybeAnnotateRuby(scaffoldingResultRaw, generationInput);
          await trackStage("episode_composed");

          if (artifactStore && typeof podcastDrillAudioGenerator === "function") {
            try {
              await trackStage("generating_audio");
              const audioPackage = await podcastDrillAudioGenerator(scaffoldingResult, {
                env,
                speechMode: env.SPEECH_MODE,
                speechProvider: env.SPEECH_PROVIDER,
                ffmpegPath: env.FFMPEG_PATH,
                ffprobePath: env.FFPROBE_PATH,
                mp3Bitrate: env.MP3_BITRATE
              });
              await trackStage("audio_generated");

              let artifactRecord;
              await trackStage("saving_artifacts");
              try {
                artifactRecord = await artifactStore.writeArtifacts({
                  requestId: baseMeta.requestId,
                  mp3Buffer: audioPackage.audio.mp3Buffer,
                  scriptBuffer: audioPackage.script.txtBuffer,
                  lessonTitle: scaffoldingResult.episode.title
                });
              } catch (_error) {
                await artifactStore.removeRequestArtifacts(baseMeta.requestId).catch(() => null);
                return buildEpisodePodcastDrillRealFailurePayload(
                  baseMeta,
                  ERROR_CODES.ARTIFACT_WRITE_FAILED,
                  "artifact_write",
                  ["Failed to write audio artifacts"],
                  [],
                  []
                );
              }

              return buildEpisodePodcastDrillRealSuccessPayloadWithAudio(
                scaffoldingResult,
                audioPackage,
                artifactRecord,
                baseMeta,
                {
                  pass1Diagnostics: vocabularyResult.diagnostics || [],
                  pass1Warnings: []
                }
              );
            } catch (audioError) {
              const audioErrorCode = (audioError && audioError.code) || ERROR_CODES.PACKAGE_GENERATION_FAILED;
              return buildEpisodePodcastDrillRealFailurePayload(
                baseMeta,
                audioErrorCode,
                "audio_generation",
                [String((audioError && audioError.message) || "Audio generation failed")],
                [],
                []
              );
            }
          }

          return buildEpisodePodcastDrillRealSuccessPayload(
            scaffoldingResult,
            baseMeta,
            {
              pass1Diagnostics: vocabularyResult.diagnostics || [],
              pass1Warnings: []
            }
          );
        } catch (error) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            (error && error.code) || ERROR_CODES.PROVIDER_ERROR,
            (error && error.stage) || "episode_scaffolding",
            [String((error && error.message) || "Episode scaffolding failed")],
            [],
            []
          );
        }
      }

      if (generationInput.canonicalEpisodeType === "progressive_grammar_drill") {
        await trackStage("generating_script");
        const progressivePass1Result = await progressiveGrammarDrillPass1Generator.generatePass1({
          topic: requestedTopic,
          grammarTarget: normalizeOptionalText(generationInput.grammarTarget)
            || normalizeOptionalText(generationInput.grammarFocus),
          ...resolveLevelOrScope(generationInput),
          targetDurationSec: resolvedTargetDurationSec,
          practiceLength: resolvedPracticeLength,
          topicPreferences: Array.isArray(generationInput.topicPreferences) ? generationInput.topicPreferences : []
        });

        if (!progressivePass1Result.ok) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            progressivePass1Result.errorCode || ERROR_CODES.PROVIDER_ERROR,
            "progressive_pass1_generation",
            progressivePass1Result.diagnostics || []
          );
        }

        await trackStage("script_generated");
        try {
          const episodeInput = resolveEpisodeScaffoldingInput(
            {
              ...generationInput,
              practiceLength: resolvedPracticeLength,
              sentencePairs: progressivePass1Result.pass1Result.sentencePairs
            },
            podcastDrillEpisodeBuilder,
            progressiveGrammarDrillEpisodeBuilder
          );
          await trackStage("composing_episode");
          const scaffoldingResultRaw = await episodeComposer(
            episodeInput,
            resolveEpisodeSynthesisOptions({ episodeSynthesisOptions }),
            { targetDurationSec: resolvedTargetDurationSec }
          );
          const scaffoldingResult = await maybeAnnotateRuby(scaffoldingResultRaw, generationInput);
          await trackStage("episode_composed");

          if (artifactStore && typeof podcastDrillAudioGenerator === "function") {
            try {
              await trackStage("generating_audio");
              const audioPackage = await podcastDrillAudioGenerator(scaffoldingResult, {
                env,
                speechMode: env.SPEECH_MODE,
                speechProvider: env.SPEECH_PROVIDER,
                ffmpegPath: env.FFMPEG_PATH,
                ffprobePath: env.FFPROBE_PATH,
                mp3Bitrate: env.MP3_BITRATE
              });
              await trackStage("audio_generated");

              let artifactRecord;
              await trackStage("saving_artifacts");
              try {
                artifactRecord = await artifactStore.writeArtifacts({
                  requestId: baseMeta.requestId,
                  mp3Buffer: audioPackage.audio.mp3Buffer,
                  scriptBuffer: audioPackage.script.txtBuffer,
                  lessonTitle: scaffoldingResult.episode.title
                });
              } catch (_error) {
                await artifactStore.removeRequestArtifacts(baseMeta.requestId).catch(() => null);
                return buildEpisodePodcastDrillRealFailurePayload(
                  baseMeta,
                  ERROR_CODES.ARTIFACT_WRITE_FAILED,
                  "artifact_write",
                  ["Failed to write audio artifacts"],
                  [],
                  []
                );
              }

              return buildEpisodePodcastDrillRealSuccessPayloadWithAudio(
                scaffoldingResult,
                audioPackage,
                artifactRecord,
                baseMeta,
                {
                  pass1Diagnostics: progressivePass1Result.pass1Result.diagnostics || [],
                  pass1Warnings: progressivePass1Result.pass1Result.warnings || []
                }
              );
            } catch (audioError) {
              const audioErrorCode = (audioError && audioError.code) || ERROR_CODES.PACKAGE_GENERATION_FAILED;
              return buildEpisodePodcastDrillRealFailurePayload(
                baseMeta,
                audioErrorCode,
                "audio_generation",
                [String((audioError && audioError.message) || "Audio generation failed")],
                [],
                []
              );
            }
          }

          return buildEpisodePodcastDrillRealSuccessPayload(
            scaffoldingResult,
            baseMeta,
            {
              pass1Diagnostics: progressivePass1Result.pass1Result.diagnostics || [],
              pass1Warnings: progressivePass1Result.pass1Result.warnings || []
            }
          );
        } catch (error) {
          return buildEpisodePodcastDrillRealFailurePayload(
            baseMeta,
            (error && error.code) || ERROR_CODES.PROVIDER_ERROR,
            (error && error.stage) || "episode_scaffolding",
            [String((error && error.message) || "Episode scaffolding failed")],
            [],
            []
          );
        }
      }

      await trackStage("generating_script");
      const pass1Result = await podcastDrillPass1Generator.generatePass1({
        topic: requestedTopic,
        grammarFocus: normalizeOptionalText(generationInput.grammarFocus),
        communicativeObjective: normalizeOptionalText(generationInput.communicativeObjective),
        learnerBoundaryText: normalizeOptionalText(generationInput.learnerBoundaryText),
        bannedConcepts: Array.isArray(generationInput.bannedConcepts) ? generationInput.bannedConcepts : [],
        targetDurationSec: resolvedTargetDurationSec,
        practiceLength: resolvedPracticeLength
      });

      if (!pass1Result.ok) {
        return buildEpisodePodcastDrillRealFailurePayload(
          baseMeta,
          pass1Result.errorCode || ERROR_CODES.PROVIDER_ERROR,
          "pass1_generation",
          pass1Result.diagnostics || []
        );
      }

      await trackStage("script_generated");
      const pass2Result = podcastDrillPass2Assembler.assemblePass2Episode(pass1Result.pass1Result, {
        targetDurationSec: resolvedTargetDurationSec,
        practiceLength: resolvedPracticeLength
      });
      if (!pass2Result.ok) {
        return buildEpisodePodcastDrillRealFailurePayload(
          baseMeta,
          pass2Result.errorCode || "PODCAST_DRILL_PASS2_ASSEMBLY_FAILED",
          "pass2_assembly",
          pass2Result.diagnostics || [],
          pass1Result.pass1Result.warnings || [],
          pass1Result.pass1Result.diagnostics || []
        );
      }

      const contractValidation = validateEpisodeV1(pass2Result.episode);
      if (!contractValidation.valid) {
        return buildEpisodePodcastDrillRealFailurePayload(
          baseMeta,
          "EPISODE_CONTRACT_INVALID",
          "episode_contract",
          contractValidation.diagnostics || [],
          pass1Result.pass1Result.warnings || [],
          pass1Result.pass1Result.diagnostics || []
        );
      }

      await trackStage("composing_episode");
      try {
        const scaffoldingResultRaw = await episodeComposer(
          pass2Result.episode,
          resolveEpisodeSynthesisOptions({ episodeSynthesisOptions }),
          { targetDurationSec: resolvedTargetDurationSec }
        );
        const scaffoldingResult = await maybeAnnotateRuby(scaffoldingResultRaw, generationInput);
        await trackStage("episode_composed");

        // If audioGenerator is available, generate audio and artifacts
        if (artifactStore && typeof podcastDrillAudioGenerator === "function") {
          try {
            await trackStage("generating_audio");
            const audioPackage = await podcastDrillAudioGenerator(scaffoldingResult, {
              env,
              speechMode: env.SPEECH_MODE,
              speechProvider: env.SPEECH_PROVIDER,
              ffmpegPath: env.FFMPEG_PATH,
              ffprobePath: env.FFPROBE_PATH,
              mp3Bitrate: env.MP3_BITRATE
            });
            await trackStage("audio_generated");

            let artifactRecord;
            await trackStage("saving_artifacts");
            try {
              artifactRecord = await artifactStore.writeArtifacts({
                requestId: baseMeta.requestId,
                mp3Buffer: audioPackage.audio.mp3Buffer,
                scriptBuffer: audioPackage.script.txtBuffer,
                lessonTitle: scaffoldingResult.episode.title
              });
            } catch (_error) {
              await artifactStore.removeRequestArtifacts(baseMeta.requestId).catch(() => null);
              return buildEpisodePodcastDrillRealFailurePayload(
                baseMeta,
                ERROR_CODES.ARTIFACT_WRITE_FAILED,
                "artifact_write",
                ["Failed to write audio artifacts"],
                pass1Result.pass1Result.warnings || [],
                pass1Result.pass1Result.diagnostics || []
              );
            }

            return buildEpisodePodcastDrillRealSuccessPayloadWithAudio(
              scaffoldingResult,
              audioPackage,
              artifactRecord,
              baseMeta,
              {
                pass1Diagnostics: pass1Result.pass1Result.diagnostics || [],
                pass1Warnings: pass1Result.pass1Result.warnings || []
              }
            );
          } catch (audioError) {
            const audioErrorCode = (audioError && audioError.code) || ERROR_CODES.PACKAGE_GENERATION_FAILED;
            return buildEpisodePodcastDrillRealFailurePayload(
              baseMeta,
              audioErrorCode,
              "audio_generation",
              [String((audioError && audioError.message) || "Audio generation failed")],
              pass1Result.pass1Result.warnings || [],
              pass1Result.pass1Result.diagnostics || []
            );
          }
        }

        // If no audioGenerator, return transcript-only payload
        return buildEpisodePodcastDrillRealSuccessPayload(
          scaffoldingResult,
          baseMeta,
          {
            pass1Diagnostics: pass1Result.pass1Result.diagnostics || [],
            pass1Warnings: pass1Result.pass1Result.warnings || []
          }
        );
      } catch (error) {
        return buildEpisodePodcastDrillRealFailurePayload(
          baseMeta,
          (error && error.code) || ERROR_CODES.PROVIDER_ERROR,
          (error && error.stage) || "episode_scaffolding",
          [String((error && error.message) || "Episode scaffolding failed")],
          pass1Result.pass1Result.warnings || [],
          pass1Result.pass1Result.diagnostics || []
        );
      }
    }

    return buildFailurePayload(
      baseMeta,
      [ERROR_CODES.PROVIDER_ERROR],
      {
        retryable: false,
        userMessage: "Unsupported generation mode. Use canonical podcast drill episode generation."
      }
    );
  }

  function buildFailurePayload(baseMeta, errorCodes, options) {
    const uniqueCodes = Array.from(new Set(errorCodes || []));
    const payloadOptions = options || {};
    return {
      status: "error",
      requestId: baseMeta.requestId,
      retryable: typeof payloadOptions.retryable === "boolean" ? payloadOptions.retryable : true,
      errorCodes: uniqueCodes,
      userMessage: payloadOptions.userMessage || "Episode generation failed.",
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        topicValidationMode: null,
        calculatedEstimatedDurationSec: null,
        durationBand: null,
        repairApplied: false,
        errorCodes: uniqueCodes,
        diagnostics: []
      }
    };
  }

  function buildEpisodeScaffoldingSuccessPayload(scaffoldingResult, baseMeta) {
    const playbackSteps = Array.isArray(scaffoldingResult.playbackSteps)
      ? scaffoldingResult.playbackSteps
      : [];
    const playbackInstances = Array.isArray(scaffoldingResult.playbackInstances)
      ? scaffoldingResult.playbackInstances
      : [];
    const synthesisRequests = Array.isArray(scaffoldingResult.synthesisPlan && scaffoldingResult.synthesisPlan.synthesisRequests)
      ? scaffoldingResult.synthesisPlan.synthesisRequests
      : [];

    const durationBudget = scaffoldingResult.durationBudget || null;
    const durationReview = buildTranscriptDurationReview(durationBudget, baseMeta, scaffoldingResult.episode);

    return {
      status: "ok",
      requestId: baseMeta.requestId,
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        generationPath: "episode_scaffolding",
        repeatExpansionDeferred: Boolean(scaffoldingResult.repeatExpansionDeferred),
        repairApplied: false,
        errorCodes: [],
        warningCodes: [],
        durationReview: { ...durationReview }
      },
      generationResult: {
        kind: EPISODE_SCAFFOLDING_KIND,
        formatVersion: EPISODE_FORMAT_VERSION,
        episode: scaffoldingResult.episode,
        playbackSteps,
        playbackInstances,
        synthesisPlan: scaffoldingResult.synthesisPlan,
        diagnostics: {
          playbackStepCount: playbackSteps.length,
          playbackInstanceCount: playbackInstances.length,
          uniqueSynthesisRequestCount: synthesisRequests.length,
          compositionStages: EPISODE_COMPOSITION_STAGES.slice(),
          durationBudget,
          durationReview: { ...durationReview }
        }
      },
      userMessage: "Episode scaffolding composed successfully."
    };
  }

  function buildEpisodeScaffoldingFailurePayload(baseMeta, error) {
    const code = (error && error.code) || ERROR_CODES.PROVIDER_ERROR;
    const stage = (error && error.stage) || "episode_scaffolding";
    const causeCode = (error && error.causeCode) || null;
    return {
      status: "error",
      requestId: baseMeta.requestId,
      retryable: false,
      errorCodes: [code],
      userMessage: "Episode scaffolding composition failed.",
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        generationPath: "episode_scaffolding",
        repairApplied: false,
        errorCodes: [code],
        diagnostics: [String((error && error.message) || "Unknown episode scaffolding error")],
        episodeScaffoldingError: {
          stage,
          causeCode
        }
      },
      generationResult: {
        kind: EPISODE_SCAFFOLDING_KIND,
        formatVersion: EPISODE_FORMAT_VERSION,
        episode: null,
        playbackSteps: [],
        playbackInstances: [],
        synthesisPlan: null,
        diagnostics: {
          stage,
          errorCode: code,
          causeCode,
          message: String((error && error.message) || "Unknown episode scaffolding error")
        }
      }
    };
  }

  function buildEpisodePodcastDrillRealSuccessPayload(scaffoldingResult, baseMeta, details) {
    const payloadDetails = details || {};
    const playbackSteps = Array.isArray(scaffoldingResult.playbackSteps)
      ? scaffoldingResult.playbackSteps
      : [];
    const playbackInstances = Array.isArray(scaffoldingResult.playbackInstances)
      ? scaffoldingResult.playbackInstances
      : [];
    const synthesisRequests = Array.isArray(scaffoldingResult.synthesisPlan && scaffoldingResult.synthesisPlan.synthesisRequests)
      ? scaffoldingResult.synthesisPlan.synthesisRequests
      : [];
    const episodeWarnings = Array.isArray(scaffoldingResult.episode && scaffoldingResult.episode.generationWarnings)
      ? scaffoldingResult.episode.generationWarnings
      : [];

    const durationBudget = scaffoldingResult.durationBudget || null;
    const durationReview = buildTranscriptDurationReview(durationBudget, baseMeta, scaffoldingResult.episode);

    return {
      status: "ok",
      requestId: baseMeta.requestId,
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        generationPath: "episode_podcast_drill_real",
        episodeGenerationMode: "real",
        repeatExpansionDeferred: Boolean(scaffoldingResult.repeatExpansionDeferred),
        repairApplied: false,
        errorCodes: [],
        warningCodes: Array.from(new Set([...(payloadDetails.pass1Warnings || []), ...episodeWarnings])),
        durationReview: { ...durationReview },
        ...buildGroundingDiagnosticsField(baseMeta)
      },
      generationResult: {
        kind: EPISODE_PODCAST_DRILL_REAL_KIND,
        formatVersion: EPISODE_FORMAT_VERSION,
        episode: scaffoldingResult.episode,
        playbackSteps,
        playbackInstances,
        synthesisPlan: scaffoldingResult.synthesisPlan,
        diagnostics: {
          playbackStepCount: playbackSteps.length,
          playbackInstanceCount: playbackInstances.length,
          uniqueSynthesisRequestCount: synthesisRequests.length,
          compositionStages: EPISODE_COMPOSITION_STAGES.slice(),
          pass1Diagnostics: payloadDetails.pass1Diagnostics || [],
          durationBudget,
          durationReview: { ...durationReview },
          ...buildGroundingDiagnosticsField(baseMeta),
          ...buildRubyAnnotationDiagnosticsField(scaffoldingResult),
          ...buildGuidedGrammarProfileDiagnosticsField(payloadDetails)
        }
      },
      userMessage: "Podcast drill transcript generated successfully."
    };
  }

  function buildEpisodePodcastDrillRealSuccessPayloadWithAudio(scaffoldingResult, audioPackage, artifactRecord, baseMeta, details) {
    const payloadDetails = details || {};
    // Prefer the measured (post-synthesis) final plan produced by the audio
    // package. Fall back to the estimated scaffolding plan if calibration did not
    // run. No second synthesis call is ever made for the measured plan.
    const playbackSteps = Array.isArray(audioPackage.finalPlaybackSteps)
      ? audioPackage.finalPlaybackSteps
      : (Array.isArray(scaffoldingResult.playbackSteps) ? scaffoldingResult.playbackSteps : []);
    const playbackInstances = Array.isArray(audioPackage.playbackInstances)
      ? audioPackage.playbackInstances
      : (Array.isArray(scaffoldingResult.playbackInstances) ? scaffoldingResult.playbackInstances : []);
    const finalSynthesisPlan = (audioPackage.finalSynthesisPlan && typeof audioPackage.finalSynthesisPlan === "object")
      ? audioPackage.finalSynthesisPlan
      : scaffoldingResult.synthesisPlan;
    const synthesisRequests = Array.isArray(finalSynthesisPlan && finalSynthesisPlan.synthesisRequests)
      ? finalSynthesisPlan.synthesisRequests
      : [];
    const episodeWarnings = Array.isArray(scaffoldingResult.episode && scaffoldingResult.episode.generationWarnings)
      ? scaffoldingResult.episode.generationWarnings
      : [];

    const durationBudget = scaffoldingResult.durationBudget || null;
    const measuredDurationBudget = audioPackage.measuredDurationBudget || null;
    const calibrationApplied = Boolean(measuredDurationBudget && measuredDurationBudget.replanApplied);
    const calibrationStatus = measuredDurationBudget && typeof measuredDurationBudget.status === "string"
      ? measuredDurationBudget.status
      : "unavailable";
    const durationReview = buildDurationReview({
      settings: baseMeta.normalizedSettings,
      episode: scaffoldingResult.episode,
      estimatedDurationSec: durationBudget && Number.isFinite(durationBudget.estimatedAfterSec)
        ? durationBudget.estimatedAfterSec
        : null,
      actualAudioDurationSec: Number.isFinite(audioPackage.audio && audioPackage.audio.durationMs)
        ? audioPackage.audio.durationMs / 1000
        : null,
      syncDurationSec: Number.isFinite(audioPackage.sync && audioPackage.sync.durationMs)
        ? audioPackage.sync.durationMs / 1000
        : null,
      calibrationApplied,
      calibrationStatus
    });

    return {
      status: "ok",
      requestId: baseMeta.requestId,
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        generationPath: "episode_podcast_drill_real",
        episodeGenerationMode: "real",
        repeatExpansionDeferred: Boolean(scaffoldingResult.repeatExpansionDeferred),
        repairApplied: false,
        errorCodes: [],
        warningCodes: Array.from(new Set([...(payloadDetails.pass1Warnings || []), ...episodeWarnings])),
        durationReview: { ...durationReview },
        ...buildGroundingDiagnosticsField(baseMeta)
      },
      generationResult: {
        kind: EPISODE_PODCAST_DRILL_REAL_KIND,
        formatVersion: EPISODE_FORMAT_VERSION,
        episode: scaffoldingResult.episode,
        playbackSteps,
        playbackInstances,
        synthesisPlan: finalSynthesisPlan,
        diagnostics: {
          playbackStepCount: playbackSteps.length,
          playbackInstanceCount: playbackInstances.length,
          uniqueSynthesisRequestCount: synthesisRequests.length,
          compositionStages: EPISODE_COMPOSITION_STAGES.slice(),
          pass1Diagnostics: payloadDetails.pass1Diagnostics || [],
          durationBudget,
          measuredDurationBudget,
          durationReview: { ...durationReview },
          ...buildGroundingDiagnosticsField(baseMeta),
          ...buildRubyAnnotationDiagnosticsField(scaffoldingResult),
          ...buildGuidedGrammarProfileDiagnosticsField(payloadDetails)
        }
      },
      audio: artifactRecord ? {
        src: artifactRecord.audioUrl,
        downloadName: artifactRecord.audioDownloadName,
        durationMs: audioPackage.audio.durationMs,
        byteLength: artifactRecord.audioByteLength,
        contentType: artifactRecord.audioContentType
      } : null,
      script: artifactRecord ? {
        src: artifactRecord.scriptUrl,
        downloadName: artifactRecord.scriptDownloadName,
        byteLength: artifactRecord.scriptByteLength,
        contentType: artifactRecord.scriptContentType
      } : null,
      sync: audioPackage.sync,
      diagnostics: {
        generationMode: String(env.GENERATION_MODE || "mock").trim().toLowerCase(),
        speechMode: audioPackage.diagnostics.speechMode,
        provider: audioPackage.diagnostics.speechMode === "azure" ? "azure_speech_rest" : "mock",
        playbackInstanceCount: audioPackage.diagnostics.playbackInstanceCount,
        uniqueSynthesisRequestCount: audioPackage.diagnostics.uniqueSynthesisRequestCount,
        mp3DurationMs: audioPackage.audio.durationMs,
        syncDurationMs: audioPackage.sync.durationMs,
        durationDeltaMs: audioPackage.diagnostics.durationDeltaMs,
        durationBudget,
        measuredDurationBudget,
        durationReview: { ...durationReview }
      },
      userMessage: "Podcast drill with audio generated successfully."
    };
  }

  function buildEpisodePodcastDrillRealFailurePayload(baseMeta, errorCode, stage, diagnostics, warningCodes, pass1Diagnostics) {
    const code = errorCode || ERROR_CODES.PROVIDER_ERROR;
    const stageName = stage || "episode_podcast_drill_real";
    const stageDiagnostics = Array.isArray(diagnostics) ? diagnostics : [];
    const firstDetail = stageDiagnostics.length > 0 ? String(stageDiagnostics[0]) : "";
    let userMessage = "Podcast drill transcript generation failed.";
    if (code === ERROR_CODES.TEXTBOOK_DRILL_GENERATION_INVALID) {
      userMessage = "Textbook drill script generation failed.";
      if (firstDetail) {
        userMessage += ` ${firstDetail}`;
      }
    } else if (code === ERROR_CODES.TEXTBOOK_ANALYSIS_INVALID_JSON) {
      userMessage = "Textbook analysis returned invalid JSON.";
      if (firstDetail) {
        userMessage += ` ${firstDetail}`;
      }
    }

    return {
      status: "error",
      requestId: baseMeta.requestId,
      retryable: isRetryableEpisodeRealError(code),
      errorCodes: [code],
      userMessage,
      errorMessage: firstDetail || "",
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        generationPath: "episode_podcast_drill_real",
        episodeGenerationMode: "real",
        repairApplied: false,
        errorCodes: [code],
        warningCodes: Array.isArray(warningCodes) ? warningCodes : [],
        diagnostics: stageDiagnostics,
        podcastDrillRealError: {
          stage: stageName,
          causeCode: code
        }
      },
      generationResult: {
        kind: EPISODE_PODCAST_DRILL_REAL_KIND,
        formatVersion: EPISODE_FORMAT_VERSION,
        episode: null,
        playbackSteps: [],
        playbackInstances: [],
        synthesisPlan: null,
        diagnostics: {
          stage: stageName,
          errorCode: code,
          details: stageDiagnostics,
          pass1Diagnostics: Array.isArray(pass1Diagnostics) ? pass1Diagnostics : []
        }
      }
    };
  }

  return {
    generateLesson,
    adapter
  };
}

function normalizeOptionalText(value) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed || null;
}

function resolveTargetDurationSec(input) {
  const source = input && typeof input === "object" ? input : {};

  const topLevel = Number(source.targetDurationSec);
  if (Number.isFinite(topLevel) && topLevel > 0) {
    return topLevel;
  }

  const fromSettings = Number(source.settings && source.settings.targetDurationSec);
  if (Number.isFinite(fromSettings) && fromSettings > 0) {
    return fromSettings;
  }

  return undefined;
}

// Build a transcript-only duration review from the pre-synthesis (estimated)
// budget. No audio exists yet, so actual/sync are null and calibration has not run.
function buildTranscriptDurationReview(durationBudget, baseMeta, episode) {
  const estimatedDurationSec = durationBudget && Number.isFinite(durationBudget.estimatedAfterSec)
    ? durationBudget.estimatedAfterSec
    : null;
  return buildDurationReview({
    settings: baseMeta && baseMeta.normalizedSettings,
    episode: episode || null,
    estimatedDurationSec,
    actualAudioDurationSec: null,
    syncDurationSec: null,
    calibrationApplied: false,
    calibrationStatus: "not_run"
  });
}

// Derive the per-format execution signals the grounding gate needs to decide
// whether authoritative supplied source items exist. These are counts, booleans,
// and the explicit vocabulary origin only; no supplied content is read out.
function computeGroundingSignals(generationInput) {
  const source = generationInput && typeof generationInput === "object" ? generationInput : {};
  const hasSourceImage = Boolean(source.image)
    || (Array.isArray(source.images) && source.images.length >= 1);
  const hasOwnTextSource = Boolean(
    generationInput
    && generationInput.generatorInput
    && generationInput.generatorInput.episode
    && generationInput.generatorInput.episode.ownTextMemorization
    && String(generationInput.generatorInput.episode.ownTextMemorization.source || "").trim()
  );
  // Vocabulary provenance is authoritative and explicit. Only supplied_source
  // items are authoritative supplied source items; generated_supporting and
  // free_topic contribute ZERO supplied source items. The count is never taken
  // from observedMaterial (which mirrors generated items) nor inferred from mode
  // or term presence — it is derived solely for the supplied_source origin.
  const vocabularyItemOrigin = typeof source.vocabularyItemOrigin === "string"
    ? source.vocabularyItemOrigin
    : null;
  const vocabularyItemCount = Array.isArray(source.vocabularyItemModes)
    ? source.vocabularyItemModes.length
    : 0;
  const suppliedVocabularyItemCount = vocabularyItemOrigin === VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE
    ? vocabularyItemCount
    : 0;
  return {
    hasSourceImage,
    hasOwnTextSource,
    vocabularyItemOrigin,
    // The aligned count of vocabulary items the generator actually consumes
    // (manual-list count for supplied_source, generated-supporting vocabulary
    // count for generated_supporting, zero for free_topic). The grounding gate
    // derives BOTH vocabulary provenance counts from this signal and the origin,
    // never from generic generated-material arrays.
    vocabularyItemCount,
    suppliedVocabularyItemCount
  };
}

// Fail-closed grounding enforcement gate for the real generation path. Legacy
// and explicit flows that do not carry a grounding block stay compatible: no
// grounding constraint is enforced and { applied: false } is returned.
function resolveGroundingGate(generationInput) {
  const grounding = generationInput && generationInput.grounding;
  if (!grounding
    || typeof grounding !== "object"
    || typeof grounding.mode !== "string"
    || !grounding.mode.trim()) {
    return { applied: false, ok: true };
  }
  const result = enforceGrounding({
    canonicalEpisodeType: generationInput.canonicalEpisodeType,
    grounding,
    signals: computeGroundingSignals(generationInput)
  });
  return Object.assign({ applied: true }, result);
}

function isRetryableEpisodeRealError(code) {
  return code === ERROR_CODES.PROVIDER_ERROR || code === ERROR_CODES.TIMEOUT;
}

// Expose the effective grounding mode and safe provenance counts in structured
// diagnostics. Returns {} when the request carried no grounding block so legacy
// payloads are byte-identical. Never echoes supplied source text or image data.
function buildGroundingDiagnosticsField(baseMeta) {
  const grounding = baseMeta && baseMeta.grounding;
  if (!grounding || typeof grounding !== "object") {
    return {};
  }
  return {
    grounding: {
      mode: grounding.mode,
      provenanceCounts: grounding.provenanceCounts || null
    }
  };
}

// Surface the ruby annotation status counts when the annotator ran. Returns {}
// when no ruby annotation summary is present so payloads stay unchanged for
// formats/modes that skip ruby. Never echoes readings or original text.
// Guided grammar lessons expose the validated grammar_profile_v1 artifact so the
// analysis behind a lesson can be inspected and replayed. Other formats omit the
// field entirely.
function buildGuidedGrammarProfileDiagnosticsField(payloadDetails) {
  const profile = payloadDetails && payloadDetails.guidedGrammarProfile;
  if (!profile || typeof profile !== "object") {
    return {};
  }
  return { guidedGrammarProfile: profile };
}

function buildRubyAnnotationDiagnosticsField(scaffoldingResult) {
  const summary = scaffoldingResult && scaffoldingResult.rubyAnnotation;
  if (!summary || typeof summary !== "object") {
    return {};
  }
  return { rubyAnnotation: summary };
}

function resolveEpisodeSynthesisOptions(options) {
  const input = options || {};
  if (input.episodeSynthesisOptions && typeof input.episodeSynthesisOptions === "object") {
    return input.episodeSynthesisOptions;
  }

  const roleVoiceMap = (input.roleVoiceMap && typeof input.roleVoiceMap === "object")
    ? input.roleVoiceMap
    : undefined;
  const defaults = (input.synthesisDefaults && typeof input.synthesisDefaults === "object")
    ? input.synthesisDefaults
    : undefined;

  if (!roleVoiceMap && !defaults) {
    return undefined;
  }

  return {
    roleVoiceMap,
    defaults
  };
}

// The learner-level fact for Progressive and Guided. A scope the learner stated is
// authoritative: when it is present the settings level (the built-in default) is
// NOT used as a fallback, so the two never compete. Otherwise unchanged.
function resolveLevelOrScope(input) {
  const source = input && typeof input === "object" ? input : {};
  const learnerScope = normalizeOptionalText(source.learnerScope);
  if (learnerScope) {
    return { learnerScope };
  }
  return {
    learnerLevel: normalizeOptionalText(source.learnerLevel)
      || normalizeOptionalText(source.settings && source.settings.learnerLevel)
  };
}

function resolveEpisodeScaffoldingInput(input, podcastDrillEpisodeBuilder, progressiveGrammarDrillEpisodeBuilder) {
  const source = input && typeof input === "object" ? input : {};
  const episodeType = source.episodeType;
  const canonicalEpisodeType = resolveCanonicalEpisodeType(source);
  const sections = Array.isArray(source.sections) ? source.sections : [];

  if (episodeType !== "podcast_drill" || sections.length > 0) {
    return input;
  }

  const learnerBoundary = (source.learnerBoundary && typeof source.learnerBoundary === "object")
    ? source.learnerBoundary
    : {};

  if (canonicalEpisodeType === "progressive_grammar_drill") {
    return progressiveGrammarDrillEpisodeBuilder({
      topic: source.requestedTopic || source.topic,
      grammarTarget: source.grammarTarget || source.grammarFocus || learnerBoundary.grammarFocus,
      ...resolveLevelOrScope(source),
      practiceLength: resolvePracticeLength(source),
      topicPreferences: source.topicPreferences,
      bannedConcepts: source.bannedConcepts || learnerBoundary.bannedConcepts,
      sentencePairs: source.sentencePairs
    });
  }

  return podcastDrillEpisodeBuilder({
    topic: source.requestedTopic || source.topic,
    grammarFocus: source.grammarFocus || learnerBoundary.grammarFocus,
    learnerBoundaryText: source.learnerBoundaryText || learnerBoundary.boundaryText,
    bannedConcepts: source.bannedConcepts || learnerBoundary.bannedConcepts
  });
}

function resolveCanonicalEpisodeType(input) {
  const source = input && typeof input === "object" ? input : {};
  const candidates = [
    source.canonicalEpisodeType,
    source.episodeCanonicalType,
    source.episode_type,
    source.generationFormat
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") {
      continue;
    }
    const normalized = candidate.trim().toLowerCase();
    if (normalized === "dialogue_practice" || normalized === "shadowing_marathon") {
      return "dialogue_practice";
    }
    if (normalized === "progressive_grammar_drill") {
      return "progressive_grammar_drill";
    }
    if (normalized === "textbook_exercise_drill" || normalized === "transformation_drill") {
      return "transformation_drill";
    }
    if (normalized === "vocabulary_drill") {
      return "vocabulary_drill";
    }
    if (normalized === "guided_grammar_lesson") {
      return "guided_grammar_lesson";
    }
    if (normalized === "active_production_drill") {
      return "active_production_drill";
    }
    if (normalized === "own_text_memorization") {
      return "own_text_memorization";
    }
    if (normalized === "textbook_exercise_drill_real") {
      return "transformation_drill";
    }
  }
  return "dialogue_practice";
}

module.exports = {
  createGenerateLessonService
};
