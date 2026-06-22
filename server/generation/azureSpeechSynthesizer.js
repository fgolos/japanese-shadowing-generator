"use strict";

const { ERROR_CODES } = require("./constants");
const {
  resolveAzureSpeechConfig,
  assertAzureSpeechConfigForUse,
  buildAzureSpeechEndpoint
} = require("./azureSpeechConfig");
const { buildSpeechSsml } = require("./speechSsmlBuilder");
const { parsePcmWavBuffer } = require("./wavUtils");

function createError(code, message, diagnostics) {
  const error = new Error(message);
  error.code = code;
  if (diagnostics) {
    error.diagnostics = diagnostics;
  }
  return error;
}

function defaultSleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function safeHeader(response, headerName) {
  if (!response || !response.headers || typeof response.headers.get !== "function") {
    return null;
  }
  const value = response.headers.get(headerName);
  if (!value) {
    return null;
  }
  return String(value);
}

function getProviderRequestId(response) {
  return safeHeader(response, "x-requestid")
    || safeHeader(response, "x-ms-requestid")
    || safeHeader(response, "x-ms-request-id")
    || null;
}

function isTransientHttpStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isAbortError(error) {
  // genericity-check: allow -- infrastructure literal per genericity policy
  // genericity-check: allow -- infrastructure literal per genericity policy
  return error && (error.name === "AbortError" || error.code === "ABORT_ERR");
}

function classifyHttpError(status) {
  if (status === 400) {
    return { code: ERROR_CODES.SPEECH_INVALID_REQUEST, retryable: false };
  }
  if (status === 401 || status === 403) {
    return { code: ERROR_CODES.SPEECH_AUTH_FAILED, retryable: false };
  }
  if (status === 429) {
    return { code: ERROR_CODES.SPEECH_RATE_LIMITED, retryable: true };
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return { code: ERROR_CODES.SPEECH_PROVIDER_UNAVAILABLE, retryable: true };
  }
  return { code: ERROR_CODES.SPEECH_SYNTHESIS_FAILED, retryable: false };
}

function validateSynthesisRequest(input) {
  const synthesisKey = String(input && input.synthesisKey || "").trim();
  if (!synthesisKey) {
    throw createError(ERROR_CODES.MISSING_SYNTHESIS_MAPPING, "synthesisKey is required.");
  }

  const text = String(input && input.text || "").trim();
  if (!text) {
    throw createError(ERROR_CODES.EMPTY_SEGMENT_TEXT, "text is required for Azure speech synthesis.");
  }

  return {
    synthesisKey,
    text,
    synthesisSpeed: input.synthesisSpeed
  };
}

async function requestAzureSpeech(request, resolvedConfig, options) {
  const endpoint = buildAzureSpeechEndpoint(resolvedConfig);
  const timeoutMs = resolvedConfig.requestTimeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = options.fetchImpl || global.fetch;

  if (typeof fetchImpl !== "function") {
    throw createError(ERROR_CODES.SPEECH_SYNTHESIS_FAILED, "fetch implementation is not available.");
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": resolvedConfig.outputFormat,
        "Ocp-Apim-Subscription-Key": resolvedConfig.key,
        "User-Agent": resolvedConfig.userAgent
      },
      body: request.ssml,
      signal: controller.signal
    });

    if (!response.ok) {
      const mapped = classifyHttpError(response.status);
      throw createError(
        mapped.code,
        `Azure Speech request failed with status ${response.status}.`,
        {
          retryable: mapped.retryable,
          status: response.status,
          providerRequestId: getProviderRequestId(response)
        }
      );
    }

    const audioBytes = Buffer.from(await response.arrayBuffer());
    if (audioBytes.length === 0) {
      throw createError(ERROR_CODES.SPEECH_EMPTY_AUDIO, "Azure Speech returned empty audio.", {
        retryable: false,
        status: response.status,
        providerRequestId: getProviderRequestId(response)
      });
    }

    let parsed;
    try {
      parsed = parsePcmWavBuffer(audioBytes);
    } catch (error) {
      throw createError(ERROR_CODES.SPEECH_AUDIO_FORMAT_INVALID, "Azure Speech returned unsupported or malformed WAV audio.", {
        retryable: false,
        providerRequestId: getProviderRequestId(response),
        wavErrorCode: error && error.code ? error.code : null
      });
    }

    return {
      synthesisKey: request.synthesisKey,
      wavBuffer: audioBytes,
      diagnostics: {
        provider: "azure",
        voice: resolvedConfig.voice,
        locale: resolvedConfig.locale,
        outputFormat: resolvedConfig.outputFormat,
        synthesisKey: request.synthesisKey,
        durationMs: parsed.durationMs,
        byteLength: audioBytes.length,
        providerRequestId: getProviderRequestId(response)
      }
    };
  } catch (error) {
    if (isAbortError(error)) {
      throw createError(ERROR_CODES.SPEECH_PROVIDER_TIMEOUT, "Azure Speech request timed out.", {
        retryable: true
      });
    }

    if (error && error.code) {
      throw error;
    }

    throw createError(ERROR_CODES.SPEECH_PROVIDER_UNAVAILABLE, "Azure Speech request failed due to a network error.", {
      retryable: true
    });
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeAzureSpeechWav(synthesisInput, options) {
  const cfg = options || {};
  const request = validateSynthesisRequest(synthesisInput || {});

  const resolvedConfig = assertAzureSpeechConfigForUse(
    resolveAzureSpeechConfig({
      ...(cfg.speechConfig || {}),
      // Per-request planning values must win over global defaults for podcast-drill role voices.
      voice: synthesisInput.voice || (cfg.speechConfig && cfg.speechConfig.voice),
      locale: synthesisInput.locale || (cfg.speechConfig && cfg.speechConfig.locale),
      outputFormat: synthesisInput.outputFormat || (cfg.speechConfig && cfg.speechConfig.outputFormat),
      env: cfg.env
    })
  );

  const ssml = buildSpeechSsml({
    text: request.text,
    synthesisSpeed: request.synthesisSpeed,
    voice: resolvedConfig.voice,
    locale: resolvedConfig.locale
  });

  const maxAttempts = resolvedConfig.retryAttempts;
  const sleep = typeof cfg.sleep === "function" ? cfg.sleep : defaultSleep;

  let attempt = 0;
  let lastError = null;

  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      const result = await requestAzureSpeech({ ...request, ssml }, resolvedConfig, cfg);
      result.diagnostics.retryCount = attempt - 1;
      return result;
    } catch (error) {
      lastError = error;
      const isRetryable = Boolean(error && error.diagnostics && error.diagnostics.retryable);
      if (!isRetryable || attempt >= maxAttempts) {
        if (error && error.diagnostics) {
          error.diagnostics.retryCount = attempt - 1;
        }
        throw error;
      }

      const backoffMs = attempt === 1 ? 500 : 1500;
      await sleep(backoffMs);
    }
  }

  throw lastError || createError(ERROR_CODES.SPEECH_SYNTHESIS_FAILED, "Azure Speech synthesis failed.");
}

module.exports = {
  synthesizeAzureSpeechWav,
  classifyHttpError,
  isTransientHttpStatus,
  getProviderRequestId
};
