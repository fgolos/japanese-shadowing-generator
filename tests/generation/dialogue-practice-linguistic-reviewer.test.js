const test = require("node:test");
const assert = require("node:assert/strict");

const { createPodcastDrillPass1Generator } = require("../../server/generation/podcastDrillPass1Generator");
const {
  DIALOGUE_REVIEW_CHECKS,
  DIALOGUE_REVIEW_FORBIDDEN_FIELDS,
  DIALOGUE_CHECK_REPAIR_HINTS,
  buildDialogueReviewPrompt,
  buildMockDialogueReviewAllValid
} = require("../../server/generation/dialoguePracticeLinguisticReviewer");

function validLines(count = 8) {
  const seed = [
    { speaker: "A", russianMeaning: "У вас есть планы на эти выходные?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", russianMeaning: "Утром я встречаюсь с другом.", japaneseText: "朝は友だちに会う予定だよ。" },
    { speaker: "A", russianMeaning: "А как насчёт второй половины дня?", japaneseText: "午後はどうするの？" },
    { speaker: "B", russianMeaning: "Может, схожу в кафе.", japaneseText: "カフェに行こうかな。" },
    { speaker: "A", russianMeaning: "Звучит неплохо.", japaneseText: "いいね。" },
    { speaker: "B", russianMeaning: "А у тебя?", japaneseText: "そっちはどう？" },
    { speaker: "A", russianMeaning: "Я уберусь и приготовлю еду.", japaneseText: "私は片づけして、ごはんを作るよ。" },
    { speaker: "B", russianMeaning: "Хороших выходных.", japaneseText: "いい週末を。" }
  ];
  return seed.slice(0, count);
}

function validProviderOutput() {
  return {
    rawOutput: JSON.stringify({
      topic: "weekend plans",
      scenarioRu: "разговор о планах на выходные",
      lines: validLines(8),
      diagnostics: [],
      warnings: []
    })
  };
}

test("dialogue review checks are grammar- and topic-agnostic", () => {
  for (const check of DIALOGUE_REVIEW_CHECKS) {
    assert.equal(/grammar focus|topic|weekend|たり/i.test(check), false);
  }
  assert.ok(DIALOGUE_REVIEW_CHECKS.includes("naturalJapanese"));
  assert.ok(DIALOGUE_REVIEW_CHECKS.includes("doesNotLeaveConversationUnresolved"));
});

test("dialogue review prompt lists each line with conversation position and previous line", () => {
  const items = [
    { id: "dl-line-1", speaker: "A", russianMeaning: "Привет.", japaneseText: "こんにちは。", previousJapaneseText: null, isFirstLine: true, isFinalLine: false },
    { id: "dl-line-2", speaker: "B", russianMeaning: "Пока.", japaneseText: "またね。", previousJapaneseText: "こんにちは。", isFirstLine: false, isFinalLine: true }
  ];
  const prompt = buildDialogueReviewPrompt({ grammarFocus: "～たり～たりする" }, items);
  assert.ok(prompt.includes("dl-line-1"));
  assert.ok(prompt.includes("opening line"));
  assert.ok(prompt.includes("final line"));
  assert.ok(prompt.includes("こんにちは。"));
  assert.ok(prompt.includes("～たり～たりする"));
});

test("mock mode succeeds using injected deterministic all-valid reviews", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const result = await generator.generatePass1({ topic: "weekend" });
  assert.equal(result.ok, true);
  assert.ok(result.pass1Result.diagnostics.includes("MOCK_REVIEW"));
});

test("real mode fails closed when no reviewer is available", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: { generatePass1: async () => validProviderOutput() } }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_REVIEWER_UNAVAILABLE");
});

test("real mode fails closed when review output is malformed", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: {
        generatePass1: async () => validProviderOutput(),
        reviewDialoguePractice: async () => ({ rawOutput: "not json at all" })
      }
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.ok(result.errorCode);
});

test("rejected review regenerates with bounded sanitized feedback then succeeds", async () => {
  let genAttempts = 0;
  const promptsSeen = [];
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: {
        generatePass1: async ({ prompt }) => {
          genAttempts += 1;
          promptsSeen.push(prompt);
          return validProviderOutput();
        },
        reviewDialoguePractice: async ({ items }) => {
          if (genAttempts === 1) {
            // Reject the first line on the first attempt.
            const reviews = buildMockDialogueReviewAllValid(items);
            reviews[0].valid = false;
            reviews[0].checks.naturalJapanese = false;
            reviews[0].reason = "first line is not natural";
            return { rawOutput: JSON.stringify(reviews) };
          }
          return { rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) };
        },
        reviewDialogueConversation: async () => ({
          rawOutput: JSON.stringify({
            valid: true,
            checks: {
              openingNatural: true,
              turnSequenceCoherent: true,
              noUnexplainedTopicJump: true,
              speakerRolesConsistent: true,
              registerConsistentAcrossDialogue: true,
              communicativeObjectiveAchieved: true,
              endingResolved: true,
              overallNaturalConversation: true
            },
            reasonCode: null
          })
        })
      }
    }
  );

  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.equal(genAttempts, 2);
  // The regeneration prompt carries the prose-free rejection feedback: a numeric
  // line position plus failing check names, never the reviewer's free text.
  assert.ok(promptsSeen[1].includes("A previous attempt was rejected"));
  assert.ok(promptsSeen[1].includes("line 1"));
  assert.ok(promptsSeen[1].includes("naturalJapanese"));
  assert.equal(promptsSeen[1].includes("dl-line-1"), false);
  // The reviewer's free-text reason must never reach the regeneration prompt.
  assert.equal(promptsSeen[1].includes("first line is not natural"), false);
});

test("review rejection that never resolves fails closed after bounded attempts", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: {
        generatePass1: async () => validProviderOutput(),
        reviewDialoguePractice: async ({ items }) => {
          const reviews = buildMockDialogueReviewAllValid(items);
          reviews[0].valid = false;
          reviews[0].checks.naturalJapanese = false;
          reviews[0].reason = "persistently unnatural";
          return { rawOutput: JSON.stringify(reviews) };
        }
      }
    }
  );

  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_REVIEW_REJECTED");
});

test("reviewer cannot rewrite dialogue content (forbidden fields rejected)", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: {
        generatePass1: async () => validProviderOutput(),
        reviewDialoguePractice: async ({ items }) => {
          const reviews = buildMockDialogueReviewAllValid(items);
          // Attempt to smuggle rewritten content back through the review.
          reviews[0].japaneseText = "書き換えた文。";
          return { rawOutput: JSON.stringify(reviews) };
        }
      }
    }
  );

  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.ok(DIALOGUE_REVIEW_FORBIDDEN_FIELDS.includes("japaneseText"));
});

test("line review is about Russian fidelity: check schema, prompt and forbidden fields agree", () => {
  assert.ok(DIALOGUE_REVIEW_CHECKS.includes("russianMeaningAligned"));
  assert.equal(DIALOGUE_REVIEW_CHECKS.includes("englishMeaningAligned"), false);
  assert.ok(DIALOGUE_REVIEW_FORBIDDEN_FIELDS.includes("russianMeaning"));
  assert.equal(DIALOGUE_REVIEW_FORBIDDEN_FIELDS.includes("englishMeaning"), false);

  const items = [
    { id: "dl-line-1", speaker: "A", russianMeaning: "Конечно.", japaneseText: "もちろん。", previousJapaneseText: null, isFirstLine: true, isFinalLine: false }
  ];
  const prompt = buildDialogueReviewPrompt({}, items);
  assert.ok(prompt.includes("Russian meaning: Конечно."));
  assert.ok(prompt.includes('"russianMeaningAligned"'));
  // Strict on fidelity and register, and short replies are explicitly correct.
  assert.ok(prompt.includes("same meaning, tense, polarity, nuance and degree of respect"));
  assert.ok(prompt.includes("A short reply such as"));
  assert.equal(/englishMeaning|English meaning/.test(prompt), false);

  // Every declared check appears in the prompt and in the mock verdict, and nothing else does.
  const mock = buildMockDialogueReviewAllValid(items)[0];
  assert.deepEqual(Object.keys(mock.checks).sort(), [...DIALOGUE_REVIEW_CHECKS].sort());
  for (const check of DIALOGUE_REVIEW_CHECKS) assert.ok(prompt.includes(`"${check}"`), check);
});

test("the reviewer judges register by relationship and never maps です/ます to a pronoun", () => {
  const items = [
    { id: "dl-line-1", speaker: "A", russianMeaning: "Ты завтра придёшь?", japaneseText: "明日、来ますか。", previousJapaneseText: null, isFirstLine: true, isFinalLine: false }
  ];
  const prompt = buildDialogueReviewPrompt({}, items);

  // Polite Japanese between acquaintances may be ты; casual speech to a stranger may be вы.
  assert.ok(prompt.includes("です/ます speech between friends or acquaintances may well be ты"));
  assert.ok(prompt.includes("casual speech to a stranger or a superior may call for вы"));
  assert.ok(prompt.includes("fit the speakers' relationship and the situation, not be derived from the Japanese verb form"));
  assert.ok(prompt.includes("never fail a line merely because です/ます is rendered with ты or the reverse"));
  assert.equal(prompt.includes("ты for casual Japanese"), false);
  // It still fails a register that changes the tone or respect, and English inside the Russian.
  assert.ok(prompt.includes("a register that does not fit the relationship or changes the tone or respect"));
  assert.ok(prompt.includes("English words inside the Russian"));
  // The strict Japanese checks are untouched.
  assert.ok(prompt.includes("\"naturalJapanese\": true if the Japanese is natural and idiomatic"));
  assert.ok(DIALOGUE_CHECK_REPAIR_HINTS.russianMeaningAligned.includes("degree of respect"));
});

test("a reviewer that returns the retired English check, or rewrites the Russian, fails closed", async () => {
  const run = async (mutate) => {
    const generator = createPodcastDrillPass1Generator(
      { GENERATION_MODE: "live" },
      {
        adapter: {
          generatePass1: async () => validProviderOutput(),
          reviewDialoguePractice: async ({ items }) => {
            const reviews = buildMockDialogueReviewAllValid(items);
            mutate(reviews[0]);
            return { rawOutput: JSON.stringify(reviews) };
          }
        }
      }
    );
    return generator.generatePass1({ topic: "weekend plans" });
  };

  const legacyCheck = await run((review) => {
    delete review.checks.russianMeaningAligned;
    review.checks.englishMeaningAligned = true;
  });
  assert.equal(legacyCheck.ok, false);
  assert.equal(legacyCheck.errorCode, "PODCAST_DRILL_PASS1_REVIEW_INVALID");

  const rewrite = await run((review) => { review.russianMeaning = "Переписанный перевод."; });
  assert.equal(rewrite.ok, false);
  assert.equal(rewrite.errorCode, "PODCAST_DRILL_PASS1_REVIEW_INVALID");
});