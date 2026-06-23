const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createEpisodePlannerProviderAdapter,
  EPISODE_PLANNER_PROVIDER_ERROR_CODES,
  estimateDataUrlDecodedBytes,
  extractPlannerContentFromResponsesPayload
} = require("../../server/generation/episodePlannerProviderAdapter");

const SECRET_API_KEY = "super-secret-key-do-not-leak";
const RAW_PLAN_JSON = '{"schemaVersion":"episode_plan_v1"}';

function makeImage(byteCount) {
  // base64 length ~= ceil(bytes/3)*4; build an exact-ish payload of given decoded size.
  const base64Length = Math.ceil(byteCount / 3) * 4;
  const body = "A".repeat(base64Length);
  return { mimeType: "image/png", dataUrl: `data:image/png;base64,${body}` };
}

function azureChatEnv(overrides) {
  return Object.assign(
    {
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
      AZURE_OPENAI_DEPLOYMENT: "gpt-4o",
      AZURE_OPENAI_API_KEY: SECRET_API_KEY,
      AZURE_OPENAI_API_VERSION: "2024-06-01"
    },
    overrides || {}
  );
}

function azureResponsesEnv(overrides) {
  return Object.assign(
    {
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com/openai/responses",
      AZURE_OPENAI_DEPLOYMENT: "gpt-4o",
      AZURE_OPENAI_API_KEY: SECRET_API_KEY,
      AZURE_OPENAI_API_VERSION: "2024-10-01-preview"
    },
    overrides || {}
  );
}

function openAiCompatibleEnv(overrides) {
  return Object.assign(
    {
      MODEL_PROVIDER: "openai_compatible",
      MODEL_BASE_URL: "https://api.example.com/v1/chat/completions",
      MODEL_API_KEY: SECRET_API_KEY,
      MODEL_NAME: "test-model"
    },
    overrides || {}
  );
}

function recordingFetch(responder) {
  const calls = [];
  async function fetchImpl(url, init) {
    const parsedBody = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url, init, body: parsedBody });
    return responder(calls.length, { url, init, body: parsedBody });
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}

function jsonResponse(content, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return content;
    },
    async text() {
      return JSON.stringify(content);
    }
  };
}

function chatPayload(text) {
  return { choices: [{ message: { content: text } }] };
}

test("azure chat text-only request sends system + plain-string user content", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "SYSTEM",
    userPrompt: "USER",
    images: []
  });

  assert.equal(result.ok, true);
  assert.equal(result.rawOutput, RAW_PLAN_JSON);
  assert.deepEqual(result.providerMeta, {
    provider: "azure_openai",
    transport: "azure_chat_completions",
    model: "gpt-4o"
  });
  assert.equal(fetchImpl.calls.length, 1);
  const body = fetchImpl.calls[0].body;
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[0].content, "SYSTEM");
  assert.equal(body.messages[1].role, "user");
  assert.equal(body.messages[1].content, "USER");
  assert.equal(body.temperature, 0.1);
});

test("azure chat one-image request builds multimodal user content array", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const image = makeImage(100);
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "SYSTEM",
    userPrompt: "USER",
    images: [image]
  });

  assert.equal(result.ok, true);
  const content = fetchImpl.calls[0].body.messages[1].content;
  assert.deepEqual(content, [
    { type: "text", text: "USER" },
    { type: "text", text: "Image 1 of 1 follows." },
    { type: "image_url", image_url: { url: image.dataUrl } }
  ]);
});

test("azure chat multi-image request preserves image order", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const images = [makeImage(60), makeImage(90), makeImage(120)];
  await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images });

  const content = fetchImpl.calls[0].body.messages[1].content;
  assert.equal(content[1].text, "Image 1 of 3 follows.");
  assert.equal(content[2].image_url.url, images[0].dataUrl);
  assert.equal(content[3].text, "Image 2 of 3 follows.");
  assert.equal(content[4].image_url.url, images[1].dataUrl);
  assert.equal(content[5].text, "Image 3 of 3 follows.");
  assert.equal(content[6].image_url.url, images[2].dataUrl);
});

test("azure responses text-only request uses input_text content", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ output_text: RAW_PLAN_JSON }));
  const adapter = createEpisodePlannerProviderAdapter(azureResponsesEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, true);
  assert.equal(result.providerMeta.transport, "azure_responses");
  const body = fetchImpl.calls[0].body;
  assert.equal(body.model, "gpt-4o");
  assert.deepEqual(body.input[0].content, [{ type: "input_text", text: "S" }]);
  assert.deepEqual(body.input[1].content, [{ type: "input_text", text: "U" }]);
});

test("azure responses multi-image request preserves order with input_image parts", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ output_text: RAW_PLAN_JSON }));
  const adapter = createEpisodePlannerProviderAdapter(azureResponsesEnv(), { fetchImpl });
  const images = [makeImage(60), makeImage(90)];
  await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images });

  const content = fetchImpl.calls[0].body.input[1].content;
  assert.deepEqual(content[0], { type: "input_text", text: "U" });
  assert.deepEqual(content[1], { type: "input_text", text: "Image 1 of 2 follows." });
  assert.deepEqual(content[2], { type: "input_image", image_url: images[0].dataUrl });
  assert.deepEqual(content[3], { type: "input_text", text: "Image 2 of 2 follows." });
  assert.deepEqual(content[4], { type: "input_image", image_url: images[1].dataUrl });
});

test("responses extraction reads output_text and nested content", () => {
  assert.equal(extractPlannerContentFromResponsesPayload({ output_text: "x" }), "x");
  assert.equal(
    extractPlannerContentFromResponsesPayload({ output: [{ content: [{ text: "nested" }] }] }),
    "nested"
  );
  assert.equal(
    extractPlannerContentFromResponsesPayload({ output: [{ content: [{ output_text: "alt" }] }] }),
    "alt"
  );
  assert.equal(extractPlannerContentFromResponsesPayload({}), "");
});

test("azure request sends the api-key header", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });
  assert.equal(fetchImpl.calls[0].init.headers["api-key"], SECRET_API_KEY);
});

test("openai_compatible text-only request succeeds", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(openAiCompatibleEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, true);
  assert.deepEqual(result.providerMeta, {
    provider: "openai_compatible",
    transport: "openai_compatible",
    model: "test-model"
  });
  const body = fetchImpl.calls[0].body;
  assert.equal(body.messages[0].content, "S");
  assert.equal(body.messages[1].content, "U");
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${SECRET_API_KEY}`);
});

test("openai_compatible rejects images before any fetch", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(openAiCompatibleEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "S",
    userPrompt: "U",
    images: [makeImage(50)]
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.MULTIMODAL_UNSUPPORTED]);
  assert.equal(fetchImpl.calls.length, 0);
});

test("missing azure configuration fails before any fetch", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(
    azureChatEnv({ AZURE_OPENAI_DEPLOYMENT: "" }),
    { fetchImpl }
  );
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.CONFIGURATION_INVALID]);
  assert.equal(fetchImpl.calls.length, 0);
});

test("unknown provider fails as unavailable before any fetch", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter({ MODEL_PROVIDER: "mystery_provider" }, { fetchImpl });
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.UNAVAILABLE]);
  assert.equal(fetchImpl.calls.length, 0);
});

test("image-count limit is enforced before any fetch", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(
    azureChatEnv({ EPISODE_PLANNER_MAX_IMAGES: "2" }),
    { fetchImpl }
  );
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "S",
    userPrompt: "U",
    images: [makeImage(10), makeImage(10), makeImage(10)]
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.INPUT_TOO_LARGE]);
  assert.equal(fetchImpl.calls.length, 0);
});

test("aggregate image byte limit is enforced before any fetch", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(
    azureChatEnv({ EPISODE_PLANNER_MAX_TOTAL_IMAGE_BYTES: "150" }),
    { fetchImpl }
  );
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "S",
    userPrompt: "U",
    images: [makeImage(100), makeImage(100)]
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.INPUT_TOO_LARGE]);
  assert.equal(fetchImpl.calls.length, 0);
});

test("text character limit is enforced before any fetch", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(
    azureChatEnv({ EPISODE_PLANNER_MAX_TEXT_CHARS: "10" }),
    { fetchImpl }
  );
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "system prompt that is long",
    userPrompt: "user prompt that is long",
    images: []
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.INPUT_TOO_LARGE]);
  assert.equal(fetchImpl.calls.length, 0);
});

test("timeout abort maps to planner timeout error", async () => {
  const fetchImpl = recordingFetch(() => {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  });
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.TIMEOUT]);
});

test("a response body that aborts during parsing maps to timeout", async () => {
  // fetch resolves immediately with an ok response, but response.json() never
  // settles until the request's AbortSignal fires. The timer must still trip the
  // timeout because it stays active across body parsing.
  const SECRET = "secret-abort-detail-must-not-leak";
  const fetchImpl = recordingFetch((_callIndex, { init }) => ({
    ok: true,
    status: 200,
    json() {
      return new Promise((_resolve, reject) => {
        const signal = init.signal;
        const onAbort = () => {
          const error = new Error(SECRET);
          error.name = "AbortError";
          reject(error);
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    async text() {
      return "";
    }
  }));
  const adapter = createEpisodePlannerProviderAdapter(
    azureChatEnv({ EPISODE_PLANNER_TIMEOUT_MS: "20" }),
    { fetchImpl }
  );
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.TIMEOUT]);
  assert.equal(fetchImpl.calls.length, 1);
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test("non-2xx response never exposes secrets or body", async () => {
  const fetchImpl = recordingFetch(() =>
    jsonResponse({ error: "internal", leaked: SECRET_API_KEY }, { ok: false, status: 500 })
  );
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "SYSTEM_PROMPT",
    userPrompt: "USER_PROMPT_WITH_SOURCE",
    images: []
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.REQUEST_FAILED]);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(SECRET_API_KEY));
  assert.ok(!serialized.includes("USER_PROMPT_WITH_SOURCE"));
  assert.ok(!serialized.includes("internal"));
});

test("malformed payload maps to response-invalid", async () => {
  const fetchImpl = recordingFetch(() => ({
    ok: true,
    status: 200,
    async json() {
      throw new Error("not json");
    }
  }));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.RESPONSE_INVALID]);
});

test("empty content maps to response-invalid", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload("   ")));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const result = await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [] });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.RESPONSE_INVALID]);
});

test("fetch is called exactly once on success", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  await adapter.generateEpisodePlan({ systemPrompt: "S", userPrompt: "U", images: [makeImage(50)] });
  assert.equal(fetchImpl.calls.length, 1);
});

test("input arguments are not mutated", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(azureChatEnv(), { fetchImpl });
  const request = {
    systemPrompt: "S",
    userPrompt: "U",
    images: [makeImage(50), makeImage(60)]
  };
  const snapshot = JSON.parse(JSON.stringify(request));
  await adapter.generateEpisodePlan(request);
  assert.deepEqual(request, snapshot);
});

test("estimateDataUrlDecodedBytes approximates decoded size without full decode", () => {
  assert.equal(estimateDataUrlDecodedBytes(""), 0);
  assert.equal(estimateDataUrlDecodedBytes("not-a-data-url"), 0);
  // "AAAA" (4 base64 chars, no padding) -> 3 bytes
  assert.equal(estimateDataUrlDecodedBytes("data:image/png;base64,AAAA"), 3);
  // padding reduces estimate
  assert.equal(estimateDataUrlDecodedBytes("data:image/png;base64,AAA="), 2);
  assert.equal(estimateDataUrlDecodedBytes("data:image/png;base64,AA=="), 1);
});

test("estimateDataUrlDecodedBytes finds the base64 marker case-insensitively", () => {
  // lowercase marker
  assert.equal(estimateDataUrlDecodedBytes("data:image/png;base64,AAAA"), 3);
  // uppercase marker
  assert.equal(estimateDataUrlDecodedBytes("data:image/png;BASE64,AAAA"), 3);
  // mixed-case marker
  assert.equal(estimateDataUrlDecodedBytes("data:image/png;Base64,AAAA"), 3);
});

test("uppercase-marker images exceeding the aggregate byte limit are rejected before fetch", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse(chatPayload(RAW_PLAN_JSON)));
  const adapter = createEpisodePlannerProviderAdapter(
    azureChatEnv({ EPISODE_PLANNER_MAX_TOTAL_IMAGE_BYTES: "150" }),
    { fetchImpl }
  );
  // 100-byte image but with an uppercase BASE64 marker. Estimation must still
  // count its bytes so the aggregate limit cannot be bypassed via marker casing.
  const upper = makeImage(100);
  upper.dataUrl = upper.dataUrl.replace("base64,", "BASE64,");
  const result = await adapter.generateEpisodePlan({
    systemPrompt: "S",
    userPrompt: "U",
    images: [upper, makeImage(100)]
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.errorCodes, [EPISODE_PLANNER_PROVIDER_ERROR_CODES.INPUT_TOO_LARGE]);
  assert.equal(fetchImpl.calls.length, 0);
});
