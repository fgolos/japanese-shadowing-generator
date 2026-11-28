"use strict";

const { SYNTHESIS_SPEED_BOUNDS } = require("./constants");
const {
  resolveSpeakableTextForPlaybackStep,
  SPEAKABLE_TEXT_ERROR_CODE
} = require("./episodeSpeakableTextResolver");

const EPISODE_PLAYBACK_INSTANCE_ERROR_CODE = "EPISODE_PLAYBACK_INSTANCE_INVALID";

function createError(message) {
  const error = new Error(message);
  error.code = EPISODE_PLAYBACK_INSTANCE_ERROR_CODE;
  return error;
}

function assertNonEmptyStepId(stepId, index) {
  if (typeof stepId !== "string" || !stepId.trim()) {
    throw createError(`playbackSteps[${index}].stepId must be a non-empty string.`);
  }
}

function assertRepeatCount(value, index) {
  if (!Number.isInteger(value) || value < 1) {
    throw createError(`playbackSteps[${index}].repeatCount must be an integer >= 1.`);
  }
}

function assertPauseAfterMs(value, index) {
  if (!Number.isInteger(value) || value < 0) {
    throw createError(`playbackSteps[${index}].pauseAfterMs must be an integer >= 0.`);
  }
}

function assertSynthesisSpeed(value, index) {
  if (
    !Number.isFinite(value)
    || value < SYNTHESIS_SPEED_BOUNDS.MIN
    || value > SYNTHESIS_SPEED_BOUNDS.MAX
  ) {
    throw createError(
      `playbackSteps[${index}].synthesisSpeed must be between ${SYNTHESIS_SPEED_BOUNDS.MIN} and ${SYNTHESIS_SPEED_BOUNDS.MAX}.`
    );
  }
}

function expandEpisodePlaybackInstances(playbackSteps) {
  if (!Array.isArray(playbackSteps)) {
    throw createError("playbackSteps must be an array.");
  }

  const seenStepIds = new Set();
  const playbackInstances = [];
  let playbackIndex = 0;

  for (let i = 0; i < playbackSteps.length; i += 1) {
    const source = playbackSteps[i] || {};
    const sourceStepId = String(source.stepId || "").trim();

    assertNonEmptyStepId(sourceStepId, i);

    if (seenStepIds.has(sourceStepId)) {
      throw createError(`Duplicate source step id found: ${sourceStepId}`);
    }
    seenStepIds.add(sourceStepId);

    assertRepeatCount(source.repeatCount, i);
    assertPauseAfterMs(source.pauseAfterMs, i);
    assertSynthesisSpeed(source.synthesisSpeed, i);

    const fullPerformanceWindow = source.pausePromptLabel === "full_performance";
    const emptyDisplayText = String(source.text || "") === "";
    const hasSpeakableText = typeof source.speechText === "string" && Boolean(source.speechText.trim());
    const pauseOnly = fullPerformanceWindow && emptyDisplayText && !hasSpeakableText;
    if (fullPerformanceWindow && source.sectionType !== "own_full_performance") {
      throw createError(`playbackSteps[${i}].pausePromptLabel is reserved for own-text full performance.`);
    }
    if (fullPerformanceWindow && emptyDisplayText && hasSpeakableText) {
      throw createError(`playbackSteps[${i}] cannot combine an empty display text with speakable text.`);
    }
    let speakableText = "";
    if (!pauseOnly) {
      try {
        speakableText = resolveSpeakableTextForPlaybackStep(source);
      } catch (error) {
        if (error && error.code === SPEAKABLE_TEXT_ERROR_CODE) {
          throw createError(`playbackSteps[${i}] has invalid speakable text: ${error.message}`);
        }
        throw error;
      }
      if (!speakableText || !String(speakableText).trim()) {
        throw createError(`playbackSteps[${i}] has empty speakable text.`);
      }
    }

    // Preserve the playback-step (and therefore canonical episode) text exactly.
    // The speakable text is normalized separately for synthesis; the displayed
    // text must keep any source whitespace unchanged.
    const displayText = source.text == null ? "" : String(source.text);

    for (let occurrence = 1; occurrence <= source.repeatCount; occurrence += 1) {
      playbackInstances.push({
        instanceId: `${sourceStepId}__${occurrence}`,
        sourceStepId,
        sectionId: String(source.sectionId || "").trim(),
        sectionType: String(source.sectionType || "").trim(),
        sourcePlaybackOrder: source.playbackOrder,
        playbackIndex,
        occurrence,
        role: source.role,
        text: displayText,
        speakableText,
        pauseAfterMs: source.pauseAfterMs,
        synthesisSpeed: source.synthesisSpeed,
        interaction: source.interaction,
        expectsLearnerResponse: source.expectsLearnerResponse,
        pausePromptLabel: fullPerformanceWindow ? "full_performance" : null,
        pauseOnly
      });

      playbackIndex += 1;
    }
  }

  return playbackInstances;
}

module.exports = {
  expandEpisodePlaybackInstances,
  EPISODE_PLAYBACK_INSTANCE_ERROR_CODE
};
