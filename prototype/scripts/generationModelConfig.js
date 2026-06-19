"use strict";

(function (globalScope) {
  const CONTENT_SOURCES = {
    TEXTBOOK_SCREENSHOT: "textbook_screenshot",
    MANUAL_GRAMMAR_POINT: "manual_grammar_point",
    FREE_TOPIC: "free_topic"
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

  const CONTENT_SOURCE_OPTIONS = [
    {
      value: CONTENT_SOURCES.TEXTBOOK_SCREENSHOT,
      label: "Textbook screenshot",
      helpText: "Upload a textbook exercise screenshot and practise from what is visible on the page."
    },
    {
      value: CONTENT_SOURCES.MANUAL_GRAMMAR_POINT,
      label: "Manual grammar point",
      helpText: "Type a grammar point and generate progressive sentence practice around it."
    },
    {
      value: CONTENT_SOURCES.FREE_TOPIC,
      label: "Free topic",
      helpText: "Pick any conversation topic and practise natural dialogue flow."
    }
  ];

  const PRACTICE_FORMAT_OPTIONS = [
    {
      value: PRACTICE_FORMATS.AUTO,
      label: "Auto",
      helpText: "Choose the best currently supported format for this study source."
    },
    {
      value: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
      label: "Transformation drill",
      helpText: "Transform one grammatical form into another with guided repetition."
    },
    {
      value: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
      label: "Progressive sentence drill",
      helpText: "Build fluency through gradual sentence-level grammar practice."
    },
    {
      value: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
      label: "Dialogue practice",
      helpText: "Practise natural conversational turns with shadowing timing."
    },
    {
      value: PRACTICE_FORMATS.VOCABULARY_DRILL,
      label: "Vocabulary drill",
      helpText: "Coming later: focused vocabulary reinforcement."
    },
    {
      value: PRACTICE_FORMATS.COMMON_PHRASE_DRILL,
      label: "Common phrase drill",
      helpText: "Coming later: high-frequency phrase practice."
    },
    {
      value: PRACTICE_FORMATS.WORD_MASTERY_DRILL,
      label: "Word mastery drill",
      helpText: "Coming later: mastery workflow for individual words."
    },
    {
      value: PRACTICE_FORMATS.CONTRAST_DRILL,
      label: "Contrast drill",
      helpText: "Coming later: contrastive practice across similar forms."
    }
  ];

  const AUTO_RESOLUTION = {
    [CONTENT_SOURCES.TEXTBOOK_SCREENSHOT]: {
      practiceFormat: PRACTICE_FORMATS.TRANSFORMATION_DRILL,
      reason: "The uploaded exercise asks the learner to transform one grammatical form into another."
    },
    [CONTENT_SOURCES.MANUAL_GRAMMAR_POINT]: {
      practiceFormat: PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL,
      reason: "Manual grammar points are currently best served by progressive sentence practice."
    },
    [CONTENT_SOURCES.FREE_TOPIC]: {
      practiceFormat: PRACTICE_FORMATS.DIALOGUE_PRACTICE,
      reason: "Free topics currently route to dialogue-focused shadowing practice."
    }
  };

  const COMBINATION_RULES = {
    [CONTENT_SOURCES.TEXTBOOK_SCREENSHOT]: {
      [PRACTICE_FORMATS.AUTO]: { enabled: true },
      [PRACTICE_FORMATS.TRANSFORMATION_DRILL]: { enabled: true },
      [PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL]: {
        enabled: false,
        reason: "Not yet supported for textbook screenshots."
      },
      [PRACTICE_FORMATS.DIALOGUE_PRACTICE]: {
        enabled: false,
        reason: "Not yet supported for textbook screenshots."
      }
    },
    [CONTENT_SOURCES.MANUAL_GRAMMAR_POINT]: {
      [PRACTICE_FORMATS.AUTO]: { enabled: true },
      [PRACTICE_FORMATS.TRANSFORMATION_DRILL]: {
        enabled: false,
        reason: "Manual grammar points currently support progressive sentence drills only."
      },
      [PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL]: { enabled: true },
      [PRACTICE_FORMATS.DIALOGUE_PRACTICE]: {
        enabled: false,
        reason: "Manual grammar points do not yet support dialogue practice."
      }
    },
    [CONTENT_SOURCES.FREE_TOPIC]: {
      [PRACTICE_FORMATS.AUTO]: { enabled: true },
      [PRACTICE_FORMATS.TRANSFORMATION_DRILL]: {
        enabled: false,
        reason: "Free topic currently routes to dialogue practice."
      },
      [PRACTICE_FORMATS.PROGRESSIVE_SENTENCE_DRILL]: {
        enabled: false,
        reason: "Free topic currently routes to dialogue practice."
      },
      [PRACTICE_FORMATS.DIALOGUE_PRACTICE]: { enabled: true }
    }
  };

  const COMING_LATER_FORMATS = new Set([
    PRACTICE_FORMATS.VOCABULARY_DRILL,
    PRACTICE_FORMATS.COMMON_PHRASE_DRILL,
    PRACTICE_FORMATS.WORD_MASTERY_DRILL,
    PRACTICE_FORMATS.CONTRAST_DRILL
  ]);

  function getContentSourceOption(contentSource) {
    const normalized = String(contentSource || "").trim();
    return CONTENT_SOURCE_OPTIONS.find((item) => item.value === normalized) || null;
  }

  function getPracticeFormatOption(practiceFormat) {
    const normalized = String(practiceFormat || "").trim();
    return PRACTICE_FORMAT_OPTIONS.find((item) => item.value === normalized) || null;
  }

  function getDefaultPracticeFormat(contentSource) {
    const normalized = String(contentSource || "").trim();
    const sourceRules = COMBINATION_RULES[normalized] || null;
    if (sourceRules && sourceRules[PRACTICE_FORMATS.AUTO] && sourceRules[PRACTICE_FORMATS.AUTO].enabled) {
      return PRACTICE_FORMATS.AUTO;
    }

    for (const option of PRACTICE_FORMAT_OPTIONS) {
      const state = getCombinationState(normalized, option.value);
      if (state.enabled) {
        return option.value;
      }
    }

    return PRACTICE_FORMATS.AUTO;
  }

  function resolveAutoPracticeFormat(contentSource) {
    const normalized = String(contentSource || "").trim();
    return AUTO_RESOLUTION[normalized] || null;
  }

  function getCombinationState(contentSource, practiceFormat) {
    const source = String(contentSource || "").trim();
    const format = String(practiceFormat || "").trim();

    if (COMING_LATER_FORMATS.has(format)) {
      return {
        enabled: false,
        reason: "Coming later"
      };
    }

    const sourceRules = COMBINATION_RULES[source] || {};
    const exact = sourceRules[format];
    if (exact) {
      return {
        enabled: Boolean(exact.enabled),
        reason: exact.reason || ""
      };
    }

    return {
      enabled: false,
      reason: "This source and practice combination is not yet supported."
    };
  }

  const api = {
    CONTENT_SOURCES,
    PRACTICE_FORMATS,
    CONTENT_SOURCE_OPTIONS,
    PRACTICE_FORMAT_OPTIONS,
    COMING_LATER_FORMATS,
    getContentSourceOption,
    getPracticeFormatOption,
    getDefaultPracticeFormat,
    resolveAutoPracticeFormat,
    getCombinationState
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  globalScope.GenerationModelConfig = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
