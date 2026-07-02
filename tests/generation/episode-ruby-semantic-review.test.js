const test = require("node:test");
const assert = require("node:assert/strict");

const { annotateEpisodeTextWithRuby } = require("../../server/generation/episodeRubyAnnotator");
const { ERROR_CODES } = require("../../server/generation/constants");
const {
  extractRubyReviewElements,
  buildRubySemanticReviewItems
} = require("../../server/generation/episodeRubySemanticReviewer");

// Build a scaffolding result with one step per provided text. Mirrors the shape
// produced by the episode scaffolder that annotateEpisodeTextWithRuby consumes.
function buildScaffolding(texts) {
  const list = Array.isArray(texts) ? texts : [texts];
  const steps = list.map((text, index) => ({
    id: `s${index + 1}`,
    role: "speaker_female_ja",
    text,
    speechText: null,
    pronunciation_kana: null
  }));
  return {
    episode: {
      title: "Ruby Semantic Review Test",
      sections: [{ id: "sec-1", steps }]
    },
    playbackSteps: list.map((text, index) => ({
      stepId: `s${index + 1}`,
      sectionId: "sec-1",
      sectionType: "drill",
      playbackOrder: index,
      role: "speaker_female_ja",
      text,
      speechText: null,
      pronunciation_kana: null,
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.94,
      interaction: "listen",
      expectsLearnerResponse: false
    })),
    playbackInstances: list.map((text, index) => ({
      instanceId: `s${index + 1}__1`,
      sourceStepId: `s${index + 1}`,
      role: "speaker_female_ja",
      text,
      speakableText: text,
      synthesisSpeed: 0.94
    })),
    synthesisPlan: {
      synthesisRequests: list.map((text, index) => ({
        synthesisKey: `syn_${index + 1}`,
        text,
        synthesisSpeed: 0.94,
        role: "speaker_female_ja",
        playbackInstanceIds: [`s${index + 1}__1`]
      })),
      instanceToSynthesis: list.map((_text, index) => ({
        instanceId: `s${index + 1}__1`,
        role: "speaker_female_ja",
        synthesisKey: `syn_${index + 1}`
      }))
    }
  };
}

const VALID_CHECKS = {
  readingCorrectInContext: true,
  okuriganaBoundaryCorrect: true,
  kanjiGroupingCorrect: true,
  coverageAppropriate: true,
  compatibleWithPronunciationKana: true
};

// Real-mode adapter that emits deterministic ruby markup and hands review to an
// injected reviewer function. No network, no dictionary.
function makeAdapter(rubyItems, reviewFn) {
  const adapter = {
    mode: "real",
    async generateRubyAnnotations() {
      return { rawOutput: JSON.stringify({ items: rubyItems }) };
    }
  };
  if (reviewFn) {
    adapter.reviewRubyAnnotations = async (request) => reviewFn(request);
  }
  return adapter;
}

function reviewerReturning(reviewArray) {
  return async () => ({ rawOutput: JSON.stringify(reviewArray) });
}

test("extractRubyReviewElements returns positioned base/reading ranges over the base text", () => {
  const elements = extractRubyReviewElements("<ruby>朝<rp>(</rp><rt>あさ</rt><rp>)</rp></ruby>は<ruby>早<rt>はや</rt></ruby>い");
  assert.deepEqual(elements, [
    { base: "朝", reading: "あさ", startIndex: 0, endIndex: 1 },
    { base: "早", reading: "はや", startIndex: 2, endIndex: 3 }
  ]);
  // Ranges index the reconstructed base text exactly.
  const baseText = "朝は早い";
  for (const element of elements) {
    assert.equal(baseText.slice(element.startIndex, element.endIndex), element.base);
  }
});

test("extractRubyReviewElements gives repeated identical bases distinct ranges", () => {
  const elements = extractRubyReviewElements("<ruby>人<rt>ひと</rt></ruby>と<ruby>人<rt>ひと</rt></ruby>");
  assert.deepEqual(elements, [
    { base: "人", reading: "ひと", startIndex: 0, endIndex: 1 },
    { base: "人", reading: "ひと", startIndex: 2, endIndex: 3 }
  ]);
  // The two identical bases occupy different, non-overlapping positions.
  assert.notEqual(elements[0].startIndex, elements[1].startIndex);
  assert.ok(elements[0].endIndex <= elements[1].startIndex);
});

test("buildRubySemanticReviewItems reviews the canonical candidate once", () => {
  const plan = { ok: true, plan: new Map([["s1", { rubyText: "<ruby>朝<rt>あさ</rt></ruby>", speechText: "朝" }]]) };
  const items = buildRubySemanticReviewItems(
    [{ stepId: "s1", text: "朝", readingKana: "あさ" }],
    plan
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "s1");
  assert.equal(items[0].sentence, "朝");
  assert.equal(items[0].pronunciationKana, "あさ");
  assert.deepEqual(items[0].rubyElements, [
    { base: "朝", reading: "あさ", startIndex: 0, endIndex: 1 }
  ]);
});

test("rejects wrong reading (朝早く) and applies no ruby, preserving plain text", async () => {
  const scaffolding = buildScaffolding("朝早く起きます。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>朝早<rt>あさはや</rt></ruby>く<ruby>起<rt>お</rt></ruby>きます。" }],
    reviewerReturning([
      { id: "s1", valid: false, checks: { ...VALID_CHECKS, readingCorrectInContext: false }, reason: "wrong grouping" }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "朝早く起きます。");
  assert.equal(result.playbackSteps[0].speechText, null);
  assert.equal(result.rubyAnnotation.status, "semantic_rejected");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_SEMANTIC_REVIEW_REJECTED);
});

test("rejects wrong reading (聞きながら) and applies no ruby", async () => {
  const scaffolding = buildScaffolding("音楽を聞きながら歩く。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>音楽<rt>おんがく</rt></ruby>を<ruby>聞きな<rt>ききな</rt></ruby>がら<ruby>歩<rt>ある</rt></ruby>く。" }],
    reviewerReturning([
      { id: "s1", valid: false, checks: { ...VALID_CHECKS, okuriganaBoundaryCorrect: false }, reason: "okurigana absorbed" }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "音楽を聞きながら歩く。");
  assert.equal(result.rubyAnnotation.status, "semantic_rejected");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("rejects base consuming okurigana (okuriganaBoundaryCorrect false)", async () => {
  const scaffolding = buildScaffolding("早く食べる。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>早く<rt>はやく</rt></ruby><ruby>食べ<rt>たべ</rt></ruby>る。" }],
    reviewerReturning([
      { id: "s1", valid: false, checks: { ...VALID_CHECKS, okuriganaBoundaryCorrect: false }, reason: "base absorbs kana" }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "早く食べる。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
  assert.equal(result.rubyAnnotation.status, "semantic_rejected");
});

test("rejects reading with extra okurigana (coverageAppropriate false)", async () => {
  const scaffolding = buildScaffolding("本を読む。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>本<rt>ほん</rt></ruby>を<ruby>読<rt>よむ</rt></ruby>む。" }],
    reviewerReturning([
      { id: "s1", valid: false, checks: { ...VALID_CHECKS, coverageAppropriate: false }, reason: "reading includes okurigana" }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "本を読む。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("accepts valid multi-kanji reading and applies ruby", async () => {
  const scaffolding = buildScaffolding("映画を見ます。");
  const rubyText = "<ruby>映画<rt>えいが</rt></ruby>を<ruby>見<rt>み</rt></ruby>ます。";
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText }],
    reviewerReturning([{ id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null }])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, rubyText);
  assert.equal(result.playbackSteps[0].speechText, "映画を見ます。");
  assert.equal(result.rubyAnnotation.status, "applied");
  assert.equal(result.rubyAnnotation.appliedCount, 1);
  assert.equal(result.rubyAnnotation.semanticallyApprovedCount, 1);
  assert.equal(result.rubyAnnotation.errorCode, null);
});

test("accepts irregular reading approved by reviewer and applies ruby", async () => {
  const scaffolding = buildScaffolding("今日は明日より暑い。");
  const rubyText = "<ruby>今日<rt>きょう</rt></ruby>は<ruby>明日<rt>あした</rt></ruby>より<ruby>暑<rt>あつ</rt></ruby>い。";
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText }],
    reviewerReturning([{ id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null }])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, rubyText);
  assert.equal(result.rubyAnnotation.status, "applied");
});

test("rejects malformed reviewer response (missing checks) as review-invalid, not content rejection", async () => {
  const scaffolding = buildScaffolding("水を飲む。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>水<rt>みず</rt></ruby>を<ruby>飲<rt>の</rt></ruby>む。" }],
    reviewerReturning([{ id: "s1", valid: true, checks: { readingCorrectInContext: true }, reason: null }])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "水を飲む。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
  assert.equal(result.rubyAnnotation.status, "semantic_review_invalid");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_SEMANTIC_REVIEW_INVALID);
});

test("rejects reviewer response with an unknown extra check as review-invalid", async () => {
  const scaffolding = buildScaffolding("本を読む。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>本<rt>ほん</rt></ruby>を<ruby>読<rt>よ</rt></ruby>む。" }],
    reviewerReturning([
      { id: "s1", valid: true, checks: { ...VALID_CHECKS, unexpectedCheck: true }, reason: null }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "本を読む。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
  assert.equal(result.rubyAnnotation.status, "semantic_review_invalid");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_SEMANTIC_REVIEW_INVALID);
});

test("rejects response missing an item and applies no ruby", async () => {
  const scaffolding = buildScaffolding(["朝です。", "夜です。"]);
  const adapter = makeAdapter(
    [
      { stepId: "s1", rubyText: "<ruby>朝<rt>あさ</rt></ruby>です。" },
      { stepId: "s2", rubyText: "<ruby>夜<rt>よる</rt></ruby>です。" }
    ],
    reviewerReturning([{ id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null }])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "朝です。");
  assert.equal(result.playbackSteps[1].text, "夜です。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("rejects response with duplicate item id and applies no ruby", async () => {
  const scaffolding = buildScaffolding("山に登る。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>山<rt>やま</rt></ruby>に<ruby>登<rt>のぼ</rt></ruby>る。" }],
    reviewerReturning([
      { id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null },
      { id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "山に登る。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("rejects response with an unexpected candidate id and applies no ruby", async () => {
  const scaffolding = buildScaffolding("川を渡る。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>川<rt>かわ</rt></ruby>を<ruby>渡<rt>わた</rt></ruby>る。" }],
    reviewerReturning([{ id: "s99", valid: true, checks: { ...VALID_CHECKS }, reason: null }])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "川を渡る。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("rejects reviewer that rewrites rubyText (forbidden field) and applies no ruby", async () => {
  const scaffolding = buildScaffolding("道を歩く。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>道<rt>みち</rt></ruby>を<ruby>歩<rt>ある</rt></ruby>く。" }],
    reviewerReturning([
      {
        id: "s1",
        valid: true,
        checks: { ...VALID_CHECKS },
        reason: null,
        rubyText: "<ruby>道<rt>どう</rt></ruby>を歩く。"
      }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "道を歩く。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("fails closed when the semantic reviewer is unavailable in real mode", async () => {
  const scaffolding = buildScaffolding("花が咲く。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>花<rt>はな</rt></ruby>が<ruby>咲<rt>さ</rt></ruby>く。" }],
    null
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "花が咲く。");
  assert.equal(result.rubyAnnotation.status, "semantic_reviewer_unavailable");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE);
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("fails closed on reviewer transport error", async () => {
  const scaffolding = buildScaffolding("空を飛ぶ。");
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>空<rt>そら</rt></ruby>を<ruby>飛<rt>と</rt></ruby>ぶ。" }],
    async () => {
      throw new Error("network down");
    }
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "空を飛ぶ。");
  assert.equal(result.rubyAnnotation.status, "semantic_reviewer_unavailable");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE);
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("plain-text fallback is byte-identical to source on rejection", async () => {
  const original = "先生は学生に本を渡した。";
  const scaffolding = buildScaffolding(original);
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>先生<rt>せんせい</rt></ruby>は<ruby>学生<rt>がくせい</rt></ruby>に<ruby>本<rt>ほん</rt></ruby>を<ruby>渡<rt>わた</rt></ruby>した。" }],
    reviewerReturning([
      { id: "s1", valid: false, checks: { ...VALID_CHECKS, kanjiGroupingCorrect: false }, reason: "grouping" }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, original);
  assert.equal(result.playbackInstances[0].text, original);
  assert.equal(result.playbackInstances[0].speakableText, original);
  assert.equal(result.episode.sections[0].steps[0].text, original);
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, original);
});

test("no partial application: one rejected item blocks ruby on all items", async () => {
  const scaffolding = buildScaffolding(["朝です。", "夜に寝る。"]);
  const adapter = makeAdapter(
    [
      { stepId: "s1", rubyText: "<ruby>朝<rt>あさ</rt></ruby>です。" },
      { stepId: "s2", rubyText: "<ruby>夜<rt>よる</rt></ruby>に<ruby>寝<rt>ね</rt></ruby>る。" }
    ],
    reviewerReturning([
      { id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null },
      { id: "s2", valid: false, checks: { ...VALID_CHECKS, readingCorrectInContext: false }, reason: "wrong" }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, "朝です。");
  assert.equal(result.playbackSteps[1].text, "夜に寝る。");
  assert.equal(result.rubyAnnotation.appliedCount, 0);
  assert.equal(result.rubyAnnotation.semanticallyApprovedCount, 1);
});

test("canonical approval propagates to playback instances and synthesis", async () => {
  const scaffolding = buildScaffolding("駅で電車を待つ。");
  const rubyText = "<ruby>駅<rt>えき</rt></ruby>で<ruby>電車<rt>でんしゃ</rt></ruby>を<ruby>待<rt>ま</rt></ruby>つ。";
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText }],
    reviewerReturning([{ id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null }])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, rubyText);
  assert.equal(result.playbackInstances[0].text, rubyText);
  assert.equal(result.playbackInstances[0].speakableText, "駅で電車を待つ。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "駅で電車を待つ。");
  assert.equal(result.rubyAnnotation.status, "applied");
  assert.equal(result.rubyAnnotation.appliedCount, 1);
});

test("fails closed with a safe summary on annotation-provider transport error", async () => {
  const original = "犬が走る。";
  const scaffolding = buildScaffolding(original);
  const adapter = {
    mode: "real",
    async generateRubyAnnotations() {
      throw new Error("provider network down");
    },
    reviewRubyAnnotations: async () => {
      throw new Error("reviewer should never be called");
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, original);
  assert.equal(result.playbackSteps[0].speechText, null);
  assert.equal(result.rubyAnnotation.status, "annotation_provider_transport_error");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_ANNOTATION_PROVIDER_TRANSPORT_ERROR);
  assert.equal(result.rubyAnnotation.appliedCount, 0);
  // The safe summary carries no Japanese source text, markup, or provider output.
  const serialized = JSON.stringify(result.rubyAnnotation);
  assert.equal(/[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(serialized), false);
  assert.equal(serialized.includes("<ruby>"), false);
});

test("fails closed with a safe summary on annotation-provider parse error", async () => {
  const original = "猫が寝る。";
  const scaffolding = buildScaffolding(original);
  const adapter = {
    mode: "real",
    async generateRubyAnnotations() {
      return { rawOutput: "this is not JSON at all" };
    },
    reviewRubyAnnotations: async () => {
      throw new Error("reviewer should never be called");
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.playbackSteps[0].text, original);
  assert.equal(result.rubyAnnotation.status, "annotation_provider_parse_error");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_ANNOTATION_PROVIDER_PARSE_ERROR);
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("fails closed with a safe summary when the annotation provider is unavailable", async () => {
  const original = "鳥が飛ぶ。";
  const scaffolding = buildScaffolding(original);
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter: { mode: "real" } });
  assert.equal(result.playbackSteps[0].text, original);
  assert.equal(result.rubyAnnotation.status, "annotation_provider_unavailable");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_ANNOTATION_PROVIDER_UNAVAILABLE);
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("an unknown review mode never mock-approves; it fails the semantic gate closed", async () => {
  const original = "魚を食べる。";
  const scaffolding = buildScaffolding(original);
  let reviewerCalled = false;
  const adapter = {
    mode: "banana",
    async generateRubyAnnotations() {
      return { rawOutput: JSON.stringify({ items: [{ stepId: "s1", rubyText: "<ruby>魚<rt>さかな</rt></ruby>を<ruby>食<rt>た</rt></ruby>べる。" }] }) };
    },
    reviewRubyAnnotations: async () => {
      reviewerCalled = true;
      return { rawOutput: JSON.stringify([{ id: "s1", valid: true, checks: { ...VALID_CHECKS }, reason: null }]) };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  // No ruby applied, plain text preserved, and the reviewer was never contacted.
  assert.equal(result.playbackSteps[0].text, original);
  assert.equal(result.playbackSteps[0].speechText, null);
  assert.equal(reviewerCalled, false);
  assert.equal(result.rubyAnnotation.status, "semantic_reviewer_unavailable");
  assert.equal(result.rubyAnnotation.errorCode, ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE);
  assert.equal(result.rubyAnnotation.appliedCount, 0);
});

test("failure summaries never carry Japanese text, ruby markup, or reviewer prose", async () => {
  const original = "先生が黒板に漢字を書く。";
  const scaffolding = buildScaffolding(original);
  const adapter = makeAdapter(
    [{ stepId: "s1", rubyText: "<ruby>先生<rt>せんせい</rt></ruby>が<ruby>黒板<rt>こくばん</rt></ruby>に<ruby>漢字<rt>かんじ</rt></ruby>を<ruby>書<rt>か</rt></ruby>く。" }],
    reviewerReturning([
      { id: "s1", valid: false, checks: { ...VALID_CHECKS, readingCorrectInContext: false }, reason: "この読みは文脈で誤りです" }
    ])
  );
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });
  assert.equal(result.rubyAnnotation.status, "semantic_rejected");
  const serialized = JSON.stringify(result.rubyAnnotation);
  // No Japanese characters, no markup, and none of the reviewer's prose reason.
  assert.equal(/[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(serialized), false);
  assert.equal(serialized.includes("<ruby>"), false);
  assert.equal(serialized.includes("誤り"), false);
});
