"use strict";

function validateLevelSuitability(lesson) {
  const warnings = [];
  const diagnostics = [];

  const advancedMarkers = ["わけではない", "に違いない", "ざるを得ない", "にもかかわらず"];

  for (const section of lesson.sections || []) {
    for (const segment of section.segments || []) {
      const text = String(segment.text || "");
      if (text.length > 55) {
        warnings.push("LEVEL_LONG_SEGMENT");
        diagnostics.push(`Segment ${segment.id} is long (${text.length} chars).`);
      }
      for (const marker of advancedMarkers) {
        if (text.includes(marker)) {
          warnings.push("LEVEL_ADVANCED_GRAMMAR");
          diagnostics.push(`Segment ${segment.id} may include advanced grammar: ${marker}`);
        }
      }
    }
  }

  warnings.push("LEVEL_HEURISTIC_LIMITATION");

  return {
    warnings: Array.from(new Set(warnings)),
    diagnostics
  };
}

module.exports = {
  validateLevelSuitability
};
