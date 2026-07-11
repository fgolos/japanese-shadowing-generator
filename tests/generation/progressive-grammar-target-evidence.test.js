"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildProgressiveGrammarDrillEpisode } = require("../../server/generation/progressiveGrammarDrillEpisodeBuilder");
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

function pair(en, ja, spans) {
  return { englishMeaning: en, japaneseSentence: ja, targetEvidenceSpansJa: spans, estimatedJapaneseSpeechDurationMs: 2200 };
}

test("nagara passes with evidence span even though raw objective is prose", () => {
  const episode = buildEpisodeWith("doing two actions simultaneously, ～ながら", [
    pair("I listen to music while studying.", "音楽を聞きながら勉強します。", ["ながら"]),
    pair("I walk while talking.", "話しながら歩きます。", ["ながら"]),
    pair("I eat while watching TV.", "テレビを見ながら食べます。", ["ながら"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("ta-koto-ga-aru passes with discontinuous-realizable evidence span", () => {
  const episode = buildEpisodeWith("describing past experience, ～たことがある", [
    pair("I have been to Japan.", "日本に行ったことがあります。", ["たことが"]),
    pair("I have eaten sushi.", "寿司を食べたことがあります。", ["たことが"]),
    pair("I have seen that film.", "あの映画を見たことがあります。", ["たことが"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("te-shimau accepts inflected/allomorphic realization 読んでしまった", () => {
  const episode = buildEpisodeWith("expressing completion/regret, ～てしまう", [
    pair("I finished reading the book.", "本を読んでしまった。", ["でしまった"]),
    pair("I ate it all.", "全部食べてしまった。", ["てしまった"]),
    pair("I forgot.", "忘れてしまった。", ["てしまった"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
});

test("genuine target omission fails closed against the evidence span", () => {
  const episode = buildEpisodeWith("～ながら", [
    pair("I study in the morning.", "朝に勉強します。", ["ながら"]),
    pair("I walk while talking.", "話しながら歩きます。", ["ながら"]),
    pair("I eat while watching TV.", "テレビを見ながら食べます。", ["ながら"])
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
    pair("I study while listening.", "音楽を聞きながら勉強します。", []),
    pair("I walk while talking.", "話しながら歩きます。", []),
    pair("I eat while watching TV.", "テレビを見ながら食べます。", [])
  ]);
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /at least one reviewed grammar evidence span/.test(d)));
});

test("a span absent from the sentence fails closed", () => {
  const episode = buildEpisodeWith("～てしまう", [
    pair("I finished reading.", "本を読んでしまった。", ["ながら"]),
    pair("I ate it all.", "全部食べてしまった。", ["てしまった"]),
    pair("I forgot.", "忘れてしまった。", ["てしまった"])
  ]);
  const result = validateEpisodeV1(episode);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((d) => /approved grammar evidence span/.test(d)));
});

test("clear and natural steps carry identical approved span metadata", () => {
  const episode = buildEpisodeWith("～ながら", [
    pair("I listen to music while studying.", "音楽を聞きながら勉強します。", ["ながら"]),
    pair("I walk while talking.", "話しながら歩きます。", ["ながら"]),
    pair("I eat while watching TV.", "テレビを見ながら食べます。", ["ながら"])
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

test("the Japanese cue is the neutral safe form, never spliced from a span or objective prose", () => {
  const episode = buildEpisodeWith("希望や願望を自然に表現する、～たい", [
    pair("I want to go to Japan.", "日本に行きたいです。", ["たい"]),
    pair("I want to eat sushi.", "寿司を食べたいです。", ["たい"]),
    pair("I want to see that film.", "あの映画を見たいです。", ["たい"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
  const introJa = episode.sections[0].steps[1].text;
  // The cue always uses the neutral grammatical form, never a (possibly inflected)
  // evidence span and never the descriptive objective prose.
  assert.ok(introJa.includes("この文型を使って"));
  assert.equal(introJa.includes("たいを使って"), false);
  assert.equal(introJa.includes("希望や願望"), false);
});

test("an inflected evidence span is never spliced into the cue prose before を使って", () => {
  const episode = buildEpisodeWith("～てしまう", [
    pair("I finished reading the book.", "本を読んでしまった。", ["読んでしまった"]),
    pair("I ended up eating it all.", "全部食べてしまった。", ["食べてしまった"]),
    pair("I accidentally broke it.", "うっかり壊してしまった。", ["壊してしまった"])
  ]);
  assert.equal(validateEpisodeV1(episode).valid, true);
  const introJa = episode.sections[0].steps[1].text;
  const outroJa = episode.sections[2].steps[1].text;
  // The inflected span must drive validation only; it must never appear as
  // "読んでしまったを使って" (ungrammatical) in the spoken cue.
  assert.equal(introJa.includes("読んでしまったを使って"), false);
  assert.equal(outroJa.includes("読んでしまったを使って"), false);
  assert.ok(introJa.includes("この文型を使って"));
  assert.ok(outroJa.includes("この文型を使って"));
});
