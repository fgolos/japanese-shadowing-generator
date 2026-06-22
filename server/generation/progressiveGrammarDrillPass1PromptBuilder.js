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
    // genericity-check: allow -- provider prompt template defining AI contract
    "You are generating sentence pairs for a canonical progressive grammar drill episode as STRICT JSON.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Return JSON only. Do not output markdown, prose, or explanations.",
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "REQUEST:",
    `- topic: ${topic || "(none)"}`,
    `- grammarTarget: ${grammarTarget}`,
    `- learnerLevel: ${learnerLevel}`,
    `- targetDurationSec: ${targetDurationSec}`,
    topicPreferenceLine,
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "OBJECTIVE:",
    `Generate exactly ${requestedPairCount} sentence pairs for section type progressive_sentences.`,
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Each pair must contain:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "1) englishMeaning: direct English meaning/translation of the Japanese sentence.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "2) japaneseSentence: natural learner-safe Japanese sentence using the grammar target.",
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "STRICT CONTENT RULES:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- English lines must be direct meanings/translations, not instructions.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- NEVER output instructional English such as: 'Let's start', 'I will add', 'Now connect', 'Use the same pattern', 'Final line'.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Japanese lines must be natural, practical, and varied in situation/topic.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Every japaneseSentence MUST clearly use the requested grammarTarget.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not output japaneseSentence items that omit the grammarTarget pattern.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not output near-duplicates; keep each pair semantically distinct.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Build true progression: start with shorter/simple Japanese lines and advance to longer/more complex lines.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Progression must not be only noun-substitution; vary predicate structure and detail depth.",
    `- Complexity stages are mandatory by index: pairs 1-${simpleCount} = simple base frame only (no subordinate clause).`,
    `- Pairs ${mediumStart}-${mediumEnd} = medium detail (one time/place/context phrase, still easy).`,
    `- Pairs ${complexStart}-${requestedPairCount} = genuinely complex (subordinate clause and/or richer detail, clearly longer than early lines).`,
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Japanese lines must NOT talk about grammar labels or study meta language.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not include phrases like: 'гЃ«гЃ¤гЃ„гЃ¦гЂЃзџ­гЃЏи©±гЃ—гЃѕгЃ™', 'дѕ‹ж–‡', 'гѓ‘г‚їгѓјгѓі', 'з·ґзї’'.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not mix Japanese text inside englishMeaning.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Do not include English words inside japaneseSentence.",
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "DIVERSITY REQUIREMENTS (grammar-agnostic):",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Cover varied contexts (home, school/work, travel, social, planning, daily tasks).",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Avoid reusing the same predicate intent with only noun/subject swaps.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Keep all lines practical for shadowing learners.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- No romaji.",
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "OUTPUT JSON SHAPE:",
    JSON.stringify({
      sentencePairs: [
        {
          englishMeaning: "On weekends, I watch movies and read books.",
          // genericity-check: allow -- infrastructure literal per genericity policy
          japaneseSentence: "йЂ±жњ«гЃЇж з”»г‚’и¦‹гЃџг‚ЉгЂЃжњ¬г‚’иЄ­г‚“гЃ г‚ЉгЃ—гЃѕгЃ™гЂ‚",
          estimatedJapaneseSpeechDurationMs: 2600
        }
      ],
      diagnostics: ["optional_diagnostic"],
      // genericity-check: allow -- infrastructure literal per genericity policy
      warnings: ["optional_warning"]
    }, null, 2),
    "",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "HARD CONSTRAINTS:",
    `- sentencePairs: array length exactly ${requestedPairCount}`,
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- englishMeaning: non-empty English text and no Japanese characters",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- japaneseSentence: non-empty Japanese text and no English letters",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Every japaneseSentence must include the requested grammar target form",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- No duplicate (englishMeaning, japaneseSentence) pairs",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- estimatedJapaneseSpeechDurationMs: optional positive integer",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "- Output valid JSON only"
  ].join("\n");
}

module.exports = {
  buildProgressiveGrammarDrillPass1Prompt
};
