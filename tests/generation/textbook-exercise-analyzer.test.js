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

test("textbook analyzer requires image or optional instruction", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "mock" });
  const result = await analyzer.analyze({});

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_IMAGE_REQUIRED");
});

test("textbook analyzer accepts optional instruction without image", async () => {
  const analyzer = createTextbookExerciseAnalyzer({ GENERATION_MODE: "real" });
  const learnerInstruction = "Use kabuki-themed examples while preserving polite to plain conversion.";
  const result = await analyzer.analyze({
    optionalInstruction: learnerInstruction
  });

  assert.equal(result.ok, true);
  assert.equal(result.analysis.schemaVersion, "textbook_exercise_analysis_v1");
  assert.equal(result.analysis.exerciseKind, "form_transformation");
  assert.equal(result.analysis.objective.description, learnerInstruction);
  assert.equal(result.analysis.objective.fromForm, "learner-provided context");
  assert.equal(result.analysis.objective.toForm, "natural conversational Japanese");
  assert.ok(Array.isArray(result.analysis.diagnostics));
  assert.ok(result.diagnostics.includes("TEXTBOOK_ANALYSIS_FROM_INSTRUCTION_ONLY"));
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

test("textbook analyzer accepts high confidence real analysis", async () => {
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify({
            schemaVersion: "textbook_exercise_analysis_v1",
            exerciseKind: "form_transformation",
            confidence: 0.92,
            objective: {
              description: "convert polite to plain",
              fromForm: "polite",
              toForm: "plain",
              mustPreserve: ["tense", "polarity"]
            },
            sections: [
              {
                id: "section-1",
                objective: {
                  description: "convert polite to plain",
                  fromForm: "polite",
                  toForm: "plain",
                  mustPreserve: ["tense", "polarity"]
                }
              }
            ],
            items: [
              {
                id: "item-1",
                sectionId: "section-1",
                sourceIndex: 1,
                englishMeaning: "I eat sushi every Friday.",
                sourcePromptJa: "毎週金曜日は寿司を食べます。",
                answerJa: "毎週金曜日は寿司を食べる。"
              },
              {
                id: "item-2",
                sectionId: "section-1",
                sourceIndex: 2,
                englishMeaning: "She does not study here.",
                sourcePromptJa: "彼女はここで勉強しません。",
                answerJa: "彼女はここで勉強しない。"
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
  assert.equal(result.ok, true);
  assert.equal(result.analysis.exerciseKind, "form_transformation");
  assert.equal(result.analysis.confidence, 0.92);
  assert.equal(result.analysis.items.length, 2);
});

test("textbook analyzer rejects analysis with ambiguities", async () => {
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: JSON.stringify({
            schemaVersion: "textbook_exercise_analysis_v1",
            exerciseKind: "form_transformation",
            confidence: 0.88,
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
            ambiguities: [
              "unclear if verb or adjective",
              "handwritten text quality degraded"
            ],
            diagnostics: []
          })
        })
      }
    }
  );

  const result = await analyzer.analyze(buildImage("data:image/png;base64,AAAA", "image/png"));
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_ANALYSIS_AMBIGUOUS");
  assert.deepEqual(result.diagnostics, [
    "unclear if verb or adjective",
    "handwritten text quality degraded"
  ]);
});

test("textbook analyzer handles provider error gracefully", async () => {
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => {
          throw new Error("Provider connection timeout");
        }
      }
    }
  );

  const result = await analyzer.analyze(buildImage("data:image/png;base64,AAAA", "image/png"));
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_ANALYSIS_PROVIDER_ERROR");
  assert.ok(result.diagnostics.some((d) => d.includes("timeout")));
});

test("textbook analyzer parses JSON when provider wraps it in prose", async () => {
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => ({
          rawOutput: [
            "Here is the analysis result:",
            JSON.stringify({
              schemaVersion: "textbook_exercise_analysis_v1",
              exerciseKind: "form_transformation",
              confidence: 0.9,
              objective: {
                description: "convert polite to plain",
                fromForm: "polite",
                toForm: "plain",
                mustPreserve: ["tense", "polarity"]
              },
              objective: {
                description: "convert polite to plain",
                fromForm: "polite",
                toForm: "plain",
                mustPreserve: ["tense", "polarity"]
              },
              sections: [
                {
                  id: "section-1",
                  objective: {
                    description: "convert polite to plain",
                    fromForm: "polite",
                    toForm: "plain",
                    mustPreserve: ["tense", "polarity"]
                  }
                }
              ],
              items: [
                {
                  id: "item-1",
                  sectionId: "section-1",
                  sourceIndex: 1,
                  englishMeaning: "I eat.",
                  sourcePromptJa: "食べます。",
                  answerJa: "食べる。"
                }
              ],
              ambiguities: [],
              diagnostics: []
            })
          ].join("\n")
        })
      }
    }
  );

  const result = await analyzer.analyze(buildImage("data:image/png;base64,AAAA", "image/png"));
  assert.equal(result.ok, true);
  assert.equal(result.analysis.schemaVersion, "textbook_exercise_analysis_v1");
});

test("textbook analyzer retries after schema-invalid response then succeeds", async () => {
  let callCount = 0;
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => {
          callCount += 1;
          if (callCount === 1) {
            return {
              rawOutput: JSON.stringify({
                schemaVersion: "textbook_exercise_analysis_v1",
                exerciseKind: "form_transformation",
                confidence: 0.9,
                objective: {
                  description: "convert polite to plain",
                  fromForm: "polite",
                  toForm: "plain",
                  mustPreserve: ["tense", "polarity"]
                },
                items: [],
                ambiguities: [],
                diagnostics: []
              })
            };
          }

          return {
            rawOutput: JSON.stringify({
              schemaVersion: "textbook_exercise_analysis_v1",
              exerciseKind: "form_transformation",
              confidence: 0.9,
              objective: {
                description: "convert polite to plain",
                fromForm: "polite",
                toForm: "plain",
                mustPreserve: ["tense", "polarity"]
              },
              objective: {
                description: "convert polite to plain",
                fromForm: "polite",
                toForm: "plain",
                mustPreserve: ["tense", "polarity"]
              },
              sections: [
                {
                  id: "section-1",
                  objective: {
                    description: "convert polite to plain",
                    fromForm: "polite",
                    toForm: "plain",
                    mustPreserve: ["tense", "polarity"]
                  }
                }
              ],
              items: [
                {
                  id: "item-1",
                  sectionId: "section-1",
                  sourceIndex: 1,
                  englishMeaning: "I eat.",
                  sourcePromptJa: "食べます。",
                  answerJa: "食べる。"
                }
              ],
              ambiguities: [],
              diagnostics: []
            })
          };
        }
      }
    }
  );

  const result = await analyzer.analyze(buildImage("data:image/png;base64,AAAA", "image/png"));
  assert.equal(result.ok, true);
  assert.equal(callCount, 2);
});

test("textbook analyzer fails after max retries on schema-invalid response", async () => {
  let callCount = 0;
  const analyzer = createTextbookExerciseAnalyzer(
    { GENERATION_MODE: "real" },
    {
      adapter: {
        generateTextbookExerciseAnalysis: async () => {
          callCount += 1;
          return {
            rawOutput: JSON.stringify({
              schemaVersion: "textbook_exercise_analysis_v1",
              exerciseKind: "form_transformation",
              confidence: 0.9,
              objective: {
                description: "convert polite to plain",
                fromForm: "polite",
                toForm: "plain",
                mustPreserve: ["tense", "polarity"]
              },
              items: [],
              ambiguities: [],
              diagnostics: []
            })
          };
        }
      }
    }
  );

  const result = await analyzer.analyze(buildImage("data:image/png;base64,AAAA", "image/png"));
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "TEXTBOOK_ANALYSIS_INVALID_JSON");
  assert.equal(callCount, 3);
  assert.ok(result.diagnostics.some((d) => String(d).includes("/items must NOT have fewer than 1 items")));
});
