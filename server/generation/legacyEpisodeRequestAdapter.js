"use strict";

// Legacy episode-request adapter (boundary placeholder).
//
// PURPOSE
// The old generation request used a source-category model (contentSource) plus
// fields like topic / grammarTarget / image / generationFormat. The new system
// uses a universal request (see episodeInputContract.js) with no contentSource.
//
// This module documents and provides the BOUNDARY that will later adapt legacy
// requests into the universal request shape. It is intentionally a thin,
// structural field mapping.
//
// HARD RULES:
// - This adapter must NOT become the planner. It must NOT select a practice
//   format based on input content, keywords, or any lexical signal.
// - It does NOT remove or replace the existing contentSourcePracticeRouter.
//   That router remains in place for current behavior during migration.
// - It performs structural field movement only; it never inspects text content.
//
// MIGRATION DIRECTION (documented in
// docs/UNIVERSAL_EPISODE_INPUT_AND_PLANNER.md):
//   legacy.topic / legacy.grammarTarget  -> universal.input.text
//   legacy.image (single)                -> universal.input.images[] (0 or 1)
//   legacy.practiceFormat                -> universal.practiceFormat (or "auto")
//   legacy.settings.targetDurationSec    -> universal.targetDurationSec
//   legacy.contentSource                 -> dropped (planner now infers intent)

const { AUTO_PRACTICE_FORMAT } = require("./episodePracticeFormatRegistry");
const { TARGET_DURATION_BANDS } = require("./generationSettings");

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

// Adapt a legacy request object into the universal request shape.
//
// This is a structural mapping only. The resulting object should still be run
// through normalizeEpisodeInputRequest for validation. Format selection is left
// to the planner unless the legacy request carried an explicit practiceFormat.
//
// Returns a universal-request-shaped object:
//   { input: { text, images }, practiceFormat, targetDurationSec? }
function adaptLegacyRequestToUniversal(legacyRequest) {
  const source = legacyRequest && typeof legacyRequest === "object" ? legacyRequest : {};

  // Prefer an explicit grammarTarget, otherwise topic. Both are plain text
  // fields; no interpretation is applied.
  const text = normalizeText(source.grammarTarget) || normalizeText(source.topic);

  const images = [];
  if (source.image && typeof source.image === "object") {
    const mimeType = normalizeText(source.image.mimeType).toLowerCase();
    const dataUrl = normalizeText(source.image.dataUrl);
    if (mimeType && dataUrl) {
      images.push({ mimeType, dataUrl });
    }
  }

  const practiceFormat = normalizeText(source.practiceFormat) || AUTO_PRACTICE_FORMAT;

  const universal = {
    input: {
      text,
      images
    },
    practiceFormat
  };

  const settings = source.settings && typeof source.settings === "object" ? source.settings : {};
  const targetDurationCandidate = Number(
    typeof source.targetDurationSec !== "undefined" ? source.targetDurationSec : settings.targetDurationSec
  );
  // Forward only durations supported by the existing generation settings bands
  // (180, 300, 420). Unsupported values are dropped so the universal contract
  // applies its default rather than failing validation. This keeps the adapter a
  // thin, content-blind structural mapping.
  if (
    Number.isFinite(targetDurationCandidate)
    && Object.prototype.hasOwnProperty.call(TARGET_DURATION_BANDS, targetDurationCandidate)
  ) {
    universal.targetDurationSec = targetDurationCandidate;
  }

  return universal;
}

module.exports = {
  adaptLegacyRequestToUniversal
};
