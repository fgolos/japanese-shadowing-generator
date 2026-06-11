"use strict";

const { EPISODE_ROLES } = require("./episodeV1Contract");

const SPEAKABLE_TEXT_ERROR_CODE = "EPISODE_SPEAKABLE_TEXT_INVALID";
const JAPANESE_SPEAKER_ROLES = new Set(
  EPISODE_ROLES.filter((role) => role !== "narrator_en" && /_ja$/.test(role))
);

function createError(message) {
  const error = new Error(message);
  error.code = SPEAKABLE_TEXT_ERROR_CODE;
  return error;
}

function normalizedOptionalString(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

function resolveSpeakableTextForPlaybackStep(playbackStep) {
  const step = playbackStep && typeof playbackStep === "object" ? playbackStep : {};

  const speechText = normalizedOptionalString(step.speechText);
  if (speechText) {
    return speechText;
  }

  const pronunciationKana = normalizedOptionalString(step.pronunciation_kana);
  if (pronunciationKana && JAPANESE_SPEAKER_ROLES.has(step.role)) {
    return pronunciationKana;
  }

  const text = normalizedOptionalString(step.text);
  if (text) {
    return text;
  }

  throw createError("Playback step text resolution failed: text must be a non-empty string after fallback.");
}

module.exports = {
  resolveSpeakableTextForPlaybackStep,
  SPEAKABLE_TEXT_ERROR_CODE
};
