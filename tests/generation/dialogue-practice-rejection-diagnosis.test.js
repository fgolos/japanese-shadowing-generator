"use strict";

// Issue #14: diagnosing a recurring per-line review rejection in Dialogue Practice.
// Everything here is offline: providers are injected fakes, so no call is paid.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createPodcastDrillPass1Generator } = require("../../server/generation/podcastDrillPass1Generator");
const {
  DIALOGUE_REVIEW_CHECKS,
  DIALOGUE_CHECK_REPAIR_HINTS,
  buildDialogueReviewPrompt,
  buildMockDialogueReviewAllValid
} = require("../../server/generation/dialoguePracticeLinguisticReviewer");
const {
  createDialoguePracticeTrace,
  resolveDialoguePracticeTraceConfig,
  formatDialoguePracticeTrace,
  findLatestDialoguePracticeTrace
} = require("../../server/generation/dialoguePracticeTrace");
const { sanitizePlannedFailureDiagnostics } = require("../../server/generation/plannedFailureDiagnostics");

const LIVE_ENV = { GENERATION_MODE: "live" };

const SEED_LINES = [
  { speaker: "A", russianMeaning: "У вас есть планы на эти выходные?", japaneseText: "今週末、何か予定がありますか。" },
  { speaker: "B", russianMeaning: "Если будет солнечно, пойду в парк.", japaneseText: "晴れたら、公園へ行きます。" },
  { speaker: "A", russianMeaning: "Что ты будешь делать, если пойдёт дождь?", japaneseText: "雨が降ったら、どうしますか。" },
  { speaker: "B", russianMeaning: "Даже если пойдёт дождь, я встречусь с другом.", japaneseText: "雨でも、友だちに会います。" },
  { speaker: "A", russianMeaning: "Где вы встретитесь?", japaneseText: "どこで会いますか。" },
  { speaker: "B", russianMeaning: "В десять на станции.", japaneseText: "十時に駅で会います。" },
  { speaker: "A", russianMeaning: "Звучит здорово.", japaneseText: "いいですね。" },
  { speaker: "B", russianMeaning: "Пожалуйста, приходи тоже.", japaneseText: "あなたもぜひ来てください。" }
];

function candidate(lines) {
  return {
    rawOutput: JSON.stringify({
      topic: "weekend plans",
      scenarioRu: "разговор о планах на выходные",
      lines,
      diagnostics: [],
      warnings: []
    })
  };
}

// A candidate whose line `position` (1-based) is replaced by `japaneseText`.
function withLine(position, japaneseText) {
  return SEED_LINES.map((line, index) => (index + 1 === position ? { ...line, japaneseText } : line));
}

function reviewRejecting(items, rejections) {
  const reviews = buildMockDialogueReviewAllValid(items);
  for (const { position, checks, reason } of rejections) {
    const review = reviews[position - 1];
    review.valid = false;
    for (const name of checks) review.checks[name] = false;
    review.reason = reason || "reviewer explanation";
  }
  return { rawOutput: JSON.stringify(reviews) };
}

const VALID_CONVERSATION = {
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
};

function silentTrace(env, extra) {
  return createDialoguePracticeTrace({ env, log: () => {}, ...(extra || {}) });
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dialogue-trace-"));
}

function readOnlyTrace(dir) {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 1, `expected one trace file, found ${files.join(", ") || "none"}`);
  return { file: path.join(dir, files[0]), trace: JSON.parse(fs.readFileSync(path.join(dir, files[0]), "utf8")) };
}

// ---------------------------------------------------------------------------
// Deliverable B: the repair loop
// ---------------------------------------------------------------------------

test("one rejected line is repaired on the next candidate, and the feedback names the line, its text and the check", async () => {
  const generatorPrompts = [];
  const reviewerPrompts = [];
  let attempt = 0;
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async ({ prompt }) => {
        attempt += 1;
        generatorPrompts.push(prompt);
        return candidate(attempt === 1 ? withLine(4, "雨でも、友だちに会いますよ、ね。") : SEED_LINES);
      },
      reviewDialoguePractice: async ({ items, prompt }) => {
        reviewerPrompts.push(prompt);
        return attempt === 1
          ? reviewRejecting(items, [{ position: 4, checks: ["naturalJapanese"], reason: "UNIQUE-REVIEWER-PROSE sounds stilted" }])
          : { rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) };
      },
      reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
    }
  });

  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.equal(attempt, 2);

  const feedbackPrompt = generatorPrompts[1];
  assert.ok(!generatorPrompts[0].includes("A previous attempt was rejected"));
  assert.ok(feedbackPrompt.includes("line 4"));
  assert.ok(feedbackPrompt.includes("雨でも、友だちに会いますよ、ね。"), "the model sees its own rejected line");
  assert.ok(feedbackPrompt.includes(`naturalJapanese (${DIALOGUE_CHECK_REPAIR_HINTS.naturalJapanese})`));
  assert.equal(feedbackPrompt.includes("UNIQUE-REVIEWER-PROSE"), false, "reviewer prose never reaches the generator");
  assert.equal(feedbackPrompt.includes("dl-line-4"), false);
});

test("the line reviewer judges every candidate on its own: it never sees earlier attempts' feedback", async () => {
  const reviewerPrompts = [];
  let attempt = 0;
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async () => { attempt += 1; return candidate(SEED_LINES); },
      reviewDialoguePractice: async ({ items, prompt }) => {
        reviewerPrompts.push(prompt);
        return attempt === 1
          ? reviewRejecting(items, [{ position: 3, checks: ["coherentResponseToPrevious"] }])
          : { rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) };
      },
      reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
    }
  });

  assert.equal((await generator.generatePass1({ topic: "weekend plans" })).ok, true);
  assert.equal(reviewerPrompts.length, 2);
  for (const prompt of reviewerPrompts) {
    assert.equal(prompt.includes("previous attempt was rejected"), false);
    assert.equal(prompt.includes("coherentResponseToPrevious ("), false);
  }

  // Even when a caller still passes feedback in the context, the prompt ignores it.
  const prompt = buildDialogueReviewPrompt({ rejectionFeedback: ["line 3: naturalJapanese"] }, []);
  assert.equal(prompt.includes("line 3: naturalJapanese"), false);
});

test("a structural failure is fed back, and a stale review rejection is not replayed", async () => {
  const generatorPrompts = [];
  let attempt = 0;
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async ({ prompt }) => {
        attempt += 1;
        generatorPrompts.push(prompt);
        if (attempt === 2) {
          // Ends on a question: rejected structurally, before any review.
          return candidate(withLine(8, "あなたもぜひ来ませんか。"));
        }
        return candidate(SEED_LINES);
      },
      reviewDialoguePractice: async ({ items }) => (attempt === 1
        ? reviewRejecting(items, [{ position: 2, checks: ["registerConsistent"] }])
        : { rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) }),
      reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
    }
  });

  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.equal(attempt, 3);
  assert.ok(generatorPrompts[1].includes("registerConsistent"), "attempt 2 carries attempt 1's review feedback");
  assert.ok(generatorPrompts[2].includes("ended on a question"), "attempt 3 carries attempt 2's structural failure");
  assert.equal(generatorPrompts[2].includes("registerConsistent"), false, "attempt 1's feedback is not replayed");
});

test("a persistent rejection after three attempts reports each attempt's lines and checks, without text or prose", async () => {
  let attempt = 0;
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async () => { attempt += 1; return candidate(SEED_LINES); },
      reviewDialoguePractice: async ({ items }) => reviewRejecting(items, [
        { position: 5, checks: ["naturalJapanese", "registerConsistent"], reason: "SECRET-PROSE should stay private" }
      ]),
      reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
    }
  });

  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_REVIEW_REJECTED");
  assert.equal(attempt, 3, "the retry limit is unchanged");

  // The existing summary diagnostics are preserved.
  assert.ok(result.diagnostics.includes("review_rejected_after_3_attempts"));
  assert.ok(result.diagnostics.includes("attempt_3_review_rejected"));
  assert.ok(result.diagnostics.includes("rejected_line_count=1"));
  // New: the rejected line and the failed checks, for the last attempt and for each attempt.
  assert.ok(result.diagnostics.includes("attempt_3_rejected_line_5=naturalJapanese+registerConsistent"));
  for (const n of [1, 2, 3]) {
    assert.ok(result.diagnostics.includes(`attempt_${n}_outcome=line_review_rejected:line_5=naturalJapanese+registerConsistent`));
  }

  const joined = result.diagnostics.join("\n");
  assert.equal(joined.includes("SECRET-PROSE"), false);
  assert.equal(/[\u3040-\u30FF\u4E00-\u9FFF]/.test(joined), false, "no Japanese sentences in public diagnostics");
  assert.equal(/[\u0400-\u04FF]/.test(joined), false, "no Russian meanings in public diagnostics");

  // They survive the planned-failure sanitizer used for saved responses.
  const sanitized = sanitizePlannedFailureDiagnostics({ validationErrors: result.diagnostics });
  assert.ok(sanitized.validationErrors.includes("attempt_3_rejected_line_5=naturalJapanese+registerConsistent"));
});

test("different problems across attempts stay visible in the final diagnostics", async () => {
  let attempt = 0;
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async () => {
        attempt += 1;
        return attempt === 1 ? { rawOutput: "not json" } : candidate(SEED_LINES);
      },
      reviewDialoguePractice: async ({ items }) => reviewRejecting(items, [
        { position: attempt === 2 ? 2 : 6, checks: ["russianMeaningAligned"] }
      ]),
      reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
    }
  });

  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.includes("attempt_1_outcome=structural:PODCAST_DRILL_PASS1_INVALID_JSON"));
  assert.ok(result.diagnostics.includes("attempt_2_outcome=line_review_rejected:line_2=russianMeaningAligned"));
  assert.ok(result.diagnostics.includes("attempt_3_outcome=line_review_rejected:line_6=russianMeaningAligned"));
});

test("a valid alternative expression is not rejected by the generator's own gates", async () => {
  // The grammar focus is not required in every line, and a different wording of the
  // same meaning is accepted: only the reviewer's verdict decides, never string matching.
  const alternative = SEED_LINES.map((line, index) => (index === 1
    ? { ...line, japaneseText: "天気がよければ、公園に行くつもりです。" }
    : line));
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async () => candidate(alternative),
      reviewDialoguePractice: async ({ items }) => ({ rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) }),
      reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
    }
  });

  const result = await generator.generatePass1({ topic: "weekend plans", grammarFocus: "～たら" });
  assert.equal(result.ok, true);
  // The grammar appears in only one line (ければ replaced one たら line) and that is fine.
  assert.equal(result.pass1Result.lines.filter((line) => line.japaneseText.includes("たら")).length, 1);
});

test("the grammar-focus check is not allowed to demand the grammar in every line", () => {
  const items = [{ id: "dl-line-1", speaker: "A", russianMeaning: "Привет.", japaneseText: "こんにちは。", previousJapaneseText: null, isFirstLine: true, isFinalLine: false }];
  const prompt = buildDialogueReviewPrompt({ grammarFocus: "～たら" }, items);
  assert.ok(prompt.includes("NOT expected in every line"));
  // Misuse is still a failure.
  assert.ok(prompt.includes("false only if this line uses the grammar focus incorrectly, unnaturally or in a forced way"));
});

test("the reviewer is told who spoke the previous line", () => {
  const items = [
    { id: "dl-line-1", speaker: "A", russianMeaning: "Привет.", japaneseText: "こんにちは。", previousJapaneseText: null, previousSpeaker: null, isFirstLine: true, isFinalLine: false },
    { id: "dl-line-2", speaker: "A", russianMeaning: "Хорошо, а ты?", japaneseText: "元気です。", previousJapaneseText: "こんにちは。", previousSpeaker: "A", isFirstLine: false, isFinalLine: true }
  ];
  const prompt = buildDialogueReviewPrompt({}, items);
  assert.ok(prompt.includes("Previous line (Japanese): A: こんにちは。"));
  assert.ok(prompt.includes("Previous line (Japanese): (none; this is the opening line)"));
});

test("every review check has a fixed repair hint", () => {
  assert.deepEqual(Object.keys(DIALOGUE_CHECK_REPAIR_HINTS).sort(), [...DIALOGUE_REVIEW_CHECKS].sort());
});

test("a malformed reviewer response fails closed without regenerating", async () => {
  let attempt = 0;
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async () => { attempt += 1; return candidate(SEED_LINES); },
      reviewDialoguePractice: async () => ({ rawOutput: "{ not valid" })
    }
  });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_REVIEW_INVALID");
  assert.equal(attempt, 1);
});

test("an unavailable reviewer fails closed without regenerating", async () => {
  let attempt = 0;
  const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: { generatePass1: async () => { attempt += 1; return candidate(SEED_LINES); } }
  });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "PODCAST_DRILL_PASS1_REVIEWER_UNAVAILABLE");
  assert.equal(attempt, 1);
});

test("the whole-conversation gate is independent of the line gate", async () => {
  // A rejected line is never rescued by a coherent arc: the conversation reviewer is not even asked.
  let conversationCalls = 0;
  const lineRejecting = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async () => candidate(SEED_LINES),
      reviewDialoguePractice: async ({ items }) => reviewRejecting(items, [{ position: 1, checks: ["naturalJapanese"] }]),
      reviewDialogueConversation: async () => { conversationCalls += 1; return { rawOutput: JSON.stringify(VALID_CONVERSATION) }; }
    }
  });
  assert.equal((await lineRejecting.generatePass1({ topic: "weekend plans" })).ok, false);
  assert.equal(conversationCalls, 0);

  // Lines that all pass are still blocked by a rejected arc, with only the allowlisted code echoed back.
  const prompts = [];
  const arcRejecting = createPodcastDrillPass1Generator(LIVE_ENV, {
    trace: silentTrace({}),
    adapter: {
      generatePass1: async ({ prompt }) => { prompts.push(prompt); return candidate(SEED_LINES); },
      reviewDialoguePractice: async ({ items }) => ({ rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) }),
      reviewDialogueConversation: async () => ({
        rawOutput: JSON.stringify({
          valid: false,
          checks: { ...VALID_CONVERSATION.checks, endingResolved: false },
          reasonCode: "ENDING_UNRESOLVED"
        })
      })
    }
  });
  const result = await arcRejecting.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "DIALOGUE_CONVERSATION_REVIEW_REJECTED");
  assert.ok(prompts[1].includes("conversation: ENDING_UNRESOLVED"));
  assert.ok(result.diagnostics.includes("attempt_3_outcome=conversation_review_rejected:ENDING_UNRESOLVED"));
});

// ---------------------------------------------------------------------------
// Deliverable A: the trace
// ---------------------------------------------------------------------------

test("tracing is off by default, and never on in production", async () => {
  assert.equal(resolveDialoguePracticeTraceConfig({}).enabled, false);
  assert.equal(resolveDialoguePracticeTraceConfig({ DIALOGUE_PRACTICE_TRACE: "0" }).enabled, false);
  assert.equal(resolveDialoguePracticeTraceConfig({ DIALOGUE_PRACTICE_TRACE: "1", NODE_ENV: "production" }).enabled, false);
  assert.equal(resolveDialoguePracticeTraceConfig({ DIALOGUE_PRACTICE_TRACE: "1" }).enabled, true);

  const dir = tempDir();
  try {
    const generator = createPodcastDrillPass1Generator(
      { ...LIVE_ENV, DIALOGUE_PRACTICE_TRACE_DIR: dir },
      {
        adapter: {
          generatePass1: async () => candidate(SEED_LINES),
          reviewDialoguePractice: async ({ items }) => reviewRejecting(items, [{ position: 2, checks: ["naturalJapanese"] }]),
          reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
        }
      }
    );
    assert.equal((await generator.generatePass1({ topic: "weekend plans" })).ok, false);
    assert.deepEqual(fs.readdirSync(dir), [], "no trace file is written unless it is enabled");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an enabled trace records every attempt: candidate, rejected lines, checks, feedback and outcome", async () => {
  const dir = tempDir();
  try {
    let attempt = 0;
    const env = { ...LIVE_ENV, DIALOGUE_PRACTICE_TRACE: "1", DIALOGUE_PRACTICE_TRACE_DIR: dir };
    const generator = createPodcastDrillPass1Generator(env, {
      trace: silentTrace(env),
      adapter: {
        generatePass1: async () => { attempt += 1; return candidate(SEED_LINES); },
        reviewDialoguePractice: async ({ items }) => (attempt < 3
          ? reviewRejecting(items, [{ position: 4, checks: ["naturalJapanese"], reason: "The particle choice sounds stilted" }])
          : { rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) }),
        reviewDialogueConversation: async () => ({
          rawOutput: JSON.stringify({ valid: false, checks: { ...VALID_CONVERSATION.checks, endingResolved: false }, reasonCode: "ENDING_UNRESOLVED" })
        })
      }
    });

    const result = await generator.generatePass1({
      topic: "weekend plans",
      grammarFocus: "～たら",
      learnerBoundaryText: "polite, lessons 1-25"
    });
    assert.equal(result.ok, false);

    const { file, trace } = readOnlyTrace(dir);
    assert.equal(trace.schemaVersion, "dialogue_practice_trace_v1");
    assert.equal(trace.request.grammarFocus, "～たら");
    assert.equal(trace.request.generationAttempts, 3);
    const attempts = trace.events.filter((event) => event.type === "attempt");
    assert.equal(attempts.length, 3);

    const [first, second, third] = attempts;
    assert.deepEqual(first.feedbackInPrompt, []);
    assert.equal(first.candidate.lines.length, 8);
    assert.equal(first.candidate.lines[3].position, 4);
    assert.equal(first.candidate.lines[3].japaneseText, SEED_LINES[3].japaneseText);
    assert.equal(first.candidate.lines[3].russianMeaning, SEED_LINES[3].russianMeaning);
    assert.equal(first.candidate.scenarioRu, "разговор о планах на выходные");
    assert.equal(first.structural.status, "accepted");
    assert.equal(first.lineReview.status, "rejected");
    const rejected = first.lineReview.lines.filter((line) => !line.valid);
    assert.deepEqual(rejected.map((line) => [line.position, line.failedChecks]), [[4, ["naturalJapanese"]]]);
    assert.equal(rejected[0].reviewerExplanation, "The particle choice sounds stilted");
    assert.equal(first.conversationReview, undefined, "the conversation review did not run");
    assert.ok(first.feedbackForNextAttempt[0].startsWith("line 4"));
    assert.deepEqual(second.feedbackInPrompt, first.feedbackForNextAttempt, "what attempt 2 received is what attempt 1 produced");

    // Third attempt: lines pass, the arc is rejected, with the allowlisted code.
    assert.equal(third.lineReview.status, "accepted");
    assert.equal(third.conversationReview.status, "rejected");
    assert.equal(third.conversationReview.reasonCode, "ENDING_UNRESOLVED");
    assert.deepEqual(third.conversationReview.failedChecks, ["endingResolved"]);

    assert.equal(trace.outcome.ok, false);
    assert.equal(trace.outcome.errorCode, result.errorCode);

    // The readable report names the exact line, text and check, and calls no provider.
    const text = formatDialoguePracticeTrace(trace);
    assert.ok(text.includes("line 4 REJECTED: naturalJapanese"));
    assert.ok(text.includes(SEED_LINES[3].japaneseText));
    assert.ok(text.includes(`meaning: ${SEED_LINES[3].russianMeaning}`));
    assert.ok(text.includes("reviewer says: The particle choice sounds stilted"));
    assert.ok(text.includes("conversation review: rejected (ENDING_UNRESOLVED)"));
    assert.equal(findLatestDialoguePracticeTrace(dir), file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a trace never contains prompts, credentials or provider data, and stays bounded", async () => {
  const dir = tempDir();
  try {
    const env = { ...LIVE_ENV, DIALOGUE_PRACTICE_TRACE: "1", DIALOGUE_PRACTICE_TRACE_DIR: dir, AZURE_OPENAI_API_KEY: "ENV-SECRET-VALUE-123" };
    const generator = createPodcastDrillPass1Generator(env, {
      trace: silentTrace(env),
      adapter: {
        generatePass1: async () => ({ ...candidate(SEED_LINES), headers: { authorization: "Bearer HEADER-SECRET" } }),
        reviewDialoguePractice: async ({ items }) => reviewRejecting(items, [
          { position: 2, checks: ["naturalJapanese"], reason: "leaked api_key=sk-abcdefghijklmnopqrstuvwxyz0123456789 in prose" },
          { position: 3, checks: ["registerConsistent"], reason: "x".repeat(5000) }
        ]),
        reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
      }
    });
    await generator.generatePass1({ topic: "weekend plans" });

    const { file, trace } = readOnlyTrace(dir);
    const raw = fs.readFileSync(file, "utf8");
    for (const secret of ["ENV-SECRET-VALUE-123", "HEADER-SECRET", "sk-abcdefghijklmnopqrstuvwxyz0123456789", "AZURE_OPENAI_API_KEY"]) {
      assert.equal(raw.includes(secret), false, `${secret} must not be written`);
    }
    assert.equal(raw.includes("You are generating Pass 1 dialogue material"), false, "the prompt is never recorded");
    const explanations = trace.events[0].lineReview.lines.filter((line) => !line.valid).map((line) => line.reviewerExplanation);
    assert.equal(explanations[0], "[redacted]");
    assert.ok(explanations[1].length <= 401, "reviewer prose is capped even inside the trace");

    // The size cap keeps the file readable and still ends with an outcome.
    const small = createDialoguePracticeTrace({ enabled: true, dir: path.join(dir, "small"), maxBytes: 600, log: () => {} });
    const run = small.start({ topic: "t" });
    for (let i = 0; i < 5; i += 1) run.record("attempt", { attempt: i + 1, candidate: { lines: SEED_LINES } });
    run.finish({ ok: false, errorCode: "X" });
    const bounded = JSON.parse(fs.readFileSync(run.filePath, "utf8"));
    assert.ok(bounded.events.some((event) => event.type === "truncated"));
    assert.equal(bounded.outcome.errorCode, "X");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failure to write the trace never affects generation", async () => {
  const dir = tempDir();
  try {
    const blocker = path.join(dir, "not-a-directory");
    fs.writeFileSync(blocker, "x");
    const trace = createDialoguePracticeTrace({ enabled: true, dir: path.join(blocker, "inside"), log: () => {} });
    const generator = createPodcastDrillPass1Generator(LIVE_ENV, {
      trace,
      adapter: {
        generatePass1: async () => candidate(SEED_LINES),
        reviewDialoguePractice: async ({ items }) => ({ rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items)) }),
        reviewDialogueConversation: async () => ({ rawOutput: JSON.stringify(VALID_CONVERSATION) })
      }
    });
    assert.equal((await generator.generatePass1({ topic: "weekend plans" })).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("mock mode still produces a dialogue and records a trace when enabled", async () => {
  const dir = tempDir();
  try {
    const env = { GENERATION_MODE: "mock", DIALOGUE_PRACTICE_TRACE: "1", DIALOGUE_PRACTICE_TRACE_DIR: dir };
    const generator = createPodcastDrillPass1Generator(env, { trace: silentTrace(env) });
    const result = await generator.generatePass1({ topic: "weekend" });
    assert.equal(result.ok, true);
    const { trace } = readOnlyTrace(dir);
    assert.equal(trace.outcome.ok, true);
    assert.equal(trace.events[0].lineReview.status, "accepted");
    assert.equal(trace.events[0].conversationReview.status, "accepted");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
