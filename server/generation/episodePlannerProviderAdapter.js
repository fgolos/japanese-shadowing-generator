"use strict";

const {
  buildAzureChatCompletionsUrl,
  getProviderName,
  isAzureResponsesUrl
} = require("./providerAdapter");

const EPISODE_PLANNER_PROVIDER_ERROR_CODES = Object.freeze({
  UNAVAILABLE: "EPISODE_PLANNER_PROVIDER_UNAVAILABLE",
  CONFIGURATION_INVALID: "EPISODE_PLANNER_PROVIDER_CONFIGURATION_INVALID",
  MULTIMODAL_UNSUPPORTED: "EPISODE_PLANNER_PROVIDER_MULTIMODAL_UNSUPPORTED",
  INPUT_TOO_LARGE: "EPISODE_PLANNER_PROVIDER_INPUT_TOO_LARGE",
  TIMEOUT: "EPISODE_PLANNER_PROVIDER_TIMEOUT",
  REQUEST_FAILED: "EPISODE_PLANNER_PROVIDER_REQUEST_FAILED",
  RESPONSE_INVALID: "EPISODE_PLANNER_PROVIDER_RESPONSE_INVALID"
});

const DEFAULT_MAX_PLANNER_IMAGES = 6;
const DEFAULT_MAX_PLANNER_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_PLANNER_TEXT_CHARS = 30000;
const DEFAULT_REQUEST_TIMEOUT_MS = 45000;

const PROVIDER_AZURE = "azure_openai";
const PROVIDER_OPENAI_COMPATIBLE = "openai_compatible";

const BASE64_MARKER = "base64,";

function estimateDataUrlDecodedBytes(dataUrl) {
  const text = String(dataUrl || "");
  // Locate the ";base64," marker case-insensitively without decoding the image.
  const markerIndex = text.toLowerCase().indexOf(BASE64_MARKER);
  if (markerIndex < 0) {
    return 0;
  }
  const encoded = text.slice(markerIndex + BASE64_MARKER.length);
  const length = encoded.length;
  if (length === 0) {
    return 0;
  }
  let padding = 0;
  if (encoded.endsWith("==")) {
    padding = 2;
  } else if (encoded.endsWith("=")) {
    padding = 1;
  }
  const estimated = Math.floor((length * 3) / 4) - padding;
  return estimated > 0 ? estimated : 0;
}

function extractPlannerContentFromResponsesPayload(payload) {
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
      if (part && typeof part.output_text === "string" && part.output_text.trim()) {
        return part.output_text;
      }
    }
  }

  return "";
}

function failure(code) {
  return { ok: false, errorCodes: [code] };
}

function readPositiveIntegerSetting(rawValue, fallback) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.floor(parsed);
}

function resolveTimeoutMs(env) {
  const plannerTimeout = readPositiveIntegerSetting(env.EPISODE_PLANNER_TIMEOUT_MS, null);
  if (plannerTimeout !== null) {
    return plannerTimeout;
  }
  return readPositiveIntegerSetting(env.REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS);
}

function resolveLimits(env) {
  return {
    maxImages: readPositiveIntegerSetting(env.EPISODE_PLANNER_MAX_IMAGES, DEFAULT_MAX_PLANNER_IMAGES),
    maxTotalImageBytes: readPositiveIntegerSetting(
      env.EPISODE_PLANNER_MAX_TOTAL_IMAGE_BYTES,
      DEFAULT_MAX_PLANNER_TOTAL_IMAGE_BYTES
    ),
    maxTextChars: readPositiveIntegerSetting(env.EPISODE_PLANNER_MAX_TEXT_CHARS, DEFAULT_MAX_PLANNER_TEXT_CHARS)
  };
}

function normalizeImages(images) {
  if (!Array.isArray(images)) {
    return [];
  }
  return images.map((image) => ({
    mimeType: image && typeof image.mimeType === "string" ? image.mimeType : "",
    dataUrl: image && typeof image.dataUrl === "string" ? image.dataUrl : ""
  }));
}

function buildAzureChatBody(systemPrompt, userPrompt, images, deployment) {
  const imageCount = images.length;
  let userContent;
  if (imageCount === 0) {
    userContent = userPrompt;
  } else {
    userContent = [{ type: "text", text: userPrompt }];
    images.forEach((image, index) => {
      userContent.push({ type: "text", text: `Image ${index + 1} of ${imageCount} follows.` });
      userContent.push({ type: "image_url", image_url: { url: image.dataUrl } });
    });
  }
  return {
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent }
    ],
    temperature: 0.1
  };
}

function buildAzureResponsesBody(systemPrompt, userPrompt, images, deployment) {
  const imageCount = images.length;
  const userContent = [{ type: "input_text", text: userPrompt }];
  images.forEach((image, index) => {
    userContent.push({ type: "input_text", text: `Image ${index + 1} of ${imageCount} follows.` });
    userContent.push({ type: "input_image", image_url: image.dataUrl });
  });
  return {
    model: deployment,
    input: [
      { role: "system", content: [{ type: "input_text", text: systemPrompt }] },
      { role: "user", content: userContent }
    ]
  };
}

function buildOpenAiCompatibleBody(systemPrompt, userPrompt, model) {
  return {
    model,
    temperature: 0.1,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ]
  };
}

function createEpisodePlannerProviderAdapter(env, options) {
  const environment = env && typeof env === "object" ? env : {};
  const settings = options && typeof options === "object" ? options : {};
  const fetchImpl = typeof settings.fetchImpl === "function" ? settings.fetchImpl : global.fetch;

  const timeoutMs = resolveTimeoutMs(environment);
  const limits = resolveLimits(environment);

  async function generateEpisodePlan(request) {
    const source = request && typeof request === "object" ? request : {};
    const systemPrompt = String(source.systemPrompt || "");
    const userPrompt = String(source.userPrompt || "");
    const images = normalizeImages(source.images);
    const practiceLength = String(source.practiceLength || "").toLowerCase();

    const provider = getProviderName(environment);

    if (provider !== PROVIDER_AZURE && provider !== PROVIDER_OPENAI_COMPATIBLE) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.UNAVAILABLE);
    }

    // Capability gate: only Azure supports multimodal planning.
    if (provider === PROVIDER_OPENAI_COMPATIBLE && images.length > 0) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.MULTIMODAL_UNSUPPORTED);
    }

    // Input limits, enforced before any network call. No truncation, no dropping.
    if (images.length > limits.maxImages) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.INPUT_TOO_LARGE);
    }
    let totalImageBytes = 0;
    for (const image of images) {
      totalImageBytes += estimateDataUrlDecodedBytes(image.dataUrl);
    }
    if (totalImageBytes > limits.maxTotalImageBytes) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.INPUT_TOO_LARGE);
    }
    if (systemPrompt.length + userPrompt.length > limits.maxTextChars) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.INPUT_TOO_LARGE);
    }

    // Adaptive timeout: long practice lengths need more time for AI provider planning
    const resolvedTimeoutMs = practiceLength === "long" ? 90000 : timeoutMs;

    if (provider === PROVIDER_AZURE) {
      return generateViaAzure({ systemPrompt, userPrompt, images, timeoutMs: resolvedTimeoutMs });
    }
    return generateViaOpenAiCompatible({ systemPrompt, userPrompt, timeoutMs: resolvedTimeoutMs });
  }

  async function generateViaAzure({ systemPrompt, userPrompt, images, timeoutMs: customTimeoutMs }) {
    let url;
    try {
      url = buildAzureChatCompletionsUrl(environment);
    } catch (_error) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.CONFIGURATION_INVALID);
    }

    const apiKey = String(environment.AZURE_OPENAI_API_KEY || "").trim();
    const deployment = String(environment.AZURE_OPENAI_DEPLOYMENT || "").trim();
    if (!apiKey || !deployment) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.CONFIGURATION_INVALID);
    }

    const isResponses = isAzureResponsesUrl(url);
    const transport = isResponses ? "azure_responses" : "azure_chat_completions";
    const requestBody = isResponses
      ? buildAzureResponsesBody(systemPrompt, userPrompt, images, deployment)
      : buildAzureChatBody(systemPrompt, userPrompt, images, deployment);

    const providerMeta = { provider: PROVIDER_AZURE, transport, model: deployment };
    const resolvedTimeoutMs = customTimeoutMs !== undefined ? customTimeoutMs : timeoutMs;

    return executeSingleRequest({
      url,
      headers: { "Content-Type": "application/json", "api-key": apiKey },
      requestBody,
      providerMeta,
      extractContent: (payload) =>
        isResponses
          ? extractPlannerContentFromResponsesPayload(payload)
          : extractChoicesContent(payload),
      timeoutMs: resolvedTimeoutMs
    });
  }

  async function generateViaOpenAiCompatible({ systemPrompt, userPrompt, timeoutMs: customTimeoutMs }) {
    const baseUrl = String(environment.MODEL_BASE_URL || "").trim();
    const apiKey = String(environment.MODEL_API_KEY || "").trim();
    const resolvedTimeoutMs = customTimeoutMs !== undefined ? customTimeoutMs : timeoutMs;
    const model = String(environment.MODEL_NAME || "").trim();
    if (!baseUrl || !apiKey || !model) {
      return failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.CONFIGURATION_INVALID);
    }

    const providerMeta = { provider: PROVIDER_OPENAI_COMPATIBLE, transport: "openai_compatible", model };

    return executeSingleRequest({
      url: baseUrl,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      requestBody: buildOpenAiCompatibleBody(systemPrompt, userPrompt, model),
      providerMeta,
      extractContent: extractChoicesContent,
      timeoutMs: resolvedTimeoutMs
    });
  }

  async function executeSingleRequest({ url, headers, requestBody, providerMeta, extractContent, timeoutMs: customTimeoutMs }) {
    // Keep the abort timer active across the entire operation: the fetch, the
    // status check, response-body parsing, and content extraction. A slow
    // response body that never resolves must still trip the timeout, so the
    // signal is honored until a result is produced.
    const resolvedTimeoutMs = customTimeoutMs !== undefined ? customTimeoutMs : timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), resolvedTimeoutMs);

    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody),
        signal: controller.signal
      });

      if (!response || !response.ok) {
        // Never surface the response body, prompts, or image data on failure.
        return Object.assign(failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.REQUEST_FAILED), { providerMeta });
      }

      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        // A body parse that aborts is a timeout; anything else is malformed.
        if (error && error.name === "AbortError") {
          return Object.assign(failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.TIMEOUT), { providerMeta });
        }
        return Object.assign(failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.RESPONSE_INVALID), { providerMeta });
      }

      const content = String(extractContent(payload) || "");
      if (!content.trim()) {
        return Object.assign(failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.RESPONSE_INVALID), { providerMeta });
      }

      return { ok: true, rawOutput: content, providerMeta };
    } catch (error) {
      if (error && error.name === "AbortError") {
        return Object.assign(failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.TIMEOUT), { providerMeta });
      }
      return Object.assign(failure(EPISODE_PLANNER_PROVIDER_ERROR_CODES.REQUEST_FAILED), { providerMeta });
    } finally {
      clearTimeout(timer);
    }
  }

  return { generateEpisodePlan };
}

function extractChoicesContent(payload) {
  if (
    payload &&
    Array.isArray(payload.choices) &&
    payload.choices[0] &&
    payload.choices[0].message &&
    typeof payload.choices[0].message.content === "string"
  ) {
    return payload.choices[0].message.content;
  }
  return "";
}

module.exports = {
  createEpisodePlannerProviderAdapter,
  EPISODE_PLANNER_PROVIDER_ERROR_CODES,
  estimateDataUrlDecodedBytes,
  extractPlannerContentFromResponsesPayload
};
