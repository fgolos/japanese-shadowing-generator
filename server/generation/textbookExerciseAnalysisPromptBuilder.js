"use strict";

function buildTextbookExerciseAnalysisPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const note = typeof source.optionalInstruction === "string" ? source.optionalInstruction.trim() : "";

  return [
    "Analyze the uploaded Japanese textbook exercise screenshot.",
    "Return JSON only.",
    "Schema version must be textbook_exercise_analysis_v1.",
    "Supported exerciseKind: form_transformation.",
    "Focus on identifying source prompts and transformed answers.",
    "If text is unreadable, report each issue in ambiguities.",
    "Reject unsupported exercise styles.",
    note ? `Optional learner note: ${note}` : ""
  ].filter(Boolean).join("\n");
}

module.exports = {
  buildTextbookExerciseAnalysisPrompt
};
