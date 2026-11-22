const test = require("node:test");
const assert = require("node:assert/strict");

const {
  stripMarkdownFence,
  createProviderAdapter,
  buildAzureChatCompletionsUrl,
  getProviderName,
  isAzureResponsesUrl
} = require("../../server/generation/providerAdapter");
const { mapUserMessage } = require("../../server/generation/errorMapper");
const { ERROR_CODES } = require("../../server/generation/constants");

test("markdown-fenced JSON is stripped", () => {
  const raw = "```json\n{\"ok\":true}\n```";
  assert.equal(stripMarkdownFence(raw), "{\"ok\":true}");
});

test("mock Pass1 output is deterministic", async () => {
  const adapter = createProviderAdapter({ GENERATION_MODE: "mock" });
  const res = await adapter.generatePass1({
    prompt: "test",
    input: { topic: "週末" }
  });
  assert.ok(res.rawOutput.includes("dialogueLines"));
});

test("timeout user-facing error mapping", () => {
  const msg = mapUserMessage([ERROR_CODES.TIMEOUT]);
  assert.ok(msg.includes("timed out"));
});

test("generic user-facing error mapping", () => {
  const msg = mapUserMessage([ERROR_CODES.SCHEMA_INVALID]);
  assert.ok(msg.includes("Could not generate a valid lesson script"));
});

test("provider name selection supports azure_openai", () => {
  assert.equal(getProviderName({ MODEL_PROVIDER: "azure_openai" }), "azure_openai");
  assert.equal(getProviderName({}), "openai_compatible");
});

test("azure endpoint is constructed correctly from endpoint and deployment", () => {
  const url = buildAzureChatCompletionsUrl({
    AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    AZURE_OPENAI_DEPLOYMENT: "gpt-4o-mini",
    AZURE_OPENAI_API_VERSION: "2024-06-01"
  });
  assert.equal(
    url,
    "https://example.openai.azure.com/openai/deployments/gpt-4o-mini/chat/completions?api-version=2024-06-01"
  );
});

test("azure responses endpoint is passed through and keeps api-version", () => {
  const url = buildAzureChatCompletionsUrl({
    AZURE_OPENAI_ENDPOINT: "https://example.cognitiveservices.azure.com/openai/responses?api-version=2025-04-01-preview",
    AZURE_OPENAI_DEPLOYMENT: "gpt-4.1"
  });
  assert.equal(
    url,
    "https://example.cognitiveservices.azure.com/openai/responses?api-version=2025-04-01-preview"
  );
  assert.equal(isAzureResponsesUrl(url), true);
});

test("azure provider request uses api-key header", async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      json: async () => ({
        choices: [
          { message: { content: '{"title":"x","topic":"週末","language":"ja","topicSignals":["週末","予定"],"sections":[],"generationWarnings":[]}' } }
        ]
      })
    };
  };

  try {
    const adapter = createProviderAdapter({
      GENERATION_MODE: "real",
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
      AZURE_OPENAI_DEPLOYMENT: "test-deploy",
      AZURE_OPENAI_API_KEY: "test-key",
      AZURE_OPENAI_API_VERSION: "2024-06-01",
      REQUEST_TIMEOUT_MS: "1000"
    });

    await adapter.generatePass1({
      prompt: "pass1 prompt",
      input: { topic: "週末" }
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.headers["api-key"], "test-key");
    assert.equal(typeof calls[0].options.headers.Authorization, "undefined");
  } finally {
    global.fetch = originalFetch;
  }
});

test("azure responses endpoint uses model+input payload", async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      json: async () => ({
        output_text: '{"title":"x","topic":"週末","language":"ja","topicSignals":["週末","予定"],"sections":[],"generationWarnings":[]}'
      })
    };
  };

  try {
    const adapter = createProviderAdapter({
      GENERATION_MODE: "real",
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: "https://example.cognitiveservices.azure.com/openai/responses?api-version=2025-04-01-preview",
      AZURE_OPENAI_DEPLOYMENT: "gpt-4.1",
      AZURE_OPENAI_API_KEY: "test-key",
      REQUEST_TIMEOUT_MS: "1000"
    });

    await adapter.generatePass1({
      prompt: "pass1 prompt",
      input: { topic: "週末" }
    });
    assert.equal(calls.length, 1);
    const payload = JSON.parse(calls[0].options.body);
    assert.equal(payload.model, "gpt-4.1");
    assert.ok(Array.isArray(payload.input));
    assert.equal(typeof payload.messages, "undefined");
  } finally {
    global.fetch = originalFetch;
  }
});

test("mock adapter exposes deterministic textbook analysis method", async () => {
  const adapter = createProviderAdapter({ GENERATION_MODE: "mock" });
  const result = await adapter.generateTextbookExerciseAnalysis({
    prompt: "analyze",
    imageDataUrl: "data:image/png;base64,AAAA",
    imageMimeType: "image/png",
    input: {}
  });

  const parsed = JSON.parse(result.rawOutput);
  assert.equal(parsed.schemaVersion, "textbook_exercise_analysis_v1");
  assert.equal(parsed.exerciseKind, "form_transformation");
});

test("mock vocabulary review emits topicRelevant for free_topic only", async () => {
  const adapter = createProviderAdapter({ GENERATION_MODE: "mock" });
  const result = await adapter.reviewVocabularyDrill({
    prompt: "review",
    items: [{ id: "item-1" }],
    context: { source: "free_topic" }
  });

  const parsed = JSON.parse(result.rawOutput);
  assert.equal(parsed[0].checks.topicRelevant, true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "exactTermPreserved"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "requestedConceptAligned"), false);
});

test("mock vocabulary review emits per-item mode checks for a manual list", async () => {
  const adapter = createProviderAdapter({ GENERATION_MODE: "mock" });
  const result = await adapter.reviewVocabularyDrill({
    prompt: "review",
    items: [{ id: "item-1" }, { id: "item-2" }],
    context: { source: "manual_vocabulary_list", itemModes: ["exact_term", "requested_concept"] }
  });

  const parsed = JSON.parse(result.rawOutput);
  // Exact-term item carries exactTermPreserved (never requestedConceptAligned).
  assert.equal(parsed[0].checks.exactTermPreserved, true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "requestedConceptAligned"), false);
  // Concept item carries requestedConceptAligned (never exactTermPreserved).
  assert.equal(parsed[1].checks.requestedConceptAligned, true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[1].checks, "exactTermPreserved"), false);
  // The legacy uniform requestedTermPreserved check is gone entirely.
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "requestedTermPreserved"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0].checks, "topicRelevant"), false);
});

test("textbook analysis does not silently fallback to text-only on non-azure provider", async () => {
  const adapter = createProviderAdapter({
    GENERATION_MODE: "real",
    MODEL_PROVIDER: "openai_compatible",
    MODEL_BASE_URL: "https://example.com/v1/chat/completions",
    MODEL_API_KEY: "test-key",
    MODEL_NAME: "test-model"
  });

  await assert.rejects(
    adapter.generateTextbookExerciseAnalysis({
      prompt: "analyze",
      imageDataUrl: "data:image/png;base64,AAAA",
      imageMimeType: "image/png",
      input: {}
    }),
    (error) => {
      assert.equal(error.code, ERROR_CODES.TEXTBOOK_ANALYSIS_PROVIDER_ERROR);
      return true;
    }
  );
});

// Capture the request body the adapter sends for a textbook analysis.
async function captureTextbookAnalysisBody(endpoint, responsePayload, request) {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => responsePayload };
  };
  try {
    const adapter = createProviderAdapter({
      GENERATION_MODE: "real",
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: endpoint,
      AZURE_OPENAI_DEPLOYMENT: "test-deploy",
      AZURE_OPENAI_API_KEY: "test-key",
      REQUEST_TIMEOUT_MS: "1000"
    });
    await adapter.generateTextbookExerciseAnalysis(request);
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(calls.length, 1);
  return JSON.parse(calls[0].options.body);
}

const ANALYSIS_IMAGES = [
  { dataUrl: "data:image/png;base64,AAAA", mimeType: "image/png" },
  { dataUrl: "data:image/jpeg;base64,BBBB", mimeType: "image/jpeg" },
  { dataUrl: "data:image/webp;base64,CCCC", mimeType: "image/webp" }
];

test("azure chat textbook analysis sends every image after the prompt, in order", async () => {
  const body = await captureTextbookAnalysisBody(
    "https://example.openai.azure.com",
    { choices: [{ message: { content: "{}" } }] },
    { prompt: "analyze", images: ANALYSIS_IMAGES, input: {} }
  );

  assert.deepEqual(body.messages[1].content, [
    { type: "text", text: "analyze" },
    { type: "image_url", image_url: { url: ANALYSIS_IMAGES[0].dataUrl } },
    { type: "image_url", image_url: { url: ANALYSIS_IMAGES[1].dataUrl } },
    { type: "image_url", image_url: { url: ANALYSIS_IMAGES[2].dataUrl } }
  ]);
});

test("azure responses textbook analysis sends every image after the prompt, in order", async () => {
  const body = await captureTextbookAnalysisBody(
    "https://example.cognitiveservices.azure.com/openai/responses?api-version=2025-04-01-preview",
    { output_text: "{}" },
    { prompt: "analyze", images: ANALYSIS_IMAGES, input: {} }
  );

  assert.deepEqual(body.input[1].content, [
    { type: "input_text", text: "analyze" },
    { type: "input_image", image_url: ANALYSIS_IMAGES[0].dataUrl },
    { type: "input_image", image_url: ANALYSIS_IMAGES[1].dataUrl },
    { type: "input_image", image_url: ANALYSIS_IMAGES[2].dataUrl }
  ]);
});

test("a one-image textbook analysis request keeps its single image part", async () => {
  const body = await captureTextbookAnalysisBody(
    "https://example.openai.azure.com",
    { choices: [{ message: { content: "{}" } }] },
    { prompt: "analyze", imageDataUrl: ANALYSIS_IMAGES[0].dataUrl, imageMimeType: "image/png", input: {} }
  );

  assert.deepEqual(body.messages[1].content, [
    { type: "text", text: "analyze" },
    { type: "image_url", image_url: { url: ANALYSIS_IMAGES[0].dataUrl } }
  ]);
});

const RETRY_ENV = {
  GENERATION_MODE: "real",
  MODEL_PROVIDER: "azure_openai",
  AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
  AZURE_OPENAI_DEPLOYMENT: "test-deploy",
  AZURE_OPENAI_API_KEY: "test-key",
  PROVIDER_TRANSIENT_RETRY_DELAYS_MS: "1,1"
};
const OK_RESPONSE = { ok: true, json: async () => ({ choices: [{ message: { content: "{\"ok\":true}" } }] }) };

function fetchFailed() {
  const error = new TypeError("fetch failed");
  error.cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  return error;
}

async function withFetch(stub, run) {
  const originalFetch = global.fetch;
  global.fetch = stub;
  try {
    return await run();
  } finally {
    global.fetch = originalFetch;
  }
}

test("a dropped connection is retried instead of failing the whole generation", async () => {
  let calls = 0;
  const result = await withFetch(async () => {
    calls += 1;
    if (calls < 3) {
      throw fetchFailed();
    }
    return OK_RESPONSE;
  }, () => createProviderAdapter(RETRY_ENV).generatePass1({ prompt: "p", input: { topic: "夕食" } }));
  assert.equal(calls, 3);
  assert.equal(result.rawOutput, "{\"ok\":true}");
});

test("a bare 'fetch failed' and an overloaded service (503, 429) are retried too", async () => {
  for (const failure of [new TypeError("fetch failed"), Object.assign(new Error("status 503"), { code: ERROR_CODES.PROVIDER_ERROR, httpStatus: 503 })]) {
    let calls = 0;
    await withFetch(async () => {
      calls += 1;
      if (calls === 1) {
        throw failure;
      }
      return OK_RESPONSE;
    }, () => createProviderAdapter(RETRY_ENV).generatePass1({ prompt: "p", input: { topic: "夕食" } }));
    assert.equal(calls, 2);
  }
  let status = 429;
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    return calls === 1 ? { ok: false, status, text: async () => "slow down" } : OK_RESPONSE;
  }, () => createProviderAdapter(RETRY_ENV).generatePass1({ prompt: "p", input: { topic: "夕食" } }));
  assert.equal(calls, 2);
});

test("retries are bounded and the last error is reported", async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    throw fetchFailed();
  }, async () => {
    await assert.rejects(
      createProviderAdapter(RETRY_ENV).generatePass1({ prompt: "p", input: { topic: "夕食" } }),
      (error) => /fetch failed/.test(error.message)
    );
  });
  assert.equal(calls, 3, "one try plus the two configured retries");
});

test("a rejected request (400, 401) is never retried", async () => {
  for (const status of [400, 401, 404]) {
    let calls = 0;
    await withFetch(async () => {
      calls += 1;
      return { ok: false, status, text: async () => "bad" };
    }, async () => {
      await assert.rejects(
        createProviderAdapter(RETRY_ENV).generatePass1({ prompt: "p", input: { topic: "夕食" } }),
        (error) => error.code === ERROR_CODES.PROVIDER_ERROR
      );
    });
    assert.equal(calls, 1, `status ${status}`);
  }
});

test("retries can be switched off", async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    throw fetchFailed();
  }, async () => {
    await assert.rejects(
      createProviderAdapter({ ...RETRY_ENV, PROVIDER_TRANSIENT_RETRY_DELAYS_MS: "" }).generatePass1({ prompt: "p", input: { topic: "夕食" } })
    );
  });
  assert.equal(calls, 1);
});

test("textbook analysis rejects a request with an incomplete image before any fetch", async () => {
  const originalFetch = global.fetch;
  let fetched = false;
  global.fetch = async () => {
    fetched = true;
    return { ok: true, json: async () => ({}) };
  };
  try {
    const adapter = createProviderAdapter({
      GENERATION_MODE: "real",
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
      AZURE_OPENAI_DEPLOYMENT: "test-deploy",
      AZURE_OPENAI_API_KEY: "test-key"
    });
    await assert.rejects(
      adapter.generateTextbookExerciseAnalysis({
        prompt: "analyze",
        images: [ANALYSIS_IMAGES[0], { dataUrl: "", mimeType: "image/png" }],
        input: {}
      }),
      (error) => error.code === ERROR_CODES.TEXTBOOK_ANALYSIS_PROVIDER_ERROR
    );
    assert.equal(fetched, false);
  } finally {
    global.fetch = originalFetch;
  }
});
