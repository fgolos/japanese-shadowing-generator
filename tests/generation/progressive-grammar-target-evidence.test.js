"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildProgressiveGrammarDrillEpisode,
  INTRO_TEXT_RU,
  OUTRO_TEXT_RU
} = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");

// These tests prove the grammar target-evidence contract: episode steps are NOT
// required to contain the raw planner objective, but ARE required to contain the
// reviewer-approved evidence span (the exact realization, including inflected and
// discontinuous forms). The architecture stays grammar-agnostic.

function buildEpisodeWith(grammarTarget, pairs) {
  return buildProgressiveGrammarDrillEpisode({
    topic: "everyday actions",
    grammarTarget,
    learnerLevel: "intermediate",
    targetDurationSec: 180,
    sentencePairs: pairs
  });
}

function pair(ru, ja, spans) {
  return { russianMeaning: ru, japaneseSentence: ja, targetEvidenceSpansJa: spans, estimatedJapaneseSpeechDurationMs: 2200 };
}

test("nagara passes with evidence span even though raw objective is prose", () => {
  const episode = buildEpisodeWith("doing two actions simultaneously, ～ながら", [
    pair("Я слушаю музыку, пока учусь.", "音楽を聞きながら勉強します。", ["ながら"]),
    pair("Я иду и разговариваю.", "話しながら歩きます。", ["ながら"]),
    pair("Я ем и смотрю телевизор.", "テレビを見ながら食べます。", ["ながら"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("ta-koto-ga-aru passes with discontinuous-realizable evidence span", () => {
  const episode = buildEpisodeWith("describing past experience, ～たことがある", [
    pair("Я бывал в Японии.", "日本に行ったことがあります。", ["たことが"]),
    pair("Я ел суши.", "寿司を食べたことがあります。", ["たことが"]),
    pair("Я видел тот фильм.", "あの映画を見たことがあります。", ["たことが"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("te-shimau accepts inflected/allomorphic realization 読んでしまった", () => {
  const episode = buildEpisodeWith("expressing completion/regret, ～てしまう", [
    pair("Я дочитал книгу.", "本を読んでしまった。", ["でしまった"]),
    pair("Я всё съел.", "全部食べてしまった。", ["てしまった"]),
    pair("Я забыл.", "忘れてしまった。", ["てしまった"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("genuine target omission fails closed against the evidence span", () => {
  const episode = buildEpisodeWith("～ながら", [
    pair("Утром я учусь.", "朝に勉強します。", ["ながら"]),
    pair("Я иду и разговариваю.", "話しながら歩きます。", ["ながら"]),
    pair("Я ем и смотрю телевизор.", "テレビを見ながら食べます。", ["ながら"])
  ]);
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /approved grammar evidence span/.test(d)));
});

test("pairs without reviewed evidence spans fail closed (no legacy needle fallback)", () => {
  // The legacy raw-needle/grammarTarget fallback has been removed entirely. A
  // pair carrying no reviewed evidence span can no longer validate, even when the
  // sentence happens to contain the bare grammar token.
  const episode = buildEpisodeWith("ながら", [
    pair("Я учусь, слушая музыку.", "音楽を聞きながら勉強します。", []),
    pair("Я иду и разговариваю.", "話しながら歩きます。", []),
    pair("Я ем и смотрю телевизор.", "テレビを見ながら食べます。", [])
  ]);
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /at least one reviewed grammar evidence span/.test(d)));
});

test("a span absent from the sentence fails closed", () => {
  const episode = buildEpisodeWith("～てしまう", [
    pair("Я закончил читать.", "本を読んでしまった。", ["ながら"]),
    pair("Я всё съел.", "全部食べてしまった。", ["てしまった"]),
    pair("Я забыл.", "忘れてしまった。", ["てしまった"])
  ]);
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /approved grammar evidence span/.test(d)));
});

test("clear and natural steps carry identical approved span metadata", () => {
  const episode = buildEpisodeWith("～ながら", [
    pair("Я слушаю музыку, пока учусь.", "音楽を聞きながら勉強します。", ["ながら"]),
    pair("Я иду и разговариваю.", "話しながら歩きます。", ["ながら"]),
    pair("Я ем и смотрю телевизор.", "テレビを見ながら食べます。", ["ながら"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
  const steps = episode.sections[1].steps;
  for (let index = 0; index < steps.length; index += 3) {
    const clear = steps[index + 1];
    const natural = steps[index + 2];
    assert.ok(Array.isArray(clear.grammarEvidenceSpansJa) && clear.grammarEvidenceSpansJa.length > 0);
    assert.deepEqual(natural.grammarEvidenceSpansJa, clear.grammarEvidenceSpansJa);
  }
});

test("the spoken intro never names the grammar target, an evidence span or the objective prose", () => {
  const episode = buildEpisodeWith("希望や願望を自然に表現する、～たい", [
    pair("Я хочу поехать в Японию.", "日本に行きたいです。", ["たい"]),
    pair("Я хочу поесть суши.", "寿司を食べたいです。", ["たい"]),
    pair("Я хочу посмотреть тот фильм.", "あの映画を見たいです。", ["たい"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
  const [introStep] = episode.sections[0].steps;
  assert.equal(introStep.text, INTRO_TEXT_RU);
  assert.equal(/[\u3040-\u30FF\u4E00-\u9FFF]/.test(introStep.text), false);
});

test("an inflected evidence span drives validation only and never reaches the spoken boundaries", () => {
  const episode = buildEpisodeWith("～てしまう", [
    pair("Я дочитал книгу.", "本を読んでしまった。", ["読んでしまった"]),
    pair("Я в итоге всё съел.", "全部食べてしまった。", ["食べてしまった"]),
    pair("Я случайно это сломал.", "うっかり壊してしまった。", ["壊してしまった"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
  assert.equal(episode.sections[0].steps[0].text, INTRO_TEXT_RU);
  assert.equal(episode.sections[2].steps[0].text, OUTRO_TEXT_RU);
  assert.equal(JSON.stringify(episode.sections[0]).includes("読んでしまった"), false);
  assert.equal(JSON.stringify(episode.sections[2]).includes("読んでしまった"), false);
});