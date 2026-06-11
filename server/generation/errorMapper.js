"use strict";

const { ERROR_CODES } = require("./constants");

function mapUserMessage(errorCodes) {
  if (errorCodes.includes(ERROR_CODES.TIMEOUT)) {
    return "Generation timed out. Your topic was preserved. Please retry.";
  }
  if (errorCodes.includes(ERROR_CODES.EMPTY_OUTPUT) || errorCodes.includes(ERROR_CODES.MODEL_REFUSAL)) {
    return "The model returned no usable lesson content. Your topic was preserved. Please retry.";
  }
  if (errorCodes.includes(ERROR_CODES.REPAIR_FAILED)) {
    return "The generated lesson format was invalid after one repair attempt. Please retry.";
  }
  if (errorCodes.includes(ERROR_CODES.INVALID_GENERATION_SETTINGS)) {
    return "Generation settings are invalid. Please correct your settings and try again.";
  }
  return "Could not generate a valid lesson script. Your topic was preserved. Please retry.";
}

function classifySeverity(errorCode) {
  const repairable = new Set([
    ERROR_CODES.INVALID_JSON,
    ERROR_CODES.SCHEMA_INVALID,
    ERROR_CODES.MISSING_REQUIRED_SECTION,
    ERROR_CODES.INVALID_SECTION_ORDER,
    ERROR_CODES.INTRO_SEGMENT_COUNT_INVALID,
    ERROR_CODES.NATURAL_SPEED_SEGMENT_COUNT_INVALID,
    ERROR_CODES.DUPLICATE_SECTION_ID,
    ERROR_CODES.DUPLICATE_SEGMENT_ID,
    ERROR_CODES.NON_JAPANESE_CONTAMINATION,
    ERROR_CODES.SPOKEN_NUMBERING,
    ERROR_CODES.DURATION_REPAIRABLE
  ]);

  return repairable.has(errorCode) ? "repairable" : "hard";
}

module.exports = {
  mapUserMessage,
  classifySeverity
};
