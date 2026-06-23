"use strict";

const {
  canonicalizeGrammarTarget,
  describeGrammarFamilyInflections
} = require("./progressiveGrammarTargetMatcher");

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

  // When the requested target is one of the explicitly supported grammar
  // families, describe the permitted inflections so the model knows exactly what
  // counts as correct usage. The guidance never says omission is acceptable.
  const grammarFamilyId = canonicalizeGrammarTarget(grammarTarget);
  const grammarInflectionGuidance = grammarFamilyId
    ? describeGrammarFamilyInflections(grammarFamilyId)
    : null;
  const grammarGuidanceLine = grammarInflectionGuidance
    ? `- Permitted inflections for the grammar target: ${grammarInflectionGuidance}`
    : null;

  const requestedPairCount = targetDurationSec <= 180
    ? 8
    : targetDurationSec <= 300
      ? 12
      : 17;
  const simpleCount = Math.max(2, Math.floor(requestedPairCount / 3));
  const complexCount = Math.max(2, Math.floor(requestedPairCount / 3));
  const mediumStart = simpleCount + 1;
  const mediumEnd = requestedPairCount - complexCount;
  const complexStart = requestedPairCount - complexCount + 1;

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
    `Generate exactly ${requestedPairCount} sentence pairs for section type progressive_sentences.`,
    "Each pair must contain:",
    "1) englishMeaning: direct English meaning/translation of the Japanese sentence.",
    "2) japaneseSentence: natural learner-safe Japanese sentence using the grammar target.",
    "",
    "STRICT CONTENT RULES:",
    "- English lines must be direct meanings/translations, not instructions.",
    "- NEVER output instructional English such as: 'Let's start', 'I will add', 'Now connect', 'Use the same pattern', 'Final line'.",
    "- Japanese lines must be natural, practical, and varied in situation/topic.",
    "- Every japaneseSentence MUST clearly use the requested grammarTarget.",
    "- Do not output japaneseSentence items that omit the grammarTarget pattern.",
    ...(grammarGuidanceLine ? [grammarGuidanceLine] : []),
    "- Do not output near-duplicates; keep each pair semantically distinct.",
    "- Build true progression: start with shorter/simple Japanese lines and advance to longer/more complex lines.",
    "- Progression must not be only noun-substitution; vary predicate structure and detail depth.",
    `- Complexity stages are mandatory by index: pairs 1-${simpleCount} = simple base frame only (no subordinate clause).`,
    `- Pairs ${mediumStart}-${mediumEnd} = medium detail (one time/place/context phrase, still easy).`,
    `- Pairs ${complexStart}-${requestedPairCount} = genuinely complex (subordinate clause and/or richer detail, clearly longer than early lines).`,
    "- Japanese lines must NOT talk about grammar labels or study meta language.",
    "- Do not include phrases like: 'について、短く話します', '例文', 'パターン', '練習'.",
    "- Do not mix Japanese text inside englishMeaning.",
    "- Do not include English words inside japaneseSentence.",
    "",
    "DIVERSITY REQUIREMENTS (grammar-agnostic):",
    "- Cover varied contexts (home, school/work, travel, social, planning, daily tasks).",
    "- Avoid reusing the same predicate intent with only noun/subject swaps.",
    "- Keep all lines practical for shadowing learners.",
    "- No romaji.",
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
    `- sentencePairs: array length exactly ${requestedPairCount}`,
    "- englishMeaning: non-empty English text and no Japanese characters",
    "- japaneseSentence: non-empty Japanese text and no English letters",
    "- Every japaneseSentence must include the requested grammar target form",
    "- No duplicate (englishMeaning, japaneseSentence) pairs",
    "- estimatedJapaneseSpeechDurationMs: optional positive integer",
    "- Output valid JSON only"
  ].join("\n");
}

module.exports = {
  buildProgressiveGrammarDrillPass1Prompt
};
