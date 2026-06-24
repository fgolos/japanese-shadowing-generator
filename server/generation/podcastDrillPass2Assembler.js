"use strict";

const { validateEpisodeV1 } = require("./episodeV1Contract");
const { buildDialoguePracticeEpisode } = require("./dialoguePracticeEpisodeBuilder");
const { DIALOGUE_PRACTICE_LINE_RANGE } = require("./drillCoreProfiles");

// One shared, stable dialogue line range, independent of duration. targetDurationSec
// controls how the dialogue is practised during playback budgeting, not how many
// unique lines are accepted here.
function resolveAssemblerLimits() {
  return {
    minDialogueLineCount: DIALOGUE_PRACTICE_LINE_RANGE.min,
    maxDialogueLineCount: DIALOGUE_PRACTICE_LINE_RANGE.max
  };
}

function normalizePass1Result(input) {
  const source = input && typeof input === "object" ? input : {};

  const topic = String(source.topic || "").trim();
  if (!topic) {
    const error = new Error("topic is required for Pass 2 assembly");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const lines = normalizeRequiredLineArray(source.lines, "lines");
  if (lines.length < 4) {
    const error = new Error("lines must contain at least 4 items for dialogue practice");
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const grammarFocus = typeof source.grammarFocus === "string" ? source.grammarFocus.trim() || null : null;
  const learnerBoundarySource = source.learnerBoundary && typeof source.learnerBoundary === "object" ? source.learnerBoundary : {};
  const boundaryText = typeof learnerBoundarySource.boundaryText === "string" ? learnerBoundarySource.boundaryText.trim() || null : null;
  const bannedConcepts = Array.isArray(learnerBoundarySource.bannedConcepts)
    ? learnerBoundarySource.bannedConcepts
      .map(c => (typeof c === "string" ? c.trim() : ""))
      .filter(c => c)
    : [];

  const diagnostics = Array.isArray(source.diagnostics) ? source.diagnostics.map(d => String(d || "")).filter(d => d) : [];
  const warnings = Array.isArray(source.warnings) ? source.warnings.map(w => String(w || "")).filter(w => w) : [];

  return {
    topic,
    title: typeof source.title === "string" ? source.title.trim() || null : null,
    scenarioEn: typeof source.scenarioEn === "string" ? source.scenarioEn.trim() : "",
    scenarioJa: typeof source.scenarioJa === "string" ? source.scenarioJa.trim() : "",
    grammarFocus,
    boundaryText,
    bannedConcepts,
    lines,
    diagnostics,
    warnings
  };
}

function normalizeRequiredLineArray(input, fieldName) {
  if (!Array.isArray(input)) {
    const error = new Error(`${fieldName} array is required for Pass 2 assembly`);
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  if (input.length === 0) {
    const error = new Error(`${fieldName} array is required for Pass 2 assembly`);
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  if (input.length > 50) {
    const error = new Error(`${fieldName} must contain at most 50 items for Pass 2 assembly`);
    error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
    throw error;
  }

  const normalized = input.map((item, index) => {
    if (!item || typeof item !== "object") {
      const error = new Error(`${fieldName}[${index}] must be an object for Pass 2 assembly`);
      error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
      throw error;
    }

    const speaker = String(item.speaker || "").trim();
    const englishMeaning = String(item.englishMeaning || "").trim();
    const japaneseText = String(item.japaneseText || "").trim();

    if ((speaker !== "A" && speaker !== "B") || !englishMeaning || !japaneseText) {
      const error = new Error(`${fieldName}[${index}] has invalid speaker/englishMeaning/japaneseText`);
      error.code = "PODCAST_DRILL_PASS2_INPUT_INVALID";
      throw error;
    }

    return { speaker, englishMeaning, japaneseText };
  });

  return normalized;
}

function buildPass2Episode(pass1Result, targetDurationSec) {
  const normalized = normalizePass1Result(pass1Result);
  const limits = resolveAssemblerLimits();

  if (normalized.lines.length < limits.minDialogueLineCount) {
    const error = new Error(
      `dialogue line count ${normalized.lines.length} is too short; expected ${limits.minDialogueLineCount}-${limits.maxDialogueLineCount}`
    );
    error.code = "PODCAST_DRILL_PASS2_LINE_COUNT_TOO_SHORT";
    throw error;
  }

  if (normalized.lines.length > limits.maxDialogueLineCount) {
    const error = new Error(
      `dialogue line count ${normalized.lines.length} is too long; expected ${limits.minDialogueLineCount}-${limits.maxDialogueLineCount}`
    );
    error.code = "PODCAST_DRILL_PASS2_LINE_COUNT_TOO_LONG";
    throw error;
  }

  return buildDialoguePracticeEpisode({
    topic: normalized.topic,
    title: normalized.title,
    scenarioEn: normalized.scenarioEn,
    scenarioJa: normalized.scenarioJa,
    lines: normalized.lines,
    learnerBoundary: normalized.boundaryText,
    grammarFocus: normalized.grammarFocus,
    targetDurationSec,
    warnings: normalized.warnings,
    bannedConcepts: normalized.bannedConcepts
  });
}

function assemblePass2Episode(pass1Result, options) {
  const targetDurationSec = options && Number.isFinite(Number(options.targetDurationSec)) ? Number(options.targetDurationSec) : undefined;
  let episode;
  try {
    episode = buildPass2Episode(pass1Result, targetDurationSec);
  } catch (error) {
    return {
      ok: false,
      errorCode: error.code || "PODCAST_DRILL_PASS2_ASSEMBLY_FAILED",
      diagnostics: [String(error.message || "Pass 2 assembly failed")]
    };
  }

  const validation = validateEpisodeV1(episode);
  if (!validation.valid) {
    return {
      ok: false,
      errorCode: "PODCAST_DRILL_PASS2_EPISODE_INVALID",
      diagnostics: validation.diagnostics
    };
  }

  return {
    ok: true,
    episode
  };
}

module.exports = {
  buildPass2Episode,
  assemblePass2Episode,
  normalizePass1Result
};
