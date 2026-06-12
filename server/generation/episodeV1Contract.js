"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");

const EPISODE_FORMAT_VERSION = "episode_v1";
const EPISODE_CANONICAL_FORMAT = "podcast_drill";
const EPISODE_CANONICAL_TYPE = "shadowing_marathon";
const EPISODE_TYPES = [EPISODE_CANONICAL_FORMAT];
const SHADOWING_MARATHON_SECTION_ORDER = [
  "setup",
  "phrase_warmup",
  "sentence_build",
  "controlled_variation",
  "mini_dialogue",
  "final_natural_pass"
];
const EPISODE_ROLES = ["narrator_en", "speaker_male_ja", "speaker_female_ja"];
const EPISODE_INTERACTIONS = ["listen", "repeat", "answer", "shadow"];

const schemaPath = path.join(__dirname, "schema", "episode-v1.schema.json");
const episodeSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(episodeSchema);

function buildEpisodeStep(input) {
  const source = input && typeof input === "object" ? input : {};
  return {
    id: String(source.id || "").trim(),
    role: source.role || "speaker_male_ja",
    text: String(source.text || "").trim(),
    speechText: typeof source.speechText === "undefined" ? null : source.speechText,
    pronunciation_kana: typeof source.pronunciation_kana === "undefined" ? null : source.pronunciation_kana,
    chunkType: source.chunkType || "sentence",
    repeatCount: Number.isInteger(source.repeatCount) ? source.repeatCount : 1,
    pauseAfterMs: Number.isInteger(source.pauseAfterMs) ? source.pauseAfterMs : 0,
    synthesisSpeed: Number.isFinite(source.synthesisSpeed) ? source.synthesisSpeed : 1,
    interaction: source.interaction || "listen",
    expectsLearnerResponse: Boolean(source.expectsLearnerResponse),
    pausePromptLabel: typeof source.pausePromptLabel === "undefined" ? null : source.pausePromptLabel
  };
}

function buildEpisodeSection(input) {
  const source = input && typeof input === "object" ? input : {};
  const steps = Array.isArray(source.steps) ? source.steps.map(buildEpisodeStep) : [];
  return {
    id: String(source.id || "").trim(),
    type: String(source.type || "").trim(),
    steps
  };
}

function buildEpisodeV1(input) {
  const source = input && typeof input === "object" ? input : {};
  const episode = {
    formatVersion: EPISODE_FORMAT_VERSION,
    title: String(source.title || "").trim(),
    topic: String(source.topic || "").trim(),
    language: "ja",
    learnerBoundary: {
      boundaryText: source.learnerBoundary && Object.prototype.hasOwnProperty.call(source.learnerBoundary, "boundaryText")
        ? source.learnerBoundary.boundaryText
        : null,
      bannedConcepts: Array.isArray(source.learnerBoundary && source.learnerBoundary.bannedConcepts)
        ? source.learnerBoundary.bannedConcepts.slice()
        : [],
      grammarFocus: source.learnerBoundary && Object.prototype.hasOwnProperty.call(source.learnerBoundary, "grammarFocus")
        ? source.learnerBoundary.grammarFocus
        : null
    },
    speakerMap: {
      narrator_en: source.speakerMap && Object.prototype.hasOwnProperty.call(source.speakerMap, "narrator_en")
        ? source.speakerMap.narrator_en
        : null,
      speaker_male_ja: source.speakerMap && Object.prototype.hasOwnProperty.call(source.speakerMap, "speaker_male_ja")
        ? source.speakerMap.speaker_male_ja
        : null,
      speaker_female_ja: source.speakerMap && Object.prototype.hasOwnProperty.call(source.speakerMap, "speaker_female_ja")
        ? source.speakerMap.speaker_female_ja
        : null
    },
    sections: Array.isArray(source.sections) ? source.sections.map(buildEpisodeSection) : [],
    generationWarnings: Array.isArray(source.generationWarnings) ? source.generationWarnings.slice() : []
  };

  if (Object.prototype.hasOwnProperty.call(source, "format")) {
    episode.format = source.format;
  }

  if (Object.prototype.hasOwnProperty.call(source, "episode_type")) {
    episode.episode_type = source.episode_type;
  }

  return episode;
}

function buildCanonicalEpisodeV1(input) {
  const source = input && typeof input === "object" ? input : {};
  return buildEpisodeV1({
    ...source,
    format: EPISODE_CANONICAL_FORMAT,
    episode_type: EPISODE_CANONICAL_TYPE
  });
}

function validateShadowingMarathonSections(episode) {
  const sections = Array.isArray(episode && episode.sections) ? episode.sections : [];
  if (sections.length !== SHADOWING_MARATHON_SECTION_ORDER.length) {
    return {
      valid: false,
      diagnostics: [
        `/sections must contain exactly ${SHADOWING_MARATHON_SECTION_ORDER.length} sections for shadowing_marathon`
      ]
    };
  }

  const diagnostics = [];
  for (let index = 0; index < SHADOWING_MARATHON_SECTION_ORDER.length; index += 1) {
    const expectedType = SHADOWING_MARATHON_SECTION_ORDER[index];
    const section = sections[index] || {};
    if (section.type !== expectedType) {
      diagnostics.push(`/sections/${index}/type must be ${expectedType}`);
    }
  }

  if (diagnostics.length > 0) {
    return { valid: false, diagnostics };
  }

  return { valid: true, diagnostics: [] };
}

function validateEpisodeV1(episode) {
  const ok = validate(episode);
  if (!ok) {
    return {
      valid: false,
      errorCodes: ["EPISODE_CONTRACT_INVALID"],
      diagnostics: (validate.errors || []).map((err) => `${err.instancePath || "/"} ${err.message}`)
    };
  }

  const sectionValidation = validateShadowingMarathonSections(episode);
  if (!sectionValidation.valid) {
    return {
      valid: false,
      errorCodes: ["EPISODE_CONTRACT_INVALID"],
      diagnostics: sectionValidation.diagnostics
    };
  }

  return { valid: true, errorCodes: [], diagnostics: [] };
}

module.exports = {
  EPISODE_FORMAT_VERSION,
  EPISODE_CANONICAL_FORMAT,
  EPISODE_CANONICAL_TYPE,
  EPISODE_TYPES,
  SHADOWING_MARATHON_SECTION_ORDER,
  EPISODE_ROLES,
  EPISODE_INTERACTIONS,
  buildEpisodeStep,
  buildEpisodeSection,
  buildEpisodeV1,
  buildCanonicalEpisodeV1,
  validateEpisodeV1,
  episodeSchema
};
