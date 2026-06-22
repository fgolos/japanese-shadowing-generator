"use strict";

const { ERROR_CODES, SYNTHESIS_SPEED_BOUNDS } = require("./constants");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function escapeXmlText(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function synthesisSpeedToProsodyRate(speed) {
  if (
    !Number.isFinite(speed)
    || speed < SYNTHESIS_SPEED_BOUNDS.MIN
    || speed > SYNTHESIS_SPEED_BOUNDS.MAX
  ) {
    throw createError(
      ERROR_CODES.SSML_BUILD_FAILED,
      `synthesisSpeed must be between ${SYNTHESIS_SPEED_BOUNDS.MIN} and ${SYNTHESIS_SPEED_BOUNDS.MAX}.`
    );
  }

  const percent = Math.round((speed - 1) * 100);
  const sign = percent >= 0 ? "+" : "";
  return `${sign}${percent}%`;
}

function buildSpeechSsml(input) {
  const payload = input || {};

  const text = String(payload.text || "").trim();
  if (!text) {
    throw createError(ERROR_CODES.SSML_BUILD_FAILED, "text is required to build SSML.");
  }

  const voice = String(payload.voice || "").trim();
  if (!voice) {
    throw createError(ERROR_CODES.SSML_BUILD_FAILED, "voice is required to build SSML.");
  }

  const locale = String(payload.locale || "").trim();
  if (!locale) {
    throw createError(ERROR_CODES.SSML_BUILD_FAILED, "locale is required to build SSML.");
  }

  const rate = synthesisSpeedToProsodyRate(payload.synthesisSpeed);
  const escapedText = escapeXmlText(text);

  return [
    `<speak version=\"1.0\" xmlns=\"http://www.w3.org/2001/10/synthesis\" xml:lang=\"${locale}\">`,
    `<voice name=\"${voice}\"><prosody rate=\"${rate}\">${escapedText}</prosody></voice>`,
    // genericity-check: allow -- infrastructure literal per genericity policy
    "</speak>"
  ].join("");
}

module.exports = {
  escapeXmlText,
  synthesisSpeedToProsodyRate,
  buildSpeechSsml
};
