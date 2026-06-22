"use strict";

const { ERROR_CODES } = require("./constants");
const { synthesizeMockSpeechWav } = require("./mockSpeechSynthesizer");
const { synthesizeAzureSpeechWav } = require("./azureSpeechSynthesizer");
const { resolveSpeechMode, resolveSpeechProvider, resolveAzureSpeechConfig } = require("./azureSpeechConfig");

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
  const provider = resolveSpeechProvider({
    speechMode: cfg.speechMode,
    speechProvider: cfg.speechProvider,
    env: cfg.env
  });

  if (mode === "mock") {
    return synthesizeMockSpeechWav(request, cfg.mockOptions);
  }

  // genericity-check: allow -- infrastructure literal per genericity policy
  if (mode === "real" && provider === "azure") {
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

  throw createError(ERROR_CODES.SPEECH_MODE_INVALID, `Unsupported speech mode/provider: ${mode}/${provider}`);
}

module.exports = {
  synthesizeSpeechRequest
};
