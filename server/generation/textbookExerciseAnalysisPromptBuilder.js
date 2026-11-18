"use strict";

function buildTextbookExerciseAnalysisPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const note = typeof source.optionalInstruction === "string" ? source.optionalInstruction.trim() : "";
  // The multi-image wording is strictly additive: a single image gets the
  // original single-image prompt, unchanged.
  const imageCount = Number.isInteger(source.imageCount) && source.imageCount > 1 ? source.imageCount : 1;
  const multi = imageCount > 1;

  return [
    multi
      ? `Analyze the ${imageCount} uploaded Japanese textbook exercise screenshots. They are attached in order `
        + `(image 1 first, image ${imageCount} last) and together form ONE worksheet.`
      : "Analyze the uploaded Japanese textbook exercise screenshot.",
    "Return ONE strict JSON object only (no markdown, no prose, no comments, no trailing commas).",
    "If the exercise is not a form-transformation task, set ambiguities with a clear reason.",
    multi
      ? "Transcribe the worksheet faithfully. Extract every exercise item that appears in any of the images."
      : "Transcribe the worksheet faithfully. Extract every exercise item that appears in the image.",
    multi
      ? "Do NOT invent, add, omit, merge, split, reorder, or rewrite any item. The images are the source of truth."
      : "Do NOT invent, add, omit, merge, split, reorder, or rewrite any item. The image is the source of truth.",
    multi
      ? "Preserve the original order using sourceIndex starting at 1: every item of image 1 in on-page order, "
        + "then image 2, and so on. sourceIndex keeps counting across images and never restarts."
      : "Preserve the original on-page order using sourceIndex starting at 1.",
    multi ? "Tag every item with sourceImageIndex, the 1-based position of the image the item was read from." : "",
    multi
      ? "Instructions, examples, or a heading in one image may apply to items in a later image, and a section "
        + "may continue from one image to the next."
      : "",
    multi
      ? "If the same item is visible in more than one image (overlapping photos), extract it once, from the "
        + "first image that shows it."
      : "",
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
    multi ? "      \"sourceImageIndex\": 1," : "",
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
    multi
      ? `- sourceImageIndex is required on every item, is between 1 and ${imageCount}, and never decreases `
        + "from one item to the next."
      : "",
    "- If text is unreadable or uncertain, add detailed messages to ambiguities instead of guessing.",
    "- Do not omit required fields.",
    note ? `Optional learner note: ${note}` : ""
  ].filter(Boolean).join("\n");
}

module.exports = {
  buildTextbookExerciseAnalysisPrompt
};
