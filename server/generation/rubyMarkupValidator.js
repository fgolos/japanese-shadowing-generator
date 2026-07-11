"use strict";

/**
 * Deterministic structural validator for furigana ruby markup.
 *
 * This replaces the previous shallow, regex-only acceptance check. A single
 * regular expression cannot safely judge HTML-like nesting, attributes, or
 * tag balance, so this module tokenizes the markup and walks the token stream
 * with an explicit state machine.
 *
 * Accepted markup is a restricted ruby grammar:
 *
 *   markup   := ( text | ruby )+
 *   ruby     := '<ruby>' base ( rp )? rt ( rp )? '</ruby>'
 *   base     := text                       (non-empty, no nested tags)
 *   rt       := '<rt>' reading '</rt>'      (exactly one, non-empty, kana-safe)
 *   rp       := '<rp>' text '</rp>'         (optional, must come in a pair)
 *
 * Constraints enforced:
 *   - only <ruby>, <rt>, <rp> tags; no attributes; no unknown tags
 *   - no malformed nesting and no nested <ruby>
 *   - every <ruby> has a non-empty base layer and exactly one non-empty <rt>
 *   - the <rt> reading must be kana-safe (hiragana/katakana only)
 *   - optional <rp> tags must form a valid pair (zero or two, around the rt)
 *   - the stripped base text equals the original text character-for-character,
 *     including whitespace
 *   - every original kanji remains present in the base layer
 */

const KANJI_RE = /[\u4E00-\u9FFF]/;
// Hiragana, katakana (incl. the prolonged sound mark ー and middle dot ・).
const KANA_SAFE_RE = /^[\u3040-\u309F\u30A0-\u30FF]+$/;
const ALLOWED_TAGS = new Set(["ruby", "rt", "rp"]);

function isKanaSafe(reading) {
  return typeof reading === "string" && KANA_SAFE_RE.test(reading);
}

/**
 * Convert ruby markup into a flat token stream.
 *
 * Returns { ok: true, tokens } or { ok: false, errorCode }. Tokens are either
 * { type: "text", value } or { type: "open"|"close", name }.
 */
function tokenizeRubyMarkup(text) {
  const tokens = [];
  let textBuffer = "";
  const flushText = () => {
    if (textBuffer) {
      tokens.push({ type: "text", value: textBuffer });
      textBuffer = "";
    }
  };

  for (let i = 0; i < text.length;) {
    const ch = text[i];

    if (ch === ">") {
      // A stray closing bracket outside a tag is malformed.
      return { ok: false, errorCode: "RUBY_MALFORMED_TAG" };
    }

    if (ch !== "<") {
      textBuffer += ch;
      i += 1;
      continue;
    }

    const close = text.indexOf(">", i + 1);
    if (close === -1) {
      return { ok: false, errorCode: "RUBY_MALFORMED_TAG" };
    }

    const inner = text.slice(i + 1, close);
    if (inner.indexOf("<") !== -1) {
      return { ok: false, errorCode: "RUBY_MALFORMED_TAG" };
    }

    let name = inner;
    let isClose = false;
    if (name.startsWith("/")) {
      isClose = true;
      name = name.slice(1);
    }

    if (/\s/.test(name) || name.indexOf("=") !== -1) {
      return { ok: false, errorCode: "RUBY_TAG_HAS_ATTRIBUTES" };
    }
    if (!/^[a-z]+$/.test(name) || !ALLOWED_TAGS.has(name)) {
      return { ok: false, errorCode: "RUBY_TAG_NOT_ALLOWED" };
    }

    flushText();
    tokens.push({ type: isClose ? "close" : "open", name });
    i = close + 1;
  }

  flushText();
  return { ok: true, tokens };
}

function parseRpPair(tokens, index) {
  if (!(index < tokens.length && tokens[index].type === "open" && tokens[index].name === "rp")) {
    return { matched: false, nextIndex: index };
  }

  let i = index + 1;
  let content = "";
  while (i < tokens.length && tokens[i].type === "text") {
    content += tokens[i].value;
    i += 1;
  }

  if (!(i < tokens.length && tokens[i].type === "close" && tokens[i].name === "rp")) {
    return { error: "RUBY_MALFORMED_RP" };
  }
  i += 1;

  if (!content) {
    return { error: "RUBY_EMPTY_RP" };
  }

  return { matched: true, nextIndex: i };
}

function parseRubyElement(tokens, start) {
  // tokens[start] is the opening <ruby>.
  let i = start + 1;
  let base = "";

  while (i < tokens.length && tokens[i].type === "text") {
    base += tokens[i].value;
    i += 1;
  }

  if (i < tokens.length && tokens[i].type === "open" && tokens[i].name === "ruby") {
    return { ok: false, errorCode: "RUBY_NESTED_RUBY" };
  }
  if (!base) {
    return { ok: false, errorCode: "RUBY_EMPTY_BASE" };
  }

  let rpCount = 0;

  const rpBefore = parseRpPair(tokens, i);
  if (rpBefore.error) {
    return { ok: false, errorCode: rpBefore.error };
  }
  if (rpBefore.matched) {
    rpCount += 1;
    i = rpBefore.nextIndex;
  }

  if (!(i < tokens.length && tokens[i].type === "open" && tokens[i].name === "rt")) {
    return { ok: false, errorCode: "RUBY_MISSING_RT" };
  }
  i += 1;

  let reading = "";
  while (i < tokens.length && tokens[i].type === "text") {
    reading += tokens[i].value;
    i += 1;
  }

  if (!(i < tokens.length && tokens[i].type === "close" && tokens[i].name === "rt")) {
    return { ok: false, errorCode: "RUBY_MALFORMED_RT" };
  }
  i += 1;

  if (!reading) {
    return { ok: false, errorCode: "RUBY_EMPTY_RT" };
  }
  if (!isKanaSafe(reading)) {
    return { ok: false, errorCode: "RUBY_RT_NOT_KANA" };
  }

  const rpAfter = parseRpPair(tokens, i);
  if (rpAfter.error) {
    return { ok: false, errorCode: rpAfter.error };
  }
  if (rpAfter.matched) {
    rpCount += 1;
    i = rpAfter.nextIndex;
  }

  if (i < tokens.length && tokens[i].type === "open" && tokens[i].name === "rt") {
    return { ok: false, errorCode: "RUBY_MULTIPLE_RT" };
  }
  if (!(i < tokens.length && tokens[i].type === "close" && tokens[i].name === "ruby")) {
    return { ok: false, errorCode: "RUBY_MALFORMED" };
  }
  i += 1;

  if (rpCount === 1) {
    return { ok: false, errorCode: "RUBY_RP_NOT_PAIRED" };
  }

  return { ok: true, base, reading, nextIndex: i };
}

/**
 * Validate a single ruby-annotated string against its original text.
 *
 * Returns { valid: true, baseText, speechText } or { valid: false, errorCode }.
 * speechText is the reconstructed original (kanji + kana) base layer; it is
 * deliberately not kana-only so downstream TTS keeps particle/word boundaries.
 */
function validateRubyMarkup(rubyText, originalText) {
  if (typeof rubyText !== "string" || rubyText.length === 0) {
    return { valid: false, errorCode: "RUBY_EMPTY" };
  }

  const tokenized = tokenizeRubyMarkup(rubyText);
  if (!tokenized.ok) {
    return { valid: false, errorCode: tokenized.errorCode };
  }

  const tokens = tokenized.tokens;
  let base = "";
  let rubyCount = 0;

  for (let i = 0; i < tokens.length;) {
    const token = tokens[i];
    if (token.type === "text") {
      base += token.value;
      i += 1;
      continue;
    }
    if (token.type === "open" && token.name === "ruby") {
      const element = parseRubyElement(tokens, i);
      if (!element.ok) {
        return { valid: false, errorCode: element.errorCode };
      }
      base += element.base;
      rubyCount += 1;
      i = element.nextIndex;
      continue;
    }
    return { valid: false, errorCode: "RUBY_UNEXPECTED_TAG" };
  }

  if (rubyCount === 0) {
    return { valid: false, errorCode: "RUBY_NO_RUBY_ELEMENT" };
  }

  const original = typeof originalText === "string" ? originalText : "";

  for (const ch of original) {
    if (KANJI_RE.test(ch) && base.indexOf(ch) === -1) {
      return { valid: false, errorCode: "RUBY_KANJI_DROPPED" };
    }
  }

  if (base !== original) {
    return { valid: false, errorCode: "RUBY_BASE_TEXT_MISMATCH" };
  }

  return { valid: true, baseText: base, speechText: base };
}

/**
 * Extract the ruby elements of a validated markup string as structured,
 * positioned ranges over the reconstructed base (plain) text.
 *
 * Unlike a regex scrape of `<ruby>…<rt>…</rt></ruby>`, this reuses the same
 * tokenizer + state machine as validation, so it only ever returns ranges for
 * markup that is structurally sound. Each element carries the code-unit range
 * it occupies in the base text: `baseText.slice(startIndex, endIndex) === base`.
 * Indices are zero-based, end-exclusive, ordered, and non-overlapping; repeated
 * identical bases receive distinct positions because the range is derived from
 * the running base length rather than a substring search.
 *
 * Returns { ok: true, elements: [{ base, reading, startIndex, endIndex }], baseText }
 * or { ok: false, errorCode }.
 */
function extractRubyElements(rubyText) {
  if (typeof rubyText !== "string" || rubyText.length === 0) {
    return { ok: false, errorCode: "RUBY_EMPTY" };
  }

  const tokenized = tokenizeRubyMarkup(rubyText);
  if (!tokenized.ok) {
    return { ok: false, errorCode: tokenized.errorCode };
  }

  const tokens = tokenized.tokens;
  const elements = [];
  let base = "";

  for (let i = 0; i < tokens.length;) {
    const token = tokens[i];
    if (token.type === "text") {
      base += token.value;
      i += 1;
      continue;
    }
    if (token.type === "open" && token.name === "ruby") {
      const element = parseRubyElement(tokens, i);
      if (!element.ok) {
        return { ok: false, errorCode: element.errorCode };
      }
      const startIndex = base.length;
      base += element.base;
      elements.push({
        base: element.base,
        reading: element.reading,
        startIndex,
        endIndex: base.length
      });
      i = element.nextIndex;
      continue;
    }
    return { ok: false, errorCode: "RUBY_UNEXPECTED_TAG" };
  }

  if (elements.length === 0) {
    return { ok: false, errorCode: "RUBY_NO_RUBY_ELEMENT" };
  }

  return { ok: true, elements, baseText: base };
}

function fail(errorCode, diagnostic) {
  return { ok: false, errorCode, diagnostics: [diagnostic] };
}

/**
 * Build an atomic annotation plan for a set of ruby candidates.
 *
 * Enforces complete coverage and rejects duplicate, missing, or unexpected
 * stepIds. If any item is invalid the whole plan is rejected (apply none).
 * Diagnostics never include raw provider output; only our own stepIds and
 * structural error codes are surfaced.
 *
 * Returns { ok: true, plan: Map<stepId, { rubyText, speechText }>, diagnostics }
 * or { ok: false, errorCode, diagnostics }.
 */
function buildRubyAnnotationPlan(candidates, parsedItems) {
  if (!Array.isArray(parsedItems)) {
    return fail("RUBY_PARSE_FAILED", "ruby_parse_failed");
  }

  const candidateById = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const id = String(candidate && candidate.stepId || "").trim();
    if (id) {
      candidateById.set(id, candidate);
    }
  }

  const seen = new Set();
  const plan = new Map();

  for (const item of parsedItems) {
    const stepId = String(item && item.stepId || "").trim();
    const rubyText = item && typeof item.rubyText === "string" ? item.rubyText : "";

    if (!stepId) {
      return fail("RUBY_ITEM_MISSING_STEPID", "ruby_item_missing_stepid");
    }
    if (!candidateById.has(stepId)) {
      // Do not echo the unexpected id; it is unvalidated provider output.
      return fail("RUBY_UNEXPECTED_STEPID", "ruby_unexpected_stepid");
    }
    if (seen.has(stepId)) {
      return fail("RUBY_DUPLICATE_STEPID", "ruby_duplicate_stepid");
    }
    seen.add(stepId);

    const original = candidateById.get(stepId);
    const validation = validateRubyMarkup(rubyText, String(original && original.text || ""));
    if (!validation.valid) {
      return fail("RUBY_ITEM_INVALID", `ruby_invalid:${stepId}:${validation.errorCode}`);
    }

    plan.set(stepId, { rubyText, speechText: validation.speechText });
  }

  for (const id of candidateById.keys()) {
    if (!seen.has(id)) {
      return fail("RUBY_INCOMPLETE_COVERAGE", "ruby_incomplete_coverage");
    }
  }

  return {
    ok: true,
    plan,
    diagnostics: ["ruby_applied", `ruby_items=${plan.size}`]
  };
}

module.exports = {
  validateRubyMarkup,
  buildRubyAnnotationPlan,
  tokenizeRubyMarkup,
  extractRubyElements,
  isKanaSafe
};
