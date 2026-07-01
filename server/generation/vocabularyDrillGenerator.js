"use strict";

const { buildVocabularyGenerationPrompt } = require("./vocabularyDrillPromptBuilder");
const { buildVocabularyDrillEpisode } = require("./vocabularyDrillEpisodeBuilder");
const { validateVocabularyDrillItems } = require("./vocabularyDrillStructuredValidator");
const {
  buildVocabularyReviewPrompt,
  buildMockReviewAllValid
} = require("./vocabularyDrillLinguisticReviewer");
const {
  parseManualVocabularyList,
  findDuplicateTerms
} = require("./vocabularyListParser");
const { stripMarkdownFence } = require("./providerAdapter");
const { createReviewRunner } = require("./itemReviewPipeline");
const { ERROR_CODES } = require("./constants");
const { MANUAL_VOCABULARY_MAX_TERMS } = require("./generatorCompatibilityProfiles");
const {
  isAllowedVocabularyWordJa,
  normalizeVocabularyTermForComparison,
  containsJapaneseCharacters,
  containsLatinLetters
} = require("./japaneseTextPolicy");
const { extractDistinctLatinSegmentsFromVocabularyItem } = require("./latinPronunciationSegments");
const { VOCABULARY_CORE_ITEM_COUNT } = require("./drillCoreProfiles");

// Allowlist shape for a provider-supplied error code that is safe to surface in
// a public diagnostic: an uppercase, underscore-delimited identifier. Anything
// else (free-form provider messages, punctuation, mixed case, oversized values)
// is rejected so no raw provider text can leak through the transport path.
const SAFE_PROVIDER_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

function resolveSafeProviderErrorCode(error) {
  const candidate = String((error && (error.errorCode || error.code)) || "").trim();
  return SAFE_PROVIDER_ERROR_CODE.test(candidate) ? candidate : null;
}

function extractFirstJsonObject(text) {
  const source = String(text || "");
  const startIndex = source.indexOf("{");
  if (startIndex < 0) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = startIndex; index < source.length; index += 1) {
    const ch = source[index];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      depth += 1;
      continue;
    }

    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIndex, index + 1);
      }
    }
  }

  return null;
}

function parseVocabularyGenerationJson(rawOutput) {
  const normalized = stripMarkdownFence(String(rawOutput || "")).trim();
  if (!normalized) {
    throw new Error("empty provider response");
  }

  try {
    return JSON.parse(normalized);
  } catch (_error) {
    const extracted = extractFirstJsonObject(normalized);
    if (!extracted) {
      throw new Error("non-json provider response");
    }
    return JSON.parse(extracted);
  }
}

function resolveItemProfile(targetDurationSec) {
  // Stage 4: the unique core set is stable and independent of targetDurationSec.
  // Manual vocabulary lists always preserve every supplied term; for free-topic
  // generation the core item count is fixed. Playback duration is scaled
  // downstream by the deterministic budgeter, never by inventing more terms.
  const sec = Number(targetDurationSec);
  const durationLabel = Number.isFinite(sec) && sec <= 180
    ? "3m"
    : (Number.isFinite(sec) && sec <= 300 ? "5m" : "7m");
  return { durationLabel, practice: VOCABULARY_CORE_ITEM_COUNT };
}

function normalizeJapaneseTerm(value) {
  return normalizeVocabularyTermForComparison(value);
}

function dedupeManualEntries(entries) {
  const source = Array.isArray(entries) ? entries : [];
  const seen = new Set();
  const unique = [];
  for (const entry of source) {
    const term = normalizeJapaneseTerm(entry && entry.requestedTermJa);
    if (!term || seen.has(term)) {
      continue;
    }
    seen.add(term);
    unique.push({
      requestedTermJa: String(entry.requestedTermJa || "").trim(),
      providedMeaningEn: entry.providedMeaningEn == null ? null : String(entry.providedMeaningEn).trim() || null,
      normalizedTerm: term,
      mode: entry.mode === "requested_concept" ? "requested_concept" : "exact_term"
    });
  }
  return unique;
}

function validateManualRequestedTerms(entries) {
  const source = Array.isArray(entries) ? entries : [];
  const invalidTerms = [];
  for (const entry of source) {
    const term = String(entry && entry.requestedTermJa || "").trim();
    if (!term) {
      continue;
    }
    if (!isAllowedVocabularyWordJa(term)) {
      invalidTerms.push(term);
    }
  }
  return {
    valid: invalidTerms.length === 0,
    invalidTerms
  };
}

function validateManualTermPreservation(items, requestedEntries) {
  const sourceItems = Array.isArray(items) ? items : [];
  const requested = Array.isArray(requestedEntries) ? requestedEntries : [];

  // Manual mode is exact: the generated items must reproduce the requested terms
  // one-for-one, in order, with no duplicates, no missing terms, and no extra
  // terms. A Set-based comparison (the previous approach) silently accepted
  // reordered or duplicated provider output, so we compare positionally instead.
  if (sourceItems.length !== requested.length) {
    return {
      valid: false,
      reason: `manual_item_count_mismatch expected=${requested.length} actual=${sourceItems.length}`
    };
  }

  // Duplicate detection is a SEPARATE deterministic operation from exact-term
  // preservation. It intentionally uses the shared comparison-normalization so
  // two generated items that differ only by structural whitespace/case still
  // collide. Exact-term preservation below NEVER relies on this normalization.
  const seen = new Set();

  for (let index = 0; index < sourceItems.length; index += 1) {
    const rawWordJa = sourceItems[index] && sourceItems[index].wordJa;
    // Fail closed on any non-string wordJa BEFORE normalization. A non-string
    // value must never be coerced (e.g. through String(...)) into a lexically
    // valid term. This guards both exact_term and requested_concept binding.
    if (typeof rawWordJa !== "string") {
      return {
        valid: false,
        reason: `manual_item_missing_word_at_position=${index + 1}`
      };
    }
    const normalizedForDuplicate = normalizeJapaneseTerm(rawWordJa);
    if (!normalizedForDuplicate) {
      return {
        valid: false,
        reason: `manual_item_missing_word_at_position=${index + 1}`
      };
    }
    // No duplicate generated terms (deterministic, normalization-based).
    if (seen.has(normalizedForDuplicate)) {
      return { valid: false, reason: `manual_term_duplicate_at_position=${index + 1}` };
    }
    seen.add(normalizedForDuplicate);

    // exact_term: the generated wordJa must equal the canonical requested value
    // BYTE-IDENTICALLY. No case folding, no whitespace removal, no punctuation or
    // hyphen normalization, no Unicode compatibility normalization, and no trim of
    // the generated value. The canonical value (requestedTermJa) is the immutable
    // value established by the ordered planner/adapter contract.
    //
    // requested_concept: the generator realizes the concept as a Japanese item, so
    // the generated wordJa is NOT required to equal the (non-Japanese) concept —
    // only count and order are bound here; meaning alignment is the reviewer's job.
    if (requested[index].mode !== "requested_concept") {
      const canonical = requested[index].requestedTermJa;
      if (rawWordJa !== canonical) {
        return {
          valid: false,
          reason: `manual_term_order_mismatch_at_position=${index + 1}`
        };
      }
    }
  }

  // With an equal count, an exact byte-identical positional match for every
  // exact_term, and no normalized duplicates, every requested exact term is
  // preserved exactly once in order and no unexpected exact term exists.
  return { valid: true };
}

function validateFreeTopicContentRelevance(items, requestedTopic) {
  const sourceItems = Array.isArray(items) ? items : [];
  const topic = String(requestedTopic || "").trim().toLowerCase();
  
  // Tokenize topic - split on whitespace and remove short tokens (1-2 chars)
  const topicTokens = topic
    .split(/\s+/)
    .map((t) => t.toLowerCase().replace(/[^a-z]/g, ""))
    .filter((t) => t.length > 2);
  
  if (topicTokens.length === 0 || sourceItems.length === 0) {
    return { valid: true };  // Can't determine relevance; proceed
  }

  // For each item, check if it contains ANY topic token in English fields
  let relevantItemCount = 0;
  for (const item of sourceItems) {
    const engText = [
      String(item && item.meaningEn || ""),
      String(item && item.collocationMeaningEn || ""),
      String(item && item.exampleEn || "")
    ]
      .join(" ")
      .toLowerCase()
      .replace(/[^a-z\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 0);

    const hasTopicToken = topicTokens.some((token) => {
      return engText.some((word) => word === token);
    });
    if (hasTopicToken) {
      relevantItemCount += 1;
    }
  }

  // Fallback lexical guard: reject only when there is zero topic-token overlap.
  // Semantic topicality should primarily come from the reviewer and prompt.
  const relevanceThreshold = 1;
  return relevantItemCount >= relevanceThreshold
    ? { valid: true }
    : {
      valid: false,
      reason: `topic_relevance_lexical relevant=${relevantItemCount} total=${sourceItems.length}`
    };
}

function resolveVocabularyEpisodeMetadata(requestedTopic, contentSource) {
  const normalizedTopic = String(requestedTopic || "").trim();
  const normalizedSource = String(contentSource || "").trim().toLowerCase();
  const topicContainsJapanese = containsJapaneseCharacters(normalizedTopic);
  const topicContainsLatin = containsLatinLetters(normalizedTopic);

  if (normalizedSource === "manual_vocabulary_list") {
    return {
      title: "Vocabulary Drill",
      focusEn: "Review and practise your selected vocabulary items.",
      focusJa: "選んだ語彙を練習します。"
    };
  }

  // For focusEn, ensure only English text is used (no Japanese characters).
  // If topic contains Japanese, always use a generic English phrase.
  let englishTopicForFocus = normalizedTopic;
  if (normalizedTopic && topicContainsJapanese) {
    englishTopicForFocus = "this topic";
  }

  return {
    title: normalizedTopic ? `Vocabulary Drill: ${normalizedTopic}` : "Vocabulary Drill",
    focusEn: englishTopicForFocus
      ? `Learn and practise useful vocabulary for ${englishTopicForFocus}.`
      : "Learn and practise useful vocabulary.",
    focusJa: (normalizedTopic && topicContainsJapanese && !topicContainsLatin)
      ? `「${normalizedTopic}」に関する語彙を練習します。`
      : "このテーマに関する語彙を練習します。"
  };
}

function resolveVocabularyRequiredChecks(context) {
  const source = String((context && context.source) || "").trim().toLowerCase();
  const common = [
    "fullReadingCorrect",
    "latinPronunciationsCorrect",
    "pronunciationsConsistent",
    "meaningAccurate",
    "collocationNatural",
    "exampleUsesIntendedSense",
    "exampleMeaningAligned",
    "naturalJapanese",
    "learnerLevelAppropriate"
  ];

  // Manual-list items require a mode-specific check (exactTermPreserved or
  // requestedConceptAligned) applied per item via perItemRequiredChecks, so no
  // uniform manual-list check is added here. Free-topic items uniformly require
  // topical relevance.
  if (source === "manual_vocabulary_list") {
    return [...common];
  }

  return [...common, "topicRelevant"];
}

// Per-item required review check for manual-list items. exact_term items must be
// judged with exactTermPreserved; requested_concept items with
// requestedConceptAligned. The other mode's check is never required for an item.
function resolveVocabularyPerItemChecks(item, index, context) {
  const source = String((context && context.source) || "").trim().toLowerCase();
  if (source !== "manual_vocabulary_list") {
    return [];
  }
  const modes = Array.isArray(context && context.itemModes) ? context.itemModes : [];
  return modes[index] === "requested_concept"
    ? ["requestedConceptAligned"]
    : ["exactTermPreserved"];
}

// Exact, closed set of review checks allowed for a vocabulary item. The nine
// common checks always apply; the tenth check is mode/source specific:
//   - free_topic        -> topicRelevant
//   - exact_term        -> exactTermPreserved
//   - requested_concept -> requestedConceptAligned
// Declaring the exact set lets the review pipeline reject the wrong mode's check
// (e.g. exactTermPreserved on a requested_concept item), reject an item carrying
// both mode checks, and reject any unknown check key — all fail closed.
const VOCABULARY_COMMON_CHECKS = [
  "fullReadingCorrect",
  "latinPronunciationsCorrect",
  "pronunciationsConsistent",
  "meaningAccurate",
  "collocationNatural",
  "exampleUsesIntendedSense",
  "exampleMeaningAligned",
  "naturalJapanese",
  "learnerLevelAppropriate"
];

function resolveVocabularyStrictChecks(item, index, context) {
  const source = String((context && context.source) || "").trim().toLowerCase();
  if (source === "manual_vocabulary_list") {
    const modes = Array.isArray(context && context.itemModes) ? context.itemModes : [];
    const modeCheck = modes[index] === "requested_concept"
      ? "requestedConceptAligned"
      : "exactTermPreserved";
    return [...VOCABULARY_COMMON_CHECKS, modeCheck];
  }
  return [...VOCABULARY_COMMON_CHECKS, "topicRelevant"];
}

const vocabularyReviewRunner = createReviewRunner({
  reviewerMethod: "reviewVocabularyDrill",
  promptBuilder: (context, items) => buildVocabularyReviewPrompt(context, items),
  requiredChecks: resolveVocabularyRequiredChecks,
  perItemRequiredChecks: resolveVocabularyPerItemChecks,
  perItemStrictChecks: resolveVocabularyStrictChecks,
  maxReviewAttempts: 3,
  unavailableErrorCode: ERROR_CODES.VOCABULARY_DRILL_REVIEWER_UNAVAILABLE,
  mockMaker: buildMockReviewAllValid,
  forbiddenReviewFields: [
    "wordJa",
    "readingKana",
    "pronunciations",
    "meaningEn",
    "collocationJa",
    "collocationMeaningEn",
    "exampleJa",
    "exampleEn"
  ]
});

function createVocabularyDrillGenerator(env, options) {
  const mode = (env && env.GENERATION_MODE || "mock").toLowerCase();
  const adapter = options && options.adapter;

  async function generate(input) {
    const source = input && typeof input === "object" ? input : {};
    const requestedTopic = String(source.topic || "").trim();
    const learnerLevel = String(source.learnerLevel || "intermediate").trim();
    const targetDurationSec = Number(source.targetDurationSec || 300);
    const contentSource = String(source.contentSource || "free_topic").trim();
    const vocabularyTermsRaw = String(source.vocabularyTerms || "").trim();
    const generationMode = mode;
    const profile = resolveItemProfile(targetDurationSec);
    const requiredItemCount = profile.practice;
    const effectiveTopic = requestedTopic;

    const rawItemModes = source.vocabularyItemModes;
    const hasItemModes = rawItemModes !== undefined && rawItemModes !== null;
    const itemModes = Array.isArray(rawItemModes) ? rawItemModes : [];

    // free_topic must never carry per-item mode metadata. A non-empty modes
    // array on the free-topic path is a contract violation and fails closed
    // rather than being silently ignored.
    if (contentSource !== "manual_vocabulary_list" && hasItemModes) {
      if (!Array.isArray(rawItemModes) || rawItemModes.length !== 0) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: ["vocabulary_item_modes_unexpected_for_free_topic"]
        };
      }
    }

    let manualEntries = [];
    if (contentSource === "manual_vocabulary_list") {
      const parsedRaw = parseManualVocabularyList(vocabularyTermsRaw);
      // vocabularyItemModes is REQUIRED for a manual list and must align 1:1 with
      // the parsed term lines. A missing, non-array, misaligned, or
      // unknown-valued modes array fails closed; missing entries are NEVER
      // silently defaulted to exact_term, so requested_concept items can never be
      // downgraded.
      const validModeValues = new Set(["exact_term", "requested_concept"]);
      if (
        !hasItemModes
        || !Array.isArray(rawItemModes)
        || rawItemModes.length !== parsedRaw.length
        || !rawItemModes.every((mode) => validModeValues.has(mode))
      ) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: [
            "vocabulary_item_modes_invalid",
            `expected_modes=${parsedRaw.length}`,
            `received_modes=${Array.isArray(rawItemModes) ? rawItemModes.length : 0}`
          ]
        };
      }
      const parsedTerms = parsedRaw
        .map((entry, index) => ({
          ...entry,
          mode: itemModes[index] === "requested_concept" ? "requested_concept" : "exact_term"
        }));
      // Only exact lexical terms are validated as Japanese forms; requested
      // concepts are non-Japanese glosses that the generator will realize as
      // Japanese vocabulary, so they are intentionally exempt from this check.
      const exactTerms = parsedTerms.filter((entry) => entry.mode === "exact_term");
      const duplicateTerms = findDuplicateTerms(parsedTerms);

      const manualTermValidation = validateManualRequestedTerms(exactTerms);
      if (!manualTermValidation.valid) {
        // Diagnostics never echo the raw supplied terms; only a safe count is
        // surfaced so unsupported exact terms are not leaked into metadata.
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: [
            "manual vocabulary list contains unsupported terms",
            `unsupported_term_count=${manualTermValidation.invalidTerms.length}`
          ]
        };
      }

      manualEntries = dedupeManualEntries(parsedTerms);

      if (!manualEntries.length) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: ["vocabulary_terms_parse_error", "manual vocabulary list is empty"]
        };
      }

      if (duplicateTerms.length > 0) {
        // Diagnostics never echo the raw duplicate terms; only a safe count is
        // surfaced.
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: [
            "manual list contains duplicate terms",
            `duplicate_term_count=${duplicateTerms.length}`
          ]
        };
      }

      if (manualEntries.length > MANUAL_VOCABULARY_MAX_TERMS) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: [
            `manual list exceeds maximum supported size (${MANUAL_VOCABULARY_MAX_TERMS} terms)`,
            `provided_terms=${manualEntries.length}`
          ]
        };
      }
    }

    if (generationMode !== "mock" && (!adapter || typeof adapter.generatePass1 !== "function")) {
      return {
        ok: false,
        errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
        diagnostics: ["generation_provider_unavailable"]
      };
    }

    const generationAttempts = generationMode === "mock" ? 1 : 3;
    let finalItems = null;
    let lastFailureDiagnostics = ["vocabulary generation failed"];

    for (let attempt = 1; attempt <= generationAttempts; attempt += 1) {
      let generatedItems = [];
      let topicRelevanceWarning = null;

      if (generationMode === "mock") {
        const seedEntries = contentSource === "manual_vocabulary_list"
          ? manualEntries
          : Array.from({ length: requiredItemCount }, (_, index) => ({
            requestedTermJa: `語彙${index + 1}`,
            providedMeaningEn: `vocabulary ${index + 1}`,
            normalizedTerm: `語彙${index + 1}`
          }));

        const mockReadings = [
          "ごい",
          "がくせい",
          "ずっと",
          "さまざま",
          "たいせつ",
          "あります",
          "できます",
          "ほしい",
          "つきあう",
          "のぞみ"
        ];

        generatedItems = seedEntries.map((entry, index) => {
          // Requested concepts are realized as Japanese vocabulary; exact terms
          // are preserved verbatim. The mock produces deterministic Japanese for
          // concepts so the concept gloss never leaks into wordJa.
          const wordJa = entry.mode === "requested_concept"
            ? `語彙${index + 1}`
            : String(entry.requestedTermJa || "").trim();
          const meaningEnBase = String(entry.providedMeaningEn || "").trim();
          // All English-only fields must not embed Japanese text — use index-based
          // English labels instead so structural validation passes in mock mode.
          const meaningEn = meaningEnBase || `word ${index + 1}`;
          const collocationMeaningEn = `use word ${index + 1} in context.`;
          const exampleEn = `I practise using word ${index + 1} in a sentence.`;
          const readingKana = mockReadings[index % mockReadings.length];
          const baseItem = {
            id: `item-${index + 1}`,
            wordJa,
            readingKana,
            meaningEn,
            collocationJa: `${wordJa}を使う。`,
            collocationMeaningEn,
            exampleJa: `毎日${wordJa}を使って勉強する。`,
            exampleEn
          };
          const pronunciations = extractDistinctLatinSegmentsFromVocabularyItem(baseItem)
            .map((segment) => ({
              surface: segment.surface,
              readingKana
            }));
          return {
            ...baseItem,
            pronunciations
          };
        });
      } else {
        const prompt = buildVocabularyGenerationPrompt({
          source: contentSource,
          learnerLevel,
          topic: effectiveTopic,
          requiredItemCount: contentSource === "manual_vocabulary_list" ? manualEntries.length : requiredItemCount,
          manualTerms: manualEntries
        });

        let providerResult = null;
        try {
          providerResult = await adapter.generatePass1({
            prompt,
            input: {
              requestedTopic,
              topic: requestedTopic,
              contentSource,
              requiredItemCount
            }
          });
        } catch (error) {
          // Sanitize provider transport failures. The exception object is used
          // only to derive an allowlisted, structurally-safe provider code (if
          // present); its message/stack/body are never serialized, returned, or
          // logged from this path.
          const safeProviderCode = resolveSafeProviderErrorCode(error);
          return {
            ok: false,
            errorCode: safeProviderCode || ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
            diagnostics: [
              "vocabulary_provider_transport_error",
              `attempt=${attempt}`,
              ...(safeProviderCode ? [`provider_code=${safeProviderCode}`] : [])
            ]
          };
        }

        let parsed = null;
        try {
          parsed = parseVocabularyGenerationJson(providerResult && providerResult.rawOutput);
        } catch (parseError) {
          const raw = String(providerResult && providerResult.rawOutput || "");
          lastFailureDiagnostics = [
            "vocabulary_provider_parse_error",
            `attempt=${attempt}`,
            `output_length=${raw.length}`
          ];
          continue;
        }

        generatedItems = Array.isArray(parsed && parsed.items) ? parsed.items : [];
      }

      // Manual mode: bind requested terms against the ORIGINAL provider items
      // BEFORE any structural validator trims/normalizes/reconstructs wordJa.
      // Exact-term identity is compared byte-for-byte on raw provider values, so
      // structural trimming can never mask a mismatch. This deterministic
      // binding fails closed before structural review and before linguistic
      // review; the reviewer cannot override it.
      if (contentSource === "manual_vocabulary_list") {
        const rawBinding = validateManualTermPreservation(generatedItems, manualEntries);
        if (!rawBinding.valid) {
          lastFailureDiagnostics = [
            "vocabulary_manual_binding_failed",
            `attempt=${attempt}`,
            rawBinding.reason
          ];
          continue;
        }
      }

      const shape = validateVocabularyDrillItems(generatedItems);
      if (!shape.valid) {
        lastFailureDiagnostics = [
          "vocabulary_structural_validation_failed",
          `attempt=${attempt}`,
          ...(shape.diagnostics || [])
        ];
        continue;
      }

      if (contentSource !== "manual_vocabulary_list" && shape.items.length !== requiredItemCount) {
        lastFailureDiagnostics = [
          "vocabulary_item_count_mismatch",
          `expected=${requiredItemCount}`,
          `actual=${shape.items.length}`
        ];
        continue;
      }

      const reviewContext = {
        source: contentSource,
        learnerLevel,
        topic: effectiveTopic,
        // Aligned 1:1 with the generated items (and with manualEntries) so the
        // reviewer can apply a mode-specific check per item and see each item's
        // original requested value and mode.
        itemModes: manualEntries.map((entry) => entry.mode),
        requestedItems: manualEntries.map((entry) => ({
          requestedValue: entry.requestedTermJa,
          mode: entry.mode
        })),
        requestedTerms: manualEntries.map((entry) => entry.requestedTermJa),
        requestedConcepts: manualEntries
          .filter((entry) => entry.mode === "requested_concept")
          .map((entry) => entry.requestedTermJa)
      };

      const reviewResult = await vocabularyReviewRunner(adapter, shape.items, reviewContext, generationMode);
      if (!reviewResult.ok) {
        if (reviewResult.errorCode) {
          return {
            ok: false,
            errorCode: reviewResult.errorCode,
            diagnostics: reviewResult.diagnostics || ["review_failed"]
          };
        }

        // Candidate rejection or malformed review response after retries:
        // regenerate candidates on next attempt. Provider-controlled item IDs
        // are used privately to bind the review responses, but are mapped to
        // numeric generated-item positions before any public diagnostic. Raw
        // review IDs, free-form reviewer reasons, and any source/generated
        // content are never echoed here. Unknown/duplicate review IDs already
        // fail closed through the review contract.
        const idToPosition = new Map(
          shape.items.map((item, itemIndex) => [item && item.id, itemIndex + 1])
        );
        const rejectedPositions = (reviewResult.reviews || [])
          .filter((r) => r && !r.valid)
          .map((r) => idToPosition.get(r && r.id))
          .filter((position) => Number.isInteger(position));
        lastFailureDiagnostics = [
          "vocabulary_review_rejected",
          `attempt=${attempt}`,
          `rejected_count=${rejectedPositions.length}`,
          ...rejectedPositions.map((position) => `vocabulary_review_rejected_at_position=${position}`),
          ...(reviewResult.diagnostics || [])
        ];
        continue;
      }

      // For free_topic, validate that content actually relates to the requested topic
      if (contentSource === "free_topic") {
        const topicRelevance = validateFreeTopicContentRelevance(shape.items, effectiveTopic);
        if (!topicRelevance.valid) {
          // Keep lexical relevance as advisory; semantic relevance should come
          // from reviewer judgment and prompt quality.
          topicRelevanceWarning = topicRelevance.reason;
        }
      }

      finalItems = shape.items;
      lastFailureDiagnostics = reviewResult.diagnostics || [];
      if (topicRelevanceWarning) {
        lastFailureDiagnostics = [
          ...lastFailureDiagnostics,
          "topic_relevance_lexical_warning",
          topicRelevanceWarning
        ];
      }
      break;
    }

    if (!Array.isArray(finalItems)) {
      return {
        ok: false,
        errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
        diagnostics: [
          `generation_failed_after_${generationAttempts}_attempts`,
          ...lastFailureDiagnostics
        ]
      };
    }

    const episodeMeta = resolveVocabularyEpisodeMetadata(effectiveTopic, contentSource);

    const episode = buildVocabularyDrillEpisode({
      items: finalItems,
      topic: effectiveTopic,
      title: episodeMeta.title,
      focusEn: episodeMeta.focusEn,
      focusJa: episodeMeta.focusJa
    });

    const diagnostics = [
      generationMode === "mock" ? "MOCK_VOCABULARY_DRILL" : "REAL_VOCABULARY_DRILL",
      `duration_profile=${profile.durationLabel}`,
      `item_count=${finalItems.length}`,
      ...lastFailureDiagnostics
    ];

    const conceptCount = manualEntries.filter((entry) => entry.mode === "requested_concept").length;
    if (conceptCount > 0) {
      diagnostics.push(`requested_concept_count=${conceptCount}`);
      // Provenance diagnostics are numeric-position based only. Neither the raw
      // requested value, the generated word, nor the provider-controlled item ID
      // is ever echoed into diagnostics, logs, or user-facing metadata; the
      // requested value stays in validated internal input and reviewer context
      // exclusively.
      manualEntries.forEach((entry, index) => {
        if (entry.mode === "requested_concept" && finalItems[index]) {
          diagnostics.push(`concept_realized_at_position=${index + 1}`);
        }
      });
    }

    if (contentSource === "manual_vocabulary_list" && manualEntries.length < requiredItemCount) {
      diagnostics.push(
        `manual_list_short_of_profile supplied=${manualEntries.length} expected=${requiredItemCount}`
      );
    }

    return {
      ok: true,
      episode,
      diagnostics
    };
  }

  return { generate };
}

module.exports = {
  createVocabularyDrillGenerator,
  parseVocabularyGenerationJson,
  validateManualTermPreservation,
  resolveItemProfile
};
