"use strict";

function buildTextbookExerciseAnalysisPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const note = typeof source.optionalInstruction === "string" ? source.optionalInstruction.trim() : "";

  return [
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Analyze the uploaded Japanese textbook exercise screenshot.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Return ONE strict JSON object only (no markdown, no prose, no comments, no trailing commas).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "If the exercise is not a form-transformation task, set ambiguities with a clear reason.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Required JSON schema:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "{",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  \"schemaVersion\": \"textbook_exercise_analysis_v1\",",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  \"exerciseKind\": \"form_transformation\",",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  \"confidence\": <number 0..1>,",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  \"objective\": {",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "    \"description\": \"...\",",
    "    \"fromForm\": \"...\",",
    "    \"toForm\": \"...\",",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "    \"mustPreserve\": [\"tense\", \"polarity\"]",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  },",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  \"items\": [",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "    {",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "      \"id\": \"item-1\",",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "      \"englishMeaning\": \"...\",",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "      \"sourcePromptJa\": \"...\",",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "      \"answerJa\": \"...\"",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "    }",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  ],",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "  \"ambiguities\": [],",
    "  \"diagnostics\": []",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "}",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Rules:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Use Japanese text for sourcePromptJa and answerJa.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Use natural English for englishMeaning.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Keep ids stable as item-1, item-2, ...",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- If text is unreadable or uncertain, add detailed messages to ambiguities.",
    "- Do not omit required fields.",
    note ? `Optional learner note: ${note}` : ""
  ].filter(Boolean).join("\n");
}

module.exports = {
  buildTextbookExerciseAnalysisPrompt
};
