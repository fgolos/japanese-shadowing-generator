"use strict";

// Canonical grammar-target matching for the progressive sentence drill.
//
// WHY THIS EXISTS
// Validation used to decide whether a generated sentence "uses" the requested
// grammar target with literal substring matching against needles extracted from
// the display target. That is both too strict (it rejects valid inflected forms,
// e.g. 見たことがない for ～たことがある) and too loose (it accepts unrelated
// lexical occurrences, e.g. 残念ながら for ～ながら). This module replaces that
// for the explicitly supported grammar families with small, readable, per-family
// rules.
//
// DESIGN
// - The DISPLAY target (e.g. "～たことがある") is kept untouched for prompts and
//   user-facing output. This module only derives a canonical family identifier
//   used for VALIDATION.
// - Each family has an explicit matcher that recognizes the appropriate
//   inflections (polite/plain/past/negative) and rejects unrelated lexical hits.
// - This is deliberately NOT a general Japanese parser. Targets outside the
//   supported families canonicalize to null so callers can fall back to their
//   existing behavior rather than having matching silently weakened.

const GRAMMAR_FAMILY_IDS = Object.freeze({
  NAGARA: "NAGARA",
  TA_KOTO_GA_ARU: "TA_KOTO_GA_ARU",
  TE_SHIMAU: "TE_SHIMAU",
  TARI_TARI_SURU: "TARI_TARI_SURU",
  TO_II: "TO_II"
});

function compactJapanese(value) {
  return String(value || "").replace(/\s+/g, "");
}

// Map a display grammar target to one of the explicitly supported families, or
// null when the target is not one we match canonically.
function canonicalizeGrammarTarget(displayTarget) {
  const compact = compactJapanese(displayTarget);
  if (!compact) {
    return null;
  }
  // Order matters only for disambiguation; the supported display targets do not
  // overlap, so a simple priority order is sufficient and readable.
  if (compact.includes("たり")) {
    return GRAMMAR_FAMILY_IDS.TARI_TARI_SURU;
  }
  if (compact.includes("たことがある") || compact.includes("たことが") || compact.includes("たことは")) {
    return GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU;
  }
  if (compact.includes("てしま") || compact.includes("でしま") || compact.includes("ちゃう") || compact.includes("じゃう")) {
    return GRAMMAR_FAMILY_IDS.TE_SHIMAU;
  }
  if (compact.includes("ながら")) {
    return GRAMMAR_FAMILY_IDS.NAGARA;
  }
  if (compact.includes("といい")) {
    return GRAMMAR_FAMILY_IDS.TO_II;
  }
  return null;
}

// ～ながら ----------------------------------------------------------------
// Simultaneous-action ながら attaches to a verb continuative (masu-stem). The
// concessive / fixed lexical ながら ("残念ながら" = unfortunately, "我ながら",
// "昔ながら" ...) attaches to nouns/adjective stems and must NOT count as the
// target. We strip the common lexical expressions, then require a verb-stem
// (i-row or e-row kana, or a kanji ichidan stem) immediately before ながら.
const LEXICAL_NAGARA_EXPRESSIONS = Object.freeze([
  "残念ながら",
  "我ながら",
  "われながら",
  "昔ながら",
  "むかしながら",
  "生まれながら",
  "うまれながら",
  "涙ながら",
  "なみだながら",
  "今さらながら",
  "いまさらながら",
  "遅まきながら",
  "おそまきながら",
  "失礼ながら",
  "勝手ながら",
  "及ばずながら"
]);

const VERB_STEM_BEFORE_NAGARA = /[いきぎしじちぢにひびぴみりえけげせぜてでねへべぺめれ\u4E00-\u9FFF\u3005]ながら/;

function matchNagara(sentence) {
  let stripped = sentence;
  for (const expression of LEXICAL_NAGARA_EXPRESSIONS) {
    stripped = stripped.split(expression).join("");
  }
  return VERB_STEM_BEFORE_NAGARA.test(stripped);
}

// ～たことがある --------------------------------------------------------------
// Require the experience construction (past-plain + こと + が/は + ある-family),
// including negative and past variants. A bare こと or ある must not match.
const TA_KOTO_GA_ARU_PATTERN =
  /(?:た|だ)こと(?:が|は|も)?(?:ある|あります|あった|ありました|あって|ない|ないです|ありません|なかった|ありませんでした)/;

function matchTaKotoGaAru(sentence) {
  return TA_KOTO_GA_ARU_PATTERN.test(sentence);
}

// ～てしまう ------------------------------------------------------------------
// Accept て/で + しまう and its polite/past/negative inflections. Contractions
// (ちゃう / じゃう ...) are accepted ONLY when the contract explicitly permits
// them (the requested target is itself a contracted form, or the caller opts in)
// so contractions are never enabled globally just to raise pass rates.
const TE_SHIMAU_PATTERN =
  /(?:て|で)しま(?:う|います|いません|った|いました|わない|わなかった|える|おう|えば)/;
const TE_SHIMAU_CONTRACTION_PATTERN =
  /(?:ちゃ|じゃ)(?:う|います|いません|った|いました|わない|おう)/;

function matchTeShimau(sentence, allowContractions) {
  if (TE_SHIMAU_PATTERN.test(sentence)) {
    return true;
  }
  if (allowContractions && TE_SHIMAU_CONTRACTION_PATTERN.test(sentence)) {
    return true;
  }
  return false;
}

// ～たり～たりする -----------------------------------------------------------
// Require at least two たり/だり clauses AND a closing inflection of する. A
// sentence with only one たり must fail.
const TARI_CLAUSE_PATTERN = /(?:たり|だり)/g;
const TARI_SURU_CLOSE_PATTERN =
  /(?:たり|だり)(?:、|。)?\s*(?:する|します|した|しました|して|している|しています|しない|しません|しよう)/;

function matchTariTariSuru(sentence) {
  const tariCount = (sentence.match(TARI_CLAUSE_PATTERN) || []).length;
  if (tariCount < 2) {
    return false;
  }
  return TARI_SURU_CLOSE_PATTERN.test(sentence);
}

// ～といい --------------------------------------------------------------------
// The wish ～といい has several distinct variants the curriculum keeps separate
// (といいですね / といいね / といいんですが / といいんだけど ...). When the
// requested target names a specific variant we require exactly that variant; only
// the bare ～といい target accepts the broad family.
const TO_II_VARIANTS = Object.freeze([
  "といいですね",
  "といいですが",
  "といいんですが",
  "といいんだけど",
  "といいんだが",
  "といいですけど",
  "といいなあ",
  "といいね",
  "といいな",
  "といいが",
  "といいけど"
]);
const TO_II_FAMILY_PATTERN =
  /といい(?:ですね|ですが|ですけど|んですが|んだけど|んだが|なあ|ね|な|が|けど|。|です。|$)/;

function findRequestedToIiVariant(displayTarget) {
  const compact = compactJapanese(displayTarget);
  // Longest variants first so "といいですね" is preferred over "といいね".
  const byLength = TO_II_VARIANTS.slice().sort((a, b) => b.length - a.length);
  return byLength.find((variant) => compact.includes(variant)) || null;
}

function matchToII(sentence, displayTarget) {
  const requestedVariant = findRequestedToIiVariant(displayTarget);
  if (requestedVariant) {
    return sentence.includes(requestedVariant);
  }
  return TO_II_FAMILY_PATTERN.test(sentence);
}

// Does a sentence use the given grammar family? `options.displayTarget` is used
// by families whose specific variant matters (TO_II) or whose contract may
// permit contractions (TE_SHIMAU).
function sentenceUsesGrammarFamily(sentence, familyId, options) {
  const compactSentence = compactJapanese(sentence);
  if (!compactSentence) {
    return false;
  }
  const opts = options && typeof options === "object" ? options : {};
  const displayTarget = opts.displayTarget;

  switch (familyId) {
    case GRAMMAR_FAMILY_IDS.NAGARA:
      return matchNagara(compactSentence);
    case GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU:
      return matchTaKotoGaAru(compactSentence);
    case GRAMMAR_FAMILY_IDS.TE_SHIMAU: {
      const compactTarget = compactJapanese(displayTarget);
      const allowContractions = Boolean(opts.allowContractions)
        || compactTarget.includes("ちゃ")
        || compactTarget.includes("じゃ");
      return matchTeShimau(compactSentence, allowContractions);
    }
    case GRAMMAR_FAMILY_IDS.TARI_TARI_SURU:
      return matchTariTariSuru(compactSentence);
    case GRAMMAR_FAMILY_IDS.TO_II:
      return matchToII(compactSentence, displayTarget);
    default:
      return false;
  }
}

// Canonical entry point used by validation. Returns:
//   true/false  when the display target is a supported family,
//   null        when it is not (caller should fall back to its own behavior).
function sentenceUsesGrammarTarget(sentence, displayTarget, options) {
  const familyId = canonicalizeGrammarTarget(displayTarget);
  if (!familyId) {
    return null;
  }
  const opts = options && typeof options === "object" ? Object.assign({}, options) : {};
  opts.displayTarget = displayTarget;
  return sentenceUsesGrammarFamily(sentence, familyId, opts);
}

// Short, human-readable description of the permitted inflections for a family,
// used to keep generation prompts explicit about what counts as correct usage.
const GRAMMAR_FAMILY_INFLECTION_GUIDANCE = Object.freeze({
  [GRAMMAR_FAMILY_IDS.NAGARA]:
    "Attach ながら to a verb continuative (masu-stem), e.g. 聞きながら, 食べながら, 見ながら. "
    + "Any polite/plain ending may follow the main clause. Do not use the fixed concessive ながら (残念ながら, 昔ながら).",
  [GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU]:
    "Use the experience construction: past-plain verb + ことがある, including ことがあります / ことがない / "
    + "ことがありません / ことがあった. Do not use bare こと or ある alone.",
  [GRAMMAR_FAMILY_IDS.TE_SHIMAU]:
    "Use て/で + しまう, including てしまいます / てしまった / てしまいました / てしまわない. "
    + "Do not use contracted ちゃう / じゃう forms unless the target itself is contracted.",
  [GRAMMAR_FAMILY_IDS.TARI_TARI_SURU]:
    "Use at least two たり clauses closed by an inflection of する: たり〜たりする / たり〜たりします / "
    + "たり〜たりした / たり〜たりしました. A single たり is not enough.",
  [GRAMMAR_FAMILY_IDS.TO_II]:
    "Use the requested といい wish variant exactly (e.g. といいですね vs といいね vs といいんですが vs といいんだけど); "
    + "do not substitute a different variant."
});

function describeGrammarFamilyInflections(familyId) {
  return GRAMMAR_FAMILY_INFLECTION_GUIDANCE[familyId] || null;
}

module.exports = {
  GRAMMAR_FAMILY_IDS,
  canonicalizeGrammarTarget,
  sentenceUsesGrammarFamily,
  sentenceUsesGrammarTarget,
  describeGrammarFamilyInflections
};
