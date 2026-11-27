"use strict";

// Universal episode practice-format registry.
//
// This registry exists so a future AI planner can read pedagogical descriptions
// of the finalized practice formats and choose one for "auto" requests.
//
// IMPORTANT DESIGN CONSTRAINTS:
// - The registry describes formats only. It must NOT map input categories,
//   keywords, prefixes, regexes, or any lexical signal to a format.
// - Format selection is the planner's job (eventually performed by AI). The
//   registry never inspects user input.

const AUTO_PRACTICE_FORMAT = "auto";

const PRACTICE_FORMAT_IDS = {
  TRANSFORMATION_DRILL: "transformation_drill",
  PROGRESSIVE_SENTENCE_DRILL: "progressive_sentence_drill",
  DIALOGUE_PRACTICE: "dialogue_practice",
  VOCABULARY_DRILL: "vocabulary_drill",
  GUIDED_GRAMMAR_LESSON: "guided_grammar_lesson",
  ACTIVE_PRODUCTION_DRILL: "active_production_drill",
  OWN_TEXT_MEMORIZATION: "own_text_memorization"
};

// Stable, ordered registry entries.
//
// Each entry is a pure description consumed by the planner:
// - id:                       stable format identifier
// - name:                     human-facing display name
// - purpose:                  why a learner would use this format
// - suitableActivity:         the learning activity this format produces
// - generationBriefSchemaId:  identifier of the format-specific brief contract
// - enabled:                  whether the format may currently be selected
const PRACTICE_FORMAT_REGISTRY = Object.freeze([
  Object.freeze({
    id: PRACTICE_FORMAT_IDS.OWN_TEXT_MEMORIZATION,
    name: "Own Text Memorization",
    purpose: "Memorize and perform the owner's exact Japanese composition through five fixed recall stages.",
    suitableActivity: "Learner follows the confirmed source, Russian meanings, Japanese models and fixed silence windows.",
    generationBriefSchemaId: "own_text_memorization_v1",
    enabled: true,
    autoSelectable: false
  }),
  Object.freeze({
    id: PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL,
    name: "Transformation Drill",
    purpose:
      "Build automatic control of a grammatical transformation by repeatedly converting prompts from one form to another.",
    suitableActivity:
      "Learner hears a base form and produces a transformed form (for example a tense, politeness, or conjugation shift) under time pressure.",
    generationBriefSchemaId: "transformation_drill_brief_v1",
    // Retired from the product: never accepted by the owner. The generator code and its
    // brief contract stay (they have their own tests), but the format is neither offered to
    // the learner nor chosen by Auto, and an explicit request for it is refused.
    retired: true,
    enabled: true
  }),
  Object.freeze({
    id: PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL,
    name: "Progressive Sentence Drill",
    purpose:
      "Internalize a target structure or communicative goal by building sentences that grow in length and complexity.",
    suitableActivity:
      "Learner shadows and repeats progressively expanded sentences that reinforce a single structure or goal.",
    generationBriefSchemaId: "progressive_sentence_drill_brief_v1",
    enabled: true
  }),
  Object.freeze({
    id: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE,
    name: "Dialogue Practice",
    purpose:
      "Practice using language in a realistic conversational exchange tied to a scenario and communicative objective.",
    suitableActivity:
      "Learner shadows and responds within a short scenario-based dialogue that models natural turn-taking.",
    generationBriefSchemaId: "dialogue_practice_brief_v1",
    enabled: true
  }),
  Object.freeze({
    id: PRACTICE_FORMAT_IDS.VOCABULARY_DRILL,
    name: "Vocabulary Drill",
    purpose:
      "Strengthen recall and usage of a set of vocabulary terms within a topic or supplied list.",
    suitableActivity:
      "Learner practices target terms through repetition and contextual usage examples.",
    generationBriefSchemaId: "vocabulary_drill_brief_v1",
    // Retired from the product (see transformation_drill above).
    retired: true,
    enabled: true
  }),
  Object.freeze({
    id: PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON,
    name: "Guided Grammar Lesson",
    purpose:
      "Train any Japanese grammar focus hands-free through a guided Russian-narrated lesson that models, drills, contrasts, and quizzes the analyzed targets.",
    suitableActivity:
      "Learner listens to a Russian-guided lesson about a requested grammar topic and answers aloud in fixed response windows, then works through one dialogue three times.",
    generationBriefSchemaId: "guided_grammar_lesson_brief_v1",
    enabled: true
  }),
  Object.freeze({
    id: PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL,
    name: "Active Production Drill",
    purpose:
      "Build spontaneous speaking by producing Japanese sentences independently from a Russian meaning cue, before hearing any Japanese model.",
    suitableActivity:
      "Learner hears a Russian meaning or situation cue, says a complete Japanese sentence aloud in a silent answer window, then hears one natural Japanese model answer and repeats it.",
    generationBriefSchemaId: "active_production_drill_brief_v1",
    enabled: true
  }),
  // Reserved placeholder demonstrating the disabled state. It is intentionally
  // not implemented and must never be selected by the planner. It exists so the
  // enabled-state mechanism is observable and testable.
  Object.freeze({
    id: "reserved_future_format",
    name: "Reserved Future Format",
    purpose: "Placeholder reserved for a future finalized practice format.",
    suitableActivity: "Not available yet.",
    generationBriefSchemaId: "reserved_future_format_brief_v1",
    enabled: false
  })
]);

const REGISTRY_BY_ID = new Map(PRACTICE_FORMAT_REGISTRY.map((entry) => [entry.id, entry]));

function listPracticeFormats() {
  return PRACTICE_FORMAT_REGISTRY.slice();
}

function listEnabledPracticeFormats() {
  return PRACTICE_FORMAT_REGISTRY.filter((entry) => entry.enabled === true);
}

// The formats a learner may use and Auto may choose: enabled and not retired.
function listLearnerPracticeFormats() {
  return PRACTICE_FORMAT_REGISTRY.filter((entry) =>
    entry.enabled === true
    && entry.retired !== true
    && entry.autoSelectable !== false
  );
}

function getPracticeFormat(formatId) {
  if (typeof formatId !== "string") {
    return null;
  }
  return REGISTRY_BY_ID.get(formatId.trim()) || null;
}

function isKnownPracticeFormat(formatId) {
  return getPracticeFormat(formatId) !== null;
}

function isEnabledPracticeFormat(formatId) {
  const entry = getPracticeFormat(formatId);
  return Boolean(entry && entry.enabled === true);
}

function isRetiredPracticeFormat(formatId) {
  const entry = getPracticeFormat(formatId);
  return Boolean(entry && entry.retired === true);
}

function isLearnerPracticeFormat(formatId) {
  const entry = getPracticeFormat(formatId);
  return Boolean(entry
    && entry.enabled === true
    && entry.retired !== true
    && entry.autoSelectable !== false);
}

module.exports = {
  AUTO_PRACTICE_FORMAT,
  PRACTICE_FORMAT_IDS,
  PRACTICE_FORMAT_REGISTRY,
  listPracticeFormats,
  listEnabledPracticeFormats,
  listLearnerPracticeFormats,
  isRetiredPracticeFormat,
  isLearnerPracticeFormat,
  getPracticeFormat,
  isKnownPracticeFormat,
  isEnabledPracticeFormat
};
