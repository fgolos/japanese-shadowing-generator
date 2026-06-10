"use strict";

const { ERROR_CODES, WARNING_CODES } = require("../constants");

const SECTION_BY_TYPE = {
  introduction: "introduction",
  short_practice: "short_practice",
  expanded_practice: "expanded_practice",
  repeat_after: "repeat_after",
  shadowing: "shadowing",
  natural_speed: "natural_speed"
};

function normalizeToken(token) {
  return String(token || "").trim();
}

function extractTokens(text) {
  const rough = String(text || "")
    .split(/[\s、。,.!?！？「」『』（）()\[\]【】・:;\-]/)
    .map(normalizeToken)
    .filter(Boolean);

  const parts = [];
  for (const token of rough) {
    parts.push(...token.split(/[のはをにでがとやもへ]/).map(normalizeToken).filter(Boolean));
  }

  return Array.from(new Set(
    parts.filter((t) => t.length >= 2 && /[\u3040-\u30ff\u3400-\u9fff]/.test(t))
  ));
}

function extractSectionTokens(section) {
  const tokens = [];
  for (const segment of (section && section.segments) || []) {
    tokens.push(...extractTokens(segment.text));
  }
  return Array.from(new Set(tokens));
}

function sectionByType(lesson) {
  const map = {};
  for (const section of lesson.sections || []) {
    map[section.type] = section;
  }
  return map;
}

function overlapRatio(base, current) {
  if (!current.length) {
    return 1;
  }
  const baseSet = new Set(base);
  let overlap = 0;
  for (const token of current) {
    if (baseSet.has(token)) {
      overlap += 1;
    }
  }
  return overlap / current.length;
}

function validatePedagogicalStructure(lesson) {
  const errorCodes = [];
  const warningCodes = [];
  const experimentalWarningCodes = [];
  const diagnostics = [];

  const sections = sectionByType(lesson);
  const introduction = sections[SECTION_BY_TYPE.introduction];
  const natural = sections[SECTION_BY_TYPE.natural_speed];

  const introCount = ((introduction && introduction.segments) || []).length;
  if (introCount < 1 || introCount > 2) {
    errorCodes.push(ERROR_CODES.INTRO_SEGMENT_COUNT_INVALID);
    diagnostics.push(`introduction must contain 1..2 segments (found ${introCount}).`);
  }

  const naturalCount = ((natural && natural.segments) || []).length;
  if (naturalCount < 2 || naturalCount > 4) {
    errorCodes.push(ERROR_CODES.NATURAL_SPEED_SEGMENT_COUNT_INVALID);
    diagnostics.push(`natural_speed must contain 2..4 segments (found ${naturalCount}).`);
  }

  for (const section of lesson.sections || []) {
    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      if (/[～〜~]/.test(text)) {
        warningCodes.push(WARNING_CODES.SPOKEN_GRAMMAR_NOTATION);
        diagnostics.push(`Spoken grammar notation found in ${segment.id || "unknown"}.`);
      }
      if (text.length > 70) {
        warningCodes.push(WARNING_CODES.EXCESSIVE_SEGMENT_LENGTH);
        diagnostics.push(`Segment ${segment.id || "unknown"} is long (${text.length} chars).`);
      }
    }
  }

  const shortTokens = extractSectionTokens(sections[SECTION_BY_TYPE.short_practice]);
  const expandedTokens = extractSectionTokens(sections[SECTION_BY_TYPE.expanded_practice]);
  const repeatTokens = extractSectionTokens(sections[SECTION_BY_TYPE.repeat_after]);
  const shadowTokens = extractSectionTokens(sections[SECTION_BY_TYPE.shadowing]);
  const naturalTokens = extractSectionTokens(sections[SECTION_BY_TYPE.natural_speed]);

  const expandedReuse = overlapRatio(shortTokens, expandedTokens);
  if (expandedReuse < 0.7) {
    experimentalWarningCodes.push(WARNING_CODES.LOW_VOCABULARY_REUSE);
    diagnostics.push(`expanded_practice reuse ratio is low (${expandedReuse.toFixed(2)}).`);
  }

  const priorForRepeat = Array.from(new Set([...shortTokens, ...expandedTokens]));
  const repeatReuse = overlapRatio(priorForRepeat, repeatTokens);
  if (repeatReuse < 0.8) {
    experimentalWarningCodes.push(WARNING_CODES.TOO_MUCH_NEW_CONTENT_IN_REPEAT_AFTER);
    diagnostics.push(`repeat_after reuse ratio is low (${repeatReuse.toFixed(2)}).`);
  }

  const priorForShadow = Array.from(new Set([...shortTokens, ...expandedTokens, ...repeatTokens]));
  const shadowReuse = overlapRatio(priorForShadow, shadowTokens);
  if (shadowReuse < 0.7) {
    experimentalWarningCodes.push(WARNING_CODES.LOW_VOCABULARY_REUSE);
    diagnostics.push(`shadowing reuse ratio is low (${shadowReuse.toFixed(2)}).`);
  }

  const priorForNatural = Array.from(new Set([...shortTokens, ...expandedTokens, ...repeatTokens, ...shadowTokens]));
  const naturalReuse = overlapRatio(priorForNatural, naturalTokens);
  if (naturalReuse < 0.7) {
    experimentalWarningCodes.push(WARNING_CODES.TOO_MUCH_NEW_CONTENT_IN_NATURAL_SPEED);
    diagnostics.push(`natural_speed reuse ratio is low (${naturalReuse.toFixed(2)}).`);
  }

  if (expandedReuse < 0.7 || repeatReuse < 0.8 || naturalReuse < 0.7) {
    experimentalWarningCodes.push(WARNING_CODES.WEAK_SECTION_PROGRESSION);
  }

  return {
    valid: errorCodes.length === 0,
    errorCodes: Array.from(new Set(errorCodes)),
    warningCodes: Array.from(new Set(warningCodes)),
    experimentalWarningCodes: Array.from(new Set(experimentalWarningCodes)),
    diagnostics,
    metrics: {
      expandedReuse,
      repeatReuse,
      shadowReuse,
      naturalReuse
    }
  };
}

module.exports = {
  validatePedagogicalStructure,
  extractTokens,
  overlapRatio
};
