"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  runJudge,
  parseJudgeOutput,
  stripJsonFence,
  buildJudgePrompt,
  JUDGE_SCHEMA_VERSION
} = require("../src/aiJudge");
const {
  createAiJudgeProvider,
  buildAzureUrl,
  isAzureResponsesUrl,
  judgeIndependentDeployment,
  capImages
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
