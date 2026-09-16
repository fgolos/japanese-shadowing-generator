"use strict";

const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");

function normalizeSentence(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function pickFirstNonEmptyString(obj, keys) {
  const source = obj && typeof obj === "object" ? obj : {};
  const keyList = Array.isArray(keys) ? keys : [];
  for (const key of keyList) {
    const value = String(source && source[key] || "").trim();
    if (value) {
      return value;
    }
  }
  return "";
}

function resolveProviderItemsArray(parsed) {
  const source = parsed && typeof parsed === "object" ? parsed : null;
  if (!source) {
    return null;
  }

  if (Array.isArray(source.items)) {
    return source.items;
  }
  if (Array.isArray(source.drillItems)) {
    return source.drillItems;
  }
  if (Array.isArray(source.transformationItems)) {
    return source.transformationItems;
  }
  if (Array.isArray(source.drill_items)) {
    return source.drill_items;
  }

  if (source.drill && typeof source.drill === "object") {
    const nested = source.drill;
    if (Array.isArray(nested.items)) {
      return nested.items;
    }
    if (Array.isArray(nested.transformationItems)) {
      return nested.transformationItems;
    }
  }

  return null;
}

function validateTransformationDrillOutputShape(parsed) {
  if (!parsed || typeof parsed !== "object") {
    return { valid: false, reason: "root must be an object" };
  }

  const items = resolveProviderItemsArray(parsed);
  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, reason: "items must be a non-empty array" };
  }

  const normalizedItems = [];
  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex];
    const englishMeaning = pickFirstNonEmptyString(item, [
      "englishMeaning",
      "english",
      "meaningEnglish",
      "meaning_en"
    ]);
    const sourcePromptJa = pickFirstNonEmptyString(item, [
      "sourcePromptJa",
      "sourceJapanese",
      "sourceJa",
      "promptJapanese",
      "promptJa",
      "source_sentence_ja",
      "source"
    ]);
    const answerJa = pickFirstNonEmptyString(item, [
      "answerJa",
      "answerJapanese",
      "targetJapanese",
      "targetJa",
      "plainJapanese",
      "answer_sentence_ja",
      "answer"
    ]);

    if (!englishMeaning || !sourcePromptJa || !answerJa) {
      return {
        valid: false,
        reason: `items[${itemIndex}] must include englishMeaning, sourcePromptJa, and answerJa`
      };
    }

    const normalizedItem = {
      id: String(item && item.id || "").trim() || `item-${normalizedItems.length + 1}`,
      englishMeaning,
      sourcePromptJa,
      answerJa
    };
    if (Object.prototype.hasOwnProperty.call(item, "transformationPatternIndex")) {
      normalizedItem.transformationPatternIndex = item.transformationPatternIndex;
    }
    normalizedItems.push(normalizedItem);
  }

  // Reject duplicate generated item IDs
  const seenIds = new Set();
  for (const item of normalizedItems) {
    if (seenIds.has(item.id)) {
      return {
        valid: false,
        reason: `duplicate item id: ${item.id}`
      };
    }
    seenIds.add(item.id);
  }

  return {
    valid: true,
    items: normalizedItems
  };
}

function containsJapaneseCharacters(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(String(text || ""));
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function countTerminalPunctuation(text) {
  const matches = String(text || "").match(/[。！？.!?]/g);
  return matches ? matches.length : 0;
}

function isSingleSentenceText(text) {
  const sentence = normalizeSentence(text);
  if (!sentence || /[\n\r]/.test(sentence)) {
    return false;
  }
  return countTerminalPunctuation(sentence) <= 1;
}

function normalizeFormName(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeForSuffix(value) {
  return normalizeSentence(value).replace(/[。！？.!?]+$/u, "");
}



function validateItemAgainstObjective(item, analysis) {
  const sourcePromptJa = normalizeSentence(item && item.sourcePromptJa);
  const answerJa = normalizeSentence(item && item.answerJa);
  const englishMeaning = normalizeSentence(item && item.englishMeaning);
  const objective = analysis && analysis.objective && typeof analysis.objective === "object"
    ? analysis.objective
    : {};
  const fromForm = normalizeFormName(objective.fromForm);
  const toForm = normalizeFormName(objective.toForm);

  if (sourcePromptJa === answerJa) {
    return "sourcePromptJa and answerJa must differ";
  }

  if (!isSingleSentenceText(sourcePromptJa) || !isSingleSentenceText(answerJa)) {
    return "sourcePromptJa and answerJa must each be one sentence";
  }

  if (containsJapaneseCharacters(englishMeaning) || !containsLatinLetters(englishMeaning)) {
    return "englishMeaning must be English-only";
  }

  if (!containsJapaneseCharacters(sourcePromptJa) || containsLatinLetters(sourcePromptJa)) {
    return "sourcePromptJa must be Japanese-only";
  }

  if (!containsJapaneseCharacters(answerJa) || containsLatinLetters(answerJa)) {
    return "answerJa must be Japanese-only";
  }

  const sourceMeta = detectJapaneseMetaLanguage(sourcePromptJa);
  if (sourceMeta) {
    return `sourcePromptJa must not include Japanese grammar-meta language (${sourceMeta})`;
  }
  const answerMeta = detectJapaneseMetaLanguage(answerJa);
  if (answerMeta) {
    return `answerJa must not include Japanese grammar-meta language (${answerMeta})`;
  }

  // Check for genuinely unambiguous invalid forms (morphologically impossible)
  const answerNormalized = normalizeForSuffix(answerJa);
  if (/くじゃなかった$|くじゃない$/.test(answerNormalized)) {
    return "answer uses invalid i-adjective negative family";
  }

  if (fromForm.includes("polite") || fromForm.includes("丁寧") || fromForm.includes("ます")) {
    if (!/です|でした|ます|ました|ません|ませんでした/.test(normalizeForSuffix(sourcePromptJa))) {
      return "sourcePromptJa must use required source form";
    }
  }

  if (toForm.includes("plain") || toForm.includes("普通") || toForm.includes("辞書")) {
    if (/です|でした|ます|ました|ません|ませんでした/.test(normalizeForSuffix(answerJa))) {
      return "answerJa must use required target form";
    }
  }

  return "";
}

function validateTransformationDrillItems(items, analysis, requiredCount, coverage) {
  const normalized = Array.isArray(items) ? items : [];
  const seenPair = new Set();
  const seenAnswer = new Set();
  const selected = [];
  const diagnostics = [];

  for (let index = 0; index < normalized.length; index += 1) {
    const item = normalized[index] || {};
    const normalizedItem = {
      id: String(item.id || `item-${index + 1}`).trim() || `item-${index + 1}`,
      englishMeaning: normalizeSentence(item.englishMeaning),
      sourcePromptJa: normalizeSentence(item.sourcePromptJa),
      answerJa: normalizeSentence(item.answerJa)
    };
    if (Object.prototype.hasOwnProperty.call(item, "transformationPatternIndex")) {
      normalizedItem.transformationPatternIndex = item.transformationPatternIndex;
    }

    if (coverage) {
      const patternCount = coverage.transformationPatterns.length;
      if (!Number.isInteger(normalizedItem.transformationPatternIndex)
        || normalizedItem.transformationPatternIndex < 1
        || normalizedItem.transformationPatternIndex > patternCount) {
        diagnostics.push(`items[${index}] transformationPatternIndex invalid`);
        continue;
      }
    }

    const itemError = validateItemAgainstObjective(normalizedItem, analysis);
    if (itemError) {
      diagnostics.push(`items[${index}] ${itemError}`);
      continue;
    }

    const pairKey = `${normalizedItem.sourcePromptJa}::${normalizedItem.answerJa}`;
    if (seenPair.has(pairKey)) {
      diagnostics.push(`items[${index}] duplicate source/answer pair`);
      continue;
    }

    if (seenAnswer.has(normalizedItem.answerJa)) {
      diagnostics.push(`items[${index}] duplicate answerJa`);
      continue;
    }

    seenPair.add(pairKey);
    seenAnswer.add(normalizedItem.answerJa);
    selected.push(normalizedItem);
  }

  if (selected.length < requiredCount) {
    return {
      ok: false,
      diagnostics: [
        `insufficient unique valid items: required=${requiredCount}, available=${selected.length}`,
        ...diagnostics
      ]
    };
  }

  if (coverage) {
    const counts = Array.from({ length: coverage.transformationPatterns.length }, () => 0);
    for (const item of selected) {
      counts[item.transformationPatternIndex - 1] += 1;
    }
    const mismatchIndex = counts.findIndex((count) => count !== coverage.examplesPerPattern);
    if (mismatchIndex >= 0) {
      return {
        ok: false,
        diagnostics: [
          `transformation pattern coverage mismatch: pattern=${mismatchIndex + 1}, expected=${coverage.examplesPerPattern}, actual=${counts[mismatchIndex]}`,
          ...diagnostics
        ]
      };
    }
  }

  return {
    ok: true,
    items: selected.slice(0, requiredCount),
    diagnostics
  };
}

/**
 * Authoritative source-section contract for source-bound mode. The analyzer's
 * `analysis.sections` is the single source of truth for section identity and
 * objectives; the analyzed items are bound to it by `provenance.sectionId` and a
 * global 1-based `provenance.sourceIndex`. This must be validated BEFORE building
 * the episode so the pipeline fails closed on any structural defect rather than
 * inventing fallbacks or silently dropping/reordering content.
 *
 * Rules enforced:
 *  - analysis.sections is a non-empty array;
 *  - every section id is a non-empty string and ids are unique;
 *  - every section carries a non-empty objective description;
 *  - every item carries a non-empty sectionId matching exactly one declared section;
 *  - every declared section contains at least one item;
 *  - sourceIndex is an integer and the values are exactly 1..N in item order
 *    (global, contiguous, no invented fallback);
 *  - sections appear as contiguous runs (A,B,A fails closed).
 */
function validateSourceBoundSections(analysis) {
  const source = analysis && typeof analysis === "object" ? analysis : {};
  const sections = source.sections;
  if (!Array.isArray(sections) || sections.length === 0) {
    return { ok: false, diagnostics: ["source_sections_missing"] };
  }

  // Public diagnostics expose ONLY stable codes and numeric positions/counts.
  // Section ids and item ids originate in model-produced analysis and are
  // arbitrary strings, so they are never echoed into a returned diagnostic.
  const declaredIds = new Set();
  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i] && typeof sections[i] === "object" ? sections[i] : {};
    const id = typeof section.id === "string" ? section.id : "";
    if (!id.trim()) {
      return { ok: false, diagnostics: [`source_section_missing_id_at_position=${i + 1}`] };
    }
    if (declaredIds.has(id)) {
      return { ok: false, diagnostics: [`source_section_duplicate_at_position=${i + 1}`] };
    }
    declaredIds.add(id);
    const objective = section.objective && typeof section.objective === "object" ? section.objective : null;
    const description = objective ? String(objective.description || "") : "";
    if (!description.trim()) {
      return { ok: false, diagnostics: [`source_section_missing_objective_at_position=${i + 1}`] };
    }
  }

  const items = Array.isArray(source.items) ? source.items : [];
  if (items.length === 0) {
    return { ok: false, diagnostics: ["source_items_missing"] };
  }

  const itemsPerSection = new Map();
  const completedSections = new Set();
  // The order (by declared section id) in which contiguous item section runs
  // appear, derived directly from analysis.items provenance order. This is
  // compared against the authoritative analysis.sections declared order below.
  const runOrder = [];
  let expectedSourceIndex = 1;
  let runSectionId = null;

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] && typeof items[index] === "object" ? items[index] : {};
    const provenance = item.provenance && typeof item.provenance === "object" ? item.provenance : {};
    const sectionId = typeof provenance.sectionId === "string" ? provenance.sectionId : "";

    if (!sectionId.trim()) {
      return { ok: false, diagnostics: [`source_item_missing_section_at_position=${index + 1}`] };
    }
    if (!declaredIds.has(sectionId)) {
      return { ok: false, diagnostics: [`source_item_unknown_section_at_position=${index + 1}`] };
    }
    itemsPerSection.set(sectionId, (itemsPerSection.get(sectionId) || 0) + 1);

    if (!Number.isInteger(provenance.sourceIndex)) {
      return { ok: false, diagnostics: [`source_item_missing_source_index_at_position=${index + 1}`] };
    }
    if (provenance.sourceIndex !== expectedSourceIndex) {
      return {
        ok: false,
        diagnostics: [`source_index_mismatch_at_position=${index + 1} expected=${expectedSourceIndex} actual=${provenance.sourceIndex}`]
      };
    }
    expectedSourceIndex += 1;

    if (sectionId !== runSectionId) {
      if (completedSections.has(sectionId)) {
        return {
          ok: false,
          diagnostics: [`source_section_non_contiguous_at_position=${index + 1}`]
        };
      }
      if (runSectionId !== null) {
        completedSections.add(runSectionId);
      }
      runSectionId = sectionId;
      runOrder.push(sectionId);
    }
  }

  const declaredOrder = [...declaredIds];
  for (let position = 0; position < declaredOrder.length; position += 1) {
    if (!itemsPerSection.has(declaredOrder[position])) {
      return { ok: false, diagnostics: [`source_section_empty_at_position=${position + 1}`] };
    }
  }

  // The declared analysis.sections order is authoritative: the contiguous item
  // section runs must occur in exactly that order (same count, same positions).
  // Diagnostics report declared numeric positions only, never raw section ids.
  if (runOrder.length !== declaredOrder.length) {
    return {
      ok: false,
      diagnostics: [`source_section_run_count_mismatch expected=${declaredOrder.length} actual=${runOrder.length}`]
    };
  }
  for (let runIndex = 0; runIndex < declaredOrder.length; runIndex += 1) {
    if (runOrder[runIndex] !== declaredOrder[runIndex]) {
      return { ok: false, diagnostics: [`source_section_run_order_mismatch_at_position=${runIndex + 1}`] };
    }
  }

  return { ok: true, diagnostics: [`source_sections=${declaredIds.size}`] };
}

/**
 * Source-bound validation. In source-bound mode the analyzed items ARE the
 * exercise: they are taken verbatim from the uploaded worksheet. This validator
 * therefore preserves every item exactly (no normalization of the Japanese text,
 * no rewriting, no dropping, no reordering) and only verifies structural
 * integrity so the pipeline can fail closed instead of silently mutating source.
 */
function validateSourceBoundDrillItems(analyzedItems) {
  const items = Array.isArray(analyzedItems) ? analyzedItems : [];
  if (items.length === 0) {
    return { ok: false, diagnostics: ["source_items_missing"] };
  }

  const selected = [];
  const seenIds = new Set();
  const seenProvenance = new Set();
  const diagnostics = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] && typeof items[index] === "object" ? items[index] : {};
    const id = String(item.id || "").trim();
    const englishMeaning = String(item.englishMeaning || "");
    const sourcePromptJa = String(item.sourcePromptJa || "");
    const answerJa = String(item.answerJa || "");

    if (!id) {
      return { ok: false, diagnostics: [`source_item_missing_id_at_position=${index + 1}`] };
    }
    if (!englishMeaning.trim() || !sourcePromptJa.trim() || !answerJa.trim()) {
      return { ok: false, diagnostics: [`source_item_missing_text_at_position=${index + 1}`] };
    }
    if (seenIds.has(id)) {
      return { ok: false, diagnostics: [`source_item_duplicate_id_at_position=${index + 1}`] };
    }
    seenIds.add(id);

    const provenance = item.provenance && typeof item.provenance === "object" ? item.provenance : null;
    if (
      !provenance
      || typeof provenance.imageId !== "string" || !provenance.imageId.trim()
      || typeof provenance.sectionId !== "string" || !provenance.sectionId.trim()
      || !Number.isInteger(provenance.sourceIndex)
    ) {
      return { ok: false, diagnostics: [`source_item_incomplete_provenance_at_position=${index + 1}`] };
    }

    // Top-level provenance is independently REQUIRED and must agree EXACTLY with
    // nested provenance. Neither representation is synthesized from, nor used to
    // overwrite, the other; a missing or conflicting value fails closed BEFORE any
    // review or episode building. No trimming/sorting/repair is applied.
    if (typeof item.sectionId !== "string" || !item.sectionId.trim()) {
      return { ok: false, diagnostics: [`source_item_missing_top_level_section_at_position=${index + 1}`] };
    }
    if (!Number.isInteger(item.sourceIndex)) {
      return { ok: false, diagnostics: [`source_item_missing_top_level_source_index_at_position=${index + 1}`] };
    }
    if (item.sectionId !== provenance.sectionId || item.sourceIndex !== provenance.sourceIndex) {
      return { ok: false, diagnostics: [`source_item_provenance_mismatch_at_position=${index + 1}`] };
    }

    const provenanceSignature = `${provenance.imageId}::${provenance.sectionId}::${provenance.sourceIndex}`;
    if (seenProvenance.has(provenanceSignature)) {
      return { ok: false, diagnostics: [`source_item_duplicate_provenance_at_position=${index + 1}`] };
    }
    seenProvenance.add(provenanceSignature);

    // Preserve the source text and BOTH matching provenance representations
    // EXACTLY. Do not normalize, trim, rewrite, or synthesize one from the other.
    selected.push({
      id,
      englishMeaning,
      sourcePromptJa,
      answerJa,
      sectionId: item.sectionId,
      sourceIndex: item.sourceIndex,
      provenance: {
        imageId: provenance.imageId,
        sectionId: provenance.sectionId,
        sourceIndex: provenance.sourceIndex
      }
    });
  }

  // Source sections must appear as contiguous runs. A section that recurs after
  // a different one (e.g. A, B, A) is a malformed/ambiguous source layout that
  // cannot be rendered as ordered audible section groups, so fail closed instead
  // of silently interleaving it.
  const completedSections = new Set();
  let runSectionId = null;
  for (let position = 0; position < selected.length; position += 1) {
    const sectionId = selected[position].sectionId;
    if (sectionId === runSectionId) {
      continue;
    }
    if (completedSections.has(sectionId)) {
      return {
        ok: false,
        diagnostics: [`source_section_non_contiguous_at_position=${position + 1}`]
      };
    }
    if (runSectionId !== null) {
      completedSections.add(runSectionId);
    }
    runSectionId = sectionId;
  }

  return { ok: true, items: selected, diagnostics };
}

/**
 * Defense-in-depth integrity check: the items that will be rendered into the
 * episode must be exactly the analyzed source items — same count, same ids, same
 * order, and byte-for-byte identical Japanese source/answer text. Any deviation
 * means the pipeline invented, rewrote, omitted, duplicated, or reordered source
 * content and must fail closed.
 */
function assertSourceBoundIntegrity(finalItems, analyzedItems) {
  const finals = Array.isArray(finalItems) ? finalItems : [];
  const sources = Array.isArray(analyzedItems) ? analyzedItems : [];

  if (finals.length !== sources.length) {
    return {
      ok: false,
      diagnostics: [`source_bound_item_count_changed expected=${sources.length} actual=${finals.length}`]
    };
  }

  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index] || {};
    const final = finals[index] || {};
    const sourceId = String(source.id || "");
    const finalId = String(final.id || "");

    if (sourceId !== finalId) {
      return { ok: false, diagnostics: [`source_bound_order_mismatch_at_position=${index + 1}`] };
    }
    if (String(source.sourcePromptJa || "") !== String(final.sourcePromptJa || "")) {
      return { ok: false, diagnostics: [`source_bound_source_text_altered_at_position=${index + 1}`] };
    }
    if (String(source.answerJa || "") !== String(final.answerJa || "")) {
      return { ok: false, diagnostics: [`source_bound_answer_text_altered_at_position=${index + 1}`] };
    }
  }

  return { ok: true, diagnostics: [] };
}

/**
 * Post-build integrity check for source-bound mode: the rendered episode
 * practice steps must carry the analyzed source/answer text EXACTLY — no
 * trimming, whitespace collapse, or other normalization. Any drift means the
 * episode builder mutated source content and must fail closed.
 */
function assertEpisodeSourceTextPreserved(episode, analyzedItems) {
  const sources = Array.isArray(analyzedItems) ? analyzedItems : [];
  const sections = episode && Array.isArray(episode.sections) ? episode.sections : [];
  const practiceSection = sections.find((section) => section && section.type === "transformation_practice");

  if (!practiceSection || !Array.isArray(practiceSection.steps)) {
    return { ok: false, diagnostics: ["episode_missing_transformation_practice_section"] };
  }

  const stepById = new Map();
  for (const step of practiceSection.steps) {
    if (step && typeof step.id === "string") {
      stepById.set(step.id, step);
    }
  }

  for (let index = 0; index < sources.length; index += 1) {
    const item = sources[index] || {};
    const base = `tp-item-${index + 1}`;
    const sourceStep = stepById.get(`${base}-source`);
    const clearStep = stepById.get(`${base}-answer-clear`);
    const naturalStep = stepById.get(`${base}-answer-natural`);

    if (!sourceStep || String(sourceStep.text || "") !== String(item.sourcePromptJa || "")) {
      return { ok: false, diagnostics: [`episode_source_text_drift_at_position=${index + 1}`] };
    }
    if (!clearStep || String(clearStep.text || "") !== String(item.answerJa || "")) {
      return { ok: false, diagnostics: [`episode_answer_clear_drift_at_position=${index + 1}`] };
    }
    if (!naturalStep || String(naturalStep.text || "") !== String(item.answerJa || "")) {
      return { ok: false, diagnostics: [`episode_answer_natural_drift_at_position=${index + 1}`] };
    }
  }

  return { ok: true, diagnostics: [] };
}

module.exports = {
  validateTransformationDrillOutputShape,
  validateTransformationDrillItems,
  validateSourceBoundSections,
  validateSourceBoundDrillItems,
  assertSourceBoundIntegrity,
  assertEpisodeSourceTextPreserved
};
