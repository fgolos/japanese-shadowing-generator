"use strict";

const { ERROR_CODES } = require("./constants");

function buildPromptTopicLine(topic) {
  const normalized = String(topic || "").trim();
  return `requestedTopic: ${normalized}`;
}

function stripMarkdownFence(raw) {
  const text = String(raw || "").trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : text;
}

function createProviderAdapter(env) {
  const mode = (env.GENERATION_MODE || "mock").toLowerCase();

  function getRequestedTopic(input) {
    return String((input && (input.requestedTopic || input.topic)) || "").trim();
  }

  async function generatePass1(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const pass1Input = source.input && typeof source.input === "object" ? source.input : {};
    const requestedTopic = getRequestedTopic(pass1Input);

    if (mode === "mock") {
      return {
        rawOutput: buildMockPass1Output(requestedTopic),
        diagnostics: [`PROMPT_TOPIC_LINE:${buildPromptTopicLine(requestedTopic)}`, "MOCK_PASS1_GENERATION"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: [`PROMPT_TOPIC_LINE:${buildPromptTopicLine(requestedTopic)}`],
      promptKind: "pass1_generation",
      requestedTopic
    });
  }

  async function generateRubyAnnotations(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const input = source.input && typeof source.input === "object" ? source.input : {};
    const requestedTopic = String(input.requestedTopic || "").trim();

    if (mode === "mock") {
      return {
        rawOutput: JSON.stringify({ items: [] }),
        diagnostics: ["MOCK_RUBY_ANNOTATION"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["RUBY_ANNOTATION_REQUEST"],
      promptKind: "ruby_annotation",
      requestedTopic
    });
  }

  return {
    generatePass1,
    generateRubyAnnotations,
    stripMarkdownFence,
    mode
  };
}

function buildMockPass1Output(topic) {
  const normalizedTopic = String(topic || "").trim() || "general";
  return JSON.stringify({
    dialogueLines: [
      `今日は${normalizedTopic}について話します。`,
      "朝は八時に起きます。",
      "午後は友達と話します。",
      "夜は本を読んだり、音楽を聞いたりします。"
    ],
    anchorVocabulary: ["今日", "朝", "午後", "夜", "友達", "週末"],
    anchorGrammar: ["～ます", "～に"],
    diagnostics: ["mock_pass1_output"],
    warnings: []
  });
}

function getProviderName(env) {
  return String(env.MODEL_PROVIDER || "openai_compatible").toLowerCase();
}

async function callRealProvider({ env, prompt, diagnostics, promptKind, requestedTopic }) {
  const provider = getProviderName(env);
  const timeoutMs = Number(env.REQUEST_TIMEOUT_MS || 45000);
  const safeDiagnostics = Array.isArray(diagnostics) ? diagnostics : [];

  if (provider === "azure_openai") {
    return callAzureOpenAiProvider({
      env,
      prompt,
      timeoutMs,
      diagnostics: safeDiagnostics,
      promptKind,
      requestedTopic
    });
  }

  return callOpenAiCompatibleProvider({ env, prompt, timeoutMs, diagnostics: safeDiagnostics });
}

function buildAzureChatCompletionsUrl(env) {
  const endpoint = String(env.AZURE_OPENAI_ENDPOINT || "").trim().replace(/\/+$/, "");
  const deployment = String(env.AZURE_OPENAI_DEPLOYMENT || "").trim();
  const apiVersion = String(env.AZURE_OPENAI_API_VERSION || "2024-06-01").trim();

  if (!endpoint || !deployment) {
    const error = new Error("Missing Azure OpenAI configuration values.");
    error.code = ERROR_CODES.PROVIDER_ERROR;
    throw error;
  }

  if (endpoint.includes("/openai/responses")) {
    if (endpoint.includes("api-version=")) {
      return endpoint;
    }
    const separator = endpoint.includes("?") ? "&" : "?";
    return `${endpoint}${separator}api-version=${encodeURIComponent(apiVersion)}`;
  }

  if (endpoint.includes("/openai/deployments/")) {
    if (endpoint.includes("api-version=")) {
      return endpoint;
    }
    const separator = endpoint.includes("?") ? "&" : "?";
    return `${endpoint}${separator}api-version=${encodeURIComponent(apiVersion)}`;
  }

  return `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
}

function isAzureResponsesUrl(url) {
  return /\/openai\/responses(?:\?|$)/i.test(String(url || ""));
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

function shouldDebugModelPrompts(env) {
  const enabled = String(env.DEBUG_MODEL_PROMPTS || "false").toLowerCase() === "true";
  const isProduction = String(env.NODE_ENV || "").toLowerCase() === "production";
  return enabled && !isProduction;
}

function logAzurePromptDebug(prefix, requestedTopic, requestBody) {
  const messagePayload = {
    requestedTopic: String(requestedTopic || ""),
    messages: requestBody && Array.isArray(requestBody.messages)
      ? requestBody.messages
      : requestBody && Array.isArray(requestBody.input)
        ? requestBody.input
        : []
  };

  process.stdout.write(`${prefix}\n${JSON.stringify(messagePayload, null, 2)}\n`);
}

async function callAzureOpenAiProvider({ env, prompt, timeoutMs, diagnostics, promptKind, requestedTopic }) {
  const url = buildAzureChatCompletionsUrl(env);
  const apiKey = String(env.AZURE_OPENAI_API_KEY || "").trim();
  const deployment = String(env.AZURE_OPENAI_DEPLOYMENT || "").trim();

  if (!apiKey || !deployment) {
    const error = new Error("Missing Azure OpenAI credentials/configuration.");
    error.code = ERROR_CODES.PROVIDER_ERROR;
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const isResponsesApi = isAzureResponsesUrl(url);
    const requestBody = isResponsesApi
      ? {
        model: deployment,
        input: [
          { role: "system", content: "Return JSON only." },
          { role: "user", content: prompt }
        ]
      }
      : {
        messages: [
          { role: "system", content: "Return JSON only." },
          { role: "user", content: prompt }
        ],
        temperature: 0.2
      };

    if (shouldDebugModelPrompts(env)) {
      const prefix = promptKind === "repair" ? "REPAIR_PROMPT" : "GENERATION_PROMPT";
      logAzurePromptDebug(prefix, requestedTopic, requestBody);
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": apiKey
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    });

    if (!response.ok) {
      let details = "";
      try {
        const raw = await response.text();
        details = String(raw || "").trim();
      } catch (_error) {
        details = "";
      }
      if (details.length > 300) {
        details = `${details.slice(0, 300)}...`;
      }
      const suffix = details ? `: ${details}` : "";
      const error = new Error(`Azure OpenAI request failed with status ${response.status}${suffix}`);
      error.code = ERROR_CODES.PROVIDER_ERROR;
      throw error;
    }

    const payload = await response.json();
    const content = isResponsesApi
      ? extractContentFromResponsesPayload(payload)
      : payload && payload.choices && payload.choices[0] && payload.choices[0].message
        ? payload.choices[0].message.content
        : "";

    return {
      rawOutput: String(content || ""),
      diagnostics: [...(diagnostics || []), "REAL_PROVIDER_AZURE_OPENAI"]
    };
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Provider request timed out.");
      timeoutError.code = ERROR_CODES.TIMEOUT;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function callOpenAiCompatibleProvider({ env, prompt, timeoutMs, diagnostics }) {
  const baseUrl = String(env.MODEL_BASE_URL || "").trim();
  const apiKey = String(env.MODEL_API_KEY || "").trim();
  const model = String(env.MODEL_NAME || "").trim();

  if (!baseUrl || !apiKey || !model) {
    const error = new Error("Missing openai_compatible provider environment variables.");
    error.code = ERROR_CODES.PROVIDER_ERROR;
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: "Return JSON only." },
          { role: "user", content: prompt }
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      let details = "";
      try {
        const raw = await response.text();
        details = String(raw || "").trim();
      } catch (_error) {
        details = "";
      }
      if (details.length > 300) {
        details = `${details.slice(0, 300)}...`;
      }
      const suffix = details ? `: ${details}` : "";
      const error = new Error(`OpenAI-compatible provider request failed with status ${response.status}${suffix}`);
      error.code = ERROR_CODES.PROVIDER_ERROR;
      throw error;
    }

    const payload = await response.json();
    const content = payload && payload.choices && payload.choices[0] && payload.choices[0].message
      ? payload.choices[0].message.content
      : "";

    return {
      rawOutput: String(content || ""),
      diagnostics: [...(diagnostics || []), "REAL_PROVIDER_OPENAI_COMPATIBLE"]
    };
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Provider request timed out.");
      timeoutError.code = ERROR_CODES.TIMEOUT;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  createProviderAdapter,
  stripMarkdownFence,
  buildAzureChatCompletionsUrl,
  getProviderName,
  isAzureResponsesUrl
};
