"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  compileOwnTextMemorization
} = require("../../server/generation/ownTextMemorizationCompiler");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { normalizeEpisodeInputRequest } = require("../../server/generation/episodeInputContract");

function fixtureConfirmation() {
  return {
    confirmed: true,
    titleMode: "first_block",
    meanings: {
      S1: "Смысл один.", S2: "Смысл два.", S3: "Смысл три.",
      S4: "Смысл четыре.", S5: "Смысл пять.", S6: "Смысл шесть.",
      S7: "Смысл семь.", S8: "Смысл восемь."
    },
    hints: {
      P1: "私が今",
      P2: "このドア",
      P3: "日本人"
    }
  };
}

test("own-text compiler creates five exact-source stages and 452 seconds of silence", () => {
  const source = "私が一番欲しい物\n\n私が今欲しいです。日本が好きです。飛行機は高いです。\n\nこのドアがあれば行きます。仕事が終わります。友達に会います。\n\n日本人と話します。日本語も上手になります。";
  const confirmation = fixtureConfirmation();
  confirmation.sourceRevision = crypto.createHash("sha256").update(source).digest("hex");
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
  assert.equal(validateEpisodeV1(result.episode).valid, true);
});

test("own-text compiler rejects changed source and missing meaning", () => {
  const source = "私が学生です。毎日勉強します。";
  const confirmation = {
    confirmed: true,
    titleMode: "none",
    meanings: { S1: "Я студент.", S2: "Я учусь каждый день." },
    hints: { P1: "毎日" },
    sourceRevision: "a".repeat(64)
  };
  const result = compileOwnTextMemorization({
    input: { text: source, images: [] },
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
      meanings: { S1: "Я студент." },
      hints: { P1: "毎日" },
      sourceRevision: crypto.createHash("sha256").update(source).digest("hex")
    }
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.errorCodes.includes("OWN_TEXT_MEANING_REQUIRED"));
});

test("outer whitespace uses one canonical source revision", () => {
  const pasted = "\n毎日勉強します。週末は本を読みます。\n";
  const normalized = normalizeEpisodeInputRequest({
    input: { text: pasted, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      confirmed: true,
      titleMode: "none",
      meanings: { S1: "Я учусь каждый день.", S2: "По выходным читаю книги." },
      hints: { P1: "毎日" },
      sourceRevision: crypto.createHash("sha256").update(pasted.trim()).digest("hex")
    }
  });
  assert.equal(normalized.ok, true);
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
      meanings: { S1: "Я учусь каждый день.", S2: "По выходным читаю книги." },
      hints: { P1: "毎日" },
      sourceRevision: crypto.createHash("sha256").update(source).digest("hex")
    }
  });
  assert.equal(result.ok, true);
  const performance = result.episode.sections[4];
  assert.equal(performance.steps[0].text, "");
  assert.equal(performance.steps[0].speechText, "");
  assert.equal(performance.steps[0].pauseAfterMs, 90000);
  assert.equal(performance.steps[0].pausePromptLabel, "full_performance");
  assert.equal(validateEpisodeV1(result.episode).valid, true);
});
