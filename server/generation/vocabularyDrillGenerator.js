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
const {
  isAllowedVocabularyWordJa,
  normalizeVocabularyTermForComparison,
  containsJapaneseCharacters,
  containsLatinLetters
} = require("./japaneseTextPolicy");
const { extractDistinctLatinSegmentsFromVocabularyItem } = require("./latinPronunciationSegments");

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
      // genericity-check: allow -- JSON parser escape sequence detection
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      // genericity-check: allow -- JSON parser string boundary detection
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    // genericity-check: allow -- JSON parser string start detection
    if (ch === '"') {
      inString = true;
      continue;
    }

    // genericity-check: allow -- JSON parser depth tracking for object nesting
    if (ch === "{") {
      depth += 1;
      continue;
    }

    // genericity-check: allow -- JSON parser depth tracking for object closing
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
  const sec = Number(targetDurationSec);
  if (Number.isFinite(sec) && sec <= 180) {
    return { durationLabel: "3m", practice: 4 };
  }
  if (Number.isFinite(sec) && sec <= 300) {
    return { durationLabel: "5m", practice: 7 };
  }
  return { durationLabel: "7m", practice: 10 };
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
      normalizedTerm: term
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
  const requestedSet = new Set(requested.map((entry) => entry.normalizedTerm));
  const seen = new Set();

  for (const item of sourceItems) {
    const generated = normalizeJapaneseTerm(item && item.wordJa);
    if (!generated) {
      return { valid: false, reason: "generated item missing wordJa for requested-term preservation" };
    }
    if (!requestedSet.has(generated)) {
      return { valid: false, reason: `generated item term not in manual list: ${generated}` };
    }
    seen.add(generated);
  }

  for (const expected of requestedSet) {
    if (!seen.has(expected)) {
      return { valid: false, reason: `missing requested manual term: ${expected}` };
    }
  }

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
      reason: `only ${relevantItemCount}/${sourceItems.length} items contain topic tokens from "${requestedTopic}"`
    };
}

function resolveVocabularyEpisodeMetadata(requestedTopic, contentSource) {
  const normalizedTopic = String(requestedTopic || "").trim();
  const normalizedSource = String(contentSource || "").trim().toLowerCase();
  const topicContainsJapanese = containsJapaneseCharacters(normalizedTopic);
  const topicContainsLatin = containsLatinLetters(normalizedTopic);

  // genericity-check: allow -- infrastructure literal per genericity policy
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
    // genericity-check: allow -- infrastructure literal per genericity policy
    "fullReadingCorrect",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "latinPronunciationsCorrect",
    "pronunciationsConsistent",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "meaningAccurate",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "collocationNatural",
    "exampleUsesIntendedSense",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "exampleMeaningAligned",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "naturalJapanese",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "learnerLevelAppropriate"
  ];

  // genericity-check: allow -- infrastructure literal per genericity policy
  if (source === "manual_vocabulary_list") {
    // genericity-check: allow -- infrastructure literal per genericity policy
    // genericity-check: allow -- infrastructure literal per genericity policy
    return [...common, "requestedTermPreserved"];
  }

  // genericity-check: allow -- infrastructure literal per genericity policy
  // genericity-check: allow -- infrastructure literal per genericity policy
  return [...common, "topicRelevant"];
}

const vocabularyReviewRunner = createReviewRunner({
  reviewerMethod: "reviewVocabularyDrill",
  promptBuilder: (context, items) => buildVocabularyReviewPrompt(context, items),
  requiredChecks: resolveVocabularyRequiredChecks,
  maxReviewAttempts: 3,
  unavailableErrorCode: ERROR_CODES.VOCABULARY_DRILL_REVIEWER_UNAVAILABLE,
  mockMaker: buildMockReviewAllValid,
  forbiddenReviewFields: [
    "wordJa",
    "readingKana",
    "pronunciations",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "meaningEn",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "collocationJa",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "collocationMeaningEn",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "exampleJa",
    // genericity-check: allow -- infrastructure literal per genericity policy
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

    let manualEntries = [];
    if (contentSource === "manual_vocabulary_list") {
      const parsedTerms = parseManualVocabularyList(vocabularyTermsRaw);
      const duplicateTerms = findDuplicateTerms(parsedTerms);

      const manualTermValidation = validateManualRequestedTerms(parsedTerms);
      if (!manualTermValidation.valid) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: [
            // genericity-check: allow -- infrastructure literal per genericity policy
            "manual vocabulary list contains unsupported terms",
            ...manualTermValidation.invalidTerms.map((term) => `unsupported_term=${term}`)
          ]
        };
      }

      manualEntries = dedupeManualEntries(parsedTerms);

      if (!manualEntries.length) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          // genericity-check: allow -- infrastructure literal per genericity policy
          diagnostics: ["vocabulary_terms_parse_error", "manual vocabulary list is empty"]
        };
      }

      if (duplicateTerms.length > 0) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: [
            // genericity-check: allow -- infrastructure literal per genericity policy
            "manual list contains duplicate terms",
            ...duplicateTerms.map((term) => `duplicate_term=${term}`)
          ]
        };
      }

      if (manualEntries.length > requiredItemCount) {
        return {
          ok: false,
          errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
          diagnostics: [
            `manual list exceeds ${profile.durationLabel} capacity (${requiredItemCount} items)`,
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
    // genericity-check: allow -- infrastructure literal per genericity policy
    let lastFailureDiagnostics = ["vocabulary generation failed"];

    for (let attempt = 1; attempt <= generationAttempts; attempt += 1) {
      let generatedItems = [];
      let topicRelevanceWarning = null;

      if (generationMode === "mock") {
        const seedEntries = contentSource === "manual_vocabulary_list"
          ? manualEntries
          : Array.from({ length: requiredItemCount }, (_, index) => ({
            requestedTermJa: `иЄћеЅ™${index + 1}`,
            providedMeaningEn: `vocabulary ${index + 1}`,
            normalizedTerm: `иЄћеЅ™${index + 1}`
          }));

        const mockReadings = [
          // genericity-check: allow -- infrastructure literal per genericity policy
          "ごい",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "がくせい",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "ずっと",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "さまざま",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "たいせつ",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "あります",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "できます",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "ほしい",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "つきあう",
          // genericity-check: allow -- infrastructure literal per genericity policy
          "のぞみ"
        ];

        generatedItems = seedEntries.map((entry, index) => {
          const wordJa = String(entry.requestedTermJa || "").trim();
          const meaningEnBase = String(entry.providedMeaningEn || "").trim();
          // All English-only fields must not embed Japanese text вЂ” use index-based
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
          targetDurationSec,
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
          return {
            ok: false,
            errorCode: ERROR_CODES.VOCABULARY_DRILL_GENERATION_INVALID,
            diagnostics: [
              "provider_error",
              String((error && error.message) || "unknown provider error")
            ]
          };
        }

        let parsed = null;
        try {
          parsed = parseVocabularyGenerationJson(providerResult && providerResult.rawOutput);
        } catch (parseError) {
          const raw = String(providerResult && providerResult.rawOutput || "").trim();
          lastFailureDiagnostics = [
            `attempt ${attempt}: ${String((parseError && parseError.message) || "provider output parse invalid")}`,
            raw ? `raw_sample=${raw.slice(0, 220)}` : "raw_sample=<empty>"
          ];
          continue;
        }

        generatedItems = Array.isArray(parsed && parsed.items) ? parsed.items : [];
      }

      const shape = validateVocabularyDrillItems(generatedItems);
      if (!shape.valid) {
        lastFailureDiagnostics = [
          `attempt ${attempt}: structural validation failed`,
          ...(shape.diagnostics || [])
        ];
        continue;
      }

      if (contentSource === "manual_vocabulary_list") {
        const preservationCheck = validateManualTermPreservation(shape.items, manualEntries);
        if (!preservationCheck.valid) {
          lastFailureDiagnostics = [
            `attempt ${attempt}: requested terms not preserved`,
            preservationCheck.reason
          ];
          continue;
        }
      } else if (shape.items.length !== requiredItemCount) {
        lastFailureDiagnostics = [
          `attempt ${attempt}: expected ${requiredItemCount} items, got ${shape.items.length}`
        ];
        continue;
      }

      const reviewContext = {
        source: contentSource,
        learnerLevel,
        topic: effectiveTopic,
        requestedTerms: manualEntries.map((entry) => entry.requestedTermJa)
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
        // regenerate candidates on next attempt.
        const rejectedIds = (reviewResult.reviews || [])
          .filter((r) => r && !r.valid)
          .map((r) => `${r.id}:${r.reason || "rejected"}`);
        lastFailureDiagnostics = [
          `attempt ${attempt}: ${reviewResult.reason || "review rejected items"}`,
          ...(rejectedIds.length > 0 ? [`rejected_items=${rejectedIds.join(",")}`] : []),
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
          // genericity-check: allow -- infrastructure literal per genericity policy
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
  resolveItemProfile
};
