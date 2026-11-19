"use strict";

// Deterministic Active Production Drill episode builder.
//
// Owns the whole audio topology: intro, then for every item a Russian cue with a
// silent answer window followed by ONE Japanese model and a short repeat pause,
// then outro. The generated content supplies only text; no Japanese is placed
// before its answer window, and every model uses the same voice so the voice
// can never signal an answer.

const {
  EPISODE_TYPE,
  SECTION_ORDER,
  NARRATOR_ROLE,
  MODEL_JAPANESE_ROLE,
  NARRATION,
  SYNTHESIS_SPEEDS,
  resolveProductionWindowMs,
  resolveRepeatWindowMs,
  validateProductionItems
} = require("./activeProductionDrillPolicy");

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function buildStep(input) {
  return {
    id: input.id,
    role: input.role,
    text: input.text,
    speechText: null,
    pronunciation_kana: null,
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: input.pauseAfterMs,
    synthesisSpeed: input.synthesisSpeed,
    interaction: input.interaction || "listen",
    expectsLearnerResponse: Boolean(input.expectsLearnerResponse),
    pausePromptLabel: input.pausePromptLabel || null
  };
}

function boundarySection(type, id, text, pauseAfterMs) {
  return {
    id: type,
    type,
    steps: [buildStep({ id, role: NARRATOR_ROLE, text, pauseAfterMs, synthesisSpeed: SYNTHESIS_SPEEDS.narratorRu })]
  };
}

function buildProductionSteps(items) {
  const steps = [];
  items.forEach((item, index) => {
    const number = index + 1;
    const model = normalizeText(item.japaneseModel);
    steps.push(buildStep({
      id: `ap-step-${number}-ru`,
      role: NARRATOR_ROLE,
      text: normalizeText(item.russianCue),
      pauseAfterMs: resolveProductionWindowMs(model),
      synthesisSpeed: SYNTHESIS_SPEEDS.narratorRu,
      interaction: "answer",
      expectsLearnerResponse: true,
      pausePromptLabel: "answer"
    }));
    steps.push(buildStep({
      id: `ap-step-${number}-ja`,
      role: MODEL_JAPANESE_ROLE,
      text: model,
      pauseAfterMs: resolveRepeatWindowMs(model),
      synthesisSpeed: SYNTHESIS_SPEEDS.japaneseModel,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    }));
  });
  return steps;
}

// input: { items, title, topic, grammarFocus, learnerBoundaryText, bannedConcepts }
function buildActiveProductionDrillEpisode(input) {
  const source = input && typeof input === "object" ? input : {};
  const items = Array.isArray(source.items) ? source.items : [];
  const validation = validateProductionItems(items, items.length);
  if (items.length === 0 || !validation.valid) {
    const error = new Error(`Active production drill items are invalid: ${validation.diagnostics.join("; ") || "no items"}`);
    error.code = validation.errorCode || "ACTIVE_PRODUCTION_DRILL_INVALID_ITEM_COUNT";
    throw error;
  }

  const topic = normalizeText(source.topic) || normalizeText(source.grammarFocus) || "Активная практика речи";
  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title: normalizeText(source.title) || topic,
    topic,
    language: "ja",
    learnerBoundary: {
      boundaryText: normalizeText(source.learnerBoundaryText) || null,
      bannedConcepts: Array.isArray(source.bannedConcepts) ? source.bannedConcepts.slice() : [],
      grammarFocus: normalizeText(source.grammarFocus) || topic
    },
    speakerMap: {
      narrator_en: null,
      narrator_ru: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      boundarySection(SECTION_ORDER[0], "ap-intro", NARRATION.intro, 1000),
      { id: SECTION_ORDER[1], type: SECTION_ORDER[1], steps: buildProductionSteps(items) },
      boundarySection(SECTION_ORDER[2], "ap-outro", NARRATION.outro, 0)
    ],
    generationWarnings: []
  };
}

module.exports = { buildActiveProductionDrillEpisode };
