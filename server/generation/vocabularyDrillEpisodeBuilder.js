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

  const precedingBoundary = /[\s\(\[\{「『（【]/;
  const followingBoundary = /[\s\)\]\}」』）】、。！？!?.,:;]/;
  const followingParticle = /[をはがにでともへのやかねよなぞ]/;

  let result = "";
  let cursor = 0;
  let index = source.indexOf(from, cursor);

  while (index >= 0) {
    const prevChar = index === 0 ? "" : source[index - 1];
    const nextIndex = index + from.length;
    const nextChar = nextIndex >= source.length ? "" : source[nextIndex];
    const prevOk = !prevChar || precedingBoundary.test(prevChar) || /[\u3040-\u30FF\u4E00-\u9FFF]/.test(prevChar);
    const nextOk = !nextChar || followingBoundary.test(nextChar) || followingParticle.test(nextChar);

    result += source.slice(cursor, index);
    result += prevOk && nextOk ? to : from;
    cursor = nextIndex;
    index = source.indexOf(from, cursor);
  }

  result += source.slice(cursor);
  return result;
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
    const replacementKana = hasLatinWord ? readingKana : "";
    const collocationSpeechText = replacementKana
      ? replaceExactOccurrences(collocationJa, wordJa, replacementKana)
      : null;
    const exampleSpeechText = replacementKana
      ? replaceExactOccurrences(exampleJa, wordJa, replacementKana)
      : null;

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
      pronunciation_kana: readingKana || null,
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
      pronunciation_kana: readingKana || null,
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
