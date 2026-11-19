"use strict";

// Active Production Drill policy: the code-owned facts shared by the generator,
// the episode builder and the episode contract.
//
// Learning sequence per item (the learner produces first, then compares):
//   1. a Russian meaning or situation cue
//   2. a silent answer window (the learner says the Japanese sentence aloud)
//   3. ONE natural Japanese model, heard only after the window
//   4. a short pause to repeat the model
//
// Everything here is grammar-agnostic: no construction, topic or level is named.

const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");
const {
  detectEnglishInRussian,
  detectRussianStudyInstruction,
  countRussianSentences
} = require("./dialoguePracticeStructuredValidator");

const EPISODE_TYPE = "active_production_drill";
const SECTION_ORDER = Object.freeze(["brief_intro", "production_practice", "brief_outro"]);

const NARRATOR_ROLE = "narrator_ru";
// One Japanese voice for every model. A voice that depended on the item or the
// grammar could tell the learner the answer before they speak.
const MODEL_JAPANESE_ROLE = "speaker_female_ja";

const NARRATION = Object.freeze({
  intro: "Я говорю фразу по-русски. Скажи её по-японски вслух. Потом услышишь образец и повторишь.",
  outro: "На сегодня всё."
});

const SYNTHESIS_SPEEDS = Object.freeze({ narratorRu: 0.97, japaneseModel: 0.95 });

// The silent window is where the learner composes the sentence, so it is long
// and grows with the model. About 6-8 s for an ordinary sentence of 12-26
// characters; clamped so a very short or very long item stays usable.
const PRODUCTION_WINDOW = Object.freeze({ baseMs: 4000, perCharMs: 150, minMs: 5000, maxMs: 10000 });
// The repeat window after the model only needs to fit the sentence once. Listening
// feedback found the earlier 2-4 s too tight to say the model aloud comfortably, so
// the whole range moved up by about one second (2.2 s + 120 ms per character,
// clamped to 3-5 s). The production window above is unchanged.
const REPEAT_WINDOW = Object.freeze({ baseMs: 2200, perCharMs: 120, minMs: 3000, maxMs: 5000 });

const MAX_CUE_LENGTH = 200;
const MAX_CUE_SENTENCES = 2;
const MAX_MODEL_CHARS = 60;
const MAX_MODEL_SENTENCES = 2;

function compactLength(text) {
  return String(text || "").replace(/\s+/g, "").length;
}

function clampWindow(window, japaneseText) {
  const raw = window.baseMs + window.perCharMs * compactLength(japaneseText);
  const clamped = Math.min(window.maxMs, Math.max(window.minMs, raw));
  return Math.round(clamped / 100) * 100;
}

function resolveProductionWindowMs(japaneseModel) {
  return clampWindow(PRODUCTION_WINDOW, japaneseModel);
}

function resolveRepeatWindowMs(japaneseModel) {
  return clampWindow(REPEAT_WINDOW, japaneseModel);
}

const CYRILLIC_RE = /[\u0400-\u04FF]/;
const JAPANESE_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/;
const LATIN_RE = /[A-Za-z]/;
// A bracketed reading or note after a sentence would be spoken aloud by the TTS.
const BRACKET_RE = /[()\[\]（）［］【】]/;

// A cue states a meaning or a situation. It must not name the grammar, tell the
// learner which construction to use, or give an instruction about the exercise;
// each of those would make the cue a hint instead of a meaning.
const CUE_GRAMMAR_HINT_RE = new RegExp(
  [
    "грамматик",
    "конструкци",
    "в\\s+форме",
    "используй",
    "используя",
    "употреби",
    "по\\s+образцу",
    "шаблон",
    "спряжени",
    "сослагательн",
    "уступительн",
    "условн\\p{L}*\\s+(форм|наклонени|предложени)",
    "по-японски",
    "на\\s+японском"
  ].join("|"),
  "iu"
);

// Returns a problem code for a Russian cue, or null. Structural only: whether the
// cue is faithful, natural and clear is the reviewer's job.
function detectCueProblem(cue) {
  const text = String(cue || "").replace(/\s+/g, " ").trim();
  if (!text) {
    return "cue_empty";
  }
  if (!CYRILLIC_RE.test(text)) {
    return "cue_not_russian";
  }
  if (JAPANESE_RE.test(text)) {
    return "cue_contains_japanese";
  }
  if (detectEnglishInRussian(text)) {
    return "cue_contains_english";
  }
  if (detectRussianStudyInstruction(text) || CUE_GRAMMAR_HINT_RE.test(text)) {
    return "cue_is_instruction_or_hint";
  }
  if (text.length > MAX_CUE_LENGTH || countRussianSentences(text) > MAX_CUE_SENTENCES) {
    return "cue_too_long";
  }
  return null;
}

function countJapaneseSentences(text) {
  const body = String(text || "").trim().replace(/[。！？!?]+$/u, "");
  return body ? (body.match(/[。！？!?]/gu) || []).length + 1 : 0;
}

// Returns a problem code for a Japanese model, or null.
function detectModelProblem(model) {
  const text = String(model || "").replace(/\s+/g, " ").trim();
  if (!text || !JAPANESE_RE.test(text)) {
    return "model_not_japanese";
  }
  if (LATIN_RE.test(text) || CYRILLIC_RE.test(text) || BRACKET_RE.test(text)) {
    return "model_contains_other_script";
  }
  if (detectJapaneseMetaLanguage(text)) {
    return "model_meta_language";
  }
  if (compactLength(text) > MAX_MODEL_CHARS || countJapaneseSentences(text) > MAX_MODEL_SENTENCES) {
    return "model_too_long";
  }
  return null;
}

function normalizeKey(text) {
  return String(text || "").replace(/[\s、。！？!?,.]/gu, "").toLowerCase();
}

// Validates the item list a generator produced. Pure and structural.
// Returns { valid, errorCode, diagnostics, problems }. `problems` lists each
// per-item problem as { position (1-based), code, duplicateOf? } so a caller can
// repair just those items; a duplicate names the earlier item it repeats.
function validateProductionItems(items, expectedCount) {
  if (!Array.isArray(items) || items.length !== expectedCount) {
    return {
      valid: false,
      errorCode: "ACTIVE_PRODUCTION_DRILL_INVALID_ITEM_COUNT",
      diagnostics: ["item_count_mismatch"],
      problems: []
    };
  }
  const problems = [];
  const firstCuePosition = new Map();
  const firstModelPosition = new Map();
  items.forEach((item, index) => {
    const position = index + 1;
    if (!item || typeof item.russianCue !== "string" || typeof item.japaneseModel !== "string") {
      problems.push({ position, code: "item_malformed" });
      return;
    }
    const cueProblem = detectCueProblem(item.russianCue);
    const modelProblem = detectModelProblem(item.japaneseModel);
    if (cueProblem) {
      problems.push({ position, code: cueProblem });
    }
    if (modelProblem) {
      problems.push({ position, code: modelProblem });
    }
    const cueKey = normalizeKey(item.russianCue);
    const modelKey = normalizeKey(item.japaneseModel);
    const twin = firstCuePosition.get(cueKey) || firstModelPosition.get(modelKey);
    if (twin) {
      problems.push({ position, code: "duplicate_item", duplicateOf: twin });
    }
    if (!firstCuePosition.has(cueKey)) {
      firstCuePosition.set(cueKey, position);
    }
    if (!firstModelPosition.has(modelKey)) {
      firstModelPosition.set(modelKey, position);
    }
  });
  const diagnostics = problems.map((problem) => `item_${problem.position}=${problem.code}`);
  if (problems.length > 0) {
    return { valid: false, errorCode: "ACTIVE_PRODUCTION_DRILL_INVALID_ITEM", diagnostics, problems };
  }
  return { valid: true, errorCode: null, diagnostics: [], problems: [] };
}

// Generic fixture for mock and offline runs. It is NOT derived from the request:
// a fixed set of natural, beginner-level cue/model pairs that mix conditional and
// concessive patterns with ordinary grammar, so offline runs exercise the whole
// pipeline. Real generation produces content for the requested topic.
const MOCK_ITEMS = Object.freeze([
  ["Если завтра будет дождь, я останусь дома.", "明日雨が降ったら、家にいます。"],
  ["Даже если будет дорого, я это куплю.", "高くても、買います。"],
  ["Скажи, что вчера ты ходил в библиотеку.", "昨日、図書館へ行きました。"],
  ["Если будет время, пойдём вместе в кино.", "時間があったら、いっしょに映画を見に行きましょう。"],
  ["Даже если не понимаешь слово, не волнуйся.", "言葉がわからなくても、心配しないでください。"],
  ["Спроси друга, чем он хочет заняться в воскресенье.", "日曜日は何をしたいですか。"],
  ["Если погода будет плохой, я не пойду гулять.", "天気が悪かったら、散歩に行きません。"],
  ["Даже если я устал, я пойду на работу.", "疲れていても、会社へ行きます。"],
  ["Скажи, что ты ещё не обедал.", "まだ昼ごはんを食べていません。"],
  ["Если закончишь работу, позвони мне.", "仕事が終わったら、電話してください。"],
  ["Даже если я переберусь в другой город, буду писать тебе по электронной почте.", "別の町に引っ越しても、メールを書きます。"],
  ["Попроси воды.", "すみません、お水をください。"],
  ["Если выпить лекарство, станет легче.", "薬を飲んだら、楽になりますよ。"],
  ["Скажи, что завтра у тебя совещание, поэтому ты не можешь прийти.", "明日は会議があるので、行けません。"]
].map(([russianCue, japaneseModel]) => Object.freeze({ russianCue, japaneseModel })));

function buildMockItems(count) {
  return MOCK_ITEMS.slice(0, Math.min(count, MOCK_ITEMS.length)).map((item) => ({ ...item }));
}

module.exports = {
  EPISODE_TYPE,
  SECTION_ORDER,
  NARRATOR_ROLE,
  MODEL_JAPANESE_ROLE,
  NARRATION,
  SYNTHESIS_SPEEDS,
  PRODUCTION_WINDOW,
  REPEAT_WINDOW,
  resolveProductionWindowMs,
  resolveRepeatWindowMs,
  detectCueProblem,
  detectModelProblem,
  validateProductionItems,
  buildMockItems
};
