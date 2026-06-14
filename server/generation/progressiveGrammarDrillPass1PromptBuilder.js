"use strict";

function buildProgressiveGrammarDrillPass1Prompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const topic = String(source.topic || "").trim();
  const grammarTarget = String(source.grammarTarget || "").trim();
  const learnerLevel = String(source.learnerLevel || "").trim();
  const targetDurationSec = Number(source.targetDurationSec) || 300;
  const topicPreferences = Array.isArray(source.topicPreferences) ? source.topicPreferences : [];

  const topicPreferenceLine = topicPreferences.length > 0
    ? `- topicPreferences: ${JSON.stringify(topicPreferences)}`
    : "- topicPreferences: (none)";

  return [
    "You are generating sentence pairs for a canonical progressive grammar drill episode as STRICT JSON.",
    "Return JSON only. Do not output markdown, prose, or explanations.",
    "",
    "REQUEST:",
    `- topic: ${topic || "(none)"}`,
    `- grammarTarget: ${grammarTarget}`,
    `- learnerLevel: ${learnerLevel}`,
    `- targetDurationSec: ${targetDurationSec}`,
    topicPreferenceLine,
    "",
    "OBJECTIVE:",
    "Generate 4-8 sentence pairs for section type progressive_sentences.",
    "Each pair must contain:",
    "1) englishMeaning: direct English meaning/translation of the Japanese sentence.",
    "2) japaneseSentence: natural learner-safe Japanese sentence using the grammar target.",
    "",
    "STRICT CONTENT RULES:",
    "- English lines must be direct meanings/translations, not instructions.",
    "- NEVER output instructional English such as: 'Let's start', 'I will add', 'Now connect', 'Use the same pattern', 'Final line'.",
    "- Japanese lines must be natural routine/weekend/action sentences.",
    "- Japanese lines must NOT talk about grammar labels or study meta language.",
    "- Do not include phrases like: 'について、短く話します', '例文', 'パターン', '練習'.",
    "- Do not mix Japanese text inside englishMeaning.",
    "- Do not include English words inside japaneseSentence.",
    "",
    "SPECIAL FOCUS:",
    "- If grammarTarget is ～たり～たりする, produce natural action-pair examples (weekend/routine context).",
    "- Keep all lines practical for shadowing learners.",
    "",
    "OUTPUT JSON SHAPE:",
    JSON.stringify({
      sentencePairs: [
        {
          englishMeaning: "On weekends, I watch movies and read books.",
          japaneseSentence: "週末は映画を見たり、本を読んだりします。",
          estimatedJapaneseSpeechDurationMs: 2600
        }
      ],
      diagnostics: ["optional_diagnostic"],
      warnings: ["optional_warning"]
    }, null, 2),
    "",
    "HARD CONSTRAINTS:",
    "- sentencePairs: array length 4-8",
    "- englishMeaning: non-empty English text and no Japanese characters",
    "- japaneseSentence: non-empty Japanese text and no English letters",
    "- estimatedJapaneseSpeechDurationMs: optional positive integer",
    "- Output valid JSON only"
  ].join("\n");
}

module.exports = {
  buildProgressiveGrammarDrillPass1Prompt
};
