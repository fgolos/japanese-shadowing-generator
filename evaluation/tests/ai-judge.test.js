"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Ajv = require("ajv");

const {
  runJudge,
  parseJudgeOutput,
  stripJsonFence,
  buildJudgePrompt,
  buildRawOutputPreview,
  JUDGE_SCHEMA_VERSION,
  JUDGE_PROVIDER_SCHEMA,
  validateJudgeSchema
} = require("../src/aiJudge");
const {
  createAiJudgeProvider,
  buildAzureUrl,
  isAzureResponsesUrl,
  buildChatCompletionsBody,
  buildResponsesBody,
  judgeIndependentDeployment,
  capImages,
  readConfig,
  DEFAULT_TIMEOUT_MS
} = require("../src/aiJudgeProvider");

function validReview() {
  return {
    schemaVersion: JUDGE_SCHEMA_VERSION,
    scores: {
      japaneseCorrectness: 4,
      naturalness: 4,
      grounding: 4,
      formatSuitability: 4,
      pedagogicalUsefulness: 4,
      progressionAndRepetition: 4,
      levelAppropriateness: 4,
      overallUsefulness: 4
    },
    criticalIssues: [],
    strengths: ["clear pronunciation targets"],
    summary: "Solid drill.",
    manualReviewPriority: "low",
    confidence: 0.8
  };
}

function fakeProvider(responses) {
  let call = 0;
  return {
    calls: [],
    async complete(prompt) {
      this.calls.push(prompt);
      const next = responses[Math.min(call, responses.length - 1)];
      call += 1;
      if (typeof next === "function") {
        return next();
      }
      return { rawText: next };
    }
  };
}

test("runJudge accepts a valid judge object", async () => {
  const provider = fakeProvider([JSON.stringify(validReview())]);
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, true);
  assert.equal(result.review.manualReviewPriority, "low");
});

test("runJudge tolerates a fenced JSON block", async () => {
  const provider = fakeProvider(["```json\n" + JSON.stringify(validReview()) + "\n```"]);
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, true);
});

test("runJudge performs exactly one repair attempt then succeeds", async () => {
  const provider = fakeProvider(["not json", JSON.stringify(validReview())]);
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, true);
  assert.equal(provider.calls.length, 2);
});

test("runJudge fails after the repair attempt also fails", async () => {
  const provider = fakeProvider(["garbage", "still garbage"]);
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "JUDGE_OUTPUT_INVALID");
  assert.equal(provider.calls.length, 2);
});

test("runJudge surfaces a sanitized timeout, never the provider body", async () => {
  const provider = {
    async complete() {
      const error = new Error("connect ETIMEDOUT 10.0.0.1:443 secret-host");
      error.code = "JUDGE_PROVIDER_TIMEOUT";
      throw error;
    }
  };
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "JUDGE_PROVIDER_TIMEOUT");
  assert.match(result.message, /timed out/);
  assert.doesNotMatch(result.message, /secret-host/);
});

test("runJudge sanitizes generic provider errors", async () => {
  const provider = {
    async complete() {
      throw new Error("Azure said: invalid api key sk-LEAKED");
    }
  };
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.message, /sk-LEAKED/);
});

test("schema rejects out-of-range scores", () => {
  const bad = validReview();
  bad.scores.naturalness = 9;
  const parsed = parseJudgeOutput(JSON.stringify(bad));
  assert.equal(parsed.ok, false);
});

test("buildJudgePrompt excludes anchoring signals", () => {
  const prompt = buildJudgePrompt({
    plannerConfidence: 0.9,
    selectionReason: "secret",
    learnerProfile: { levelDescription: "L16" },
    script: "テスト"
  });
  assert.doesNotMatch(prompt.userPrompt, /plannerConfidence/);
  assert.doesNotMatch(prompt.userPrompt, /selectionReason/);
});

test("stripJsonFence removes a single outer fence", () => {
  assert.equal(stripJsonFence("```json\n{\"a\":1}\n```"), "{\"a\":1}");
  assert.equal(stripJsonFence("{\"a\":1}"), "{\"a\":1}");
});

test("provider builds a multi-image chat request with injected fetch (no network)", async () => {
  let capturedUrl = null;
  let capturedBody = null;
  const fakeFetch = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return { choices: [{ message: { content: JSON.stringify(validReview()) } }] };
      }
    };
  };
  const env = {
    EVAL_JUDGE_PROVIDER: "azure_openai",
    EVAL_JUDGE_AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    EVAL_JUDGE_AZURE_OPENAI_API_KEY: "test-key",
    EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT: "judge-deploy"
  };
  const provider = createAiJudgeProvider({ env, fetch: fakeFetch });
  const out = await provider.complete({
    systemPrompt: "system",
    userPrompt: "user",
    images: ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"]
  });
  assert.match(out.rawText, /schemaVersion/);
  assert.match(capturedUrl, /\/chat\/completions\?api-version=/);
  const userContent = capturedBody.messages.find((m) => m.role === "user").content;
  const imageParts = userContent.filter((part) => part.type === "image_url");
  assert.equal(imageParts.length, 2);
});

test("provider error responses never leak the body", async () => {
  let bodyRead = false;
  const fakeFetch = async () => ({
    ok: false,
    status: 401,
    async text() { bodyRead = true; return "secret error body sk-LEAK"; },
    async json() { return {}; }
  });
  const env = {
    EVAL_JUDGE_AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    EVAL_JUDGE_AZURE_OPENAI_API_KEY: "k",
    EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT: "d"
  };
  const provider = createAiJudgeProvider({ env, fetch: fakeFetch });
  await assert.rejects(
    provider.complete({ systemPrompt: "s", userPrompt: "u", images: [] }),
    (error) => {
      assert.equal(error.code, "JUDGE_PROVIDER_ERROR");
      assert.doesNotMatch(error.message, /sk-LEAK/);
      return true;
    }
  );
  assert.equal(bodyRead, true);
});

test("buildAzureUrl produces chat and responses forms", () => {
  const chat = buildAzureUrl({ endpoint: "https://x.openai.azure.com", deployment: "d", apiVersion: "2024-06-01" });
  assert.match(chat, /\/openai\/deployments\/d\/chat\/completions/);
  assert.equal(isAzureResponsesUrl("https://x.openai.azure.com/openai/responses?api-version=1"), true);
  assert.equal(isAzureResponsesUrl(chat), false);
});

test("capImages drops images beyond the byte cap", () => {
  const big = "data:image/png;base64," + "A".repeat(2000);
  const capped = capImages([big, big, big], 1500);
  assert.ok(capped.length < 3);
});

test("judgeIndependentDeployment compares judge vs generation deployment", () => {
  assert.equal(judgeIndependentDeployment({ AZURE_OPENAI_DEPLOYMENT: "gen", EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT: "judge" }), true);
  assert.equal(judgeIndependentDeployment({ AZURE_OPENAI_DEPLOYMENT: "same" }), false);
});

test("a provider-schema-valid result also passes the local AJV schema", () => {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validateProvider = ajv.compile(JUDGE_PROVIDER_SCHEMA);
  const review = validReview();
  assert.equal(validateProvider(review), true);
  // The same object must satisfy the stricter local contract.
  assert.equal(validateJudgeSchema(review), true);
  assert.equal(parseJudgeOutput(JSON.stringify(review)).ok, true);
});

test("provider schema avoids strict-output-incompatible keywords", () => {
  assert.equal(JUDGE_PROVIDER_SCHEMA.$id, undefined);
  assert.deepEqual(JUDGE_PROVIDER_SCHEMA.properties.schemaVersion.enum, [JUDGE_SCHEMA_VERSION]);
  assert.deepEqual(JUDGE_PROVIDER_SCHEMA.properties.scores.properties.naturalness.enum, [1, 2, 3, 4, 5]);
  assert.equal(JUDGE_PROVIDER_SCHEMA.properties.criticalIssues.items.properties.code.minLength, undefined);
  assert.equal(JUDGE_PROVIDER_SCHEMA.properties.confidence.minimum, undefined);
  assert.equal(JUDGE_PROVIDER_SCHEMA.properties.confidence.maximum, undefined);
  assert.equal(JUDGE_PROVIDER_SCHEMA.additionalProperties, false);
  assert.equal(JUDGE_PROVIDER_SCHEMA.properties.scores.additionalProperties, false);
  assert.equal(JUDGE_PROVIDER_SCHEMA.properties.criticalIssues.items.additionalProperties, false);
});

test("chat completions body requests strict json_schema structured output", () => {
  const body = buildChatCompletionsBody("sys", "user", []);
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.equal(body.response_format.json_schema.name, "episode_quality_review");
  assert.ok(body.response_format.json_schema.schema);
  assert.equal(body.response_format.json_schema.schema.additionalProperties, false);
});

test("responses body requests strict json_schema via text.format", () => {
  const body = buildResponsesBody("sys", "user", [], "judge-deploy");
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.text.format.strict, true);
  assert.equal(body.text.format.name, "episode_quality_review");
  assert.ok(body.text.format.schema);
  assert.equal(body.text.format.schema.additionalProperties, false);
});

test("structured-output JSON parses and passes local validation", () => {
  // A model returning exactly the provider-schema shape must pass local AJV.
  const parsed = parseJudgeOutput(JSON.stringify(validReview()));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.schemaVersion, JUDGE_SCHEMA_VERSION);
});

test("the repair prompt includes the actual validation errors and required shape", async () => {
  const bad = validReview();
  bad.scores.naturalness = 9; // violates the local 1..5 contract
  const provider = fakeProvider([JSON.stringify(bad), JSON.stringify(validReview())]);
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, true);
  assert.equal(provider.calls.length, 2);
  const repairPrompt = provider.calls[1].userPrompt;
  assert.match(repairPrompt, /Fix exactly these problems/);
  assert.match(repairPrompt, /naturalness/);
  assert.match(repairPrompt, /must match this shape exactly/);
});

test("runJudge returns safe diagnostics with attempts on invalid output", async () => {
  const provider = fakeProvider(["garbage one", "garbage two"]);
  const result = await runJudge({ provider, input: {} });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "JUDGE_OUTPUT_INVALID");
  assert.ok(Array.isArray(result.validationErrors));
  assert.ok(result.diagnostics && Array.isArray(result.diagnostics.attempts));
  assert.equal(result.diagnostics.attempts.length, 2);
  const attempt = result.diagnostics.attempts[0];
  assert.ok(Array.isArray(attempt.parseErrors));
  assert.equal(attempt.outputCharacters, "garbage one".length);
  assert.equal(attempt.rawOutputPreview, "garbage one");
});

test("raw output preview is capped at 2000 chars and redacts data URLs", () => {
  const long = "x".repeat(5000);
  assert.equal(buildRawOutputPreview(long).length, 2000);
  const withImage = "see data:image/png;base64,AAAABBBBCCCCDDDD end";
  const preview = buildRawOutputPreview(withImage);
  assert.match(preview, /\[redacted-data-url\]/);
  assert.doesNotMatch(preview, /AAAABBBBCCCCDDDD/);
});

test("judge timeout defaults to 120000 ms and stays overridable", () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 120000);
  assert.equal(readConfig({}).timeoutMs, 120000);
  assert.equal(readConfig({ EVAL_JUDGE_TIMEOUT_MS: "5000" }).timeoutMs, 5000);
});

test("an explicit json_schema rejection maps to JUDGE_STRUCTURED_OUTPUT_UNSUPPORTED", async () => {
  const fakeFetch = async () => ({
    ok: false,
    status: 400,
    async text() { return "Invalid parameter: response_format json_schema is not supported by this model."; }
  });
  const env = {
    EVAL_JUDGE_AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    EVAL_JUDGE_AZURE_OPENAI_API_KEY: "k",
    EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT: "d"
  };
  const provider = createAiJudgeProvider({ env, fetch: fakeFetch });
  await assert.rejects(
    provider.complete({ systemPrompt: "s", userPrompt: "u", images: [] }),
    (error) => {
      assert.equal(error.code, "JUDGE_STRUCTURED_OUTPUT_UNSUPPORTED");
      assert.equal(error.diagnostics.apiSurface, "chat_completions");
      assert.equal(error.diagnostics.httpStatus, 400);
      return true;
    }
  );
});

test("unrelated provider errors never silently fall back to unstructured output", async () => {
  const fakeFetch = async () => ({
    ok: false,
    status: 400,
    async text() { return "content management policy triggered"; }
  });
  const env = {
    EVAL_JUDGE_AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    EVAL_JUDGE_AZURE_OPENAI_API_KEY: "k",
    EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT: "d"
  };
  const provider = createAiJudgeProvider({ env, fetch: fakeFetch });
  await assert.rejects(
    provider.complete({ systemPrompt: "s", userPrompt: "u", images: [] }),
    (error) => {
      assert.equal(error.code, "JUDGE_PROVIDER_ERROR");
      return true;
    }
  );
});

test("provider success returns safe diagnostics without leaking secrets", async () => {
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (name === "apim-request-id" ? "req-123" : null) },
    async json() {
      return {
        choices: [{ message: { content: JSON.stringify(validReview()) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
      };
    }
  });
  const env = {
    EVAL_JUDGE_AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    EVAL_JUDGE_AZURE_OPENAI_API_KEY: "test-key",
    EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT: "judge-deploy"
  };
  const provider = createAiJudgeProvider({ env, fetch: fakeFetch });
  const out = await provider.complete({ systemPrompt: "s", userPrompt: "u", images: [] });
  assert.equal(out.diagnostics.apiSurface, "chat_completions");
  assert.equal(out.diagnostics.httpStatus, 200);
  assert.equal(out.diagnostics.requestId, "req-123");
  assert.equal(out.diagnostics.finishReason, "stop");
  assert.equal(out.diagnostics.usage.totalTokens, 30);
  assert.equal(typeof out.diagnostics.elapsedMs, "number");
});

test("buildJudgePrompt sends a compact episode and omits the script when text suffices", () => {
  const episode = {
    title: "T",
    topic: "X",
    sections: [
      {
        id: "sec-1",
        type: "natural_dialogue_first",
        steps: [
          {
            id: "nd1-line-1",
            role: "speaker_female_ja",
            text: "あ".repeat(120),
            speechText: "secret-speech-text",
            repeatCount: 2,
            interaction: "listen",
            synthesisSpeed: 1
          }
        ]
      }
    ]
  };
  const prompt = buildJudgePrompt({ educationalContent: episode, script: "Aさん: すみません" });
  const obj = JSON.parse(prompt.userPrompt);
  assert.ok(obj.generatedEpisode);
  assert.equal(obj.generatedEpisode.sections[0].type, "natural_dialogue_first");
  assert.equal(obj.generatedEpisode.sections[0].steps[0].repeatCount, 2);
  assert.equal(obj.generatedEpisode.sections[0].steps[0].interaction, "listen");
  // Large internal IDs and synthesis settings are dropped from the compact form.
  assert.doesNotMatch(prompt.userPrompt, /sec-1/);
  assert.doesNotMatch(prompt.userPrompt, /synthesisSpeed/);
  assert.doesNotMatch(prompt.userPrompt, /secret-speech-text/);
  // The script is omitted because the episode already carries enough text.
  assert.equal(obj.generatedScript, undefined);
});

test("buildJudgePrompt includes the script when the episode lacks sufficient text", () => {
  const episode = {
    title: "T",
    topic: "X",
    sections: [
      { type: "brief_intro", steps: [{ role: "narrator_en", text: "Hi.", repeatCount: 1, interaction: "listen" }] }
    ]
  };
  const prompt = buildJudgePrompt({ educationalContent: episode, script: "Aさん: a longer script body" });
  const obj = JSON.parse(prompt.userPrompt);
  assert.equal(typeof obj.generatedScript, "string");
  assert.match(obj.generatedScript, /longer script/);
});

test("buildJudgePrompt carries the self-contained output contract", () => {
  const prompt = buildJudgePrompt({ script: "テスト" });
  const obj = JSON.parse(prompt.userPrompt);
  assert.ok(obj.outputContract);
  assert.equal(obj.outputContract.schemaVersion, JUDGE_SCHEMA_VERSION);
  assert.ok(obj.outputContract.scoringDimensions.japaneseCorrectness);
  assert.deepEqual(obj.outputContract.manualReviewPriorityValues, ["low", "medium", "high"]);
  assert.match(obj.outputContract.criticalIssueFields.severity, /critical, major, minor/);
  assert.equal(obj.outputContract.example.schemaVersion, JUDGE_SCHEMA_VERSION);
});
