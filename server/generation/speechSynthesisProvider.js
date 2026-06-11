"use strict";

const { ERROR_CODES } = require("./constants");
const { synthesizeMockSpeechWav } = require("./mockSpeechSynthesizer");
const { synthesizeAzureSpeechWav } = require("./azureSpeechSynthesizer");
const { resolveSpeechMode, resolveAzureSpeechConfig } = require("./azureSpeechConfig");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function synthesizeSpeechRequest(request, options) {
  const cfg = options || {};
  const mode = resolveSpeechMode({
    speechMode: cfg.speechMode,
    env: cfg.env
  });

  if (mode === "mock") {
    return synthesizeMockSpeechWav(request, cfg.mockOptions);
  }

  if (mode === "azure") {
    return synthesizeAzureSpeechWav(request, {
      speechConfig: resolveAzureSpeechConfig({
        ...(cfg.speechConfig || {}),
        env: cfg.env
      }),
      env: cfg.env,
      fetchImpl: cfg.fetchImpl,
      sleep: cfg.sleep
    });
  }

  throw createError(ERROR_CODES.SPEECH_MODE_INVALID, `Unsupported speech mode: ${mode}`);
}

module.exports = {
  synthesizeSpeechRequest
};
