"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  compileOwnTextMemorization,
  buildOwnTextPlanRevision,
  splitSentences
} = require("../../server/generation/ownTextMemorizationCompiler");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");
const { AUDIO_ASSEMBLY_LIMITS, FIXED_WAV_PCM_FORMAT } = require("../../server/generation/audioFormat");
const { estimatePlaybackStepsDurationMs } = require("../../server/generation/episodeDurationBudgeter");
const {
  OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
  OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION,
  SAMPLE_RATE
} = require("../../server/generation/ownTextAdaptivePausePolicy");

function fixtureConfirmation(source, options) {
  const cfg = options || {};
  const titleMode = cfg.titleMode || "first_block";
  const blocks = require("../../server/generation/ownTextMemorizationCompiler").splitParagraphBlocks(source);
  const title = titleMode === "first_block" ? blocks[0].text : "";
  const meanings = cfg.meanings || {
    S1: "Смысл один.", S2: "Смысл два.", S3: "Смысл три.",
    S4: "Смысл четыре.", S5: "Смысл пять.", S6: "Смысл шесть.",
    S7: "Смысл семь.", S8: "Смысл восемь."
  };
  const hints = cfg.hints || {
    P1: "私が今",
    P2: "このドア",
    P3: "日本人"
  };
  return {
    confirmed: true,
    titleMode,
    title,
    meanings,
    hints,
    sourceRevision: buildOwnTextPlanRevision({ source, titleMode, title, meanings, hints })
  };
}

test("own-text compiler creates five exact-source stages with v2 adaptive windows and closing line", () => {
  const source = "私が一番欲しい物\n\n私が今欲しいです。日本が好きです。飛行機は高いです。\n\nこのドアがあれば行きます。仕事が終わります。友達に会います。\n\n日本人と話します。日本語も上手になります。";
  const confirmation = fixtureConfirmation(source);
  const normalizedRequest = {
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    practiceLength: "long",
    targetDurationSec: 420,
    ownTextConfirmation: confirmation
  };
  const result = compileOwnTextMemorization(normalizedRequest);
  assert.equal(result.ok, true);
  assert.equal(result.episode.sections.length, 5);
  assert.equal(result.episode.ownTextMemorization.pausePolicy.version, OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION);
  assert.equal(result.episode.ownTextMemorization.pausePolicy.basis, "estimated");
  assert.equal(result.episode.ownTextMemorization.pausePolicy.entries.length, 28);
  assert.deepEqual(result.episode.sections.map((section) => section.steps[0].text), [
    "Сначала послушай весь текст.",
    "Теперь повторяй каждое предложение: сначала медленно, затем в обычном темпе.",
    "Услышав русский смысл, вспомни предложение по-японски. Затем проверь себя.",
    "По началу абзаца попробуй произнести его целиком. Затем послушай оригинал.",
    "А теперь произнеси весь текст по памяти. После паузы послушай оригинал."
  ]);
  assert.equal(result.episode.sections.flatMap((section) => section.steps)
    .filter((step) => step.role === "narrator_ru" && step.text.startsWith("Сначала послушай")
      || step.role === "narrator_ru" && step.text.startsWith("Теперь повторяй")
      || step.role === "narrator_ru" && step.text.startsWith("Услышав русский смысл")
      || step.role === "narrator_ru" && step.text.startsWith("По началу абзаца")
      || step.role === "narrator_ru" && step.text.startsWith("А теперь произнеси")).length, 5);
  assert.equal(result.episode.ownTextMemorization.voiceInstructionRevision, "own-text-voice-instructions-v1");

  const japaneseText = result.episode.sections.flatMap((section) => section.steps)
    .map((step) => step.text)
    .filter((text) => text && text !== " ")
    .join("\n");
  assert.ok(japaneseText.includes("私が今欲しいです。"));
  assert.ok(japaneseText.includes("仕事が終わります。"));

  const performance = result.episode.sections[4];
  assert.equal(result.episode.sections.length, 5);
  assert.equal(performance.steps.at(-1).role, "narrator_ru");
  assert.equal(performance.steps.at(-1).text, "На этом занятие закончено. До следующей встречи!");
  assert.equal(performance.steps.at(-1).pauseAfterMs, 0);
  assert.deepEqual(
    result.episode.ownTextMemorization.pausePolicy.entries.find((entry) => entry.formula === "full_performance")
      .references.map((reference) => reference.referenceStepId),
    performance.steps.slice(1, -1).map((step) => step.id)
  );
  assert.equal(
    result.episode.ownTextMemorization.pausePolicy.entries.filter((entry) => entry.formula === "paragraph_recall").length,
    3
  );
  for (const entry of result.episode.ownTextMemorization.pausePolicy.entries) {
    const pauseStep = result.episode.sections.flatMap((section) => section.steps)
      .find((item) => item.id === entry.pauseStepId);
    assert.equal(pauseStep.pauseAfterMs, entry.responseWindowMs + entry.cueDurationMs);
    assert.equal(entry.cueDurationMs, entry.formula === "full_performance" ? 0 : 56);
    assert.ok(entry.references.length > 0);
  }
  assert.equal(validateEpisodeV1(result.episode).valid, true, JSON.stringify(validateEpisodeV1(result.episode)));
});

test("adaptive v1 episodes retain their exact fixed paragraph/performance pauses and no outro", () => {
  const source = "私が一番欲しい物\n\n私が今欲しいです。日本が好きです。\n\nこのドアがあれば行きます。";
  const confirmation = fixtureConfirmation(source, {
    meanings: { S1: "Первый смысл.", S2: "Второй смысл.", S3: "Третий смысл." },
    hints: { P1: "私が", P2: "この" }
  });
  const result = compileOwnTextMemorization({
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: confirmation
  }, {
    pausePolicyData: {
      version: OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
      basis: "estimated",
      entries: []
    }
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.episode.ownTextMemorization.pausePolicy.version, OWN_TEXT_ADAPTIVE_PAUSE_REVISION);
  assert.deepEqual(result.episode.sections[3].steps.filter((step) => step.interaction === "answer")
    .map((step) => step.pauseAfterMs), [30000, 30000]);
  assert.equal(result.episode.sections[4].steps[1].pauseAfterMs, 90000);
  assert.equal(result.episode.sections[4].steps.at(-1).role, "speaker_female_ja");
  assert.equal(validateEpisodeV1(result.episode).valid, true, JSON.stringify(validateEpisodeV1(result.episode)));
});

test("own-text compiler rejects changed source and missing meaning", () => {
  const source = "私が学生です。毎日勉強します。";
  const confirmation = {
    confirmed: true,
    titleMode: "none",
    title: "",
    meanings: { S1: "Я студент.", S2: "Я учусь каждый день." },
    hints: { P1: "私が" },
    sourceRevision: buildOwnTextPlanRevision({
      source,
      titleMode: "none",
      title: "",
      meanings: { S1: "Я студент.", S2: "Я учусь каждый день." },
      hints: { P1: "私が" }
    })
  };
  const result = compileOwnTextMemorization({
    input: { text: source.replace("学生", "先生"), images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: confirmation
  });

  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes("OWN_TEXT_SOURCE_CHANGED"));

  const missing = compileOwnTextMemorization({
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      confirmed: true,
      titleMode: "none",
      title: "",
      meanings: { S1: "Я студент.", S2: "" },
      hints: { P1: "私が" },
      sourceRevision: buildOwnTextPlanRevision({
        source,
        titleMode: "none",
        title: "",
        meanings: { S1: "Я студент.", S2: "" },
        hints: { P1: "私が" }
      })
    }
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.errorCodes.includes("OWN_TEXT_MEANING_REQUIRED"));
});

test("measured own-text compilation defers duration enforcement to assembled audio", () => {
  const sentenceCount = 120;
  const source = Array.from({ length: sentenceCount }, () => "京都へ行きます。").join("");
  const meanings = Object.fromEntries(
    Array.from({ length: sentenceCount }, (_, index) => ["S" + (index + 1), "Я поеду в Киото."])
  );
  const hints = { P1: "京都へ" };
  const confirmation = fixtureConfirmation(source, { titleMode: "none", meanings, hints });
  const pauseEntries = [];
  for (let index = 0; index < sentenceCount; index += 1) {
    const drillSlowId = "own-drill-" + (5 + index * 3);
    const drillNormalId = "own-drill-" + (6 + index * 3);
    const recallMeaningId = "own-recall-" + (5 + sentenceCount * 3 + index * 2);
    const recallAnswerId = "own-recall-" + (6 + sentenceCount * 3 + index * 2);
    pauseEntries.push(
      { pauseStepId: drillSlowId, referenceStepId: drillSlowId, referenceSpeechSamples: 1, sampleRate: SAMPLE_RATE },
      { pauseStepId: drillNormalId, referenceStepId: drillNormalId, referenceSpeechSamples: 1, sampleRate: SAMPLE_RATE },
      { pauseStepId: recallMeaningId, referenceStepId: recallAnswerId, referenceSpeechSamples: 1, sampleRate: SAMPLE_RATE }
    );
  }
  const result = compileOwnTextMemorization({
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: confirmation
  }, {
    pausePolicyData: {
      version: OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
      basis: "measured",
      entries: pauseEntries
    }
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  const estimatedDurationMs = estimatePlaybackStepsDurationMs(result.episode.sections.flatMap((section) => section.steps));
  const maxDurationMs = AUDIO_ASSEMBLY_LIMITS.MAX_ASSEMBLED_SAMPLES * 1000 / FIXED_WAV_PCM_FORMAT.sampleRate;
  assert.ok(estimatedDurationMs > maxDurationMs, "the estimated speech duration exceeds the assembly cap");
});

test("outer whitespace uses one canonical source revision", () => {
  const pasted = "\n毎日勉強します。週末は本を読みます。\n";
  const meanings = { S1: "Я учусь каждый день.", S2: "По выходным читаю книги." };
  const hints = { P1: "毎日" };
  const titleMode = "none";
  const title = "";
  const normalized = normalizeEpisodeInputRequest({
    input: { text: pasted, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      confirmed: true,
      titleMode,
      title,
      meanings,
      hints,
      sourceRevision: buildOwnTextPlanRevision({ source: pasted, titleMode, title, meanings, hints })
    }
  });
  assert.equal(normalized.ok, true);
  assert.equal(normalized.normalizedRequest.input.text, pasted);
  assert.equal(compileOwnTextMemorization(normalized.normalizedRequest).ok, true);
});

test("v2 no-title performance starts with a dynamic silent window", () => {
  const source = "毎日勉強します。週末は本を読みます。";
  const result = compileOwnTextMemorization({
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      confirmed: true,
      titleMode: "none",
      title: "",
      meanings: { S1: "Я учусь каждый день.", S2: "По выходным читаю книги." },
      hints: { P1: "毎日" },
      sourceRevision: buildOwnTextPlanRevision({
        source,
        titleMode: "none",
        title: "",
        meanings: { S1: "Я учусь каждый день.", S2: "По выходным читаю книги." },
        hints: { P1: "毎日" }
      })
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const performance = result.episode.sections[4];
  assert.equal(performance.steps[0].text, "А теперь произнеси весь текст по памяти. После паузы послушай оригинал.");
  assert.equal(performance.steps[1].text, "");
  assert.equal(performance.steps[1].speechText, "");
  assert.ok(performance.steps[1].pauseAfterMs >= 5000);
  assert.notEqual(performance.steps[1].pauseAfterMs, 90000);
  assert.equal(performance.steps[1].pausePromptLabel, "full_performance");
  const fullPerformance = result.episode.ownTextMemorization.pausePolicy.entries
    .find((entry) => entry.formula === "full_performance");
  assert.equal(fullPerformance.pauseStepId, performance.steps[1].id);
  assert.deepEqual(fullPerformance.references.map((reference) => reference.referenceStepId),
    performance.steps.slice(2, -1).map((step) => step.id));
  assert.equal(performance.steps.at(-1).text, "На этом занятие закончено. До следующей встречи!");
  assert.equal(validateEpisodeV1(result.episode).valid, true, JSON.stringify(validateEpisodeV1(result.episode)));
});

test("legacy own-text plans remain valid without voice instructions", () => {
  const source = "私が学生です。毎日勉強します。";
  const confirmation = fixtureConfirmation(source, {
    titleMode: "none",
    meanings: { S1: "Я студент.", S2: "Я учусь каждый день." },
    hints: { P1: "私が" }
  });
  const request = {
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: confirmation
  };
  const legacy = compileOwnTextMemorization(request, { legacyPlan: true });
  assert.equal(legacy.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.episode.ownTextMemorization, "voiceInstructionRevision"), false);
  assert.equal(legacy.episode.sections[1].steps[1].pauseAfterMs, 12000);
  assert.equal(legacy.episode.sections[1].steps[2].pauseAfterMs, 10000);
  assert.equal(legacy.episode.sections[2].steps[0].pauseAfterMs, 12000);
  assert.deepEqual(legacy.episode.sections[3].steps.filter((step) => step.interaction === "answer")
    .map((step) => step.pauseAfterMs), [30000]);
  assert.equal(legacy.episode.sections[4].steps[0].pauseAfterMs, 90000);
  assert.equal(legacy.episode.sections[4].steps.at(-1).role, "speaker_female_ja");
  assert.equal(validateEpisodeV1(legacy.episode).valid, true, JSON.stringify(validateEpisodeV1(legacy.episode)));

  legacy.episode.sections[0].steps.unshift({
    id: "unexpected-instruction",
    role: "narrator_ru",
    text: "Сначала послушай весь текст.",
    speechText: "Сначала послушай весь текст.",
    synthesisSpeed: 1,
    pauseAfterMs: 0,
    chunkType: "sentence",
    repeatCount: 1,
    interaction: "listen",
    expectsLearnerResponse: false
  });
  assert.equal(validateEpisodeV1(legacy.episode).valid, false);
});

test("fixed-pause own-text plans with #135 instructions remain valid", () => {
  const source = "私が学生です。毎日勉強します。";
  const confirmation = fixtureConfirmation(source, {
    titleMode: "none",
    meanings: { S1: "Я студент.", S2: "Я учусь каждый день." },
    hints: { P1: "私が" }
  });
  const result = compileOwnTextMemorization({
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: confirmation
  }, { fixedPausePolicy: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.episode.sections[1].steps[2].pauseAfterMs, 12000);
  assert.equal(result.episode.sections[1].steps[3].pauseAfterMs, 10000);
  assert.equal(result.episode.sections[2].steps[1].pauseAfterMs, 12000);
  assert.deepEqual(result.episode.sections[3].steps.filter((step) => step.interaction === "answer")
    .map((step) => step.pauseAfterMs), [30000]);
  assert.equal(result.episode.sections[4].steps[1].pauseAfterMs, 90000);
  assert.equal(result.episode.sections[4].steps.at(-1).role, "speaker_female_ja");
  assert.equal(result.episode.ownTextMemorization.voiceInstructionRevision, "own-text-voice-instructions-v1");
  assert.equal(Object.prototype.hasOwnProperty.call(result.episode.ownTextMemorization, "pausePolicy"), false);
  assert.equal(validateEpisodeV1(result.episode).valid, true, JSON.stringify(validateEpisodeV1(result.episode)));
});

test("own-text sentence parser matches the preview for curly quotes and trims separators", () => {
  const { buildOwnTextMemorizationPreview } = require("../../learning-app/scripts/app");
  const source = "彼は“行こう！”と言いました。 次です。";
  const browser = buildOwnTextMemorizationPreview(source, { titleMode: "none" });
  const server = splitSentences(source, 0);

  assert.equal(server.error, null);
  assert.deepEqual(server.sentences, browser.sentences.map(({ text, start, end }) => ({ text, start, end })));
  assert.deepEqual(server.sentences.map((sentence) => sentence.text), ["彼は“行こう！”と言いました。", "次です。"]);
});

test("own-text compiler rejects unfinished boundaries, unmatched quotes, and extra confirmation keys", () => {
  const source = "私が学生です。";
  const base = fixtureConfirmation(source, {
    titleMode: "none",
    meanings: { S1: "Я студент." },
    hints: { P1: "私が" }
  });
  const unfinished = "私は学生です";
  const unfinishedConfirmation = fixtureConfirmation(unfinished, {
    titleMode: "none",
    meanings: { S1: "Я студент." },
    hints: { P1: "私は" }
  });
  const result = compileOwnTextMemorization({
    input: { text: unfinished, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: unfinishedConfirmation
  });
  assert.equal(result.ok, false);
  assert.ok(result.errorCodes.includes("OWN_TEXT_BOUNDARY_AMBIGUOUS"));

  const unmatchedSource = "彼は「行こう！と言いました。";
  const unmatchedConfirmation = fixtureConfirmation(unmatchedSource, {
    titleMode: "none",
    meanings: { S1: "Он сказал: «Пойдём!»" },
    hints: { P1: "彼は" }
  });
  const unmatched = compileOwnTextMemorization({
    input: { text: unmatchedSource, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: unmatchedConfirmation
  });
  assert.equal(unmatched.ok, false);
  assert.ok(unmatched.errorCodes.includes("OWN_TEXT_BOUNDARY_AMBIGUOUS"));

  const extraKey = { ...base, unexpected: "not part of the confirmed plan" };
  const extraResult = compileOwnTextMemorization({
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: extraKey
  });
  assert.equal(extraResult.ok, false);
  assert.ok(extraResult.errorCodes.includes("OWN_TEXT_CONFIRMATION_INVALID"));
});
