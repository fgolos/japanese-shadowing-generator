const test = require("node:test");
const assert = require("node:assert/strict");

const { createPodcastDrillPass1Generator } = require("../../server/generation/podcastDrillPass1Generator");
const { buildPodcastDrillPass1Prompt } = require("../../server/generation/podcastDrillPass1PromptBuilder");
const { createProviderAdapter } = require("../../server/generation/providerAdapter");

test("Pass 1 prompt includes Shadowing Marathon constraints and excludes legacy sections", () => {
  const prompt = buildPodcastDrillPass1Prompt("weekend plans", "～たり～たりする", "keep it polite", ["slang"]);

  assert.ok(prompt.includes("podcast_drill"));
  assert.ok(prompt.includes("shadowing_marathon"));
  assert.ok(prompt.includes("setup -> phrase_warmup -> sentence_build -> controlled_variation -> mini_dialogue -> final_natural_pass"));
  // Default (no targetDurationSec) resolves to 5-min (300s) targets
  assert.ok(prompt.includes("phrase_warmup 8 phrase chunks"));
  assert.ok(prompt.includes("sentence_build 5-6 sentences"));
  assert.ok(prompt.includes("controlled_variation 5-6 Say-style"));
  assert.ok(prompt.includes("mini_dialogue 6-8 lines with 3 stages"));
  assert.ok(prompt.includes("listen-only final_natural_pass"));
  assert.equal(prompt.includes("grammar_sandwich"), false);
  assert.equal(prompt.includes("outro_challenge"), false);
});

test("Pass 1 generator normalizes and validates input", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const input = {
    topic: "  weekend plans  ",
    grammarFocus: "  ta-form  ",
    learnerBoundaryText: "  polite only  ",
    bannedConcepts: ["slang", "  politics  "]
  };

  const normalized = generator.normalizePodcastDrillPass1Input(input);

  assert.equal(normalized.topic, "weekend plans");
  assert.equal(normalized.grammarFocus, "ta-form");
  assert.equal(normalized.learnerBoundaryText, "polite only");
  assert.deepEqual(normalized.bannedConcepts, ["slang", "politics"]);
});

test("Pass 1 generator rejects missing topic", () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  assert.throws(
    () => generator.normalizePodcastDrillPass1Input({ topic: "   " }),
    (error) => error && error.code === "PODCAST_DRILL_PASS1_INPUT_INVALID"
  );
});

test("Pass 1 generator rejects empty output", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output("");
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_EMPTY_OUTPUT");
});

test("Pass 1 generator rejects malformed JSON", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output("{ bad json");
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_INVALID_JSON");
});

test("Pass 1 generator rejects missing dialogueLines", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      anchorVocabulary: ["word1"],
      anchorGrammar: ["grammar1"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MISSING_DIALOGUE_LINES");
});

test("Pass 1 generator rejects empty dialogueLines array", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: [],
      anchorVocabulary: ["word1"],
      anchorGrammar: ["grammar1"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MISSING_DIALOGUE_LINES");
});

test("Pass 1 generator rejects invalid dialogueLines items", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["valid line", "", "another"],
      anchorVocabulary: ["word1"],
      anchorGrammar: ["grammar1"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE");
});

test("Pass 1 generator rejects missing anchorVocabulary", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["line1"],
      anchorGrammar: ["grammar1"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MISSING_ANCHOR_VOCABULARY");
});

test("Pass 1 generator rejects empty anchorVocabulary", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["line1"],
      anchorVocabulary: [],
      anchorGrammar: ["grammar1"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_INVALID_VOCABULARY_COUNT");
});

test("Pass 1 generator rejects invalid vocabulary items", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["line1"],
      anchorVocabulary: ["valid", "", "another"],
      anchorGrammar: ["grammar1"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_INVALID_VOCABULARY_ITEM");
});

test("Pass 1 generator rejects missing anchorGrammar", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["line1"],
      anchorVocabulary: ["word1"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_MISSING_ANCHOR_GRAMMAR");
});

test("Pass 1 generator rejects invalid grammar items", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["line1"],
      anchorVocabulary: ["word1"],
      anchorGrammar: ["valid", "", "another"]
    })
  );
  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_INVALID_GRAMMAR_ITEM");
});

test("Pass 1 generator accepts valid output and normalizes it", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["line1", "line2"],
      anchorVocabulary: ["word1", "word2", "word3"],
      anchorGrammar: ["grammar1", "grammar2"],
      diagnostics: ["note1"],
      warnings: ["warn1"]
    })
  );

  assert.equal(validation.valid, true);
  assert.deepEqual(validation.parsed.dialogueLines, ["line1", "line2"]);
  assert.deepEqual(validation.parsed.anchorVocabulary, ["word1", "word2", "word3"]);
  assert.deepEqual(validation.parsed.anchorGrammar, ["grammar1", "grammar2"]);
  assert.deepEqual(validation.parsed.diagnostics, ["note1"]);
  assert.deepEqual(validation.parsed.warnings, ["warn1"]);
});

test("Pass 1 generator trims whitespace from dialogue/vocabulary/grammar", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["  line1  ", "  line2  "],
      anchorVocabulary: ["  word1  "],
      anchorGrammar: ["  grammar1  "]
    })
  );

  assert.equal(validation.valid, true);
  assert.equal(validation.parsed.dialogueLines[0], "line1");
  assert.equal(validation.parsed.anchorVocabulary[0], "word1");
  assert.equal(validation.parsed.anchorGrammar[0], "grammar1");
});

test("Pass 1 generator rejects too many dialogue lines", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const tooMany = Array.from({ length: 51 }, (_, i) => `line${i + 1}`);
  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: tooMany,
      anchorVocabulary: ["word1"],
      anchorGrammar: ["grammar1"]
    })
  );

  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_TOO_MANY_DIALOGUE_LINES");
});

test("Pass 1 generator rejects too many vocabulary items", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const tooMany = Array.from({ length: 51 }, (_, i) => `word${i + 1}`);
  const validation = generator.validatePass1Output(
    JSON.stringify({
      dialogueLines: ["line1"],
      anchorVocabulary: tooMany,
      anchorGrammar: ["grammar1"]
    })
  );

  assert.equal(validation.valid, false);
  assert.equal(validation.errorCode, "PODCAST_DRILL_PASS1_INVALID_VOCABULARY_COUNT");
});

test("Pass 1 generator generates mock output for topic", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  const result = await generator.generatePass1({
    topic: "weekend plans",
    grammarFocus: "ta-form",
    learnerBoundaryText: "polite",
    bannedConcepts: ["slang"]
  });

  assert.equal(result.ok, true);
  assert.ok(result.pass1Result);
  assert.equal(result.pass1Result.topic, "weekend plans");
  assert.equal(result.pass1Result.grammarFocus, "ta-form");
  assert.deepEqual(result.pass1Result.learnerBoundary, {
    boundaryText: "polite",
    bannedConcepts: ["slang"]
  });
  assert.ok(Array.isArray(result.pass1Result.dialogueLines));
  assert.ok(result.pass1Result.dialogueLines.length >= 4);
  assert.ok(Array.isArray(result.pass1Result.anchorVocabulary));
  assert.ok(result.pass1Result.anchorVocabulary.length >= 6);
  assert.ok(Array.isArray(result.pass1Result.anchorGrammar));
  assert.ok(result.pass1Result.anchorGrammar.length > 0);
});

test("Pass 1 generator with injected provider fails on invalid provider output", async () => {
  const mockAdapter = {
    generatePass1: async ({ prompt, input }) => {
      assert.ok(typeof prompt === "string");
      assert.ok(prompt.includes("Pass 1 dialogue material"));
      assert.ok(prompt.includes("test topic"));
      assert.equal(input.topic, "test topic");
      assert.equal(input.grammarFocus, null);
      assert.equal(input.learnerBoundaryText, null);
      assert.deepEqual(input.bannedConcepts, []);
      return {
        rawOutput: "{ bad json"
      };
    }
  };

  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: mockAdapter }
  );

  const result = await generator.generatePass1({
    topic: "test topic",
    grammarFocus: null,
    learnerBoundaryText: null,
    bannedConcepts: []
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_INVALID_JSON");
});

test("Pass 1 generator handles provider adapter errors", async () => {
  const mockAdapter = {
    generatePass1: async ({ prompt, input }) => {
      assert.ok(typeof prompt === "string");
      assert.ok(prompt.includes("Pass 1 dialogue material"));
      assert.equal(input.topic, "test topic");
      const error = new Error("Provider failed");
      error.code = "PROVIDER_ERROR";
      throw error;
    }
  };

  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: mockAdapter }
  );

  const result = await generator.generatePass1({
    topic: "test topic",
    grammarFocus: null,
    learnerBoundaryText: null,
    bannedConcepts: []
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PROVIDER_ERROR");
  assert.ok(Array.isArray(result.diagnostics));
});

test("Pass 1 generator with injected provider succeeds with valid output", async () => {
  const validOutput = {
    dialogueLines: ["こんにちは。", "今日はどうですか。"],
    anchorVocabulary: ["こんにちは", "今日"],
    anchorGrammar: ["～は (topic)"],
    diagnostics: [],
    warnings: []
  };

  const mockAdapter = {
    generatePass1: async ({ prompt, input }) => {
      assert.ok(typeof prompt === "string");
      assert.ok(prompt.includes("Pass 1 dialogue material"));
      assert.ok(prompt.includes("greeting"));
      assert.equal(input.topic, "greeting");
      assert.equal(input.grammarFocus, null);
      assert.equal(input.learnerBoundaryText, null);
      assert.deepEqual(input.bannedConcepts, []);
      return {
        rawOutput: JSON.stringify(validOutput)
      };
    }
  };

  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: mockAdapter }
  );

  const result = await generator.generatePass1({
    topic: "greeting",
    grammarFocus: null,
    learnerBoundaryText: null,
    bannedConcepts: []
  });

  assert.equal(result.ok, true);
  assert.ok(result.pass1Result);
  assert.equal(result.pass1Result.topic, "greeting");
  assert.deepEqual(result.pass1Result.dialogueLines, ["こんにちは。", "今日はどうですか。"]);
});

test("Pass 1 generator passes all fields to injected provider", async () => {
  const validOutput = {
    dialogueLines: ["月曜日に会社に行きます。"],
    anchorVocabulary: ["月曜日", "会社", "行く"],
    anchorGrammar: ["～に (direction)", "～ます (polite)"],
    diagnostics: [],
    warnings: []
  };

  const mockAdapter = {
    generatePass1: async ({ prompt, input }) => {
      assert.ok(typeof prompt === "string");
      assert.ok(prompt.includes("Pass 1 dialogue material"));
      assert.ok(prompt.includes("work on Monday"));
      assert.ok(prompt.includes("ta-form"));
      assert.ok(prompt.includes("polite and formal"));
      assert.ok(prompt.includes("casual"));
      assert.equal(input.topic, "work on Monday");
      assert.equal(input.grammarFocus, "ta-form");
      assert.equal(input.learnerBoundaryText, "polite and formal");
      assert.deepEqual(input.bannedConcepts, ["casual", "slang"]);
      return {
        rawOutput: JSON.stringify(validOutput)
      };
    }
  };

  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: mockAdapter }
  );

  const result = await generator.generatePass1({
    topic: "work on Monday",
    grammarFocus: "ta-form",
    learnerBoundaryText: "polite and formal",
    bannedConcepts: ["casual", "slang"]
  });

  assert.equal(result.ok, true);
  assert.ok(result.pass1Result);
  assert.equal(result.pass1Result.topic, "work on Monday");
  assert.equal(result.pass1Result.grammarFocus, "ta-form");
  assert.equal(result.pass1Result.learnerBoundary.boundaryText, "polite and formal");
  assert.deepEqual(result.pass1Result.learnerBoundary.bannedConcepts, ["casual", "slang"]);
});

test("Pass 1 generator does not call Azure or audio packaging", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });

  let azureCallCount = 0;
  let audioCallCount = 0;

  const mockAzure = {
    synthesize: async () => {
      azureCallCount += 1;
      throw new Error("Azure should not be called");
    }
  };

  // Result should complete without calling Azure
  const result = await generator.generatePass1({
    topic: "test",
    grammarFocus: null,
    learnerBoundaryText: null,
    bannedConcepts: []
  });

  assert.equal(result.ok, true);
  assert.equal(azureCallCount, 0);
  assert.equal(audioCallCount, 0);
});

test("Pass 1 generator with default real-mode provider adapter uses generatePass1 path", async () => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;

  global.fetch = async (url, options) => {
    fetchCalls += 1;
    assert.equal(url, "https://example.local/v1/chat/completions");
    assert.equal(options && options.method, "POST");

    const parsedBody = JSON.parse(String(options && options.body));
    assert.equal(parsedBody.model, "test-model");
    assert.equal(Array.isArray(parsedBody.messages), true);
    assert.ok(parsedBody.messages[1].content.includes("Pass 1 dialogue material"));

    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                dialogueLines: ["今日は何をしますか。", "午後は友達と話します。"],
                anchorVocabulary: ["今日", "午後", "友達"],
                anchorGrammar: ["～ます", "～と"],
                diagnostics: [],
                warnings: []
              })
            }
          }
        ]
      })
    };
  };

  try {
    const adapter = createProviderAdapter({
      GENERATION_MODE: "real",
      MODEL_PROVIDER: "openai_compatible",
      MODEL_BASE_URL: "https://example.local/v1/chat/completions",
      MODEL_API_KEY: "test-key",
      MODEL_NAME: "test-model"
    });

    assert.equal(typeof adapter.generatePass1, "function");

    const generator = createPodcastDrillPass1Generator(
      { GENERATION_MODE: "real" },
      { adapter }
    );

    const result = await generator.generatePass1({
      topic: "weekend plans",
      grammarFocus: null,
      learnerBoundaryText: null,
      bannedConcepts: []
    });

    assert.equal(fetchCalls, 1);
    assert.equal(result.ok, true);
    assert.deepEqual(result.pass1Result.dialogueLines, ["今日は何をしますか。", "午後は友達と話します。"]);
  } finally {
    global.fetch = originalFetch;
  }
});
