"use strict";

const { ERROR_CODES } = require("./constants");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const SECTION_TYPE_LABELS = {
  introduction: "Introduction",
  short_practice: "Short practice",
  expanded_practice: "Expanded practice",
  repeat_after: "Repeat after",
  shadowing: "Shadowing",
  natural_speed: "Natural speed"
};

function repeatMarker(count) {
  if (!Number.isInteger(count) || count <= 1) {
    return "";
  }
  return ` \u00d7${count}`;
}

function exportLessonScript(lesson) {
  if (!lesson || typeof lesson !== "object") {
    throw createError(ERROR_CODES.SCRIPT_EXPORT_FAILED, "lesson must be an object.");
  }

  const lines = [];

  const title = String(lesson.title || "").trim();
  if (title) {
    lines.push(title);
    lines.push("");
  }

  const topic = String(lesson.topic || "").trim();
  if (topic) {
    lines.push(`Topic: ${topic}`);
    lines.push("");
  }

  const sections = Array.isArray(lesson.sections) ? lesson.sections : [];
  for (const section of sections) {
    const sectionType = String((section && section.type) || "").trim();
    const sectionLabel = SECTION_TYPE_LABELS[sectionType] || sectionType || "Section";
    lines.push(`[${sectionLabel}]`);
    lines.push("");

    const segments = Array.isArray(section && section.segments) ? section.segments : [];
    for (const segment of segments) {
      const text = String((segment && segment.text) || "").trim();
      if (!text) {
        continue;
      }
      const count = segment && typeof segment.repeatCount === "number" ? segment.repeatCount : 1;
      const marker = repeatMarker(count);
      lines.push(`${text}${marker}`);
      lines.push("");
    }
  }

  // Trim trailing blank lines.
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const text = lines.join("\n");
  if (!text) {
    throw createError(ERROR_CODES.SCRIPT_EXPORT_FAILED, "Lesson produced an empty script export.");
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
  exportLessonScript,
  SECTION_TYPE_LABELS
};
