"use strict";

// The short Russian name an episode shows in the library, the player and on the iPhone.
//
// The planner proposes it as `titleRu` (see episodePlanContract). A proposal is used only when it is a
// real short Russian name; anything else (English, a retelling of the whole scenario, empty) is replaced
// by a plain Russian label built from facts the application already trusts: the practice format and the
// explicit lesson number of the request. Nothing here classifies free text by keywords.
//
// Only a generated name goes through this. A name the owner typed is stored as a custom name by the
// library and always wins over it.

const { detectEnglishInRussian } = require("./dialoguePracticeStructuredValidator");
const { PRACTICE_FORMAT_IDS } = require("./episodePracticeFormatRegistry");

// The planner prompt asks for at most this many characters.
const DISPLAY_TITLE_TARGET_CHARS = 40;
// A little slack over the target: a slightly longer name that keeps its meaning beats a mangled one.
const DISPLAY_TITLE_MAX_CHARS = 60;

const CYRILLIC_RE = /[\u0400-\u04FF]/;

// -> the cleaned title, or null when the value is not an acceptable short Russian name.
function normalizeDisplayTitle(value) {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || Array.from(text).length > DISPLAY_TITLE_MAX_CHARS) {
    return null;
  }
  if (!CYRILLIC_RE.test(text) || detectEnglishInRussian(text)) {
    return null;
  }
  return text;
}

const FALLBACK_TITLES = Object.freeze({
  [PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE]: {
    plain: "Диалог",
    forLesson: (lesson) => `Диалог по уроку ${lesson}`
  },
  [PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL]: {
    plain: "Практика речи",
    forLesson: (lesson) => `Практика урока ${lesson}`
  },
  [PRACTICE_FORMAT_IDS.GUIDED_GRAMMAR_LESSON]: {
    plain: "Разбор грамматики",
    forLesson: (lesson) => `Грамматика урока ${lesson}`
  },
  [PRACTICE_FORMAT_IDS.PROGRESSIVE_SENTENCE_DRILL]: {
    plain: "Практика предложений",
    forLesson: (lesson) => `Предложения по уроку ${lesson}`
  },
  [PRACTICE_FORMAT_IDS.VOCABULARY_DRILL]: {
    plain: "Слова для практики",
    forLesson: (lesson) => `Слова урока ${lesson}`
  },
  [PRACTICE_FORMAT_IDS.TRANSFORMATION_DRILL]: {
    plain: "Преобразование форм",
    forLesson: (lesson) => `Формы урока ${lesson}`
  }
});
const GENERIC_FALLBACK_TITLE = "Занятие";

function buildFallbackDisplayTitle(context) {
  const source = context && typeof context === "object" ? context : {};
  const request = source.request && typeof source.request === "object" ? source.request : {};
  const labels = FALLBACK_TITLES[source.selectedPracticeFormat];
  if (!labels) {
    return GENERIC_FALLBACK_TITLE;
  }
  if (request.mixedReview && source.selectedPracticeFormat === PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL) {
    return "Повторение";
  }
  const lesson = request.studySelection && request.studySelection.lessonNumber;
  return Number.isInteger(lesson) && lesson > 0 ? labels.forLesson(lesson) : labels.plain;
}

// context: { proposedTitle, selectedPracticeFormat, request } where request is the normalized request.
// Always returns an acceptable Russian title.
function resolveEpisodeDisplayTitle(context) {
  const source = context && typeof context === "object" ? context : {};
  return normalizeDisplayTitle(source.proposedTitle) || buildFallbackDisplayTitle(source);
}

module.exports = {
  DISPLAY_TITLE_TARGET_CHARS,
  DISPLAY_TITLE_MAX_CHARS,
  normalizeDisplayTitle,
  resolveEpisodeDisplayTitle
};
