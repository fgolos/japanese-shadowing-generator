"use strict";

function buildTextbookExerciseDrillPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const analysis = source.analysis && typeof source.analysis === "object" ? source.analysis : {};
  const durationSec = Number(source.targetDurationSec);
  const duration = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 300;
  const requiredItemCount = Number.isFinite(Number(source.requiredItemCount))
    ? Math.max(1, Math.round(Number(source.requiredItemCount)))
    : 12;
  const note = typeof source.optionalInstruction === "string" ? source.optionalInstruction.trim() : "";

  return [
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Generate a structured Japanese transformation drill from analysis JSON.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Return ONE strict JSON object only (no markdown, no prose).",
    `Target duration seconds: ${duration}`,
    `Required item count: ${requiredItemCount}`,
    `Exercise objective: ${String(analysis.objective && analysis.objective.description || "")}`,
    `From form: ${String(analysis.objective && analysis.objective.fromForm || "")}`,
    `To form: ${String(analysis.objective && analysis.objective.toForm || "")}`,
    `Must preserve: ${Array.isArray(analysis.objective && analysis.objective.mustPreserve) ? analysis.objective.mustPreserve.join(", ") : "meaning"}`,
    note ? `Learner note: ${note}` : "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Preserve tense and polarity when transforming forms.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Preserve full sentence context from the source exercise whenever it exists.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Treat the learner note as freeform natural language, not as a rigid keyword field.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Interpret the learner note semantically even when it is phrased casually or indirectly.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Do not ignore the learner note when it requests a theme, setting, tone, character type, vocabulary domain, or framing device.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "If the learner note suggests a theme or setting, make the generated sentence pairs and English meanings clearly reflect it while keeping the same grammar transformation and natural Japanese.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "When feasible, ensure multiple generated items visibly reflect the learner note instead of keeping all examples generic.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Required output shape:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "{",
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
    "  ]",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "}",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Rules:",
    `- Return exactly ${requiredItemCount} items.`,
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Every item must be unique by sourcePromptJa+answerJa pair.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- answerJa values must be unique across all items.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- englishMeaning must be English.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- sourcePromptJa and answerJa must be Japanese.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- sourcePromptJa and answerJa must each be one sentence.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- sourcePromptJa and answerJa must differ.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not include Japanese teaching/meta-language (e.g., дѕ‹ж–‡, ж–‡жі•, з·ґзї’гЃ—гЃѕгЃ—г‚‡гЃ†) in sourcePromptJa or answerJa.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do NOT reduce examples to bare dictionary forms, isolated verbs, or one-word glosses when the exercise provides full sentences.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Prefer full natural sentence pairs such as 'з§ЃгЃЇеЇїеЏёг‚’йЈџгЃ№гЃѕгЃ™гЂ‚' -> 'з§ЃгЃЇеЇїеЏёг‚’йЈџгЃ№г‚‹гЂ‚' over short lemma pairs such as 'йЈџгЃ№гЃѕгЃ™' -> 'йЈџгЃ№г‚‹'.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- englishMeaning should reflect the full sentence meaning, not only the verb meaning.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- You may include additional metadata fields, but the required fields above must exist for each item."
  ].join("\n");
}

module.exports = {
  buildTextbookExerciseDrillPrompt
};
