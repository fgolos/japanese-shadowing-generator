"use strict";

const { buildBilingualBoundarySection } = require("./bilingualBoundarySectionBuilder");
const { containsLatinLetters } = require("./japaneseTextPolicy");

const EPISODE_TYPE = "vocabulary_drill";
const SECTION_ORDER = ["brief_intro", "vocabulary_practice", "brief_outro"];

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function countJapaneseCharacters(text) {
  const matches = String(text || "").match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g);
  return matches ? matches.length : 0;
}

// Convert Latin letters to katakana for fallback pronunciation
// e.g., "SNS" -> "エスエヌエス", "Wi-Fi" -> "ウィーファイ"
function latinToKatakana(latin) {
  const lower = String(latin || "").toLowerCase();
  const kataMap = {
    a: "ア", b: "ベ", c: "セ", d: "デ", e: "エ", f: "フ", g: "ジ", h: "ヒ", i: "アイ",
    j: "ジェ", k: "ケ", l: "エル", m: "エム", n: "エヌ", o: "オ", p: "ペ", q: "キュー",
    r: "アール", s: "エス", t: "ティ", u: "ユー", v: "ブイ", w: "ダブリュー", x: "エックス",
    y: "ワイ", z: "ゼット", "-": ""
  };
  
  let result = "";
  for (const char of lower) {
    if (char === " " || char === "-") {
      result += "";
    } else if (kataMap[char]) {
      result += kataMap[char];
    } else {
      result += char;
    }
  }
  return result;
}

// For ANY text with embedded Latin letters, create speechText
// e.g., "会社はSNSで宣伝する" -> "会社はエスエヌエスで宣伝する"
function createSpeechTextForSentenceWithLatin(japaneseSentence) {
  const text = String(japaneseSentence || "");
  if (!containsLatinLetters(text)) {
    return null; // No Latin letters, no speechText needed
  }
  
  // Replace all sequences of Latin letters (including hyphens) with their katakana equivalents
  return text.replace(/[A-Za-z][-A-Za-z]*/g, (match) => latinToKatakana(match));
}

// If provider gave partial readingKana, try to complete it
// e.g., wordJa="SNS広告", readingKana="こうこく" -> returns "エスエヌエスこうこく"
// If readingKana is empty/missing, falls back to Latin-to-Katakana conversion
function enhanceReadingKanaForMixedTerm(wordJa, providedReading) {
  const provided = normalizeText(providedReading);
  
  // If reading already seems comprehensive (4+ kana), use it as-is
  const kanaCount = (provided.match(/[\u3040-\u309F\u30A0-\u30FF]/g) || []).length;
  if (kanaCount >= 4) {
    return provided;
  }
  
  // Try to extract and convert Latin portion
  const latinMatch = wordJa.match(/[A-Za-z\-]+/g) || [];
  if (latinMatch.length === 0) {
    // No Latin letters found (shouldn't happen for mixed terms, but be defensive)
    return provided || "";
  }
  
  // Build complete reading by converting Latin letters
  let enhanced = "";
  for (const latin of latinMatch) {
    const kata = latinToKatakana(latin);
    enhanced += kata;
  }
  
  // Add the provided Japanese reading if available
  if (provided && kanaCount > 0) {
    // If provider gave partial reading, combine with our Latin conversion
    enhanced += provided;
  }
  
  // If nothing was enhanced, at least return the original provided value
  return enhanced || provided || "";
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.round(n)));
}

function estimatePauseMs(text) {
  const normalized = normalizeText(text);
  const jpChars = countJapaneseCharacters(normalized);
  const effectiveLength = jpChars > 0 ? jpChars : normalized.length;
  return 700 + effectiveLength * 120;
}

function clearPauseMs(text) {
  return clamp(estimatePauseMs(text) * 1.1, 900, 5200);
}

function naturalPauseMs(text) {
  return clamp(estimatePauseMs(text) * 0.9, 800, 4800);
}

function replaceExactOccurrences(text, target, replacement) {
  const source = normalizeText(text);
  const from = normalizeText(target);
  const to = normalizeText(replacement);
  if (!source || !from || !to) {
    return source;
  }

  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "g");
  return source.replace(re, to);
}

function buildVocabularyPracticeSteps(items) {
  const source = Array.isArray(items) ? items : [];
  const steps = [];

  for (let index = 0; index < source.length; index += 1) {
    const item = source[index] || {};
    const idBase = `vp-item-${index + 1}`;
    const role = index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja";

    const wordJa = normalizeText(item.wordJa);
    const meaningEn = normalizeText(item.meaningEn);
    const collocationJa = normalizeText(item.collocationJa);
    const collocationMeaningEn = normalizeText(item.collocationMeaningEn);
    const exampleJa = normalizeText(item.exampleJa);
    const exampleEn = normalizeText(item.exampleEn);
    const readingKana = normalizeText(item.readingKana);
    const hasLatinWord = containsLatinLetters(wordJa);
    const hasJapaneseChars = countJapaneseCharacters(wordJa) > 0;
    const isMixedLatinJapanese = hasLatinWord && hasJapaneseChars;
    
    // For mixed Latin/Japanese terms, enhance incomplete readingKana with fallback
    let effectiveReading = readingKana;
    if (hasLatinWord) {
      // Always enhance for Latin terms, even if readingKana is partially provided or empty
      effectiveReading = enhanceReadingKanaForMixedTerm(wordJa, readingKana || "");
    }
    
    const replacementKana = hasLatinWord && effectiveReading ? effectiveReading : "";
    const collocationHasLatin = containsLatinLetters(collocationJa);
    const exampleHasLatin = containsLatinLetters(exampleJa);
    
    // Try to replace the term in collocations/examples with reading
    let collocationSpeechText = null;
    let exampleSpeechText = null;
    
    if (replacementKana) {
      // We have effectiveReading from the vocabulary word - use it for replacement
      const collocationReplaced = replaceExactOccurrences(collocationJa, wordJa, replacementKana);
      // For mixed Latin/Japanese terms (e.g., "SNS広告"), regex boundaries might not work
      // So use simple replace as fallback only for those cases
      if (isMixedLatinJapanese && collocationReplaced === collocationJa && collocationJa.includes(wordJa)) {
        // Fallback for mixed terms: use simple replace
        collocationSpeechText = collocationJa.replace(wordJa, replacementKana);
      } else {
        collocationSpeechText = collocationReplaced;
      }
      
      // Same for example
      const exampleReplaced = replaceExactOccurrences(exampleJa, wordJa, replacementKana);
      if (isMixedLatinJapanese && exampleReplaced === exampleJa && exampleJa.includes(wordJa)) {
        // Fallback for mixed terms: use simple replace
        exampleSpeechText = exampleJa.replace(wordJa, replacementKana);
      } else {
        exampleSpeechText = exampleReplaced;
      }
    } else {
      // No replacementKana from vocabulary word, but check if sentences have Latin letters
      // If so, create generic speechText by converting all Latin to katakana
      if (collocationHasLatin) {
        collocationSpeechText = createSpeechTextForSentenceWithLatin(collocationJa);
      }
      if (exampleHasLatin) {
        exampleSpeechText = createSpeechTextForSentenceWithLatin(exampleJa);
      }
    }

    const wordClearPause = clearPauseMs(wordJa);
    const wordNaturalPause = naturalPauseMs(wordJa);
    const collocationClearPause = clearPauseMs(collocationJa);
    const collocationNaturalPause = naturalPauseMs(collocationJa);
    const exampleClearPause = clearPauseMs(exampleJa);
    const exampleNaturalPause = naturalPauseMs(exampleJa);

    // 1. meaningEn
    steps.push({
      id: `${idBase}-meaning-en`,
      role: "narrator_en",
      text: meaningEn,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.96,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    });

    // 2. wordJa clear
    steps.push({
      id: `${idBase}-word-clear`,
      role,
      text: wordJa,
      speechText: null,
      pronunciation_kana: effectiveReading || null,
      chunkType: "phrase",
      repeatCount: 1,
      pauseAfterMs: wordClearPause,
      synthesisSpeed: 0.9,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    });

    // 3. wordJa natural
    steps.push({
      id: `${idBase}-word-natural`,
      role,
      text: wordJa,
      speechText: null,
      pronunciation_kana: effectiveReading || null,
      chunkType: "phrase",
      repeatCount: 1,
      pauseAfterMs: wordNaturalPause,
      synthesisSpeed: 1,
      interaction: "shadow",
      expectsLearnerResponse: true,
      pausePromptLabel: "shadow"
    });

    // 4. collocationMeaningEn
    steps.push({
      id: `${idBase}-collocation-meaning-en`,
      role: "narrator_en",
      text: collocationMeaningEn,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.96,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    });

    // 5. collocationJa clear
    steps.push({
      id: `${idBase}-collocation-clear`,
      role,
      text: collocationJa,
      speechText: collocationSpeechText,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: collocationClearPause,
      synthesisSpeed: 0.9,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    });

    // 6. collocationJa natural
    steps.push({
      id: `${idBase}-collocation-natural`,
      role,
      text: collocationJa,
      speechText: collocationSpeechText,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: collocationNaturalPause,
      synthesisSpeed: 1,
      interaction: "shadow",
      expectsLearnerResponse: true,
      pausePromptLabel: "shadow"
    });

    // 7. exampleEn
    steps.push({
      id: `${idBase}-example-en`,
      role: "narrator_en",
      text: exampleEn,
      speechText: null,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.96,
      interaction: "listen",
      expectsLearnerResponse: false,
      pausePromptLabel: null
    });

    // 8. exampleJa clear
    steps.push({
      id: `${idBase}-example-clear`,
      role,
      text: exampleJa,
      speechText: exampleSpeechText,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: exampleClearPause,
      synthesisSpeed: 0.9,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    });

    // 9. exampleJa natural
    steps.push({
      id: `${idBase}-example-natural`,
      role,
      text: exampleJa,
      speechText: exampleSpeechText,
      pronunciation_kana: null,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: exampleNaturalPause,
      synthesisSpeed: 1,
      interaction: "shadow",
      expectsLearnerResponse: true,
      pausePromptLabel: "shadow"
    });
  }

  return steps;
}

function buildVocabularyDrillEpisode(input) {
  const source = input && typeof input === "object" ? input : {};
  const topic = normalizeText(source.topic) || "general vocabulary";
  const title = normalizeText(source.title) || "Vocabulary Drill";
  const focusEn = normalizeText(source.focusEn)
    || "Review and practise your selected vocabulary items.";
  const focusJa = normalizeText(source.focusJa)
    || "選んだ語彙を練習します。";
  const items = Array.isArray(source.items) ? source.items : [];

  const intro = buildBilingualBoundarySection({
    idPrefix: "vocab-intro",
    sectionId: "sec-vocab-intro",
    sectionType: "brief_intro",
    englishText: focusEn,
    japaneseText: focusJa,
    japaneseRole: "speaker_female_ja",
    englishSynthesisSpeed: 0.97,
    japaneseSynthesisSpeed: 0.95
  });

  const practice = {
    id: "sec-vocabulary-practice",
    type: "vocabulary_practice",
    steps: buildVocabularyPracticeSteps(items)
  };

  const outro = buildBilingualBoundarySection({
    idPrefix: "vocab-outro",
    sectionId: "sec-vocab-outro",
    sectionType: "brief_outro",
    englishText: "Great work. You reviewed key vocabulary items. Keep practicing.",
    japaneseText: "おつかれさまでした。大切な語彙を確認しました。この調子で続けましょう。",
    japaneseRole: "speaker_female_ja",
    englishSynthesisSpeed: 0.97,
    japaneseSynthesisSpeed: 0.95
  });

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title,
    topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: null,
      bannedConcepts: [],
      grammarFocus: null
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [intro, practice, outro],
    generationWarnings: []
  };
}

module.exports = {
  EPISODE_TYPE,
  SECTION_ORDER,
  buildVocabularyDrillEpisode,
  buildVocabularyPracticeSteps
};
