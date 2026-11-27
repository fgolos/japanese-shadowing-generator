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

test("own-text compiler creates five exact-source stages and 452 seconds of silence", () => {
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

  const japaneseText = result.episode.sections.flatMap((section) => section.steps)
    .map((step) => step.text)
    .filter((text) => text && text !== " ")
    .join("\n");
  assert.ok(japaneseText.includes("私が今欲しいです。"));
  assert.ok(japaneseText.includes("仕事が終わります。"));

  const pauses = result.episode.sections.flatMap((section) => section.steps)
    .map((step) => step.pauseAfterMs);
  assert.equal(pauses.filter((pause) => pause === 12000).length, 16);
  assert.equal(pauses.filter((pause) => pause === 10000).length, 8);
  assert.equal(pauses.filter((pause) => pause === 30000).length, 3);
  assert.equal(pauses.filter((pause) => pause === 90000).length, 1);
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

test("no-title performance starts with a silent 90-second window", () => {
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
  assert.equal(performance.steps[0].text, "");
  assert.equal(performance.steps[0].speechText, "");
  assert.equal(performance.steps[0].pauseAfterMs, 90000);
  assert.equal(performance.steps[0].pausePromptLabel, "full_performance");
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
