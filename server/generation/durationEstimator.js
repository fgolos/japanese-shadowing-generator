"use strict";

const { DURATION_BAND, ERROR_CODES } = require("./constants");
const { getTargetDurationBand } = require("./generationSettings");

const BASE_MS_PER_CHAR = 170;

function countChars(text) {
  const cleaned = String(text || "").replace(/\s+/g, "");
  return cleaned.length;
}

function estimateSegmentMs(segment) {
  const chars = countChars(segment.text);
  const baseMs = chars * BASE_MS_PER_CHAR;
  const speedAdjustedMs = baseMs / Number(segment.synthesisSpeed || 1);
  const repeatedMs = speedAdjustedMs * Number(segment.repeatCount || 1);
  const pausesMs = Number(segment.pauseAfterMs || 0) * Number(segment.repeatCount || 1);
  return repeatedMs + pausesMs;
}

function estimateLessonDurationSec(lesson) {
  let totalMs = 0;
  for (const section of lesson.sections || []) {
    for (const segment of section.segments || []) {
      totalMs += estimateSegmentMs(segment);
    }
  }
  return Math.round(totalMs / 1000);
}

function classifyDuration(sec, targetDurationSec) {
  const band = getTargetDurationBand(targetDurationSec);

  if (sec >= band.minSec && sec <= band.maxSec) {
    return { band: DURATION_BAND.VALID, code: null };
  }

  if ((sec >= band.repairableMinSec && sec < band.minSec) || (sec > band.maxSec && sec <= band.repairableMaxSec)) {
    return { band: DURATION_BAND.REPAIRABLE, code: ERROR_CODES.DURATION_WARNING };
  }

  return { band: DURATION_BAND.HARD_ERROR, code: ERROR_CODES.DURATION_HARD };
}

module.exports = {
  estimateLessonDurationSec,
  classifyDuration,
  BASE_MS_PER_CHAR
};
