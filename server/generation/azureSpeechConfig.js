"use strict";

const { ERROR_CODES } = require("./constants");

const DEFAULT_SPEECH_MODE = "mock";
const DEFAULT_SPEECH_PROVIDER = "azure";
const DEFAULT_AZURE_LOCALE = "ja-JP";
const DEFAULT_AZURE_OUTPUT_FORMAT = "riff-24khz-16bit-mono-pcm";
const DEFAULT_AZURE_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_AZURE_MAX_CONCURRENCY = 2;
const DEFAULT_AZURE_RETRY_ATTEMPTS = 3;
const DEFAULT_AZURE_USER_AGENT = "japanese-shadowing-generator/phase5-tts";

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeMode(value) {
  return String(value || DEFAULT_SPEECH_MODE).trim().toLowerCase();
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number(value);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  return fallback;
}

function resolveSpeechMode(options) {
  const cfg = options || {};
  const env = cfg.env || process.env;
  const rawMode = normalizeMode(cfg.speechMode || env.SPEECH_MODE || DEFAULT_SPEECH_MODE);
  // genericity-check: allow -- infrastructure literal per genericity policy
  const mode = rawMode === "azure" ? "real" : rawMode;

  if (mode !== "mock" && mode !== "real") {
    throw createError(ERROR_CODES.SPEECH_MODE_INVALID, `Unsupported speech mode: ${mode}`);
  }

  return mode;
}

function resolveSpeechProvider(options) {
  const cfg = options || {};
  const env = cfg.env || process.env;
  const mode = resolveSpeechMode({ speechMode: cfg.speechMode, env });

  if (mode === "mock") {
    return "mock";
  }

  const provider = String(cfg.speechProvider || env.SPEECH_PROVIDER || DEFAULT_SPEECH_PROVIDER)
    .trim()
    .toLowerCase();

  // genericity-check: allow -- infrastructure literal per genericity policy
  if (provider !== "azure") {
    throw createError(ERROR_CODES.SPEECH_MODE_INVALID, `Unsupported speech provider: ${provider}`);
  }

  return provider;
}

function buildAzureSpeechEndpoint(config) {
  const explicitEndpoint = String(config.endpoint || "").trim().replace(/\/+$/, "");
  if (explicitEndpoint) {
    return explicitEndpoint;
  }

  const region = String(config.region || "").trim();
  if (!region) {
    throw createError(ERROR_CODES.SPEECH_CONFIG_MISSING, "Azure Speech region is required when endpoint is not provided.");
  }

  return `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
}

function resolveAzureSpeechConfig(options) {
  const cfg = options || {};
  const env = cfg.env || process.env;

  return {
    key: String(cfg.key || env.AZURE_SPEECH_KEY || "").trim(),
    region: String(cfg.region || env.AZURE_SPEECH_REGION || "").trim(),
    endpoint: String(cfg.endpoint || env.AZURE_SPEECH_ENDPOINT || "").trim(),
    voice: String(cfg.voice || env.AZURE_SPEECH_VOICE || "").trim(),
    locale: String(cfg.locale || env.AZURE_SPEECH_LOCALE || DEFAULT_AZURE_LOCALE).trim(),
    outputFormat: String(
      cfg.outputFormat || env.AZURE_SPEECH_OUTPUT_FORMAT || DEFAULT_AZURE_OUTPUT_FORMAT
    ).trim(),
    requestTimeoutMs: parsePositiveInteger(
      cfg.requestTimeoutMs || env.AZURE_SPEECH_REQUEST_TIMEOUT_MS,
      DEFAULT_AZURE_REQUEST_TIMEOUT_MS
    ),
    maxConcurrency: parsePositiveInteger(
      cfg.maxConcurrency || env.AZURE_SPEECH_MAX_CONCURRENCY,
      DEFAULT_AZURE_MAX_CONCURRENCY
    ),
    retryAttempts: parsePositiveInteger(
      cfg.retryAttempts || env.AZURE_SPEECH_RETRY_ATTEMPTS,
      DEFAULT_AZURE_RETRY_ATTEMPTS
    ),
    userAgent: String(cfg.userAgent || DEFAULT_AZURE_USER_AGENT).trim() || DEFAULT_AZURE_USER_AGENT,
    synthesisSettingsVersion: typeof cfg.synthesisSettingsVersion !== "undefined"
      ? cfg.synthesisSettingsVersion
      : typeof env.AZURE_SPEECH_SYNTHESIS_SETTINGS_VERSION !== "undefined"
        ? env.AZURE_SPEECH_SYNTHESIS_SETTINGS_VERSION
        : undefined
  };
}

function assertAzureSpeechConfigForUse(config) {
  const resolved = config || {};

  if (!String(resolved.key || "").trim()) {
    throw createError(ERROR_CODES.SPEECH_CONFIG_MISSING, "Azure Speech key is required for azure speech mode.");
  }
  if (!String(resolved.voice || "").trim()) {
    throw createError(ERROR_CODES.SPEECH_CONFIG_MISSING, "Azure Speech voice is required for azure speech mode.");
  }
  if (!String(resolved.locale || "").trim()) {
    throw createError(ERROR_CODES.SPEECH_CONFIG_MISSING, "Azure Speech locale is required for azure speech mode.");
  }

  buildAzureSpeechEndpoint(resolved);

  return resolved;
}

module.exports = {
  DEFAULT_SPEECH_MODE,
  DEFAULT_SPEECH_PROVIDER,
  DEFAULT_AZURE_LOCALE,
  DEFAULT_AZURE_OUTPUT_FORMAT,
  DEFAULT_AZURE_REQUEST_TIMEOUT_MS,
  DEFAULT_AZURE_MAX_CONCURRENCY,
  DEFAULT_AZURE_RETRY_ATTEMPTS,
  DEFAULT_AZURE_USER_AGENT,
  resolveSpeechMode,
  resolveSpeechProvider,
  resolveAzureSpeechConfig,
  assertAzureSpeechConfigForUse,
  buildAzureSpeechEndpoint
};
