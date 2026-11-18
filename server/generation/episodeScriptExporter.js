"use strict";

const { ERROR_CODES } = require("./constants");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const SECTION_TYPE_LABELS = {
  brief_intro: "Brief Intro",
  transformation_practice: "Transformation Practice",
  brief_outro: "Brief Outro",
  setup: "Setup",
  phrase_warmup: "Phrase Warmup",
  sentence_build: "Sentence Build",
  controlled_variation: "Controlled Variation",
  mini_dialogue: "Mini Dialogue",
  final_natural_pass: "Final Natural Pass",
  guided_warmup: "Guided Warmup",
  recognition_drill: "Recognition Drill",
  production_drill: "Production Drill",
  contrast_or_variation_drill: "Contrast or Variation Drill",
  dialogue_recognition: "Dialogue Recognition",
  dialogue_repeat: "Dialogue Repeat",
  dialogue_shadowing: "Dialogue Shadowing",
  listening_quiz: "Listening Quiz",
  production_practice: "Production Practice"
};

const ROLE_LABELS = {
  narrator_en: "[EN]",
  narrator_ru: "[RU]",
  speaker_male_ja: "[JP Male]",
  speaker_female_ja: "[JP Female]"
};

const GUIDED_GRAMMAR_SECTION_TYPE_LABELS_RU = Object.freeze({
  brief_intro: "Краткое вступление",
  guided_warmup: "Разогрев",
  recognition_drill: "Японский — русский",
  production_drill: "Русский — японский",
  contrast_or_variation_drill: "Контраст и варианты",
  dialogue_recognition: "Диалог: понимание",
  dialogue_repeat: "Диалог: повторение",
  dialogue_shadowing: "Диалог: повторение почти одновременно",
  listening_quiz: "Финальная проверка на слух",
  brief_outro: "Завершение"
});

const GUIDED_GRAMMAR_ROLE_LABELS_RU = Object.freeze({
  narrator_ru: "[РУ]",
  speaker_male_ja: "[ЯП, мужской голос]",
  speaker_female_ja: "[ЯП, женский голос]"
});

function repeatMarker(count) {
  if (!Number.isInteger(count) || count <= 1) {
    return "";
  }
  return ` ×${count}`;
}

function exportEpisodeScript(episode) {
  if (!episode || typeof episode !== "object") {
    throw createError(ERROR_CODES.SCRIPT_EXPORT_FAILED, "episode must be an object.");
  }

  const lines = [];
  const episodeType = String(episode.episode_type || "").trim();
  const isGuidedGrammarLesson = episodeType === "guided_grammar_lesson";

  const title = String(episode.title || "").trim();
  if (title) {
    lines.push(title);
    lines.push("");
  }

  const topic = String(episode.topic || "").trim();
  if (topic) {
    lines.push(isGuidedGrammarLesson ? `Тема: ${topic}` : `Topic: ${topic}`);
    lines.push("");
  }

  if (episodeType) {
    lines.push(isGuidedGrammarLesson ? "Формат: грамматический аудиоурок" : `Type: ${episodeType}`);
    lines.push("");
  }

  const sections = Array.isArray(episode.sections) ? episode.sections : [];
  for (const section of sections) {
    const sectionType = String((section && section.type) || "").trim();
    const sectionLabel = isGuidedGrammarLesson
      ? (GUIDED_GRAMMAR_SECTION_TYPE_LABELS_RU[sectionType] || sectionType || "Раздел")
      : (SECTION_TYPE_LABELS[sectionType] || sectionType || "Section");
    lines.push(`[${sectionLabel}]`);
    lines.push("");

    const steps = Array.isArray(section && section.steps) ? section.steps : [];
    for (const step of steps) {
      const text = String((step && step.text) || "").trim();
      if (!text) {
        continue;
      }

      const roleLabel = isGuidedGrammarLesson
        ? (GUIDED_GRAMMAR_ROLE_LABELS_RU[step.role] || "")
        : (ROLE_LABELS[step.role] || "");
      const count = step && typeof step.repeatCount === "number" ? step.repeatCount : 1;
      const marker = repeatMarker(count);

      const line = roleLabel ? `${roleLabel} ${text}${marker}` : `${text}${marker}`;
      lines.push(line);
      lines.push("");
    }
  }

  // Trim trailing blank lines.
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const text = lines.join("\n");
  if (!text) {
    throw createError(ERROR_CODES.SCRIPT_EXPORT_FAILED, "Episode produced an empty script export.");
  }

  const txtBuffer = Buffer.from(text, "utf8");

  return {
    text,
    txtBuffer,
    contentType: "text/plain; charset=utf-8",
    byteLength: txtBuffer.length
  };
}

module.exports = {
  exportEpisodeScript,
  SECTION_TYPE_LABELS,
  ROLE_LABELS,
  GUIDED_GRAMMAR_SECTION_TYPE_LABELS_RU,
  GUIDED_GRAMMAR_ROLE_LABELS_RU
};
