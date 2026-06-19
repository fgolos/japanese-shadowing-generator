"use strict";

function buildTextbookExerciseAnalysisPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const note = typeof source.optionalInstruction === "string" ? source.optionalInstruction.trim() : "";

  return [
    "Analyze the uploaded Japanese textbook exercise screenshot.",
    "Return ONE strict JSON object only (no markdown, no prose, no comments, no trailing commas).",
    "If the exercise is not a form-transformation task, set ambiguities with a clear reason.",
    "Required JSON schema:",
    "{",
    "  \"schemaVersion\": \"textbook_exercise_analysis_v1\",",
    "  \"exerciseKind\": \"form_transformation\",",
    "  \"confidence\": <number 0..1>,",
    "  \"objective\": {",
    "    \"description\": \"...\",",
    "    \"fromForm\": \"...\",",
    "    \"toForm\": \"...\",",
    "    \"mustPreserve\": [\"tense\", \"polarity\"]",
    "  },",
    "  \"items\": [",
    "    {",
    "      \"id\": \"item-1\",",
    "      \"englishMeaning\": \"...\",",
    "      \"sourcePromptJa\": \"...\",",
    "      \"answerJa\": \"...\"",
    "    }",
    "  ],",
    "  \"ambiguities\": [],",
    "  \"diagnostics\": []",
    "}",
    "Rules:",
    "- Use Japanese text for sourcePromptJa and answerJa.",
    "- Use natural English for englishMeaning.",
    "- Keep ids stable as item-1, item-2, ...",
    "- If text is unreadable or uncertain, add detailed messages to ambiguities.",
    "- Do not omit required fields.",
    note ? `Optional learner note: ${note}` : ""
  ].filter(Boolean).join("\n");
}

module.exports = {
  buildTextbookExerciseAnalysisPrompt
};
