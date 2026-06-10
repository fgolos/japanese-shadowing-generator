"use strict";

const { SECTION_ORDER, ERROR_CODES } = require("../constants");

function validateStructure(lesson) {
  const errorCodes = [];
  const diagnostics = [];

  const sectionIds = new Set();
  const segmentIds = new Set();
  const sectionTypes = [];

  for (const section of lesson.sections || []) {
    if (sectionIds.has(section.id)) {
      errorCodes.push(ERROR_CODES.DUPLICATE_SECTION_ID);
      diagnostics.push(`Duplicate section id: ${section.id}`);
    }
    sectionIds.add(section.id);
    sectionTypes.push(section.type);

    for (const segment of section.segments || []) {
      if (!String(segment.text || "").trim()) {
        diagnostics.push(`Empty segment text: ${segment.id || "unknown"}`);
      }
      if (segmentIds.has(segment.id)) {
        errorCodes.push(ERROR_CODES.DUPLICATE_SEGMENT_ID);
        diagnostics.push(`Duplicate segment id: ${segment.id}`);
      }
      segmentIds.add(segment.id);

      if (/^\s*(\d+[\.)]|第\s*\d+|[①-⑳])/.test(segment.text || "")) {
        errorCodes.push(ERROR_CODES.SPOKEN_NUMBERING);
        diagnostics.push(`Spoken numbering found in segment ${segment.id}`);
      }
    }
  }

  for (const requiredType of SECTION_ORDER) {
    if (!sectionTypes.includes(requiredType)) {
      errorCodes.push(ERROR_CODES.MISSING_REQUIRED_SECTION);
      diagnostics.push(`Missing required section type: ${requiredType}`);
    }
  }

  const filtered = sectionTypes.filter((type) => SECTION_ORDER.includes(type));
  const orderIndexes = filtered.map((type) => SECTION_ORDER.indexOf(type));
  for (let i = 1; i < orderIndexes.length; i += 1) {
    if (orderIndexes[i] < orderIndexes[i - 1]) {
      errorCodes.push(ERROR_CODES.INVALID_SECTION_ORDER);
      diagnostics.push("Section order does not follow required sequence.");
      break;
    }
  }

  return {
    valid: errorCodes.length === 0,
    errorCodes: Array.from(new Set(errorCodes)),
    diagnostics
  };
}

module.exports = {
  validateStructure
};
