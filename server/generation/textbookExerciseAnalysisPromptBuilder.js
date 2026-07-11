"use strict";

function buildTextbookExerciseAnalysisPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const note = typeof source.optionalInstruction === "string" ? source.optionalInstruction.trim() : "";

  return [
    "Analyze the uploaded Japanese textbook exercise screenshot.",
    "Return ONE strict JSON object only (no markdown, no prose, no comments, no trailing commas).",
    "If the exercise is not a form-transformation task, set ambiguities with a clear reason.",
    "Transcribe the worksheet faithfully. Extract every exercise item that appears in the image.",
    "Do NOT invent, add, omit, merge, split, reorder, or rewrite any item. The image is the source of truth.",
    "Preserve the original on-page order using sourceIndex starting at 1.",
    "If the worksheet mixes different transformations (for example polite->plain in one part and",
    "present->past in another), describe each part as its own section with its own objective, and",
    "tag every item with the sectionId it belongs to.",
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
    "  \"sections\": [",
    "    {",
    "      \"id\": \"section-1\",",
    "      \"objective\": {",
    "        \"description\": \"...\",",
    "        \"fromForm\": \"...\",",
    "        \"toForm\": \"...\",",
    "        \"mustPreserve\": [\"tense\", \"polarity\"]",
    "      }",
    "    }",
    "  ],",
    "  \"items\": [",
    "    {",
    "      \"id\": \"item-1\",",
    "      \"sectionId\": \"section-1\",",
    "      \"sourceIndex\": 1,",
    "      \"englishMeaning\": \"...\",",
    "      \"sourcePromptJa\": \"...\",",
    "      \"answerJa\": \"...\"",
    "    }",
    "  ],",
    "  \"ambiguities\": [],",
    "  \"diagnostics\": []",
    "}",
    "Rules:",
    "- Use Japanese text for sourcePromptJa and answerJa, copied exactly as written on the worksheet.",
    "- Use natural English for englishMeaning.",
    "- Keep ids stable as item-1, item-2, ... and section ids stable as section-1, section-2, ...",
    "- The objective field summarizes the overall worksheet; sections describe each distinct part.",
    "- For a single-transformation worksheet, emit exactly one section.",
    "- If text is unreadable or uncertain, add detailed messages to ambiguities instead of guessing.",
    "- Do not omit required fields.",
    note ? `Optional learner note: ${note}` : ""
  ].filter(Boolean).join("\n");
}

module.exports = {
  buildTextbookExerciseAnalysisPrompt
};
