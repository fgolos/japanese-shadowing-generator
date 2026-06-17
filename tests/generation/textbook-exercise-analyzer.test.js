const test = require("node:test");
const assert = require("node:assert/strict");

const { createTextbookExerciseAnalyzer } = require("../../server/generation/textbookExerciseAnalyzer");

function buildImage(dataUrl, mimeType) {
  return {
    image: {
      mimeType,
      dataUrl
    }
  };
}

test("textbook analyzer requires image", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({});

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_IMAGE_REQUIRED");
});

test("textbook analyzer rejects unsupported mime type", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze(buildImage("data:image/gif;base64,AAAA", "image/gif"));

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_IMAGE_TYPE_UNSUPPORTED");
});

test("textbook analyzer rejects malformed data url", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze(buildImage("not-a-data-url", "image/png"));

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_IMAGE_INVALID");
});

test("textbook analyzer enforces image size limit", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({
    image: {
      mimeType: "image/png",
      dataUrl: "data:image/png;base64," + "A".repeat(200)
    },
    maxImageBytes: 8
  });

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_IMAGE_TOO_LARGE");
});

test("textbook analyzer returns deterministic mock analysis", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze(buildImage("data:image/png;base64,AAAA", "image/png"));

  assert.equal(result.ok, true);
  assert.equal(result.analysis.schemaVersion, "textbook_exercise_analysis_v1");
  assert.equal(result.analysis.exerciseKind, "form_transformation");
  assert.ok(Array.isArray(result.analysis.items));
  assert.ok(result.analysis.items.length >= 3);
});

test("textbook analyzer rejects low confidence real analysis", async () => {
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify({
            schemaVersion: "textbook_exercise_analysis_v1",
            exerciseKind: "form_transformation",
            confidence: 0.2,
            objective: {
              description: "convert polite to plain",
              fromForm: "polite",
              toForm: "plain",
              mustPreserve: ["tense", "polarity"]
            },
            items: [
              {
                id: "item-1",
                englishMeaning: "sample",
                sourcePromptJa: "食べます",
                answerJa: "食べる"
              }
            ],
            ambiguities: [],
            diagnostics: []
          })
        })
      }
    }
  );

  const result = await analyzer.analyze(buildImage("data:image/png;base64,AAAA", "image/png"));
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_ANALYSIS_LOW_CONFIDENCE");
});
