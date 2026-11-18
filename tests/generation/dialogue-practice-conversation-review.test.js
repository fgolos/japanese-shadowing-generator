const test = require("node:test");
const assert = require("node:assert/strict");

const { createPodcastDrillPass1Generator } = require("../../server/generation/podcastDrillPass1Generator");
const { ERROR_CODES } = require("../../server/generation/constants");
const {
  buildMockDialogueReviewAllValid
} = require("../../server/generation/dialoguePracticeLinguisticReviewer");
const {
  DIALOGUE_CONVERSATION_REVIEW_CHECKS,
  DIALOGUE_CONVERSATION_REVIEW_FORBIDDEN_FIELDS,
  CONVERSATION_REVIEW_REASON_CODES,
  CONVERSATION_REVIEW_REASON_CODE_TO_CHECK,
  buildConversationReviewInput,
  buildDialogueConversationReviewPrompt,
  buildMockDialogueConversationReviewValid,
  validateConversationReviewResponse,
  createDialogueConversationReviewRunner
} = require("../../server/generation/dialoguePracticeConversationReviewer");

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

function conversationVerdict(overrides) {
  const base = buildMockDialogueConversationReviewValid();
  if (overrides && overrides.checks) {
    base.checks = { ...base.checks, ...overrides.checks };
  }
  if (Object.prototype.hasOwnProperty.call(overrides || {}, "valid")) {
    base.valid = overrides.valid;
  }
  if (Object.prototype.hasOwnProperty.call(overrides || {}, "reasonCode")) {
    base.reasonCode = overrides.reasonCode;
  }
  return base;
}

// Real-mode adapter: valid lines pass per-line review; conversation review is
// driven by the injected conversationFn.
function makeAdapter(conversationFn, options) {
  const opts = options || {};
  const adapter = {
    generatePass1: opts.generatePass1 || (async () => validProviderOutput()),
    reviewDialoguePractice: async ({ items }) => ({
      rawOutput: JSON.stringify(buildMockDialogueReviewAllValid(items))
    })
  };
  if (conversationFn) {
    adapter.reviewDialogueConversation = conversationFn;
  }
  return adapter;
}

// --- Unit tests for the conversation reviewer contract ---

test("conversation review checks are the closed set of 8 arc-level checks", () => {
  assert.equal(DIALOGUE_CONVERSATION_REVIEW_CHECKS.length, 8);
  assert.ok(DIALOGUE_CONVERSATION_REVIEW_CHECKS.includes("openingNatural"));
  assert.ok(DIALOGUE_CONVERSATION_REVIEW_CHECKS.includes("endingResolved"));
  assert.ok(DIALOGUE_CONVERSATION_REVIEW_CHECKS.includes("overallNaturalConversation"));
});

test("buildConversationReviewInput preserves turn order and content", () => {
  const input = buildConversationReviewInput(validLines(3));
  assert.equal(input.turnCount, 3);
  assert.equal(input.turns[0].order, 1);
  assert.equal(input.turns[0].speaker, "A");
  assert.equal(input.turns[2].order, 3);
  assert.equal(input.turns[2].japaneseText, "午後はどうするの？");
});

test("validateConversationReviewResponse rejects an array (not a single verdict)", () => {
  const result = validateConversationReviewResponse([conversationVerdict({})]);
  assert.equal(result.valid, false);
});

test("validateConversationReviewResponse rejects a missing check", () => {
  const verdict = conversationVerdict({});
  delete verdict.checks.endingResolved;
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("validateConversationReviewResponse rejects a non-boolean check", () => {
  const verdict = conversationVerdict({});
  verdict.checks.openingNatural = "yes";
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("validateConversationReviewResponse rejects forbidden content fields", () => {
  for (const forbidden of DIALOGUE_CONVERSATION_REVIEW_FORBIDDEN_FIELDS) {
    const verdict = conversationVerdict({});
    verdict[forbidden] = "smuggled content";
    const result = validateConversationReviewResponse(verdict);
    assert.equal(result.valid, false, `should reject forbidden field ${forbidden}`);
  }
});

test("validateConversationReviewResponse rejects valid:true with a false check", () => {
  const verdict = conversationVerdict({ valid: true, checks: { endingResolved: false } });
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("validateConversationReviewResponse accepts a well-formed valid verdict", () => {
  const result = validateConversationReviewResponse(conversationVerdict({}));
  assert.equal(result.valid, true);
  assert.equal(result.review.valid, true);
  assert.equal(result.review.reasonCode, null);
});

// --- Integration tests through the Pass 1 generator ---

test("mock mode passes the conversation gate and succeeds", async () => {
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "mock" });
  const result = await generator.generatePass1({ topic: "weekend" });
  assert.equal(result.ok, true);
  assert.ok(result.pass1Result.diagnostics.includes("MOCK_CONVERSATION_REVIEW"));
});

test("real mode succeeds when both line and conversation reviews approve", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: makeAdapter(async () => ({ rawOutput: JSON.stringify(conversationVerdict({})) })) }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.ok(result.pass1Result.diagnostics.includes("conversation_valid=true"));
});

test("valid lines cannot rescue an invalid conversation (topic jump) — fails closed", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => ({
        rawOutput: JSON.stringify(conversationVerdict({
          valid: false,
          checks: { noUnexplainedTopicJump: false },
          reasonCode: "UNEXPLAINED_TOPIC_JUMP"
        }))
      }))
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED);
});

test("dangling final question (endingResolved false) fails closed", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => ({
        rawOutput: JSON.stringify(conversationVerdict({
          valid: false,
          checks: { endingResolved: false },
          reasonCode: "ENDING_UNRESOLVED"
        }))
      }))
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED);
});

test("conversation reviewer unavailable in real mode fails closed", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: makeAdapter(null) } // no reviewDialogueConversation method
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEWER_UNAVAILABLE);
});

test("conversation reviewer transport error fails closed immediately", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => {
        throw new Error("network down");
      })
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEWER_UNAVAILABLE);
});

test("malformed conversation review output fails closed after bounded retries", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: makeAdapter(async () => ({ rawOutput: "not json at all" })) }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  // A malformed verdict is NOT a content rejection: the generator must not
  // regenerate the dialogue on an uninterpretable review. It fails closed with a
  // distinct malformed-review code, separate from content rejection.
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
});

test("conversation review with an unknown extra check fails closed as review-invalid", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => {
        const verdict = conversationVerdict({});
        verdict.checks.unexpectedCheck = true;
        return { rawOutput: JSON.stringify(verdict) };
      })
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
});

test("conversation review with a non-allowlisted reasonCode fails closed as review-invalid", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => {
        const verdict = conversationVerdict({});
        verdict.valid = false;
        verdict.checks.overallNaturalConversation = false;
        verdict.reasonCode = "NOT_A_REAL_CODE";
        return { rawOutput: JSON.stringify(verdict) };
      })
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
});

test("validateConversationReviewResponse rejects valid:false with all checks true", () => {
  const verdict = conversationVerdict({});
  verdict.valid = false;
  verdict.reasonCode = "UNNATURAL_CONVERSATION";
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("validateConversationReviewResponse rejects valid:false with a non-allowlisted reasonCode", () => {
  const verdict = conversationVerdict({});
  verdict.valid = false;
  verdict.checks.overallNaturalConversation = false;
  verdict.reasonCode = "SOMETHING_ELSE";
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("conversation rejection feedback carries only the stable reasonCode, never prose or Japanese", async () => {
  const prompts = [];
  let convAttempts = 0;
  const adapter = makeAdapter(async ({ prompt }) => {
    prompts.push(prompt);
    convAttempts += 1;
    // Always reject with the same code so the run exhausts its attempts and
    // fails closed; this lets us inspect the failure payload.
    return {
      rawOutput: JSON.stringify(conversationVerdict({
        valid: false,
        checks: { noUnexplainedTopicJump: false },
        reasonCode: "UNEXPLAINED_TOPIC_JUMP"
      }))
    };
  });
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "live" }, { adapter });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED);
  // Regeneration prompts echo the prior reason code (not prose).
  assert.ok(convAttempts >= 2);
  assert.ok((prompts[1] || "").includes("UNEXPLAINED_TOPIC_JUMP"));
  // The failure payload (diagnostics) carries only the stable code and never
  // leaks Japanese content or reviewer prose.
  const serialized = JSON.stringify({ errorCode: result.errorCode, diagnostics: result.diagnostics });
  assert.equal(/[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(serialized), false);
  assert.ok(serialized.includes("UNEXPLAINED_TOPIC_JUMP"));
});

test("conversation rejection then resolution on regeneration succeeds", async () => {
  let convAttempts = 0;
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => {
        convAttempts += 1;
        if (convAttempts === 1) {
          return {
            rawOutput: JSON.stringify(conversationVerdict({
              valid: false,
              checks: { overallNaturalConversation: false },
              reasonCode: "UNNATURAL_CONVERSATION"
            }))
          };
        }
        return { rawOutput: JSON.stringify(conversationVerdict({})) };
      })
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.equal(convAttempts, 2);
});

test("conversation reviewer cannot rewrite dialogue content (forbidden field rejected)", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => {
        const verdict = conversationVerdict({});
        verdict.lines = [{ speaker: "A", japaneseText: "書き換えた文。", russianMeaning: "переписано" }];
        return { rawOutput: JSON.stringify(verdict) };
      })
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
});

// --- T2: exact reasonCode <-> check correspondence (behavioral) ---
//
// A conversation verdict is only coherent when: it carries EXACTLY the three
// top-level fields; a passing verdict has every check true and reasonCode null;
// and a failing verdict names an allowlisted reasonCode whose one mapped check is
// actually false. Anything else is malformed and fails closed.

// Build a checks object with every arc check true, applying overrides.
function allChecksTrue(overrides) {
  const checks = {};
  for (const name of DIALOGUE_CONVERSATION_REVIEW_CHECKS) {
    checks[name] = true;
  }
  return { ...checks, ...(overrides || {}) };
}

test("T2: reasonCode-to-check map is total and one-to-one with the closed sets", () => {
  const mapKeys = Object.keys(CONVERSATION_REVIEW_REASON_CODE_TO_CHECK);
  const mapValues = Object.values(CONVERSATION_REVIEW_REASON_CODE_TO_CHECK);
  // Every reason code has a mapping and vice versa.
  assert.deepEqual([...mapKeys].sort(), [...CONVERSATION_REVIEW_REASON_CODES].sort());
  // Every mapped check is a real arc check, and the mapping is injective.
  assert.equal(new Set(mapValues).size, mapValues.length);
  for (const check of mapValues) {
    assert.ok(DIALOGUE_CONVERSATION_REVIEW_CHECKS.includes(check), `mapped check ${check} must be a real check`);
  }
});

test("T2: valid:true with an omitted reasonCode is malformed", () => {
  const verdict = { valid: true, checks: allChecksTrue() };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("T2: valid:true with a non-null (stale) reasonCode is malformed", () => {
  const verdict = { valid: true, checks: allChecksTrue(), reasonCode: "UNNATURAL_CONVERSATION" };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("T2: valid:true with all checks true and reasonCode null is accepted", () => {
  const verdict = { valid: true, checks: allChecksTrue(), reasonCode: null };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, true);
  assert.equal(result.review.reasonCode, null);
});

test("T2: an omitted valid field is malformed", () => {
  const verdict = { checks: allChecksTrue(), reasonCode: null };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("T2: an omitted checks field is malformed", () => {
  const verdict = { valid: true, reasonCode: null };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("T2: valid:false with reasonCode null is malformed", () => {
  const verdict = { valid: false, checks: allChecksTrue({ endingResolved: false }), reasonCode: null };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

test("T2: valid:false with an omitted reasonCode is malformed", () => {
  const verdict = { valid: false, checks: allChecksTrue({ endingResolved: false }) };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

// Per-code acceptance: a failing verdict that fails ONLY the check its reasonCode
// explains is accepted, and the mapping is preserved verbatim.
for (const reasonCode of CONVERSATION_REVIEW_REASON_CODES) {
  const mappedCheck = CONVERSATION_REVIEW_REASON_CODE_TO_CHECK[reasonCode];
  test(`T2: valid:false with ${reasonCode} and its mapped check false is accepted`, () => {
    const verdict = { valid: false, checks: allChecksTrue({ [mappedCheck]: false }), reasonCode };
    const result = validateConversationReviewResponse(verdict);
    assert.equal(result.valid, true, `expected ${reasonCode}/${mappedCheck} to be accepted`);
    assert.equal(result.review.valid, false);
    assert.equal(result.review.reasonCode, reasonCode);
    assert.equal(result.review.checks[mappedCheck], false);
  });
}

// Per-code contradiction: a failing verdict whose reasonCode points at a check
// that is still TRUE (while some OTHER check is false) is self-contradictory and
// fails closed.
for (const reasonCode of CONVERSATION_REVIEW_REASON_CODES) {
  const mappedCheck = CONVERSATION_REVIEW_REASON_CODE_TO_CHECK[reasonCode];
  // Choose a different check to fail so there IS a false check, but not the one
  // the reasonCode explains.
  const otherCheck = DIALOGUE_CONVERSATION_REVIEW_CHECKS.find((name) => name !== mappedCheck);
  test(`T2: valid:false with ${reasonCode} but its mapped check true is malformed`, () => {
    const verdict = { valid: false, checks: allChecksTrue({ [otherCheck]: false }), reasonCode };
    const result = validateConversationReviewResponse(verdict);
    assert.equal(result.valid, false, `expected ${reasonCode} with ${mappedCheck}=true to be malformed`);
  });
}

test("T2: valid:false with several checks false is accepted when the reasonCode points at a failed check", () => {
  const verdict = {
    valid: false,
    checks: allChecksTrue({ openingNatural: false, endingResolved: false }),
    reasonCode: "ENDING_UNRESOLVED"
  };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, true);
  assert.equal(result.review.reasonCode, "ENDING_UNRESOLVED");
});

test("T2: valid:false with several checks false is malformed when the reasonCode points at a still-true check", () => {
  const verdict = {
    valid: false,
    checks: allChecksTrue({ openingNatural: false, endingResolved: false }),
    reasonCode: "UNEXPLAINED_TOPIC_JUMP" // noUnexplainedTopicJump is still true
  };
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
});

// --- Prompt renders the reasonCode<->check mapping from the authoritative map ---
//
// The validator enforces that a rejecting reasonCode names a check that is false.
// The prompt must TELL the reviewer that exact correspondence, rendered straight
// from CONVERSATION_REVIEW_REASON_CODE_TO_CHECK (not a handwritten duplicate), so
// the model is instructed on the same relationship the validator enforces.

test("prompt renders every reasonCode paired with its mapped check from the authoritative map", () => {
  const prompt = buildDialogueConversationReviewPrompt(
    { topic: "weekend plans", communicativeObjective: "make weekend plans" },
    buildConversationReviewInput(validLines(4))
  );
  // Every map entry appears as a code/check pair in the prompt.
  for (const reasonCode of CONVERSATION_REVIEW_REASON_CODES) {
    const mappedCheck = CONVERSATION_REVIEW_REASON_CODE_TO_CHECK[reasonCode];
    assert.ok(
      prompt.includes(reasonCode) && prompt.includes(mappedCheck),
      `prompt must mention ${reasonCode} and ${mappedCheck}`
    );
    // The code and its mapped check appear together on one rendered pairing line.
    const pairingLine = prompt
      .split("\n")
      .find((line) => line.includes(reasonCode) && line.includes(mappedCheck));
    assert.ok(pairingLine, `prompt must pair ${reasonCode} with ${mappedCheck} on one line`);
  }
  // The four reasonCode rules are stated explicitly.
  assert.ok(prompt.includes("valid=true requires reasonCode=null"));
  assert.ok(prompt.includes("valid=false requires at least one check to be false"));
  assert.ok(/reasonCode must map[\s\S]*to a check that is false/.test(prompt));
  assert.ok(prompt.includes("makes the response malformed"));
});

// --- Generator-level injected-reviewer scenarios (retry set) ---
//
// The injected reviewer (adapter.reviewDialogueConversation) is the sole semantic
// authority. Production adds NO deterministic linguistic detection: each scenario
// below is expressed purely by what the injected reviewer returns. Every rejecting
// verdict names the check its reasonCode maps to, so it is a coherent content
// rejection, and the generator fails closed with a stable code and no content leak.

const CONVERSATION_REJECTION_SCENARIOS = [
  { name: "unrelated topic jump", reasonCode: "UNEXPLAINED_TOPIC_JUMP" },
  { name: "contradictory consecutive turns", reasonCode: "TURN_SEQUENCE_INCOHERENT" },
  { name: "speaker identity or stance swap", reasonCode: "SPEAKER_ROLES_INCONSISTENT" },
  { name: "unexplained register shift", reasonCode: "REGISTER_INCONSISTENT" },
  { name: "opening that assumes missing context", reasonCode: "OPENING_UNNATURAL" },
  { name: "dangling final question", reasonCode: "ENDING_UNRESOLVED" },
  { name: "communicative objective not achieved", reasonCode: "COMMUNICATIVE_OBJECTIVE_NOT_ACHIEVED" },
  { name: "individually plausible turns in unnatural order", reasonCode: "UNNATURAL_CONVERSATION" }
];

for (const scenario of CONVERSATION_REJECTION_SCENARIOS) {
  const mappedCheck = CONVERSATION_REVIEW_REASON_CODE_TO_CHECK[scenario.reasonCode];
  test(`generator injected reviewer rejects ${scenario.name} via ${scenario.reasonCode} and fails closed`, async () => {
    const generator = createPodcastDrillPass1Generator(
      { GENERATION_MODE: "live" },
      {
        adapter: makeAdapter(async () => ({
          rawOutput: JSON.stringify(conversationVerdict({
            valid: false,
            checks: { [mappedCheck]: false },
            reasonCode: scenario.reasonCode
          }))
        }))
      }
    );
    const result = await generator.generatePass1({ topic: "weekend plans" });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED);
    // The stable reason code (never prose) is threaded into the failure payload.
    assert.ok(JSON.stringify(result.diagnostics).includes(scenario.reasonCode));
  });
}

test("generator injected reviewer accepts a coherent dialogue and succeeds", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    { adapter: makeAdapter(async () => ({ rawOutput: JSON.stringify(conversationVerdict({})) })) }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.ok(result.pass1Result.diagnostics.includes("conversation_valid=true"));
});

test("generator: an all-valid conversation cannot rescue one invalid line (line gate fails first)", async () => {
  let conversationCalls = 0;
  const adapter = {
    generatePass1: async () => validProviderOutput(),
    reviewDialoguePractice: async ({ items }) => {
      const reviews = buildMockDialogueReviewAllValid(items);
      // Flip exactly one line to a coherent content rejection.
      reviews[0].valid = false;
      reviews[0].checks.naturalJapanese = false;
      reviews[0].reason = "line marked invalid by injected reviewer";
      return { rawOutput: JSON.stringify(reviews) };
    },
    reviewDialogueConversation: async () => {
      conversationCalls += 1;
      return { rawOutput: JSON.stringify(conversationVerdict({})) };
    }
  };
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "live" }, { adapter });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.PODCAST_DRILL_PASS1_REVIEW_REJECTED);
  // The conversation gate is never consulted while any line is still failing.
  assert.equal(conversationCalls, 0);
});

test("generator: all-valid lines cannot rescue an invalid conversation (conversation gate fails)", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => ({
        rawOutput: JSON.stringify(conversationVerdict({
          valid: false,
          checks: { overallNaturalConversation: false },
          reasonCode: "UNNATURAL_CONVERSATION"
        }))
      }))
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED);
});

test("generator: a valid conversation rejection regenerates and a corrected second attempt succeeds", async () => {
  let conversationCalls = 0;
  let generateCalls = 0;
  const adapter = makeAdapter(
    async () => {
      conversationCalls += 1;
      if (conversationCalls === 1) {
        return {
          rawOutput: JSON.stringify(conversationVerdict({
            valid: false,
            checks: { endingResolved: false },
            reasonCode: "ENDING_UNRESOLVED"
          }))
        };
      }
      return { rawOutput: JSON.stringify(conversationVerdict({})) };
    },
    {
      generatePass1: async () => {
        generateCalls += 1;
        return validProviderOutput();
      }
    }
  );
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "live" }, { adapter });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, true);
  assert.equal(conversationCalls, 2);
  assert.equal(generateCalls, 2);
});

test("generator: repeated well-formed conversation rejection invokes exactly the configured attempt count and returns DIALOGUE_CONVERSATION_REVIEW_REJECTED", async () => {
  let conversationCalls = 0;
  let generateCalls = 0;
  const adapter = makeAdapter(
    async () => {
      conversationCalls += 1;
      return {
        rawOutput: JSON.stringify(conversationVerdict({
          valid: false,
          checks: { overallNaturalConversation: false },
          reasonCode: "UNNATURAL_CONVERSATION"
        }))
      };
    },
    {
      generatePass1: async () => {
        generateCalls += 1;
        return validProviderOutput();
      }
    }
  );
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "live" }, { adapter });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_REJECTED);
  // Real mode runs exactly the configured number of generation attempts (3).
  assert.equal(generateCalls, 3);
  assert.equal(conversationCalls, 3);
});

test("generator: a malformed conversation review does not regenerate dialogue (fails closed once)", async () => {
  let generateCalls = 0;
  const adapter = makeAdapter(
    async () => ({ rawOutput: "this is not valid json" }),
    {
      generatePass1: async () => {
        generateCalls += 1;
        return validProviderOutput();
      }
    }
  );
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "live" }, { adapter });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
  // A malformed verdict is not a content rejection: the dialogue is generated
  // exactly once and never regenerated on an uninterpretable review.
  assert.equal(generateCalls, 1);
});

test("generator: serialized conversation-rejection failure contains no dialogue text, Russian meanings, provider output, or reviewer prose", async () => {
  const adapter = makeAdapter(async () => ({
    rawOutput: JSON.stringify(conversationVerdict({
      valid: false,
      checks: { turnSequenceCoherent: false },
      reasonCode: "TURN_SEQUENCE_INCOHERENT"
    }))
  }));
  const generator = createPodcastDrillPass1Generator({ GENERATION_MODE: "live" }, { adapter });
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  const serialized = JSON.stringify(result);
  // No Japanese content from the dialogue lines.
  assert.equal(/[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(serialized), false);
  // No Russian meanings from the dialogue lines.
  assert.equal(serialized.includes("У вас есть планы на эти выходные?"), false);
  assert.equal(serialized.includes("Утром я встречаюсь с другом"), false);
  assert.equal(/[\u0400-\u04FF]/.test(serialized), false);
  // No raw provider output, prompt text, or reviewer prose fields.
  assert.equal(serialized.includes("rawOutput"), false);
  assert.equal(serialized.includes("scenarioRu"), false);
  // Only the stable machine reason code is present.
  assert.ok(serialized.includes("TURN_SEQUENCE_INCOHERENT"));
});

// ===========================================================================
// Failure-sanitization sentinels (Stage B1 workstream C).
//
// The conversation reviewer runner and validator are EXPORTED, so their complete
// results can be serialized directly. None of those results may ever carry
// provider-controlled strings: exception messages/stacks, malformed raw output
// fragments, provider-chosen field names, or reviewer prose. These tests plant
// unmistakable sentinels in each provider-controlled channel and assert the
// sentinel never survives into any serialized failure result.
// ===========================================================================

const SECRET_DIALOGUE_TRANSPORT_301 = "SECRET_DIALOGUE_TRANSPORT_301";
const SECRET_DIALOGUE_PARSE_302 = "SECRET_DIALOGUE_PARSE_302";
const SECRET_DIALOGUE_FIELD_303 = "SECRET_DIALOGUE_FIELD_303";
const SECRET_DIALOGUE_REASON_304 = "SECRET_DIALOGUE_REASON_304";

// Only fixed, content-free category tokens and numeric attempts are allowed in
// runner diagnostics. This asserts diagnostics carry nothing else.
function assertDiagnosticsAreStableCategories(diagnostics) {
  assert.ok(Array.isArray(diagnostics));
  const allowed = new Set([
    "conversation_review_transport_error",
    "conversation_review_parse_invalid",
    "conversation_review_contract_invalid",
    "conversation_content_rejection",
    "conversation_valid=true",
    "conversation_reviewer_unavailable",
    "conversation_review_logic_exhausted"
  ]);
  for (const entry of diagnostics) {
    assert.equal(typeof entry, "string");
    // Every diagnostic is either a fixed category token or an attempt counter
    // with a purely numeric value — never provider-controlled text.
    const isAttempt = /^conversation_review_attempt=\d+$/.test(entry);
    assert.ok(
      isAttempt || allowed.has(entry),
      `unexpected diagnostic string: ${entry}`
    );
  }
}

test("sentinel: a thrown reviewer transport error never leaks SECRET_DIALOGUE_TRANSPORT_301 into the direct runner result", async () => {
  const runner = createDialogueConversationReviewRunner();
  const adapter = {
    async reviewDialogueConversation() {
      throw new Error(`upstream failure at https://provider.example/v1 ${SECRET_DIALOGUE_TRANSPORT_301}`);
    }
  };
  const result = await runner(adapter, buildConversationReviewInput(validLines(8)), { topic: "weekend plans" }, "live");
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEWER_UNAVAILABLE);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_DIALOGUE_TRANSPORT_301), false);
  // No details/reason channels survive on the result at all.
  assert.equal(Object.prototype.hasOwnProperty.call(result, "details"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result, "reason"), false);
  assertDiagnosticsAreStableCategories(result.diagnostics);
});

test("sentinel: malformed reviewer JSON never leaks SECRET_DIALOGUE_PARSE_302 into the direct runner result after retries", async () => {
  const runner = createDialogueConversationReviewRunner();
  let calls = 0;
  const adapter = {
    async reviewDialogueConversation() {
      calls += 1;
      // Malformed JSON whose raw fragment embeds the sentinel; parseReviewJson's
      // exception may quote this text, but it must never reach the result.
      return { rawOutput: `{ broken json ${SECRET_DIALOGUE_PARSE_302} :: }` };
    }
  };
  const result = await runner(adapter, buildConversationReviewInput(validLines(8)), { topic: "weekend plans" }, "live");
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
  // Malformed JSON retries the reviewer call up to the existing bound (3).
  assert.equal(calls, 3);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_DIALOGUE_PARSE_302), false);
  assert.ok(serialized.includes("conversation_review_parse_invalid"));
  assertDiagnosticsAreStableCategories(result.diagnostics);
});

test("sentinel: an unexpected top-level field SECRET_DIALOGUE_FIELD_303 never leaks into validateConversationReviewResponse output", () => {
  const verdict = conversationVerdict({});
  verdict[SECRET_DIALOGUE_FIELD_303] = "provider injected this key";
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
  // The category is fixed; the provider-chosen key name is never echoed.
  assert.equal(result.reason, "conversation_review_unexpected_field");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_DIALOGUE_FIELD_303), false);
});

test("sentinel: a provider-controlled check name SECRET_DIALOGUE_FIELD_303 never leaks into validateConversationReviewResponse output", () => {
  const verdict = conversationVerdict({});
  // Replace a valid boolean check with a provider-named non-boolean value so the
  // check-value branch fires; the offending name must not be echoed.
  delete verdict.checks.overallNaturalConversation;
  verdict.checks[SECRET_DIALOGUE_FIELD_303] = "not a boolean";
  const result = validateConversationReviewResponse(verdict);
  assert.equal(result.valid, false);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(SECRET_DIALOGUE_FIELD_303), false);
});

test("sentinel: arbitrary reviewer prose SECRET_DIALOGUE_REASON_304 never leaks into the direct runner or generator failure output", async () => {
  // A structurally invalid verdict whose free-text reasonCode carries the
  // sentinel. The validator rejects it as contract-invalid; the sentinel prose
  // must never reach the runner result.
  const buildProseVerdict = () => {
    const verdict = conversationVerdict({});
    verdict.valid = false;
    verdict.checks.overallNaturalConversation = false;
    verdict.reasonCode = `${SECRET_DIALOGUE_REASON_304}: the arc felt wrong`;
    return { rawOutput: JSON.stringify(verdict) };
  };

  // Direct runner.
  const runner = createDialogueConversationReviewRunner();
  const runnerAdapter = { async reviewDialogueConversation() { return buildProseVerdict(); } };
  const runnerResult = await runner(runnerAdapter, buildConversationReviewInput(validLines(8)), { topic: "weekend plans" }, "live");
  assert.equal(runnerResult.ok, false);
  assert.equal(runnerResult.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
  const runnerSerialized = JSON.stringify(runnerResult);
  assert.equal(runnerSerialized.includes(SECRET_DIALOGUE_REASON_304), false);
  assertDiagnosticsAreStableCategories(runnerResult.diagnostics);

  // Full generator.
  let generateCalls = 0;
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => buildProseVerdict(), {
        generatePass1: async () => { generateCalls += 1; return validProviderOutput(); }
      })
    }
  );
  const generatorResult = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(generatorResult.ok, false);
  assert.equal(generatorResult.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
  const generatorSerialized = JSON.stringify(generatorResult);
  assert.equal(generatorSerialized.includes(SECRET_DIALOGUE_REASON_304), false);
  // A malformed review never triggers dialogue regeneration.
  assert.equal(generateCalls, 1);
});

test("sentinel: a complete podcastDrillPass1Generator failure serialization contains none of the four sentinels", async () => {
  const generator = createPodcastDrillPass1Generator(
    { GENERATION_MODE: "live" },
    {
      adapter: makeAdapter(async () => {
        // Malformed JSON carrying every sentinel in one uninterpretable blob.
        return {
          rawOutput: [
            "{ broken",
            SECRET_DIALOGUE_TRANSPORT_301,
            SECRET_DIALOGUE_PARSE_302,
            SECRET_DIALOGUE_FIELD_303,
            SECRET_DIALOGUE_REASON_304,
            "::"
          ].join(" ")
        };
      })
    }
  );
  const result = await generator.generatePass1({ topic: "weekend plans" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEW_INVALID);
  const serialized = JSON.stringify(result);
  for (const sentinel of [
    SECRET_DIALOGUE_TRANSPORT_301,
    SECRET_DIALOGUE_PARSE_302,
    SECRET_DIALOGUE_FIELD_303,
    SECRET_DIALOGUE_REASON_304
  ]) {
    assert.equal(serialized.includes(sentinel), false, `sentinel leaked: ${sentinel}`);
  }
});

test("sentinel: a coherent conversation review still succeeds and a transport error still fails immediately (behavior preserved)", async () => {
  const runner = createDialogueConversationReviewRunner();

  // Coherent review succeeds on the first attempt.
  let okCalls = 0;
  const okAdapter = {
    async reviewDialogueConversation() {
      okCalls += 1;
      return { rawOutput: JSON.stringify(conversationVerdict({})) };
    }
  };
  const okResult = await runner(okAdapter, buildConversationReviewInput(validLines(8)), { topic: "weekend plans" }, "live");
  assert.equal(okResult.ok, true);
  assert.equal(okCalls, 1);
  assert.equal(okResult.review.valid, true);

  // Transport error fails immediately with no retry.
  let throwCalls = 0;
  const throwAdapter = {
    async reviewDialogueConversation() {
      throwCalls += 1;
      throw new Error("network down");
    }
  };
  const throwResult = await runner(throwAdapter, buildConversationReviewInput(validLines(8)), { topic: "weekend plans" }, "live");
  assert.equal(throwResult.ok, false);
  assert.equal(throwResult.errorCode, ERROR_CODES.DIALOGUE_CONVERSATION_REVIEWER_UNAVAILABLE);
  assert.equal(throwCalls, 1);
});
