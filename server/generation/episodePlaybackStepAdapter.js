"use strict";

const { SYNTHESIS_SPEED_BOUNDS } = require("./constants");
const { EPISODE_ROLES, EPISODE_INTERACTIONS } = require("./episodeV1Contract");

const ADAPTER_ERROR_CODE = "EPISODE_PLAYBACK_STEP_INVALID";

function createError(message) {
  const error = new Error(message);
  error.code = ADAPTER_ERROR_CODE;
  return error;
}

function assertNonEmptyString(value, fieldPath) {
  if (typeof value !== "string" || !value.trim()) {
    throw createError(`${fieldPath} must be a non-empty string.`);
  }
}

function assertValidStep(step, sectionIndex, stepIndex) {
  const prefix = `sections[${sectionIndex}].steps[${stepIndex}]`;

  assertNonEmptyString(step && step.id, `${prefix}.id`);
  const pauseOnly = step && step.pausePromptLabel === "full_performance" && step.text === "";
  if (pauseOnly) {
    if (typeof step.text !== "string" || step.text !== "") {
      throw createError(`${prefix}.text must be empty for a full_performance pause.`);
    }
  } else {
    assertNonEmptyString(step && step.text, `${prefix}.text`);
  }

  if (!EPISODE_ROLES.includes(step.role)) {
    throw createError(`${prefix}.role must be one of: ${EPISODE_ROLES.join(", ")}.`);
  }

  if (!EPISODE_INTERACTIONS.includes(step.interaction)) {
    throw createError(`${prefix}.interaction must be one of: ${EPISODE_INTERACTIONS.join(", ")}.`);
  }

  if (!Number.isInteger(step.repeatCount) || step.repeatCount < 1) {
    throw createError(`${prefix}.repeatCount must be an integer >= 1.`);
  }

  if (!Number.isInteger(step.pauseAfterMs) || step.pauseAfterMs < 0) {
    throw createError(`${prefix}.pauseAfterMs must be an integer >= 0.`);
  }

  if (
    !Number.isFinite(step.synthesisSpeed)
    || step.synthesisSpeed < SYNTHESIS_SPEED_BOUNDS.MIN
    || step.synthesisSpeed > SYNTHESIS_SPEED_BOUNDS.MAX
  ) {
    throw createError(
      `${prefix}.synthesisSpeed must be between ${SYNTHESIS_SPEED_BOUNDS.MIN} and ${SYNTHESIS_SPEED_BOUNDS.MAX}.`
    );
  }

  if (typeof step.expectsLearnerResponse !== "boolean") {
    throw createError(`${prefix}.expectsLearnerResponse must be a boolean.`);
  }

  if (typeof step.speechText !== "undefined" && step.speechText !== null && typeof step.speechText !== "string") {
    throw createError(`${prefix}.speechText must be string|null when present.`);
  }

  if (
    typeof step.pronunciation_kana !== "undefined"
    && step.pronunciation_kana !== null
    && typeof step.pronunciation_kana !== "string"
  ) {
    throw createError(`${prefix}.pronunciation_kana must be string|null when present.`);
  }
}

function buildPlaybackStepsFromEpisode(episode) {
  if (!episode || typeof episode !== "object") {
    throw createError("episode must be an object.");
  }

  if (!Array.isArray(episode.sections) || episode.sections.length === 0) {
    throw createError("episode.sections must be a non-empty array.");
  }

  const playbackSteps = [];
  let playbackOrder = 0;

  for (let sectionIndex = 0; sectionIndex < episode.sections.length; sectionIndex += 1) {
    const section = episode.sections[sectionIndex];
    const sectionPrefix = `sections[${sectionIndex}]`;

    assertNonEmptyString(section && section.id, `${sectionPrefix}.id`);
    assertNonEmptyString(section && section.type, `${sectionPrefix}.type`);

    if (!Array.isArray(section.steps) || section.steps.length === 0) {
      throw createError(`${sectionPrefix}.steps must be a non-empty array.`);
    }

    for (let stepIndex = 0; stepIndex < section.steps.length; stepIndex += 1) {
      const step = section.steps[stepIndex];
      assertValidStep(step, sectionIndex, stepIndex);
      if (step.pausePromptLabel === "full_performance"
        && (episode.episode_type !== "own_text_memorization" || section.type !== "own_full_performance")) {
        throw createError(`${sectionPrefix}.steps[${stepIndex}].pausePromptLabel is reserved for own-text full performance.`);
      }

      playbackSteps.push({
        stepId: String(step.id).trim(),
        sectionId: String(section.id).trim(),
        sectionType: String(section.type).trim(),
        playbackOrder,
        role: step.role,
        // Preserve canonical episode text exactly. The playback-step text must
        // equal the canonical episode step text character-for-character (incl.
        // any leading/trailing/internal whitespace). IDs and structural labels
        // may still be trimmed.
        text: String(step.text),
        speechText: typeof step.speechText === "undefined" ? null : step.speechText,
        pronunciation_kana: typeof step.pronunciation_kana === "undefined" ? null : step.pronunciation_kana,
        repeatCount: step.repeatCount,
        pauseAfterMs: step.pauseAfterMs,
        synthesisSpeed: step.synthesisSpeed,
        interaction: String(step.interaction).trim(),
        expectsLearnerResponse: step.expectsLearnerResponse,
        pausePromptLabel: typeof step.pausePromptLabel === "string" ? step.pausePromptLabel : null
      });

      playbackOrder += 1;
    }
  }

  return {
    playbackSteps,
    repeatExpansionDeferred: true
  };
}

module.exports = {
  buildPlaybackStepsFromEpisode,
  ADAPTER_ERROR_CODE
};
