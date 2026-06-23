"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GRAMMAR_FAMILY_IDS,
  canonicalizeGrammarTarget,
  sentenceUsesGrammarFamily,
  sentenceUsesGrammarTarget,
  describeGrammarFamilyInflections
} = require("../../server/generation/progressiveGrammarTargetMatcher");

// --- canonicalization -------------------------------------------------------

test("canonicalizeGrammarTarget maps each supported display target to its family", () => {
  assert.equal(canonicalizeGrammarTarget("～ながら"), GRAMMAR_FAMILY_IDS.NAGARA);
  assert.equal(canonicalizeGrammarTarget("～たことがある"), GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU);
  assert.equal(canonicalizeGrammarTarget("～てしまう"), GRAMMAR_FAMILY_IDS.TE_SHIMAU);
  assert.equal(canonicalizeGrammarTarget("～たり～たりする"), GRAMMAR_FAMILY_IDS.TARI_TARI_SURU);
  assert.equal(canonicalizeGrammarTarget("～といいですね"), GRAMMAR_FAMILY_IDS.TO_II);
});

test("canonicalizeGrammarTarget returns null for unsupported or empty targets", () => {
  assert.equal(canonicalizeGrammarTarget("～たい"), null);
  assert.equal(canonicalizeGrammarTarget("～ほうがいい"), null);
  assert.equal(canonicalizeGrammarTarget(""), null);
  assert.equal(canonicalizeGrammarTarget(null), null);
});

test("sentenceUsesGrammarTarget returns null for unknown families so callers can fall back", () => {
  assert.equal(sentenceUsesGrammarTarget("日本語を勉強したい。", "～たい"), null);
});

// --- ～ながら ---------------------------------------------------------------

test("NAGARA accepts verb-stem ながら with any clause ending", () => {
  assert.equal(sentenceUsesGrammarFamily("音楽を聞きながら勉強します。", GRAMMAR_FAMILY_IDS.NAGARA), true);
  assert.equal(sentenceUsesGrammarFamily("テレビを見ながら食べる。", GRAMMAR_FAMILY_IDS.NAGARA), true);
  assert.equal(sentenceUsesGrammarFamily("歩きながら友だちと話した。", GRAMMAR_FAMILY_IDS.NAGARA), true);
});

test("NAGARA rejects unrelated lexical occurrences and missing target", () => {
  // 残念ながら / 昔ながら are fixed concessive expressions, not the target.
  assert.equal(sentenceUsesGrammarFamily("残念ながら、今日は行けません。", GRAMMAR_FAMILY_IDS.NAGARA), false);
  assert.equal(sentenceUsesGrammarFamily("昔ながらの店で買い物をします。", GRAMMAR_FAMILY_IDS.NAGARA), false);
  assert.equal(sentenceUsesGrammarFamily("音楽を聞いて勉強します。", GRAMMAR_FAMILY_IDS.NAGARA), false);
});

test("NAGARA accepts the verb-stem cases and rejects noun/adjective concessives (Part D)", () => {
  // Simultaneous-action verb-stem ながら — must pass.
  for (const sentence of ["見ながら歩く。", "聞きながら書く。", "食べながら話す。", "勉強しながら音楽を聞く。", "歩きながら考える。"]) {
    assert.equal(sentenceUsesGrammarFamily(sentence, GRAMMAR_FAMILY_IDS.NAGARA), true, sentence);
  }
  // Noun / adjectival-noun / i-adjective concessive ながら — must NOT pass.
  for (const sentence of ["子供ながらよく考える。", "小さいながら立派な家だ。", "不便ながら我慢する。", "残念ながら行けません。", "昔ながらの味だ。"]) {
    assert.equal(sentenceUsesGrammarFamily(sentence, GRAMMAR_FAMILY_IDS.NAGARA), false, sentence);
  }
});

// --- ～たことがある ---------------------------------------------------------

test("TA_KOTO_GA_ARU accepts polite/plain/past/negative experience variants", () => {
  assert.equal(sentenceUsesGrammarFamily("日本へ行ったことがあります。", GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU), true);
  assert.equal(sentenceUsesGrammarFamily("すしを食べたことがない。", GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU), true);
  assert.equal(sentenceUsesGrammarFamily("彼に会ったことがありません。", GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU), true);
  assert.equal(sentenceUsesGrammarFamily("一度だけ見たことがあった。", GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU), true);
});

test("TA_KOTO_GA_ARU rejects isolated こと/ある and missing target", () => {
  // ことがある here is a present "there is something", not the experience frame.
  assert.equal(sentenceUsesGrammarFamily("大事なことがある。", GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU), false);
  assert.equal(sentenceUsesGrammarFamily("日本へ行きました。", GRAMMAR_FAMILY_IDS.TA_KOTO_GA_ARU), false);
});

// --- ～てしまう -------------------------------------------------------------

test("TE_SHIMAU accepts て/で + しまう inflections", () => {
  assert.equal(sentenceUsesGrammarFamily("宿題を忘れてしまいました。", GRAMMAR_FAMILY_IDS.TE_SHIMAU), true);
  assert.equal(sentenceUsesGrammarFamily("ケーキを全部食べてしまった。", GRAMMAR_FAMILY_IDS.TE_SHIMAU), true);
  assert.equal(sentenceUsesGrammarFamily("本を最後まで読んでしまう。", GRAMMAR_FAMILY_IDS.TE_SHIMAU), true);
  assert.equal(sentenceUsesGrammarFamily("二度と忘れてしまわないようにします。", GRAMMAR_FAMILY_IDS.TE_SHIMAU), true);
});

test("TE_SHIMAU rejects contractions by default and accepts them only when permitted", () => {
  // Contractions are NOT enabled globally just to raise pass rates.
  assert.equal(sentenceUsesGrammarFamily("ケーキを食べちゃった。", GRAMMAR_FAMILY_IDS.TE_SHIMAU), false);
  // ...but a contracted requested target (～ちゃう) explicitly permits them.
  assert.equal(sentenceUsesGrammarTarget("ケーキを食べちゃった。", "～ちゃう"), true);
  assert.equal(
    sentenceUsesGrammarFamily("ケーキを食べちゃった。", GRAMMAR_FAMILY_IDS.TE_SHIMAU, { allowContractions: true }),
    true
  );
});

test("TE_SHIMAU rejects sentences without the target", () => {
  assert.equal(sentenceUsesGrammarFamily("宿題を忘れました。", GRAMMAR_FAMILY_IDS.TE_SHIMAU), false);
});

// --- ～たり～たりする -------------------------------------------------------

test("TARI_TARI_SURU requires at least two たり clauses closed by する", () => {
  assert.equal(
    sentenceUsesGrammarFamily("週末は映画を見たり、本を読んだりします。", GRAMMAR_FAMILY_IDS.TARI_TARI_SURU),
    true
  );
  assert.equal(sentenceUsesGrammarFamily("歌ったり踊ったりした。", GRAMMAR_FAMILY_IDS.TARI_TARI_SURU), true);
});

test("TARI_TARI_SURU rejects a single たり and missing する close", () => {
  assert.equal(sentenceUsesGrammarFamily("映画を見たりします。", GRAMMAR_FAMILY_IDS.TARI_TARI_SURU), false);
  assert.equal(sentenceUsesGrammarFamily("映画を見たり、本を読んだり。", GRAMMAR_FAMILY_IDS.TARI_TARI_SURU), false);
});

// --- ～といい ---------------------------------------------------------------

test("TO_II preserves the distinction between specific wish variants", () => {
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいですね。", "～といいですね"), true);
  // A different variant must not satisfy a specific requested variant.
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいね。", "～といいですね"), false);
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいね。", "～といいね"), true);
  assert.equal(sentenceUsesGrammarTarget("間に合うといいんですが。", "～といいんですが"), true);
});

test("TO_II accepts the broad family only for the bare target", () => {
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいね。", "～といい"), true);
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいですね。", "～といい"), true);
  assert.equal(sentenceUsesGrammarTarget("明日晴れてほしいです。", "～といい"), false);
});

test("TO_II specific variant matching is exact, not a prefix substring (Part C)", () => {
  // A shorter requested variant must NOT match a longer variant used.
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいなあ。", "～といいな"), false);
  // A longer requested variant must NOT match a shorter variant used.
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいな。", "～といいなあ"), false);
  // A different ending must NOT match.
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいですね。", "～といいね"), false);

  // Each exact matching form passes.
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいな。", "～といいな"), true);
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいなあ。", "～といいなあ"), true);
  assert.equal(sentenceUsesGrammarTarget("明日晴れるといいね。", "～といいね"), true);
  assert.equal(sentenceUsesGrammarTarget("間に合うといいんですが。", "～といいんですが"), true);
});

test("TO_II bare target still accepts every supported variant (Part C)", () => {
  for (const sentence of [
    "明日晴れるといいですね。",
    "明日晴れるといいね。",
    "明日晴れるといいな。",
    "明日晴れるといいなあ。",
    "間に合うといいんですが。",
    "間に合うといいんだけど。"
  ]) {
    assert.equal(sentenceUsesGrammarTarget(sentence, "～といい"), true, sentence);
  }
});

// --- guidance ---------------------------------------------------------------

test("describeGrammarFamilyInflections returns guidance for every supported family", () => {
  for (const familyId of Object.values(GRAMMAR_FAMILY_IDS)) {
    const guidance = describeGrammarFamilyInflections(familyId);
    assert.equal(typeof guidance, "string");
    assert.ok(guidance.length > 0);
  }
  assert.equal(describeGrammarFamilyInflections("UNKNOWN_FAMILY"), null);
});
