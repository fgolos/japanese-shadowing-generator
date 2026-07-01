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
