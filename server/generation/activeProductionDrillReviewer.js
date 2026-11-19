"use strict";

// Independent linguistic reviewer for Active Production Drill items.
//
// The deterministic policy proves only structural facts (languages, length,
// duplicates, no grammar label in the cue). Whether a cue is faithful and clear,
// whether the model is natural Japanese that really answers the cue, and whether
// the cue leaves room for other correct answers are judgements for this reviewer.
// It returns {id, valid, checks, reason} per item through the shared review
// runner and cannot rewrite content.

const ACTIVE_PRODUCTION_REVIEW_CHECKS = Object.freeze([
  "russianCueNaturalAndClear",
  "modelRealizesCueMeaning",
  "naturalJapanese",
  "cueGivesNoFormHint",
  "cueSolvableIndependently",
  "withinLearnerScope",
  "noTeachingOrMetaLanguage",
  "notDuplicateOrNearDuplicate",
  "grammarFocusUsedNaturally"
]);

// Mixed Review adds one check: the sentence must really demonstrate the construction
// its slot was assigned (see mixedReviewPlan.js). The code decides the assignment;
// this check is the independent linguistic proof that it was honoured.
const MIXED_REVIEW_ATTRIBUTION_CHECK = "targetAttributionCorrect";

// The closed check set for one review run, from its context.
function resolveActiveProductionReviewChecks(context) {
  return context && context.mixedReview
    ? [...ACTIVE_PRODUCTION_REVIEW_CHECKS, MIXED_REVIEW_ATTRIBUTION_CHECK]
    : ACTIVE_PRODUCTION_REVIEW_CHECKS;
}

// Fixed, code-authored explanation of each check, sent back to the generator when
// an item fails it. Reviewer prose is never used for this.
const ACTIVE_PRODUCTION_CHECK_REPAIR_HINTS = Object.freeze({
  russianCueNaturalAndClear: "the Russian cue must be natural Russian only (no English), with a clear meaning or situation and a register (ты or вы) that fits the speakers' relationship",
  modelRealizesCueMeaning: "the Japanese model must say what the cue asks for, with the same meaning, tense, polarity, nuance and degree of respect, and every real fact of the cue must be said (a pronoun Japanese leaves implicit is not an omission). If the cue tells the learner to ask, tell or suggest something to someone, the model is that request itself. If the cue is ambiguous or demands an element the sentence cannot naturally carry, rewrite the cue as well as the model, and give its verbs one clear Japanese counterpart",
  naturalJapanese: "the Japanese model must be natural speech a native speaker would really say in that situation",
  cueGivesNoFormHint: "the cue must state only a meaning or situation: no Japanese words, grammar labels or instructions that reveal the construction to use",
  cueSolvableIndependently: "the cue must contain everything needed to say the sentence without hearing the model, and must not depend on one single wording",
  withinLearnerScope: "stay within the learner scope and avoid banned concepts",
  noTeachingOrMetaLanguage: "no teaching or meta commentary in the cue or the model",
  notDuplicateOrNearDuplicate: "do not repeat the situation, wording or sentence frame of another item",
  grammarFocusUsedNaturally: "if the grammar focus is used it must be correct and natural, not forced into the sentence",
  targetAttributionCorrect: "the Japanese model must naturally use the assigned target construction of its position, correctly, as the way to say the cue; not different or merely related grammar, and not forced in"
});

const ACTIVE_PRODUCTION_REVIEW_FORBIDDEN_FIELDS = Object.freeze(["russianCue", "japaneseModel"]);

function buildActiveProductionReviewPrompt(context, items) {
  const ctx = context && typeof context === "object" ? context : {};
  const grammarFocus = String(ctx.grammarFocus || "").trim();
  const learnerBoundaryText = String(ctx.learnerBoundaryText || "").trim();
  const bannedConcepts = Array.isArray(ctx.bannedConcepts)
    ? ctx.bannedConcepts.map((value) => String(value || "").trim()).filter(Boolean)
    : [];

  const itemsList = (Array.isArray(items) ? items : []).map((item, index) => (
    `${index + 1}. ID: ${item.id || `ap-item-${index + 1}`}\n`
    + `   Russian cue (spoken first): ${item.russianCue}\n`
    + `   Japanese model (heard after the learner's silent answer window): ${item.japaneseModel}`
    + (ctx.mixedReview && item.assignedTarget ? `\n   Assigned target construction: ${item.assignedTarget}` : "")
  )).join("\n");
  const mixedLines = ctx.mixedReview
    ? [
      "",
      "This is a Mixed Review: every item was assigned ONE target construction (shown with the item), drawn from the learner's current lesson or from earlier lessons. The target labels are the textbook's own section headings; judge with your accurate knowledge of that Japanese construction.",
      "The learner scope is a ceiling: nothing from lessons after the current lesson."
    ]
    : [];
  const mixedCheck = ctx.mixedReview
    ? [
      "  - \"targetAttributionCorrect\": true only if the Japanese model really uses the item's ASSIGNED target construction, correctly and naturally, as the way to say the cue's meaning. False if the model uses different grammar instead, uses only a related or similar construction, contains the target only by accident or in a forced, unnatural way, or uses it incorrectly. Using the current lesson's grammar does not satisfy an item assigned to an earlier lesson's construction"
    ]
    : [];

  return [
    "Review active-production practice items for linguistic correctness.",
    "",
    "In each item the learner hears the Russian cue, then says their own Japanese sentence aloud in silence,",
    "then hears the Japanese model and repeats it. The model is ONE natural answer, not the only correct one.",
    "",
    `Grammar focus (optional; some items deliberately use other familiar grammar): ${grammarFocus || "(none provided)"}`,
    `Learner scope: ${learnerBoundaryText || "(none provided)"}`,
    `Banned concepts: ${bannedConcepts.length > 0 ? JSON.stringify(bannedConcepts) : "(none)"}`,
    ...mixedLines,
    "",
    "Items to review:",
    itemsList,
    "",
    "For each item, respond with a JSON array with one object per item. Each must have:",
    "- \"id\": the exact item ID",
    "- \"valid\": true only if every check below is true, false otherwise",
    "- \"checks\": object with boolean properties:",
    "  - \"russianCueNaturalAndClear\": true if the cue is natural Russian only (a name or established term such as Wi-Fi or IKEA may stay in Latin letters; English words or clauses are not allowed) and states a clear meaning or situation. The Russian register (ты or вы) must fit the speakers' relationship and the situation, not be derived from Japanese verb forms: polite です/ます between friends or acquaintances may well be ты. False for unnatural Russian, English words, study narration or an unclear situation",
    "  - \"modelRealizesCueMeaning\": true only if the Japanese model faithfully says what the cue asks for: same meaning, tense, polarity, nuance and degree of respect, with nothing added or omitted. Another valid phrasing is NOT a failure; judge only this model. A Russian imperative or request cue (\"позвони\", \"посмотри\", \"передай привет\") is faithfully realised by a polite request such as 〜てください: plain command forms are taught late, so unless the learner scope includes them do not reject a request model merely for being polite rather than blunt, and do not demand a command form. Reject for a real difference: a different event, condition, tense or polarity, a missing or added fact, or a model that is clearly ruder or more polite than the situation in the cue requires. Japanese leaves pronouns and obvious subjects or objects implicit (\"me\", \"you\", \"him\", \"my\"), and some idioms already carry them (よろしく伝えてください is \"give my regards\"), so never reject merely because such an implicit pronoun or idiom-internal element is not spelled out. A cue that starts with an instruction to the learner (\"Скажи, что …\", \"Попроси …\", \"Предложи …\", \"Спроси …\") describes what to say: the model must be the utterance itself (a request such as 電話してください for \"Попроси позвонить\"), and it is NOT a failure that the model does not contain the words ask, tell or suggest",
    "  - \"naturalJapanese\": true if the Japanese model is natural, idiomatic spoken Japanese a native speaker would really say in that situation",
    "  - \"cueGivesNoFormHint\": true if the cue states only a meaning or situation. False if it contains or strongly implies Japanese words, a grammar label, or an instruction naming the construction to use",
    "  - \"cueSolvableIndependently\": true if a learner at the stated level could say a correct Japanese sentence from the cue alone: it carries all needed information, and other natural phrasings of the same meaning would also be correct. False if the cue is so vague that the model is only one of many different meanings, or so narrow that only one exact wording fits",
    "  - \"withinLearnerScope\": true if the model uses grammar and vocabulary within the learner scope and no banned concept",
    "  - \"noTeachingOrMetaLanguage\": true if neither the cue nor the model contains teaching or meta commentary",
    "  - \"notDuplicateOrNearDuplicate\": true if the item is not a duplicate or near-duplicate (same situation, same sentence frame) of another item",
    "  - \"grammarFocusUsedNaturally\": the grammar focus is NOT expected in every item. false only if this item uses it incorrectly, unnaturally or forced; true if used correctly and naturally, not used at all, or no grammar focus was provided",
    ...mixedCheck,
    "- \"reason\": string or null; null when the item is valid, otherwise a concise explanation",
    "",
    "Return ONLY valid JSON. Do not include markdown fences or prose. Do not include the item content fields (russianCue, japaneseModel) in your response."
  ].join("\n");
}

function buildMockActiveProductionReviewAllValid(items, context) {
  const checks = resolveActiveProductionReviewChecks(context);
  return (Array.isArray(items) ? items : []).map((item, index) => ({
    id: item.id || `ap-item-${index + 1}`,
    valid: true,
    checks: Object.fromEntries(checks.map((name) => [name, true])),
    reason: null
  }));
}

module.exports = {
  ACTIVE_PRODUCTION_REVIEW_CHECKS,
  MIXED_REVIEW_ATTRIBUTION_CHECK,
  ACTIVE_PRODUCTION_CHECK_REPAIR_HINTS,
  ACTIVE_PRODUCTION_REVIEW_FORBIDDEN_FIELDS,
  resolveActiveProductionReviewChecks,
  buildActiveProductionReviewPrompt,
  buildMockActiveProductionReviewAllValid
};
