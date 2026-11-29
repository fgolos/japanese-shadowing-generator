"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlannedEpisodeGenerationOrchestrator } = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { buildOwnTextPlanRevision } = require("../../server/generation/ownTextMemorizationCompiler");

test("own-text generation accepts text alone and uses only model meanings", async () => {
  let modelCalls = 0;
  let executed;
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    ownTextMeaningAdapter: {
      async generateOwnTextMeanings({ sentences }) {
        modelCalls += 1;
        assert.deepEqual(sentences, [{ id: "S1", text: "京都へ行きます。" }]);
        return { rawOutput: JSON.stringify([{ id: "S1", meaning: "Я поеду в Киото." }]) };
      }
    },
    executor: {
      async execute(input) {
        executed = input;
        return { ok: true, generationResult: {} };
      }
    }
  });
  const result = await orchestrator.generate({
    input: { text: "京都へ行きます。", images: [] },
    practiceFormat: "own_text_memorization"
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(modelCalls, 1);
  assert.equal(executed.generatorInput.episode.ownTextMemorization.titleMode, "none");
  assert.equal(executed.generatorInput.episode.ownTextMemorization.sentences[0].meaning, "Я поеду в Киото.");
});

test("malformed source and impossible plans are rejected before the model", async () => {
  let calls = 0;
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    ownTextMeaningAdapter: { async generateOwnTextMeanings() { calls += 1; } },
    executor: { async execute() { throw new Error("must not synthesize"); } }
  });
  for (const source of ["日本語", "日本語「です。", "私は学生です\n\n明日も来ます。", "日本語。".repeat(10000), "日本語です。".repeat(1000)]) {
    const result = await orchestrator.generate({ input: { text: source }, practiceFormat: "own_text_memorization" });
    assert.equal(result.ok, false, source.slice(0, 40));
  }
  assert.equal(calls, 0);
});

test("invalid or failed model responses never reach synthesis", async () => {
  const invalid = [
    "not json",
    JSON.stringify([{ id: "S1", meaning: "Один." }]),
    JSON.stringify([{ id: "S1", meaning: "Один." }, { id: "S1", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: "Один." }, { id: "S3", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: "Один.", text: "書換え" }, { id: "S2", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: "" }, { id: "S2", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: 12 }, { id: "S2", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: "日本語" }, { id: "S2", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: "Я говорю ｶﾀｶﾅ." }, { id: "S2", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: "Hello, я поеду в Киото." }, { id: "S2", meaning: "Два." }]),
    JSON.stringify([{ id: "S1", meaning: "я".repeat(501) }, { id: "S2", meaning: "Два." }])
  ];
  let executions = 0;
  let output;
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    ownTextMeaningAdapter: { async generateOwnTextMeanings() {
      if (output === null) throw new Error("secret provider detail");
      return { rawOutput: output };
    } },
    executor: { async execute() { executions += 1; } }
  });
  for (output of [...invalid, null]) {
    const result = await orchestrator.generate({
      input: { text: "京都へ行きます。大阪へ行きます。" },
      practiceFormat: "own_text_memorization"
    });
    assert.equal(result.ok, false);
    assert.equal(result.stage, "planning");
    assert.doesNotMatch(JSON.stringify(result), /secret provider detail/);
  }
  assert.equal(executions, 0);
});

test("manual confirmation cannot bypass the source length limit", async () => {
  const source = "京都へ行きます。" + " ".repeat(20000);
  const snapshot = { source, titleMode: "none", title: "", meanings: { S1: "Я поеду в Киото." }, hints: { P1: "京都" } };
  let executions = 0;
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    executor: { async execute() { executions += 1; } }
  });
  const result = await orchestrator.generate({
    input: { text: source },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      confirmed: true, titleMode: snapshot.titleMode, title: snapshot.title,
      meanings: snapshot.meanings, hints: snapshot.hints,
      sourceRevision: buildOwnTextPlanRevision(snapshot)
    }
  });
  assert.ok(result.errorCodes.includes("OWN_TEXT_SOURCE_INVALID"), JSON.stringify(result));
  assert.equal(executions, 0);
});

test("complete plan over the audio budget is rejected after meanings, before synthesis", async () => {
  let calls = 0;
  let executions = 0;
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    ownTextMeaningAdapter: { async generateOwnTextMeanings({ sentences }) {
      calls += 1;
      return { rawOutput: JSON.stringify(sentences.map(({ id }) => ({ id, meaning: "я".repeat(500) }))) };
    } },
    executor: { async execute() { executions += 1; } }
  });
  const result = await orchestrator.generate({
    input: { text: "京都へ行きます。".repeat(17) },
    practiceFormat: "own_text_memorization"
  });
  assert.equal(calls, 1, JSON.stringify(result));
  assert.equal(executions, 0);
  assert.ok(result.errorCodes.includes("OWN_TEXT_EPISODE_TOO_LONG"), JSON.stringify(result));
});
