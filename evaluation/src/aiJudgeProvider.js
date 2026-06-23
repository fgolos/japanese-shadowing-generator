"use strict";

// Evaluation-only Azure OpenAI judge provider.
//
// This module is NOT the production provider adapter. It mirrors the Azure URL
// forms and request/response shapes used by the production adapter, but it is
// entirely separate so production provider behavior is never changed for the
// evaluator. Tests inject a fake fetch; no network is performed by `npm test`.

const { JUDGE_PROVIDER_SCHEMA } = require("./aiJudge");

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_API_VERSION = "2024-06-01";
const DEFAULT_MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
const DEFAULT_MAX_PROMPT_CHARS = 60000;
const STRUCTURED_OUTPUT_NAME = "episode_quality_review";

function readConfig(env) {
  const source = env && typeof env === "object" ? env : process.env;
  const pick = (evalKey, fallbackKey) => {
    const evalValue = source[evalKey];
    if (typeof evalValue === "string" && evalValue.trim()) {
      return evalValue.trim();
    }
    const fallbackValue = fallbackKey ? source[fallbackKey] : undefined;
    return typeof fallbackValue === "string" ? fallbackValue.trim() : "";
  };

  const timeoutRaw = Number(source.EVAL_JUDGE_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.floor(timeoutRaw) : DEFAULT_TIMEOUT_MS;

  return {
    provider: readProviderName(source),
    endpoint: readConfigEndpoint(pick),
    apiKey: pick("EVAL_JUDGE_AZURE_OPENAI_API_KEY", "AZURE_OPENAI_API_KEY"),
    deployment: pick("EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT", "AZURE_OPENAI_DEPLOYMENT"),
    apiVersion: pick("EVAL_JUDGE_AZURE_OPENAI_API_VERSION", "AZURE_OPENAI_API_VERSION") || DEFAULT_API_VERSION,
    timeoutMs
  };
}

function readProviderName(source) {
  const raw = typeof source.EVAL_JUDGE_PROVIDER === "string" && source.EVAL_JUDGE_PROVIDER.trim()
    ? source.EVAL_JUDGE_PROVIDER.trim()
    : "azure_openai";
  return raw.toLowerCase();
}

function readConfigEndpoint(pick) {
  return pick("EVAL_JUDGE_AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_ENDPOINT").replace(/\/+$/, "");
}

function isAzureResponsesUrl(url) {
  return /\/openai\/responses(?:\?|$)/i.test(String(url || ""));
}

function buildAzureUrl(config) {
  const { endpoint, deployment, apiVersion } = config;
  if (!endpoint || !deployment) {
    const error = new Error("Missing Azure OpenAI judge configuration values.");
    error.code = "JUDGE_PROVIDER_CONFIG_INVALID";
    throw error;
  }

  if (endpoint.includes("/openai/responses") || endpoint.includes("/openai/deployments/")) {
    if (endpoint.includes("api-version=")) {
      return endpoint;
    }
    const separator = endpoint.includes("?") ? "&" : "?";
    return `${endpoint}${separator}api-version=${encodeURIComponent(apiVersion)}`;
  }

  return `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
}

function estimateImageBytes(dataUrl) {
  if (typeof dataUrl !== "string") {
    return 0;
  }
  const commaIndex = dataUrl.indexOf(",");
  const base64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
  // 4 base64 chars encode 3 bytes.
  return Math.floor((base64.length * 3) / 4);
}

// Cap total source-image bytes; drop images beyond the cap rather than failing.
function capImages(images, maxTotalBytes) {
  const capped = [];
  let total = 0;
  for (const image of (Array.isArray(images) ? images : [])) {
    const dataUrl = typeof image === "string" ? image : (image && image.dataUrl);
    if (typeof dataUrl !== "string" || !dataUrl) {
      continue;
    }
    const bytes = estimateImageBytes(dataUrl);
    if (total + bytes > maxTotalBytes) {
      break;
    }
    total += bytes;
    capped.push(dataUrl);
  }
  return capped;
}

function capPrompt(text, maxChars) {
  if (typeof text !== "string") {
    return "";
  }
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

function buildChatCompletionsBody(systemPrompt, userPrompt, imageDataUrls) {
  const userContent = imageDataUrls.length > 0
    ? [
      { type: "text", text: userPrompt },
      ...imageDataUrls.map((url) => ({ type: "image_url", image_url: { url } }))
    ]
    : userPrompt;
  return {
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent }
    ],
    temperature: 0.2,
    // Request strict structured output so the model returns the exact contract.
    response_format: {
      type: "json_schema",
      json_schema: {
        name: STRUCTURED_OUTPUT_NAME,
        strict: true,
        schema: JUDGE_PROVIDER_SCHEMA
      }
    }
  };
}

function buildResponsesBody(systemPrompt, userPrompt, imageDataUrls, deployment) {
  const userContent = [{ type: "input_text", text: userPrompt }];
  for (const url of imageDataUrls) {
    userContent.push({ type: "input_image", image_url: url });
  }
  return {
    model: deployment,
    input: [
      { role: "system", content: [{ type: "input_text", text: systemPrompt }] },
      { role: "user", content: userContent }
    ],
    // Responses API form of strict structured output.
    text: {
      format: {
        type: "json_schema",
        name: STRUCTURED_OUTPUT_NAME,
        strict: true,
        schema: JUDGE_PROVIDER_SCHEMA
      }
    }
  };
}

// Detect whether a provider error body explicitly rejects structured outputs as
// unsupported. The body is used ONLY for this classification and is discarded;
// it is never surfaced or persisted.
function bodyRejectsStructuredOutput(bodyText, status) {
  if (status !== 400 || typeof bodyText !== "string" || !bodyText) {
    return false;
  }
  const mentionsStructured = /response_format|json_schema|json schema|text\.format|structured output/i.test(bodyText);
  const mentionsUnsupported = /unsupported|not supported|does not support|isn't supported|is not supported|unknown|unrecognized/i.test(bodyText);
  return mentionsStructured && mentionsUnsupported;
}

function extractChatFinishReason(payload) {
  if (payload && Array.isArray(payload.choices) && payload.choices[0]) {
    const reason = payload.choices[0].finish_reason;
    return typeof reason === "string" ? reason : null;
  }
  return null;
}

function extractResponsesFinishReason(payload) {
  if (payload && typeof payload.status === "string") {
    return payload.status;
  }
  const output = payload && Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    if (item && typeof item.status === "string") {
      return item.status;
    }
  }
  return null;
}

// Normalize token usage across the Chat Completions and Responses payload forms.
function extractUsage(payload) {
  const usage = payload && typeof payload.usage === "object" ? payload.usage : null;
  if (!usage) {
    return null;
  }
  const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return {
    promptTokens: num(usage.prompt_tokens) ?? num(usage.input_tokens),
    completionTokens: num(usage.completion_tokens) ?? num(usage.output_tokens),
    totalTokens: num(usage.total_tokens)
  };
}

function readRequestId(response) {
  if (!response || !response.headers || typeof response.headers.get !== "function") {
    return null;
  }
  const candidates = ["apim-request-id", "x-request-id", "x-ms-request-id", "request-id"];
  for (const name of candidates) {
    try {
      const value = response.headers.get(name);
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    } catch (_error) {
      // ignore header read failures
    }
  }
  return null;
}

function extractContentFromResponsesPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return "";
  }
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text;
  }
  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    const content = Array.isArray(item && item.content) ? item.content : [];
    for (const part of content) {
      if (part && typeof part.text === "string" && part.text.trim()) {
        return part.text;
      }
    }
  }
  return "";
}

function extractContentFromChatPayload(payload) {
  if (payload && Array.isArray(payload.choices) && payload.choices[0] && payload.choices[0].message) {
    return String(payload.choices[0].message.content || "");
  }
  return "";
}

// Create an evaluation judge provider.
//   options.env:    environment object (defaults to process.env)
//   options.fetch:  injected fetch implementation (tests provide a fake)
function createAiJudgeProvider(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const config = readConfig(cfg.env);
  const fetchImpl = typeof cfg.fetch === "function"
    ? cfg.fetch
    : (typeof fetch === "function" ? fetch : null);
  const maxTotalImageBytes = Number.isFinite(cfg.maxTotalImageBytes) && cfg.maxTotalImageBytes > 0
    ? cfg.maxTotalImageBytes
    : DEFAULT_MAX_TOTAL_IMAGE_BYTES;
  const maxPromptChars = Number.isFinite(cfg.maxPromptChars) && cfg.maxPromptChars > 0
    ? cfg.maxPromptChars
    : DEFAULT_MAX_PROMPT_CHARS;

  async function complete(prompt) {
    if (!fetchImpl) {
      const error = new Error("No fetch implementation available for judge provider.");
      error.code = "JUDGE_PROVIDER_UNAVAILABLE";
      throw error;
    }
    if (config.provider !== "azure_openai") {
      const error = new Error("Unsupported judge provider.");
      error.code = "JUDGE_PROVIDER_CONFIG_INVALID";
      throw error;
    }
    if (!config.apiKey) {
      const error = new Error("Missing Azure OpenAI judge credentials.");
      error.code = "JUDGE_PROVIDER_CONFIG_INVALID";
      throw error;
    }

    const url = buildAzureUrl(config);
    const isResponses = isAzureResponsesUrl(url);
    const systemPrompt = capPrompt(prompt && prompt.systemPrompt, maxPromptChars);
    const userPrompt = capPrompt(prompt && prompt.userPrompt, maxPromptChars);
    const imageDataUrls = capImages(prompt && prompt.images, maxTotalImageBytes);

    const body = isResponses
      ? buildResponsesBody(systemPrompt, userPrompt, imageDataUrls, config.deployment)
      : buildChatCompletionsBody(systemPrompt, userPrompt, imageDataUrls);
    const apiSurface = isResponses ? "responses" : "chat_completions";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    const startedAt = Date.now();

    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-key": config.apiKey },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (error) {
      clearTimeout(timer);
      if (error && error.name === "AbortError") {
        const timeoutError = new Error("Judge provider request timed out.");
        timeoutError.code = "JUDGE_PROVIDER_TIMEOUT";
        // Do NOT retry: a second attempt would be an unexpected second paid call.
        throw timeoutError;
      }
      const providerError = new Error("Judge provider request failed.");
      providerError.code = "JUDGE_PROVIDER_ERROR";
      throw providerError;
    }

    try {
      if (!response || !response.ok) {
        // Read the body ONLY to classify a structured-output rejection, then
        // discard it. Provider internals never surface or get persisted.
        let bodyText = "";
        try {
          if (response && typeof response.text === "function") {
            bodyText = String((await response.text()) || "");
          }
        } catch (_error) {
          bodyText = "";
        }
        const status = response ? response.status : "unknown";
        const numericStatus = typeof status === "number" ? status : null;
        if (bodyRejectsStructuredOutput(bodyText, numericStatus)) {
          const unsupported = new Error("Judge provider does not support structured output.");
          unsupported.code = "JUDGE_STRUCTURED_OUTPUT_UNSUPPORTED";
          unsupported.diagnostics = { apiSurface, httpStatus: numericStatus };
          throw unsupported;
        }
        const error = new Error(`Judge provider returned status ${status}.`);
        error.code = "JUDGE_PROVIDER_ERROR";
        error.diagnostics = { apiSurface, httpStatus: numericStatus };
        throw error;
      }

      let payload;
      try {
        payload = await response.json();
      } catch (_error) {
        const error = new Error("Judge provider returned an unreadable body.");
        error.code = "JUDGE_PROVIDER_ERROR";
        error.diagnostics = { apiSurface, httpStatus: typeof response.status === "number" ? response.status : null };
        throw error;
      }

      const rawText = isResponses
        ? extractContentFromResponsesPayload(payload)
        : extractContentFromChatPayload(payload);
      const text = String(rawText || "");

      return {
        rawText: text,
        diagnostics: {
          apiSurface,
          httpStatus: typeof response.status === "number" ? response.status : null,
          requestId: readRequestId(response),
          finishReason: isResponses
            ? extractResponsesFinishReason(payload)
            : extractChatFinishReason(payload),
          outputCharacters: text.length,
          usage: extractUsage(payload),
          elapsedMs: Date.now() - startedAt
        }
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    complete,
    deployment: config.deployment,
    isConfigured: Boolean(config.apiKey && config.endpoint && config.deployment)
  };
}

// Informational: report whether the judge deployment differs from the generation
// deployment. A model judging its own output is useful but not independent.
function judgeIndependentDeployment(env) {
  const source = env && typeof env === "object" ? env : process.env;
  const judgeDeployment = (typeof source.EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT === "string"
    && source.EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT.trim())
    ? source.EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT.trim()
    : (typeof source.AZURE_OPENAI_DEPLOYMENT === "string" ? source.AZURE_OPENAI_DEPLOYMENT.trim() : "");
  const generationDeployment = typeof source.AZURE_OPENAI_DEPLOYMENT === "string"
    ? source.AZURE_OPENAI_DEPLOYMENT.trim()
    : "";
  if (!judgeDeployment || !generationDeployment) {
    return false;
  }
  return judgeDeployment !== generationDeployment;
}

module.exports = {
  createAiJudgeProvider,
  readConfig,
  buildAzureUrl,
  isAzureResponsesUrl,
  buildChatCompletionsBody,
  buildResponsesBody,
  capImages,
  estimateImageBytes,
  judgeIndependentDeployment,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_TOTAL_IMAGE_BYTES,
  DEFAULT_MAX_PROMPT_CHARS
};
