"use strict";

const { ERROR_CODES } = require("../constants");

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff]/g;
const LATIN_CYRILLIC_RE = /[A-Za-z\u0400-\u04FF]/g;

function validateLanguage(lesson) {
  let jpCount = 0;
  let foreignCount = 0;
  const diagnostics = [];

  for (const section of lesson.sections || []) {
    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      const jpMatches = text.match(JAPANESE_CHAR_RE) || [];
      const foreignMatches = text.match(LATIN_CYRILLIC_RE) || [];
      jpCount += jpMatches.length;
      foreignCount += foreignMatches.length;

      if (foreignMatches.length > 0) {
        diagnostics.push(`Foreign characters found in segment ${segment.id}`);
      }
    }
  }

  const errorCodes = [];
  const totalLetters = jpCount + foreignCount;
  const jpRatio = totalLetters === 0 ? 0 : jpCount / totalLetters;
  if (foreignCount > 0 || jpRatio < 0.8) {
    errorCodes.push(ERROR_CODES.NON_JAPANESE_CONTAMINATION);
  }

  return {
    valid: errorCodes.length === 0,
    errorCodes,
    diagnostics,
    stats: { jpCount, foreignCount, jpRatio }
  };
}

module.exports = {
  validateLanguage
};
