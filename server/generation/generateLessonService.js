"use strict";

const crypto = require("node:crypto");
const { createProviderAdapter, stripMarkdownFence } = require("./providerAdapter");
const { composeEpisodeScaffolding } = require("./episodeScaffoldingComposer");
const { buildPodcastDrillEpisode } = require("./podcastDrillEpisodeBuilder");
const { validateSchema } = require("./validators/schemaValidator");
const { validateStructure } = require("./validators/structureValidator");
const { validateLanguage } = require("./validators/languageValidator");
const { validateTopic } = require("./validators/topicValidator");
const { validateLevelSuitability } = require("./validators/levelValidator");
const { validatePedagogicalStructure } = require("./validators/pedagogicalValidator");
const { reviewNaturalness } = require("./validators/naturalnessValidator");
const { estimateLessonDurationSec, classifyDuration } = require("./durationEstimator");
const { mapUserMessage, classifySeverity } = require("./errorMapper");
const { DURATION_BAND, ERROR_CODES } = require("./constants");
const { buildPromptTopicLine } = require("./promptBuilder");
const {
  normalizeGenerationSettings,
  validateAndNormalizeGenerationSettings,
  getTargetDurationBand
} = require("./generationSettings");

const EPISODE_SCAFFOLDING_KIND = "episode_v1_scaffolding";
const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_COMPOSITION_STAGES = [
  "episode_contract",
  "playback_step_adapter",
  "playback_instance_expander",
  "episode_synthesis_planner"
];

function createGenerateLessonService(env, options) {
  const adapter = (options && options.adapter) || createProviderAdapter(env);
  const episodeMode = (options && options.episodeMode) || null;
  const episodeComposer = (options && options.episodeComposer) || composeEpisodeScaffolding;
  const podcastDrillEpisodeBuilder = (options && options.podcastDrillEpisodeBuilder) || buildPodcastDrillEpisode;

  async function generateLesson(input) {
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
      settings: normalizedSettings
    };

    const baseMeta = {
      requestId,
      repairApplied: false,
      diagnostics: [],
      warningCodes: [],
      errorCodes: [],
      requestedTopic,
      normalizedSettings,
      promptTopicLine: buildPromptTopicLine(requestedTopic)
    };

    if (!settingsValidation.ok) {
      return buildFailurePayload(
        baseMeta,
        [settingsValidation.code || ERROR_CODES.INVALID_GENERATION_SETTINGS],
        {
          estimatedDurationSec: null,
          durationBand: null,
          topicValidationMode: null,
          diagnostics: settingsValidation.diagnostics || []
        },
        {
          retryable: false,
          userMessage: mapUserMessage([ERROR_CODES.INVALID_GENERATION_SETTINGS])
        }
      );
    }

    if (episodeMode === "scaffolding") {
      try {
        const episodeScaffoldingInput = resolveEpisodeScaffoldingInput(
          generationInput,
          podcastDrillEpisodeBuilder
        );
        const scaffoldingResult = episodeComposer(
          episodeScaffoldingInput,
          resolveEpisodeSynthesisOptions(options)
        );
        return buildEpisodeScaffoldingSuccessPayload(scaffoldingResult, baseMeta);
      } catch (error) {
        return buildEpisodeScaffoldingFailurePayload(baseMeta, error);
      }
    }

    try {
      const generated = await adapter.generateStructuredLesson(generationInput);
      baseMeta.diagnostics.push(...generated.diagnostics);
      applySafeDiagnostics(baseMeta, generated.diagnostics);

      const initial = validateRawOutput(requestedTopic, generated.rawOutput, normalizedSettings);
      if (initial.ok) {
        const payload = buildSuccessPayload(initial, baseMeta, false);
        return payload;
      }

      const durationRepair = decideDurationRepair(initial, normalizedSettings);
      const severities = new Set(initial.errorCodes.map(classifySeverity));
      const hasBlockingHard = initial.errorCodes.some((code) => {
        if (code === ERROR_CODES.DURATION_HARD) {
          return false;
        }
        return classifySeverity(code) === "hard";
      });
      const hasRepairable = severities.has("repairable");
      const canRepair = !hasBlockingHard && (hasRepairable || durationRepair.canRepair);

      if (!canRepair) {
        return buildFailurePayload(baseMeta, initial.errorCodes, {
          estimatedDurationSec: initial.estimatedDurationSec,
          durationBand: initial.durationBand,
          topicValidationMode: initial.topicValidationMode
        });
      }

      const repaired = await adapter.repairStructuredLesson(
        generationInput,
        initial.errorCodes,
        generated.rawOutput,
        {
          durationAction: durationRepair.action,
          estimatedDurationSec: initial.estimatedDurationSec,
          targetDurationBand: getTargetDurationBand(normalizedSettings.targetDurationSec)
        }
      );
      baseMeta.repairApplied = true;
      baseMeta.diagnostics.push(...repaired.diagnostics);
      applySafeDiagnostics(baseMeta, repaired.diagnostics);

      const repairedResult = validateRawOutput(requestedTopic, repaired.rawOutput, normalizedSettings);
      if (repairedResult.ok) {
        return buildSuccessPayload(repairedResult, baseMeta, true);
      }

      return buildFailurePayload(baseMeta, [...repairedResult.errorCodes, ERROR_CODES.REPAIR_FAILED], {
        estimatedDurationSec: repairedResult.estimatedDurationSec,
        durationBand: repairedResult.durationBand,
        topicValidationMode: repairedResult.topicValidationMode
      });
    } catch (error) {
      const code = error.code || ERROR_CODES.PROVIDER_ERROR;
      return buildFailurePayload(baseMeta, [code], {
        estimatedDurationSec: null,
        durationBand: null,
        topicValidationMode: null
      });
    }
  }

  function validateRawOutput(inputTopic, rawOutput, normalizedSettings) {
    const errorCodes = [];
    const diagnostics = [];
    const settings = normalizeGenerationSettings(normalizedSettings);

    const stripped = stripMarkdownFence(rawOutput);
    if (!stripped) {
      return {
        ok: false,
        errorCodes: [ERROR_CODES.EMPTY_OUTPUT],
        diagnostics: ["Empty model output"]
      };
    }

    if (/refus|cannot|can't assist|申し訳|対応できません/i.test(stripped)) {
      return {
        ok: false,
        errorCodes: [ERROR_CODES.MODEL_REFUSAL],
        diagnostics: ["Model refusal output detected"]
      };
    }

    let lesson;
    try {
      lesson = JSON.parse(stripped);
    } catch (_error) {
      return {
        ok: false,
        errorCodes: [ERROR_CODES.INVALID_JSON],
        diagnostics: ["JSON parse failed"]
      };
    }

    delete lesson.estimatedDurationSec;
    for (const section of lesson.sections || []) {
      delete section.visibleLabel;
    }

    const schemaRes = validateSchema(lesson);
    if (!schemaRes.valid) {
      errorCodes.push(...schemaRes.errorCodes);
      diagnostics.push(...schemaRes.diagnostics);
    }

    const structureRes = validateStructure(lesson);
    if (!structureRes.valid) {
      errorCodes.push(...structureRes.errorCodes);
      diagnostics.push(...structureRes.diagnostics);
    }

    const languageRes = validateLanguage(lesson);
    if (!languageRes.valid) {
      errorCodes.push(...languageRes.errorCodes);
      diagnostics.push(...languageRes.diagnostics);
    }

    const topicRes = validateTopic(inputTopic, lesson);
    diagnostics.push(...topicRes.diagnostics);

    const pedagogicalRes = validatePedagogicalStructure(lesson);
    if (!pedagogicalRes.valid) {
      errorCodes.push(...pedagogicalRes.errorCodes);
      diagnostics.push(...pedagogicalRes.diagnostics);
    }

    const levelRes = validateLevelSuitability(lesson);

    const naturalnessRes = reviewNaturalness(lesson);

    const estimatedDurationSec = estimateLessonDurationSec(lesson);
    const durationClass = classifyDuration(estimatedDurationSec, settings.targetDurationSec);
    const warningCodes = [
      ...(levelRes.warnings || []),
      ...((pedagogicalRes && pedagogicalRes.warningCodes) || [])
    ];
    if (durationClass.code === ERROR_CODES.DURATION_WARNING) {
      warningCodes.push(ERROR_CODES.DURATION_WARNING);
      diagnostics.push(`Duration band warning: ${durationClass.band} (${estimatedDurationSec}s)`);
    } else if (durationClass.code) {
      errorCodes.push(durationClass.code);
      diagnostics.push(`Duration band: ${durationClass.band} (${estimatedDurationSec}s)`);
    }

    return {
      ok: errorCodes.length === 0,
      lesson,
      errorCodes: Array.from(new Set(errorCodes)),
      warnings: warningCodes,
      experimentalDiagnostics: {
        kind: "pedagogical_overlap_heuristics",
        warningCodes: Array.from(new Set((pedagogicalRes && pedagogicalRes.experimentalWarningCodes) || [])),
        metrics: (pedagogicalRes && pedagogicalRes.metrics) || {},
        caveat: "Experimental lexical-overlap diagnostics only. Do not treat as authoritative quality judgment."
      },
      naturalnessReview: naturalnessRes,
      diagnostics,
      estimatedDurationSec,
      durationBand: durationClass.band,
      topicValidationMode: topicRes.mode,
      topicSignals: topicRes.signals || []
    };
  }

  function buildSuccessPayload(validated, baseMeta, repairApplied) {
    return {
      status: "ok",
      requestId: baseMeta.requestId,
      lesson: validated.lesson,
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        calculatedEstimatedDurationSec: validated.estimatedDurationSec,
        durationBand: validated.durationBand || DURATION_BAND.VALID,
        repairApplied,
        errorCodes: [],
        warningCodes: validated.warnings || [],
        experimentalDiagnostics: validated.experimentalDiagnostics,
        naturalnessReview: validated.naturalnessReview,
        topicValidationMode: validated.topicValidationMode,
        topicSignals: validated.topicSignals
      },
      userMessage: repairApplied
        ? "Lesson generated after one repair pass."
        : "Lesson generated successfully."
    };
  }

  function buildFailurePayload(baseMeta, errorCodes, meta, options) {
    const uniqueCodes = Array.from(new Set(errorCodes));
    const details = meta || {};
    const payloadOptions = options || {};
    return {
      status: "error",
      requestId: baseMeta.requestId,
      retryable: typeof payloadOptions.retryable === "boolean" ? payloadOptions.retryable : true,
      errorCodes: uniqueCodes,
      userMessage: payloadOptions.userMessage || mapUserMessage(uniqueCodes),
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        settings: baseMeta.normalizedSettings,
        promptTopicLine: baseMeta.promptTopicLine,
        topicValidationMode: details.topicValidationMode || null,
        calculatedEstimatedDurationSec: typeof details.estimatedDurationSec === "number" ? details.estimatedDurationSec : null,
        durationBand: details.durationBand || null,
        repairApplied: baseMeta.repairApplied,
        errorCodes: uniqueCodes,
        diagnostics: details.diagnostics || []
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
        generationPath: "episode_scaffolding",
        repeatExpansionDeferred: Boolean(scaffoldingResult.repeatExpansionDeferred),
        repairApplied: false,
        errorCodes: [],
        warningCodes: []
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

  function applySafeDiagnostics(baseMeta, diagnostics) {
    for (const item of diagnostics || []) {
      const text = String(item || "");
      if (text.startsWith("PROMPT_TOPIC_LINE:")) {
        baseMeta.promptTopicLine = text.slice("PROMPT_TOPIC_LINE:".length);
      }
    }
  }

  function decideDurationRepair(validated, normalizedSettings) {
    const sec = validated && typeof validated.estimatedDurationSec === "number"
      ? validated.estimatedDurationSec
      : null;
    const settings = normalizeGenerationSettings(normalizedSettings);
    const targetBand = getTargetDurationBand(settings.targetDurationSec);

    const hasDurationError = Array.isArray(validated && validated.errorCodes)
      && validated.errorCodes.includes(ERROR_CODES.DURATION_HARD);

    if (!hasDurationError || sec === null) {
      return { canRepair: false, action: null };
    }

    if (sec < 60 || sec > 900) {
      return { canRepair: false, action: null };
    }

    if (sec < targetBand.minSec) {
      return { canRepair: true, action: "expand" };
    }

    if (sec > targetBand.maxSec) {
      return { canRepair: true, action: "shorten" };
    }

    return { canRepair: false, action: null };
  }

  return {
    generateLesson,
    validateRawOutput,
    adapter
  };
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

function resolveEpisodeScaffoldingInput(input, podcastDrillEpisodeBuilder) {
  const source = input && typeof input === "object" ? input : {};
  const episodeType = source.episodeType;
  const sections = Array.isArray(source.sections) ? source.sections : [];

  if (episodeType !== "podcast_drill" || sections.length > 0) {
    return input;
  }

  const learnerBoundary = (source.learnerBoundary && typeof source.learnerBoundary === "object")
    ? source.learnerBoundary
    : {};

  return podcastDrillEpisodeBuilder({
    topic: source.requestedTopic || source.topic,
    grammarFocus: source.grammarFocus || learnerBoundary.grammarFocus,
    learnerBoundaryText: source.learnerBoundaryText || learnerBoundary.boundaryText,
    bannedConcepts: source.bannedConcepts || learnerBoundary.bannedConcepts
  });
}

module.exports = {
  createGenerateLessonService
};
