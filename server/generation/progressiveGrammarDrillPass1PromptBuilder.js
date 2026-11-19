"use strict";

// The number of unique sentence pairs the prompt requests is chosen by the
// content-volume mode (practiceLength: short/normal/long). The prompt builder,
// the generator validator, and the episode builder all resolve this count from
// drillCoreProfiles. It selects HOW MANY unique pairs exist; it never targets an
// exact runtime and no minute-duration ever appears in the generated-content prompt.
const { resolveDrillContentCount, resolvePracticeLength } = require("./drillCoreProfiles");

// Bounds on the reviewer-feedback correction section that is folded into a
// regeneration prompt. These keep the prompt small and prevent raw, unrestricted
// model/reviewer text from being echoed back into the next generation request.
const MAX_FEEDBACK_ITEMS = 12;
const MAX_FEEDBACK_REASON_LENGTH = 200;

// Produces a bounded, sanitized list of "<id>: <reason>" correction lines from
// reviewer rejection feedback. Each entry is reduced to an item ID plus a
// concise reason: control characters are stripped, whitespace is collapsed, the
// reason is length-capped, and the number of items is capped. Raw reviewer JSON
// or unrestricted output is never passed through.
function sanitizeRejectionFeedback(rejectionFeedback) {
  if (!Array.isArray(rejectionFeedback)) {
    return [];
  }

  const sanitized = [];
  for (const entry of rejectionFeedback) {
    if (sanitized.length >= MAX_FEEDBACK_ITEMS) {
      break;
    }
    if (typeof entry !== "string") {
      continue;
    }

    // Split on the first colon into "<id>: <reason>"; tolerate entries without
    // a colon by treating the whole entry as the reason.
    const colonIndex = entry.indexOf(":");
    const rawId = colonIndex >= 0 ? entry.slice(0, colonIndex) : "";
    const rawReason = colonIndex >= 0 ? entry.slice(colonIndex + 1) : entry;

    // Remove control characters (incl. newlines/tabs) and collapse whitespace.
    // eslint-disable-next-line no-control-regex
    const cleanId = String(rawId).replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
    // eslint-disable-next-line no-control-regex
    let cleanReason = String(rawReason).replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
    if (!cleanReason) {
      cleanReason = "rejected";
    }
    if (cleanReason.length > MAX_FEEDBACK_REASON_LENGTH) {
      cleanReason = cleanReason.slice(0, MAX_FEEDBACK_REASON_LENGTH).trim();
    }

    sanitized.push(cleanId ? `${cleanId}: ${cleanReason}` : cleanReason);
  }

  return sanitized;
}

function buildProgressiveGrammarDrillPass1Prompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const topic = String(source.topic || "").trim();
  const grammarTarget = String(source.grammarTarget || "").trim();
  const learnerLevel = String(source.learnerLevel || "").trim();
  const learnerScope = String(source.learnerScope || "").trim();
  // The learner's stated scope, when there is one, is the only level statement.
  const levelLine = learnerScope
    ? `- learnerScope (stated by the learner; authoritative, no other level applies): ${learnerScope}`
    : `- learnerLevel: ${learnerLevel}`;
  const topicPreferences = Array.isArray(source.topicPreferences) ? source.topicPreferences : [];
  const sanitizedFeedback = sanitizeRejectionFeedback(source.rejectionFeedback);

  const topicPreferenceLine = topicPreferences.length > 0
    ? `- topicPreferences: ${JSON.stringify(topicPreferences)}`
    : "- topicPreferences: (none)";

  // On the first attempt there is no feedback, so no correction section is
  // emitted. On later attempts a clearly labeled correction section is added.
  const correctionSection = sanitizedFeedback.length > 0
    ? [
      "",
      "CORRECTION FROM PREVIOUS ATTEMPT:",
      "A prior attempt was rejected by an independent linguistic reviewer.",
      "Fix every issue below. Do not repeat these problems.",
      ...sanitizedFeedback.map((line) => `- ${line}`)
    ]
    : [];

  const requestedPairCount = Number.isFinite(Number(source.requestedPairCount)) && Number(source.requestedPairCount) > 0
    ? Math.round(Number(source.requestedPairCount))
    : resolveDrillContentCount("progressive", resolvePracticeLength(source));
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
    levelLine,
    topicPreferenceLine,
    ...correctionSection,
    "",
    "OBJECTIVE:",
    `Generate exactly ${requestedPairCount} sentence pairs for section type progressive_sentences.`,
    "Each pair must contain:",
    "1) russianMeaning: direct, natural Russian meaning/translation of the Japanese sentence (Cyrillic only).",
    "2) japaneseSentence: natural learner-safe Japanese sentence using the grammar target.",
    "3) targetEvidenceSpansJa: an array of one or more substrings copied EXACTLY from japaneseSentence that together identify the exact text realizing the grammarTarget.",
    "",
    "EVIDENCE SPAN RULES:",
    "- Each evidence span must be copied character-for-character from the same pair's japaneseSentence (an exact substring).",
    "- The evidence text identifies where/how the grammar target is realized; because of inflection and morphology it need NOT equal the display grammarTarget string literally.",
    "  Example: if grammarTarget is '～ています', evidence spans could be 'ている', 'でいる', 'ています', 'いる' — whatever the actual surface realization is.",
    "  Example: if grammarTarget is '～ました', evidence spans could be 'ました', 'ました' (after voice), 'ました' — the inflected realization.",
    "- List spans in the order they appear in the sentence.",
    "- For discontinuous constructions, provide multiple spans (each an exact substring) in sentence order.",
    "- Provide at least one span and at most six; keep each span short (the minimal text that realizes the grammar).",
    "- Do NOT include extra characters before or after the grammar realization; span must be minimal and exact.",
    "",
    "STRICT CONTENT RULES:",
    "- Russian lines must be direct meanings/translations written as a natural Russian sentence, not instructions.",
    "- NEVER output instructional Russian such as: 'Начнём', 'Теперь добавим', 'Теперь соедини', 'Используй ту же модель', 'Последняя фраза'.",
    "- Japanese lines must be natural, practical, and varied in situation/topic.",
    "- *** CRITICAL: Every japaneseSentence MUST clearly use the requested grammarTarget. ***",
    "- *** CRITICAL: Omitting the grammarTarget from even one sentence is a hard rejection. ***",
    "- Do not output japaneseSentence items that omit the grammarTarget pattern.",
    "- The evidence spans you provide must be verbatim text from the japaneseSentence; they will be checked for exact substring match.",
    "- Do not output near-duplicates; keep each pair semantically distinct.",
    "- Build true progression: start with shorter/simple Japanese lines and advance to longer/more complex lines.",
    "- Progression must not be only noun-substitution; vary predicate structure and detail depth.",
    `- Complexity stages are mandatory by index: pairs 1-${simpleCount} = simple base frame only (no subordinate clause).`,
    `- Pairs ${mediumStart}-${mediumEnd} = medium detail (one time/place/context phrase, still easy).`,
    `- Pairs ${complexStart}-${requestedPairCount} = genuinely complex (subordinate clause and/or richer detail, clearly longer than early lines).`,
    "- Japanese lines must NOT talk about grammar labels or study meta language.",
    "- Do not include phrases like: 'について、短く話します', '例文', 'パターン', '練習'.",
    "- Do not mix Japanese text or Latin letters inside russianMeaning.",
    "- Do not include English words inside japaneseSentence.",
    "",
    "DIVERSITY REQUIREMENTS (grammar-agnostic):",
    "- Cover varied contexts (home, school/work, travel, social, planning, daily tasks).",
    "- Avoid reusing the same predicate intent with only noun/subject swaps.",
    "- Keep all lines practical for shadowing learners.",
    "- No romaji.",
    "",
    "OUTPUT JSON SHAPE:",
    "Return one JSON object with these fields (described, not exemplified — do not copy any placeholder text into the output):",
    "- sentencePairs: array of objects, each object having:",
    "    - russianMeaning: string — the direct Russian meaning of the Japanese sentence (Russian only)",
    "    - japaneseSentence: string — a natural Japanese sentence that uses the requested grammar target (Japanese only)",
    "    - targetEvidenceSpansJa: array of strings — 1-6 exact substrings of japaneseSentence, in sentence order",
    "    - estimatedJapaneseSpeechDurationMs: optional positive integer",
    "- diagnostics: optional array of strings",
    "- warnings: optional array of strings",
    "",
    "HARD CONSTRAINTS:",
    `- sentencePairs: array length exactly ${requestedPairCount}`,
    "- russianMeaning: non-empty Russian text (Cyrillic) and no Japanese characters",
    "- japaneseSentence: non-empty Japanese text and no English letters",
    "- Every japaneseSentence must include the requested grammar target form",
    "- targetEvidenceSpansJa: array of 1-6 exact substrings of japaneseSentence, listed in sentence order",
    "- No duplicate (russianMeaning, japaneseSentence) pairs",
    "- estimatedJapaneseSpeechDurationMs: optional positive integer",
    "- Output valid JSON only"
  ].join("\n");
}

module.exports = {
  buildProgressiveGrammarDrillPass1Prompt
};