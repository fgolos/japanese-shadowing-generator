"use strict";

const crypto = require("node:crypto");
const { createProviderAdapter, stripMarkdownFence } = require("./providerAdapter");
const { composeEpisodeScaffolding } = require("./episodeScaffoldingComposer");
const { annotateEpisodeTextWithRuby } = require("./episodeRubyAnnotator");
const { buildPodcastDrillEpisode } = require("./podcastDrillEpisodeBuilder");
const { buildProgressiveGrammarDrillEpisode } = require("./progressiveGrammarDrillEpisodeBuilder");
const { createProgressiveGrammarDrillPass1Generator } = require("./progressiveGrammarDrillPass1Generator");
const { createPodcastDrillPass1Generator } = require("./podcastDrillPass1Generator");
const { createTextbookExerciseAnalyzer } = require("./textbookExerciseAnalyzer");
const { createTextbookExerciseDrillGenerator } = require("./textbookExerciseDrillGenerator");
const { createVocabularyDrillGenerator } = require("./vocabularyDrillGenerator");
const { assemblePass2Episode } = require("./podcastDrillPass2Assembler");
const { validateEpisodeV1 } = require("./episodeV1Contract");
const { generatePodcastDrillAudioPackage } = require("./generatePodcastDrillAudioPackage");
const { ERROR_CODES } = require("./constants");
const {
  normalizeGenerationSettings,
  validateAndNormalizeGenerationSettings
} = require("./generationSettings");

const EPISODE_SCAFFOLDING_KIND = "episode_v1_scaffolding";
const EPISODE_PODCAST_DRILL_REAL_KIND = "episode_v1_podcast_drill_real";
const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_COMPOSITION_STAGES = [
  // genericity-check: allow -- infrastructure literal per genericity policy
  "episode_contract",
  // genericity-check: allow -- infrastructure literal per genericity policy
  "playback_step_adapter",
  // genericity-check: allow -- infrastructure literal per genericity policy
  "playback_instance_expander",
  // genericity-check: allow -- infrastructure literal per genericity policy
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
    if (!adapter || typeof adapter.generateRubyAnnotations !== "function" || adapter.mode === "mock") {
      return scaffoldingResult;
    }

    try {
      return await rubyAnnotator(scaffoldingResult, {
        adapter,
        requestedTopic: String((generationInput && generationInput.requestedTopic) || "").trim()
      });
    } catch (_error) {
      return scaffoldingResult;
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
    const track = (stage) => {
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
    const trackStage = async (stage) => {
      track(stage);
      if (mockStageDelayMs > 0) {
        await sleep(mockStageDelayMs);
      }
    };
    const result = await _runGeneration(input, trackStage);
    return Object.assign({}, result, { generationLog });
  }

  async function _runGeneration(input, trackStage) {
    const requestedTopic = String((input && (input.requestedTopic || input.topic)) || "").trim();
    const requestId = crypto.randomUUID();
    const settingsValidation = validateAndNormalizeGenerationSettings(input && input.settings);
    const normalizedSettings = settingsValidation.ok
      ? settingsValidation.settings
      : normalizeGenerationSettings(undefined);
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
          resolveEpisodeSynthesisOptions(options)
        );
        const scaffoldingResult = await maybeAnnotateRuby(scaffoldingResultRaw, generationInput);
        await trackStage("episode_composed");
        return buildEpisodeScaffoldingSuccessPayload(scaffoldingResult, baseMeta);
      } catch (error) {
        return buildEpisodeScaffoldingFailurePayload(baseMeta, error);
      }
    }

    if (episodeMode === "podcast_drill_real") {
      if (
        generationInput.canonicalEpisodeType === "transformation_drill"
        || generationInput.canonicalEpisodeType === "textbook_exercise_drill"
      ) {
        const normalizedOptionalInstruction = normalizeOptionalText(generationInput.optionalInstruction);
        const resolvedTextbookTopic = requestedTopic || normalizedOptionalInstruction;
        await trackStage("analyzing_textbook_exercise");
        const analysisResult = await textbookExerciseAnalyzer.analyze({
          image: generationInput.image,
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
          optionalInstruction: normalizedOptionalInstruction,
          preferUserTopic: Boolean(resolvedTextbookTopic)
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
            resolveEpisodeSynthesisOptions({ episodeSynthesisOptions })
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
                  // genericity-check: allow -- infrastructure literal per genericity policy
                  // genericity-check: allow -- infrastructure literal per genericity policy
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
                  // genericity-check: allow -- infrastructure literal per genericity policy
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
              // genericity-check: allow -- infrastructure literal per genericity policy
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

      if (generationInput.canonicalEpisodeType === "vocabulary_drill") {
        await trackStage("generating_script");
        const vocabularyResult = await vocabularyDrillGenerator.generate({
          topic: requestedTopic,
          learnerLevel: normalizeOptionalText(generationInput.learnerLevel)
            || normalizeOptionalText(generationInput.settings && generationInput.settings.learnerLevel)
            || "intermediate",
          targetDurationSec: resolvedTargetDurationSec,
          contentSource: normalizeOptionalText(generationInput.contentSource) || "free_topic",
          vocabularyTerms: normalizeOptionalText(generationInput.vocabularyTerms)
            || normalizeOptionalText(generationInput.manualVocabularyList)
            || normalizeOptionalText(generationInput.content)
            || ""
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
            resolveEpisodeSynthesisOptions({ episodeSynthesisOptions })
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
                  // genericity-check: allow -- infrastructure literal per genericity policy
                  // genericity-check: allow -- infrastructure literal per genericity policy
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
          learnerLevel: normalizeOptionalText(generationInput.learnerLevel)
            || normalizeOptionalText(generationInput.settings && generationInput.settings.learnerLevel),
          targetDurationSec: resolvedTargetDurationSec,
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
              sentencePairs: progressivePass1Result.pass1Result.sentencePairs
            },
            podcastDrillEpisodeBuilder,
            progressiveGrammarDrillEpisodeBuilder
          );
          await trackStage("composing_episode");
          const scaffoldingResultRaw = await episodeComposer(
            episodeInput,
            resolveEpisodeSynthesisOptions({ episodeSynthesisOptions })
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
                  // genericity-check: allow -- infrastructure literal per genericity policy
                  // genericity-check: allow -- infrastructure literal per genericity policy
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
        learnerBoundaryText: normalizeOptionalText(generationInput.learnerBoundaryText),
        bannedConcepts: Array.isArray(generationInput.bannedConcepts) ? generationInput.bannedConcepts : [],
        targetDurationSec: resolvedTargetDurationSec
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
        targetDurationSec: resolvedTargetDurationSec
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
          resolveEpisodeSynthesisOptions({ episodeSynthesisOptions })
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
                // genericity-check: allow -- infrastructure literal per genericity policy
                // genericity-check: allow -- infrastructure literal per genericity policy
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

    return {
      status: "ok",
      requestId: baseMeta.requestId,
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        // genericity-check: allow -- infrastructure literal per genericity policy
        generationPath: "episode_scaffolding",
        repeatExpansionDeferred: Boolean(scaffoldingResult.repeatExpansionDeferred),
        repairApplied: false,
        errorCodes: [],
        warningCodes: []
      },
      generationResult: {
        // genericity-check: allow -- infrastructure literal per genericity policy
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
          compositionStages: EPISODE_COMPOSITION_STAGES.slice()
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
        // genericity-check: allow -- infrastructure literal per genericity policy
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
        // genericity-check: allow -- infrastructure literal per genericity policy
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

    return {
      status: "ok",
      requestId: baseMeta.requestId,
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        // genericity-check: allow -- infrastructure literal per genericity policy
        generationPath: "episode_podcast_drill_real",
        // genericity-check: allow -- infrastructure literal per genericity policy
        episodeGenerationMode: "real",
        repeatExpansionDeferred: Boolean(scaffoldingResult.repeatExpansionDeferred),
        repairApplied: false,
        errorCodes: [],
        warningCodes: Array.from(new Set([...(payloadDetails.pass1Warnings || []), ...episodeWarnings]))
      },
      generationResult: {
        // genericity-check: allow -- infrastructure literal per genericity policy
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
          pass1Diagnostics: payloadDetails.pass1Diagnostics || []
        }
      },
      userMessage: "Podcast drill transcript generated successfully."
    };
  }

  function buildEpisodePodcastDrillRealSuccessPayloadWithAudio(scaffoldingResult, audioPackage, artifactRecord, baseMeta, details) {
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

    return {
      status: "ok",
      requestId: baseMeta.requestId,
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        // genericity-check: allow -- infrastructure literal per genericity policy
        generationPath: "episode_podcast_drill_real",
        // genericity-check: allow -- infrastructure literal per genericity policy
        episodeGenerationMode: "real",
        repeatExpansionDeferred: Boolean(scaffoldingResult.repeatExpansionDeferred),
        repairApplied: false,
        errorCodes: [],
        warningCodes: Array.from(new Set([...(payloadDetails.pass1Warnings || []), ...episodeWarnings]))
      },
      generationResult: {
        // genericity-check: allow -- infrastructure literal per genericity policy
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
          pass1Diagnostics: payloadDetails.pass1Diagnostics || []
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
        durationDeltaMs: audioPackage.diagnostics.durationDeltaMs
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
        // genericity-check: allow -- infrastructure literal per genericity policy
        generationPath: "episode_podcast_drill_real",
        // genericity-check: allow -- infrastructure literal per genericity policy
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
        // genericity-check: allow -- infrastructure literal per genericity policy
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

function isRetryableEpisodeRealError(code) {
  return code === ERROR_CODES.PROVIDER_ERROR || code === ERROR_CODES.TIMEOUT;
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

function resolveEpisodeScaffoldingInput(input, podcastDrillEpisodeBuilder, progressiveGrammarDrillEpisodeBuilder) {
  const source = input && typeof input === "object" ? input : {};
  const episodeType = source.episodeType;
  const canonicalEpisodeType = resolveCanonicalEpisodeType(source);
  const sections = Array.isArray(source.sections) ? source.sections : [];

  // genericity-check: allow -- infrastructure literal per genericity policy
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
      learnerLevel: source.learnerLevel || (source.settings && source.settings.learnerLevel),
      targetDurationSec: source.targetDurationSec || (source.settings && source.settings.targetDurationSec),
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
    // genericity-check: allow -- infrastructure literal per genericity policy
    // genericity-check: allow -- infrastructure literal per genericity policy
    if (normalized === "dialogue_practice" || normalized === "shadowing_marathon") {
      return "dialogue_practice";
    }
    // genericity-check: allow -- infrastructure literal per genericity policy
    if (normalized === "progressive_grammar_drill") {
      return "progressive_grammar_drill";
    }
    // genericity-check: allow -- infrastructure literal per genericity policy
    // genericity-check: allow -- infrastructure literal per genericity policy
    if (normalized === "textbook_exercise_drill" || normalized === "transformation_drill") {
      return "transformation_drill";
    }
    // genericity-check: allow -- infrastructure literal per genericity policy
    if (normalized === "vocabulary_drill") {
      return "vocabulary_drill";
    }
    // genericity-check: allow -- infrastructure literal per genericity policy
    if (normalized === "textbook_exercise_drill_real") {
      return "transformation_drill";
    }
  }
  return "dialogue_practice";
}

module.exports = {
  createGenerateLessonService
};
