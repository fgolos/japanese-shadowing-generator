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
  listening_quiz: "Listening Quiz"
};

const ROLE_LABELS = {
  narrator_en: "[EN]",
  narrator_ru: "[RU]",
  speaker_male_ja: "[JP Male]",
  speaker_female_ja: "[JP Female]"
};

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

  const title = String(episode.title || "").trim();
  if (title) {
    lines.push(title);
    lines.push("");
  }

  const topic = String(episode.topic || "").trim();
  if (topic) {
    lines.push(`Topic: ${topic}`);
    lines.push("");
  }

  const episodeType = String(episode.episode_type || "").trim();
  if (episodeType) {
    lines.push(`Type: ${episodeType}`);
    lines.push("");
  }

  const sections = Array.isArray(episode.sections) ? episode.sections : [];
  for (const section of sections) {
    const sectionType = String((section && section.type) || "").trim();
    const sectionLabel = SECTION_TYPE_LABELS[sectionType] || sectionType || "Section";
    lines.push(`[${sectionLabel}]`);
    lines.push("");

    const steps = Array.isArray(section && section.steps) ? section.steps : [];
    for (const step of steps) {
      const text = String((step && step.text) || "").trim();
      if (!text) {
        continue;
      }

      const roleLabel = ROLE_LABELS[step.role] || "";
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
  ROLE_LABELS
};
