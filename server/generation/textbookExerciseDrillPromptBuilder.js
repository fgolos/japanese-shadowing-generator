"use strict";

function buildTextbookExerciseDrillPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const analysis = source.analysis && typeof source.analysis === "object" ? source.analysis : {};
  const durationSec = Number(source.targetDurationSec);
  const duration = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 300;
  const note = typeof source.optionalInstruction === "string" ? source.optionalInstruction.trim() : "";

  return [
    "Generate a structured Japanese transformation drill from analysis JSON.",
    "Return ONE strict JSON object only (no markdown, no prose).",
    `Target duration seconds: ${duration}`,
    `Exercise objective: ${String(analysis.objective && analysis.objective.description || "")}`,
    note ? `Learner note: ${note}` : "",
    "Preserve tense and polarity when transforming forms.",
    "Preserve full sentence context from the source exercise whenever it exists.",
    "Treat the learner note as freeform natural language, not as a rigid keyword field.",
    "Interpret the learner note semantically even when it is phrased casually or indirectly.",
    "Do not ignore the learner note when it requests a theme, setting, tone, character type, vocabulary domain, or framing device.",
    "If the learner note suggests a theme or setting, make the generated sentence pairs and English meanings clearly reflect it while keeping the same grammar transformation and natural Japanese.",
    "When feasible, ensure multiple generated items visibly reflect the learner note instead of keeping all examples generic.",
    "Required output shape:",
    "{",
    "  \"items\": [",
    "    {",
    "      \"id\": \"item-1\",",
    "      \"englishMeaning\": \"...\",",
    "      \"sourcePromptJa\": \"...\",",
    "      \"answerJa\": \"...\"",
    "    }",
    "  ]",
    "}",
    "Rules:",
    "- englishMeaning must be English.",
    "- sourcePromptJa and answerJa must be Japanese.",
    "- Do NOT reduce examples to bare dictionary forms, isolated verbs, or one-word glosses when the exercise provides full sentences.",
    "- Prefer full natural sentence pairs such as '私は寿司を食べます。' -> '私は寿司を食べる。' over short lemma pairs such as '食べます' -> '食べる'.",
    "- englishMeaning should reflect the full sentence meaning, not only the verb meaning.",
    "- You may include additional metadata fields, but the required fields above must exist for each item.",
    "- Generate 3 to 12 items depending on target duration."
  ].join("\n");
}

module.exports = {
  buildTextbookExerciseDrillPrompt
};
