"use strict";

const { ERROR_CODES } = require("./constants");

const CONTENT_SOURCES = {
  TEXTBOOK_SCREENSHOT: "textbook_screenshot",
  MANUAL_GRAMMAR_POINT: "manual_grammar_point",
  FREE_TOPIC: "free_topic",
  MANUAL_VOCABULARY_LIST: "manual_vocabulary_list"
};

const PRACTICE_FORMATS = {
  AUTO: "auto",
  TRANSFORMATION_DRILL: "transformation_drill",
  PROGRESSIVE_SENTENCE_DRILL: "progressive_sentence_drill",
  DIALOGUE_PRACTICE: "dialogue_practice",
  VOCABULARY_DRILL: "vocabulary_drill",
  COMMON_PHRASE_DRILL: "common_phrase_drill",
  WORD_MASTERY_DRILL: "word_mastery_drill",
  CONTRAST_DRILL: "contrast_drill"
};

const LEGACY_GENERATION_FORMAT_MAP = {
  progressive_grammar_drill_real: {
    contentSource: CONTENT_SOURCES.MANUAL_GRAMMAR_POINT,
    practiceFormat: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL
  },
  podcast_drill_real: {
    contentSource: CONTENT_SOURCES.FREE_TOPIC,
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE
  },
  textbook_exercise_drill_real: {
    contentSource: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
    practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL
  }
};

const AUTO_RESOLUTION = {
  [CONTENT_SOURCES.TEXTBOOK_SCREENSHOT]: {
    practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
    recommendationReason: "Textbook screenshots currently support Transformation Drill."
  },
  [CONTENT_SOURCES.MANUAL_GRAMMAR_POINT]: {
    practiceFormat: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
    recommendationReason: "Manual grammar points are currently best served by progressive sentence practice."
  },
  [CONTENT_SOURCES.FREE_TOPIC]: {
    practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
    recommendationReason: "Free topics currently route to finalized dialogue practice."
  },
  [CONTENT_SOURCES.MANUAL_VOCABULARY_LIST]: {
    practiceFormat: PRACTICE_FORMATS.VOCABULARY_DRILL,
    recommendationReason: "Manual vocabulary lists are practised with Vocabulary Drill."
  }
};

const ROUTE_MAP = {
  [CONTENT_SOURCES.TEXTBOOK_SCREENSHOT]: {
    [PRACTICE_FORMATS.TRANSFORMATION_DRILL]: {
      canonicalEpisodeType: "transformation_drill",
      // genericity-check: allow -- infrastructure literal per genericity policy
      compatibilityGenerationFormat: "textbook_exercise_drill_real"
    }
  },
  [CONTENT_SOURCES.MANUAL_GRAMMAR_POINT]: {
    [PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL]: {
      canonicalEpisodeType: "progressive_grammar_drill",
      // genericity-check: allow -- infrastructure literal per genericity policy
      compatibilityGenerationFormat: "progressive_grammar_drill_real"
    }
  },
  [CONTENT_SOURCES.FREE_TOPIC]: {
    [PRACTICE_FORMATS.DIALOGUE_PRACTICE]: {
      canonicalEpisodeType: "dialogue_practice",
      // genericity-check: allow -- infrastructure literal per genericity policy
      compatibilityGenerationFormat: "podcast_drill_real"
    },
    [PRACTICE_FORMATS.VOCABULARY_DRILL]: {
      canonicalEpisodeType: "vocabulary_drill",
      compatibilityGenerationFormat: null
    }
  },
  [CONTENT_SOURCES.MANUAL_VOCABULARY_LIST]: {
    [PRACTICE_FORMATS.VOCABULARY_DRILL]: {
      canonicalEpisodeType: "vocabulary_drill",
      compatibilityGenerationFormat: null
    }
  }
};

const COMING_LATER_FORMATS = new Set([
  PRACTICE_FORMATS.COMMON_PHRASE_DRILL,
  PRACTICE_FORMATS.WORD_MASTERY_DRILL,
  PRACTICE_FORMATS.CONTRAST_DRILL
]);

function normalizeOptionalString(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

function normalizeLower(value) {
  return normalizeOptionalString(value).toLowerCase();
}

function isTextbookRequestLike(body) {
  const source = body && typeof body === "object" ? body : {};
  const normalizedContentSource = normalizeLower(source.contentSource);
  if (normalizedContentSource === CONTENT_SOURCES.TEXTBOOK_SCREENSHOT) {
    return true;
  }

  const legacyGenerationFormat = normalizeLower(source.generationFormat);
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (legacyGenerationFormat === "textbook_exercise_drill_real") {
    return true;
  }

  const canonicalEpisodeType = normalizeLower(source.canonicalEpisodeType);
  return canonicalEpisodeType === "textbook_exercise_drill" || canonicalEpisodeType === "transformation_drill";
}

function resolveContentSourceAndPracticeFormat(source) {
  const explicitContentSource = normalizeLower(source.contentSource);
  const explicitPracticeFormat = normalizeLower(source.practiceFormat);
  if (explicitContentSource && explicitPracticeFormat) {
    return {
      contentSource: explicitContentSource,
      practiceFormat: explicitPracticeFormat,
      mappedFromLegacy: false,
      legacyGenerationFormatInput: ""
    };
  }

  const legacyGenerationFormatInput = normalizeLower(source.generationFormat);
  if (legacyGenerationFormatInput && LEGACY_GENERATION_FORMAT_MAP[legacyGenerationFormatInput]) {
    return {
      ...LEGACY_GENERATION_FORMAT_MAP[legacyGenerationFormatInput],
      mappedFromLegacy: true,
      legacyGenerationFormatInput
    };
  }

  const legacyCanonicalEpisodeType = normalizeLower(source.canonicalEpisodeType)
    || normalizeLower(source.episode_type)
    || normalizeLower(source.episodeCanonicalType);
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (legacyCanonicalEpisodeType === "progressive_grammar_drill") {
    return {
      contentSource: CONTENT_SOURCES.MANUAL_GRAMMAR_POINT,
      practiceFormat: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
      mappedFromLegacy: true,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      legacyGenerationFormatInput: "progressive_grammar_drill"
    };
  }
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (legacyCanonicalEpisodeType === "textbook_exercise_drill") {
    return {
      contentSource: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
      practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
      mappedFromLegacy: true,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      legacyGenerationFormatInput: "textbook_exercise_drill"
    };
  }
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (legacyCanonicalEpisodeType === "transformation_drill") {
    return {
      contentSource: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
      practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
      mappedFromLegacy: true,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      legacyGenerationFormatInput: "transformation_drill"
    };
  }
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (legacyCanonicalEpisodeType === "shadowing_marathon") {
    return {
      contentSource: CONTENT_SOURCES.FREE_TOPIC,
      practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
      mappedFromLegacy: true,
      // genericity-check: allow -- infrastructure literal per genericity policy
      // genericity-check: allow -- infrastructure literal per genericity policy
      legacyGenerationFormatInput: "shadowing_marathon"
    };
  }

  if (explicitContentSource && !explicitPracticeFormat) {
    return {
      contentSource: explicitContentSource,
      practiceFormat: PRACTICE_FORMATS.AUTO,
      mappedFromLegacy: false,
      legacyGenerationFormatInput: ""
    };
  }

  const topic = normalizeOptionalString(source.topic);
  if (topic) {
    return {
      contentSource: CONTENT_SOURCES.FREE_TOPIC,
      practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
      mappedFromLegacy: false,
      legacyGenerationFormatInput: ""
    };
  }

  return {
    contentSource: "",
    practiceFormat: "",
    mappedFromLegacy: false,
    legacyGenerationFormatInput: ""
  };
}

function validateRequiredFields(contentSource, source) {
  if (contentSource === CONTENT_SOURCES.TEXTBOOK_SCREENSHOT) {
    const image = source.image && typeof source.image === "object" ? source.image : null;
    const imageDataUrl = normalizeOptionalString(image && image.dataUrl);
    if (!imageDataUrl) {
      return {
        ok: false,
        statusCode: 400,
        errorCodes: [ERROR_CODES.TEXTBOOK_IMAGE_REQUIRED],
        userMessage: "Please add a textbook screenshot before generating."
      };
    }
    return { ok: true };
  }

  if (contentSource === CONTENT_SOURCES.MANUAL_GRAMMAR_POINT) {
    const grammarPoint = normalizeOptionalString(source.grammarTarget)
      || normalizeOptionalString(source.topic);
    if (!grammarPoint) {
      return {
        ok: false,
        statusCode: 400,
        errorCodes: ["INPUT_GRAMMAR_POINT_REQUIRED"],
        userMessage: "Please enter a grammar point before generating."
      };
    }
    return { ok: true };
  }

  if (contentSource === CONTENT_SOURCES.FREE_TOPIC) {
    const topic = normalizeOptionalString(source.topic);
    if (!topic) {
      return {
        ok: false,
        statusCode: 400,
        errorCodes: ["INPUT_TOPIC_REQUIRED"],
        userMessage: "Please enter a topic before generating a lesson."
      };
    }
    return { ok: true };
  }

  if (contentSource === CONTENT_SOURCES.MANUAL_VOCABULARY_LIST) {
    const vocabularyTerms = normalizeOptionalString(source.vocabularyTerms);
    if (!vocabularyTerms) {
      return {
        ok: false,
        statusCode: 400,
        errorCodes: ["INPUT_VOCABULARY_TERMS_REQUIRED"],
        userMessage: "Please enter vocabulary terms before generating."
      };
    }
    
    // Parse and validate the terms
    const lines = vocabularyTerms.split("\n").map((line) => line.trim()).filter((line) => line);
    if (lines.length < 2) {
      return {
        ok: false,
        statusCode: 400,
        errorCodes: ["VOCABULARY_TERMS_MIN_LENGTH"],
        userMessage: "Please enter at least 2 vocabulary terms (one per line)."
      };
    }
    if (lines.length > 20) {
      return {
        ok: false,
        statusCode: 400,
        errorCodes: ["VOCABULARY_TERMS_MAX_LENGTH"],
        userMessage: "Maximum 20 vocabulary terms allowed."
      };
    }
    
    return { ok: true };
  }

  return {
    ok: false,
    statusCode: 400,
    errorCodes: ["INPUT_CONTENT_SOURCE_REQUIRED"],
    userMessage: "Please select what you are studying before generating."
  };
}

function resolveRouteFromContentSourceAndPractice(contentSource, practiceFormat) {
  if (COMING_LATER_FORMATS.has(practiceFormat)) {
    return {
      ok: false,
      statusCode: 400,
      errorCodes: ["PRACTICE_FORMAT_COMING_LATER"],
      userMessage: "This practice format is coming later and is not available yet."
    };
  }

  const sourceMap = ROUTE_MAP[contentSource] || null;
  const route = sourceMap && sourceMap[practiceFormat] ? sourceMap[practiceFormat] : null;

  if (!route) {
    return {
      ok: false,
      statusCode: 400,
      errorCodes: ["UNSUPPORTED_SOURCE_PRACTICE_COMBINATION"],
      userMessage: "This content source and practice format combination is not supported yet."
    };
  }

  return {
    ok: true,
    route
  };
}

function resolveGenerationInput(body) {
  const source = body && typeof body === "object" ? body : {};
  const base = resolveContentSourceAndPracticeFormat(source);

  if (!base.contentSource || !base.practiceFormat) {
    return {
      ok: false,
      statusCode: 400,
      errorCodes: ["INPUT_CONTENT_SOURCE_REQUIRED"],
      userMessage: "Please choose what you are studying and how you want to practise."
    };
  }

  const fieldValidation = validateRequiredFields(base.contentSource, source);
  if (!fieldValidation.ok) {
    return fieldValidation;
  }

  let resolvedPracticeFormat = base.practiceFormat;
  let requestedPracticeFormat = "";
  let recommendationReason = "";

  if (base.practiceFormat === PRACTICE_FORMATS.AUTO) {
    const autoResolution = AUTO_RESOLUTION[base.contentSource] || null;
    if (!autoResolution) {
      return {
        ok: false,
        statusCode: 400,
        errorCodes: ["AUTO_PRACTICE_UNSUPPORTED"],
        userMessage: "Auto is not available for this content source yet."
      };
    }

    requestedPracticeFormat = PRACTICE_FORMATS.AUTO;
    resolvedPracticeFormat = autoResolution.practiceFormat;
    recommendationReason = autoResolution.recommendationReason;
  }

  const routeResolution = resolveRouteFromContentSourceAndPractice(base.contentSource, resolvedPracticeFormat);
  if (!routeResolution.ok) {
    return routeResolution;
  }

  const route = routeResolution.route;
  const grammarTarget = normalizeOptionalString(source.grammarTarget)
    || (base.contentSource === CONTENT_SOURCES.MANUAL_GRAMMAR_POINT ? normalizeOptionalString(source.topic) : "");
  const topic = base.contentSource === CONTENT_SOURCES.MANUAL_GRAMMAR_POINT
    ? grammarTarget
    : normalizeOptionalString(source.topic);

  return {
    ok: true,
    normalizedRequest: {
      contentSource: base.contentSource,
      practiceFormat: resolvedPracticeFormat,
      requestedPracticeFormat,
      canonicalEpisodeType: route.canonicalEpisodeType,
      compatibilityGenerationFormat: route.compatibilityGenerationFormat,
      topic,
      grammarTarget,
      optionalInstruction: normalizeOptionalString(source.optionalInstruction),
      image: source.image && typeof source.image === "object"
        ? {
            mimeType: normalizeOptionalString(source.image.mimeType),
            dataUrl: typeof source.image.dataUrl === "string" ? source.image.dataUrl : ""
          }
        : undefined
    },
    responseMetadata: {
      contentSource: base.contentSource,
      practiceFormat: resolvedPracticeFormat,
      requestedPracticeFormat: requestedPracticeFormat || undefined,
      recommendationReason: recommendationReason || undefined,
      canonicalEpisodeType: route.canonicalEpisodeType,
      compatibilityMode: base.mappedFromLegacy ? "legacy_generation_format" : "canonical_source_practice",
      legacyGenerationFormatInput: base.legacyGenerationFormatInput || undefined,
      compatibilityGenerationFormat: route.compatibilityGenerationFormat
    }
  };
}

module.exports = {
  CONTENT_SOURCES,
  PRACTICE_FORMATS,
  LEGACY_GENERATION_FORMAT_MAP,
  isTextbookRequestLike,
  resolveGenerationInput
};
