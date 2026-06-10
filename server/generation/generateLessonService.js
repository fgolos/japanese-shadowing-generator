"use strict";

const crypto = require("node:crypto");
const { createProviderAdapter, stripMarkdownFence } = require("./providerAdapter");
const { validateSchema } = require("./validators/schemaValidator");
const { validateStructure } = require("./validators/structureValidator");
const { validateLanguage } = require("./validators/languageValidator");
const { validateTopic } = require("./validators/topicValidator");
const { validateLevelSuitability } = require("./validators/levelValidator");
const { validatePedagogicalStructure } = require("./validators/pedagogicalValidator");
const { estimateLessonDurationSec, classifyDuration } = require("./durationEstimator");
const { mapUserMessage, classifySeverity } = require("./errorMapper");
const { DURATION_BAND, ERROR_CODES } = require("./constants");
const { buildPromptTopicLine } = require("./promptBuilder");

function createGenerateLessonService(env, options) {
  const adapter = (options && options.adapter) || createProviderAdapter(env);

  async function generateLesson(input) {
    const requestedTopic = String((input && (input.requestedTopic || input.topic)) || "").trim();
    const generationInput = {
      ...input,
      requestedTopic,
      topic: requestedTopic
    };

    const requestId = crypto.randomUUID();
    const baseMeta = {
      requestId,
      repairApplied: false,
      diagnostics: [],
      warningCodes: [],
      errorCodes: [],
      requestedTopic,
      promptTopicLine: buildPromptTopicLine(requestedTopic)
    };

    try {
      const generated = await adapter.generateStructuredLesson(generationInput);
      baseMeta.diagnostics.push(...generated.diagnostics);
      applySafeDiagnostics(baseMeta, generated.diagnostics);

      const initial = validateRawOutput(requestedTopic, generated.rawOutput);
      if (initial.ok) {
        const payload = buildSuccessPayload(initial, baseMeta, false);
        return payload;
      }

      const durationRepair = decideDurationRepair(initial);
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
          estimatedDurationSec: initial.estimatedDurationSec
        }
      );
      baseMeta.repairApplied = true;
      baseMeta.diagnostics.push(...repaired.diagnostics);
      applySafeDiagnostics(baseMeta, repaired.diagnostics);

      const repairedResult = validateRawOutput(requestedTopic, repaired.rawOutput);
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

  function validateRawOutput(inputTopic, rawOutput) {
    const errorCodes = [];
    const diagnostics = [];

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

    const estimatedDurationSec = estimateLessonDurationSec(lesson);
    const durationClass = classifyDuration(estimatedDurationSec);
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
        promptTopicLine: baseMeta.promptTopicLine,
        calculatedEstimatedDurationSec: validated.estimatedDurationSec,
        durationBand: validated.durationBand || DURATION_BAND.VALID,
        repairApplied,
        errorCodes: [],
        warningCodes: validated.warnings || [],
        experimentalDiagnostics: validated.experimentalDiagnostics,
        topicValidationMode: validated.topicValidationMode,
        topicSignals: validated.topicSignals
      },
      userMessage: repairApplied
        ? "Lesson generated after one repair pass."
        : "Lesson generated successfully."
    };
  }

  function buildFailurePayload(baseMeta, errorCodes, meta) {
    const uniqueCodes = Array.from(new Set(errorCodes));
    const details = meta || {};
    return {
      status: "error",
      requestId: baseMeta.requestId,
      retryable: true,
      errorCodes: uniqueCodes,
      userMessage: mapUserMessage(uniqueCodes),
      validationMeta: {
        requestedTopic: baseMeta.requestedTopic,
        promptTopicLine: baseMeta.promptTopicLine,
        topicValidationMode: details.topicValidationMode || null,
        calculatedEstimatedDurationSec: typeof details.estimatedDurationSec === "number" ? details.estimatedDurationSec : null,
        durationBand: details.durationBand || null,
        repairApplied: baseMeta.repairApplied,
        errorCodes: uniqueCodes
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

  function decideDurationRepair(validated) {
    const sec = validated && typeof validated.estimatedDurationSec === "number"
      ? validated.estimatedDurationSec
      : null;

    const hasDurationError = Array.isArray(validated && validated.errorCodes)
      && validated.errorCodes.includes(ERROR_CODES.DURATION_HARD);

    if (!hasDurationError || sec === null) {
      return { canRepair: false, action: null };
    }

    if (sec < 60 || sec > 900) {
      return { canRepair: false, action: null };
    }

    if (sec < 270) {
      return { canRepair: true, action: "expand" };
    }

    if (sec > 330) {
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

module.exports = {
  createGenerateLessonService
};
