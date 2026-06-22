"use strict";

function buildBilingualBoundarySection(options) {
  const source = options && typeof options === "object" ? options : {};
  const idPrefix = String(source.idPrefix || "").trim() || "bb";
  const sectionType = String(source.sectionType || "").trim() || "brief_intro";
  const enText = String(source.englishText || "").trim();
  const jaText = String(source.japaneseText || "").trim();
  // genericity-check: allow -- infrastructure literal per genericity policy
  const jaRole = source.japaneseRole === "speaker_male_ja" ? "speaker_male_ja" : "speaker_female_ja";
  const enSpeed = Number.isFinite(Number(source.englishSynthesisSpeed)) ? Number(source.englishSynthesisSpeed) : 0.98;
  const jaSpeed = Number.isFinite(Number(source.japaneseSynthesisSpeed)) ? Number(source.japaneseSynthesisSpeed) : 0.98;

  return {
    id: source.sectionId || `sec-${idPrefix}`,
    type: sectionType,
    steps: [
      {
        id: `${idPrefix}-step-1-en`,
        role: "narrator_en",
        text: enText,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: enSpeed,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      },
      {
        id: `${idPrefix}-step-1-ja`,
        role: jaRole,
        text: jaText,
        speechText: null,
        pronunciation_kana: null,
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: jaSpeed,
        interaction: "listen",
        expectsLearnerResponse: false,
        pausePromptLabel: null
      }
    ]
  };
}

module.exports = {
  buildBilingualBoundarySection
};