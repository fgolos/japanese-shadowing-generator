const test = require("node:test");
const assert = require("node:assert/strict");

const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { ERROR_CODES } = require("../../server/generation/constants");

// Stage B1 / T3: the ruby annotation gate must be REACHABLE through the real
// generation service, not just when the annotator is exercised in isolation.
// These tests drive createGenerateLessonService end to end (real vocabulary
// generation + an injected episode composer that yields a deterministic ruby
// candidate) and assert on generationResult.diagnostics.rubyAnnotation.

const EPISODE_PREVIEW_SYNTHESIS_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

const VALID_RUBY_CHECKS = {
  readingCorrectInContext: true,
  okuriganaBoundaryCorrect: true,
  kanjiGroupingCorrect: true,
  coverageAppropriate: true,
  compatibleWithPronunciationKana: true
};

// A minimal real free-topic vocabulary adapter that generates seven Latin-term
// items the linguistic reviewer approves. Extra methods (generateRubyAnnotations,
// reviewRubyAnnotations) are layered on per test.
function buildVocabularyAdapter(extra) {
  const items = [
    { id: "item-1", wordJa: "AI", readingKana: "えーあい", pronunciations: [{ surface: "AI", readingKana: "えーあい" }], meaningEn: "artificial intelligence", collocationJa: "AI技術を学ぶ。", collocationMeaningEn: "study AI technology.", exampleJa: "会社でAIを使います。", exampleEn: "I use AI at work." },
    { id: "item-2", wordJa: "Wi-Fi", readingKana: "わいふぁい", pronunciations: [{ surface: "Wi-Fi", readingKana: "わいふぁい" }], meaningEn: "wireless network", collocationJa: "Wi-Fi環境を確認する。", collocationMeaningEn: "check the Wi-Fi environment.", exampleJa: "会議の前にWi-Fi環境を確認します。", exampleEn: "I check the Wi-Fi environment before the meeting." },
    { id: "item-3", wordJa: "SNS広告", readingKana: "えすえぬえすこうこく", pronunciations: [{ surface: "SNS", readingKana: "えすえぬえす" }], meaningEn: "social media advertising", collocationJa: "SNS広告を見る。", collocationMeaningEn: "view social media ads.", exampleJa: "毎朝SNS広告を確認します。", exampleEn: "I check social media ads every morning." },
    { id: "item-4", wordJa: "Tシャツ", readingKana: "てぃーしゃつ", pronunciations: [{ surface: "T", readingKana: "てぃー" }], meaningEn: "T-shirt", collocationJa: "Tシャツを着る。", collocationMeaningEn: "wear a T-shirt.", exampleJa: "夏は白いTシャツを着ます。", exampleEn: "I wear a white T-shirt in summer." },
    { id: "item-5", wordJa: "PC", readingKana: "ぴーしー", pronunciations: [{ surface: "PC", readingKana: "ぴーしー" }], meaningEn: "personal computer", collocationJa: "PCで作業する。", collocationMeaningEn: "work on a PC.", exampleJa: "家ではPCで作業します。", exampleEn: "I work on a PC at home." },
    { id: "item-6", wordJa: "USB", readingKana: "ゆーえすびー", pronunciations: [{ surface: "USB", readingKana: "ゆーえすびー" }], meaningEn: "USB", collocationJa: "USBを使う。", collocationMeaningEn: "use a USB.", exampleJa: "通勤中にUSBを使います。", exampleEn: "I use a USB during my commute." },
    { id: "item-7", wordJa: "URL", readingKana: "ゆーあーるえる", pronunciations: [{ surface: "URL", readingKana: "ゆーあーるえる" }], meaningEn: "URL", collocationJa: "URLを送る。", collocationMeaningEn: "send a URL.", exampleJa: "朝に仕事のURLを送ります。", exampleEn: "I send a work URL in the morning." }
  ];
  const adapter = {
    mode: "real",
    async generatePass1() {
      return { rawOutput: JSON.stringify({ items }) };
    },
    async reviewVocabularyDrill(request) {
      return {
        rawOutput: JSON.stringify(request.items.map((item) => ({
          id: item.id,
          valid: true,
          checks: {
            fullReadingCorrect: true,
            latinPronunciationsCorrect: true,
            pronunciationsConsistent: true,
            meaningAccurate: true,
            collocationNatural: true,
            exampleUsesIntendedSense: true,
            exampleMeaningAligned: true,
            naturalJapanese: true,
            learnerLevelAppropriate: true,
            topicRelevant: true
          },
          reason: null
        })))
      };
    }
  };
  return Object.assign(adapter, extra || {});
}

// Build a scaffolding result carrying one ruby candidate (a Japanese-speaker
// step with kanji). The service's episodeComposer is replaced with a function
// returning this, so ruby handling runs on deterministic content.
function scaffoldingWithCandidate(text, pronunciationKana) {
  const steps = [{
    id: "s1",
    role: "speaker_female_ja",
    text,
    speechText: null,
    pronunciation_kana: pronunciationKana || null
  }];
  return {
    episode: {
      title: "Ruby Service Test",
      generationWarnings: [],
      sections: [{ id: "sec-1", steps }]
    },
    playbackSteps: [{
      stepId: "s1",
      sectionId: "sec-1",
      sectionType: "drill",
      playbackOrder: 0,
      role: "speaker_female_ja",
      text,
      speechText: null,
      pronunciation_kana: pronunciationKana || null,
      repeatCount: 1,
      pauseAfterMs: 0,
      synthesisSpeed: 0.94,
      interaction: "listen",
      expectsLearnerResponse: false
    }],
    playbackInstances: [{
      instanceId: "s1__1",
      sourceStepId: "s1",
      role: "speaker_female_ja",
      text,
      speakableText: text,
      synthesisSpeed: 0.94
    }],
    synthesisPlan: {
      synthesisRequests: [{
        synthesisKey: "syn_1",
        text,
        synthesisSpeed: 0.94,
        role: "speaker_female_ja",
        playbackInstanceIds: ["s1__1"]
      }]
    }
  };
}

// A composer that yields no ruby candidate (English narrator step, no kanji).
function scaffoldingWithoutCandidate() {
  const steps = [{ id: "s1", role: "narrator_en", text: "Listen carefully.", speechText: null, pronunciation_kana: null }];
  return {
    episode: { title: "No Candidate", generationWarnings: [], sections: [{ id: "sec-1", steps }] },
    playbackSteps: [{
      stepId: "s1", sectionId: "sec-1", sectionType: "drill", playbackOrder: 0,
      role: "narrator_en", text: "Listen carefully.", speechText: null, pronunciation_kana: null,
      repeatCount: 1, pauseAfterMs: 0, synthesisSpeed: 1, interaction: "listen", expectsLearnerResponse: false
    }],
    playbackInstances: [],
    synthesisPlan: { synthesisRequests: [] }
  };
}

// Run the full service with the given adapter, composer, and optional injected
// rubyAnnotator. Returns the service result.
async function runService({ adapter, composer, rubyAnnotator }) {
  const options = {
    adapter,
    episodeMode: "podcast_drill_real",
    episodeSynthesisOptions: EPISODE_PREVIEW_SYNTHESIS_OPTIONS,
    episodeComposer: async () => composer()
  };
  if (rubyAnnotator) {
    options.rubyAnnotator = rubyAnnotator;
  }
  const service = createGenerateLessonService({ GENERATION_MODE: "real" }, options);
  return service.generateLesson({
    topic: "technology",
    contentSource: "free_topic",
    canonicalEpisodeType: "vocabulary_drill",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    episodeGenerationMode: "real",
    targetDurationSec: 180,
    // The adapter fixture returns the normal (7-item) vocabulary set; since
    // issue #82 the default is long, so the old volume is named explicitly.
    practiceLength: "normal"
  });
}

test("T3: real mode reaches the annotator even when the adapter has no ruby provider (provider-unavailable)", async () => {
  const res = await runService({
    adapter: buildVocabularyAdapter(), // no generateRubyAnnotations
    composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます")
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "annotation_provider_unavailable");
  assert.equal(ruby.errorCode, ERROR_CODES.RUBY_ANNOTATION_PROVIDER_UNAVAILABLE);
  // Candidate collection ran BEFORE provider-availability handling, so the count
  // is accurate (not a placeholder zero).
  assert.equal(ruby.candidateCount, 1);
  assert.equal(ruby.appliedCount, 0);
  // Plain text preserved byte-identically.
  assert.equal(res.generationResult.playbackSteps[0].text, "映画を見ます。");
});

test("T3: no ruby candidates yields a no_candidates status and a successful lesson", async () => {
  const res = await runService({
    adapter: buildVocabularyAdapter(),
    composer: scaffoldingWithoutCandidate
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "no_candidates");
  assert.equal(ruby.candidateCount, 0);
  assert.equal(ruby.appliedCount, 0);
});

test("T3: a full valid provider + approving reviewer applies ruby through the service", async () => {
  const rubyText = "<ruby>映画<rt>えいが</rt></ruby>を<ruby>見<rt>み</rt></ruby>ます。";
  const adapter = buildVocabularyAdapter({
    async generateRubyAnnotations() {
      return { rawOutput: JSON.stringify({ items: [{ stepId: "s1", rubyText }] }) };
    },
    async reviewRubyAnnotations() {
      return { rawOutput: JSON.stringify([{ id: "s1", valid: true, checks: { ...VALID_RUBY_CHECKS }, reason: null }]) };
    }
  });
  const res = await runService({ adapter, composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます") });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "applied");
  assert.equal(ruby.appliedCount, 1);
  assert.equal(ruby.semanticallyApprovedCount, 1);
  assert.equal(ruby.errorCode, null);
  assert.equal(res.generationResult.playbackSteps[0].text, rubyText);
});

test("T3: a ruby provider transport error keeps plain text and reports transport-error", async () => {
  const adapter = buildVocabularyAdapter({
    async generateRubyAnnotations() {
      throw new Error("network down");
    }
  });
  const res = await runService({ adapter, composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます") });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "annotation_provider_transport_error");
  assert.equal(ruby.errorCode, ERROR_CODES.RUBY_ANNOTATION_PROVIDER_TRANSPORT_ERROR);
  assert.equal(ruby.candidateCount, 1);
  assert.equal(res.generationResult.playbackSteps[0].text, "映画を見ます。");
});

test("T3: malformed ruby provider output reports a parse error and preserves plain text", async () => {
  const adapter = buildVocabularyAdapter({
    async generateRubyAnnotations() {
      return { rawOutput: "not json at all" };
    }
  });
  const res = await runService({ adapter, composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます") });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "annotation_provider_parse_error");
  assert.equal(ruby.appliedCount, 0);
  assert.equal(res.generationResult.playbackSteps[0].text, "映画を見ます。");
});

test("T3: structurally invalid ruby is rejected atomically, applying none", async () => {
  const adapter = buildVocabularyAdapter({
    async generateRubyAnnotations() {
      // Base text does not reconstruct the candidate ("見" replaced), so the
      // deterministic structural plan rejects the whole set.
      return { rawOutput: JSON.stringify({ items: [{ stepId: "s1", rubyText: "<ruby>映画<rt>えいが</rt></ruby>を食べます。" }] }) };
    },
    async reviewRubyAnnotations() {
      return { rawOutput: JSON.stringify([{ id: "s1", valid: true, checks: { ...VALID_RUBY_CHECKS }, reason: null }]) };
    }
  });
  const res = await runService({ adapter, composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます") });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "structural_rejected");
  assert.equal(ruby.appliedCount, 0);
  assert.equal(res.generationResult.playbackSteps[0].text, "映画を見ます。");
});

test("T3: an annotator that throws yields annotation_internal_error and never fails the lesson", async () => {
  const res = await runService({
    adapter: buildVocabularyAdapter(),
    composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます"),
    rubyAnnotator: async () => {
      throw new Error("unexpected annotator bug at line 42");
    }
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "annotation_internal_error");
  assert.equal(ruby.errorCode, ERROR_CODES.RUBY_ANNOTATION_INTERNAL_ERROR);
  assert.equal(ruby.appliedCount, 0);
  // Plain text preserved; no exception prose leaked into diagnostics.
  assert.equal(res.generationResult.playbackSteps[0].text, "映画を見ます。");
  const serialized = JSON.stringify(ruby);
  assert.equal(serialized.includes("unexpected annotator bug"), false);
  assert.equal(serialized.includes("line 42"), false);
});

test("T3: mock ruby mode records skipped_mock and never invokes the annotator", async () => {
  let annotatorCalls = 0;
  const adapter = buildVocabularyAdapter();
  adapter.mode = "mock"; // ruby mode is mock even though generation runs real
  const res = await runService({
    adapter,
    composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます"),
    rubyAnnotator: async (scaffolding) => {
      annotatorCalls += 1;
      return scaffolding;
    }
  });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  assert.equal(annotatorCalls, 0);
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "skipped_mock");
  assert.equal(ruby.appliedCount, 0);
});

test("T3: the ruby diagnostics summary carries only bounded counts and status, never readings or Japanese", async () => {
  const rubyText = "<ruby>映画<rt>えいが</rt></ruby>を<ruby>見<rt>み</rt></ruby>ます。";
  const adapter = buildVocabularyAdapter({
    async generateRubyAnnotations() {
      return { rawOutput: JSON.stringify({ items: [{ stepId: "s1", rubyText }] }) };
    },
    async reviewRubyAnnotations() {
      return { rawOutput: JSON.stringify([{ id: "s1", valid: true, checks: { ...VALID_RUBY_CHECKS }, reason: null }]) };
    }
  });
  const res = await runService({ adapter, composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます") });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  // Exactly the bounded summary shape.
  assert.deepEqual(
    Object.keys(ruby).sort(),
    ["appliedCount", "candidateCount", "errorCode", "semanticallyApprovedCount", "status", "structurallyValidCount"]
  );
  // No Japanese characters or ruby markup leak into the summary.
  const serialized = JSON.stringify(ruby);
  assert.equal(/[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(serialized), false);
  assert.equal(serialized.includes("<ruby>"), false);
});

test("T3: a mode unknown to the semantic gate fails closed without applying ruby", async () => {
  const rubyText = "<ruby>映画<rt>えいが</rt></ruby>を<ruby>見<rt>み</rt></ruby>ます。";
  const adapter = buildVocabularyAdapter({
    async generateRubyAnnotations() {
      return { rawOutput: JSON.stringify({ items: [{ stepId: "s1", rubyText }] }) };
    },
    async reviewRubyAnnotations() {
      return { rawOutput: JSON.stringify([{ id: "s1", valid: true, checks: { ...VALID_RUBY_CHECKS }, reason: null }]) };
    }
  });
  // A non-mock, non-real mode must never mock-approve ruby: the semantic gate
  // fails closed before the reviewer is trusted.
  adapter.mode = "live";
  const res = await runService({ adapter, composer: () => scaffoldingWithCandidate("映画を見ます。", "えいがをみます") });
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  assert.equal(ruby.status, "semantic_reviewer_unavailable");
  assert.equal(ruby.appliedCount, 0);
  assert.equal(res.generationResult.playbackSteps[0].text, "映画を見ます。");
});

test("T3: service reports semantic_reviewer_unavailable when ruby provider succeeds but reviewer is absent", async () => {
  const plain = "映画を見ます。";
  const rubyText = "<ruby>映画<rt>えいが</rt></ruby>を<ruby>見<rt>み</rt></ruby>ます。";
  // Real ruby mode. The provider produces STRUCTURALLY VALID markup, so the
  // candidate survives the structural gate, but the adapter carries NO
  // reviewRubyAnnotations method — the semantic reviewer is genuinely absent.
  const adapter = buildVocabularyAdapter({
    async generateRubyAnnotations() {
      return { rawOutput: JSON.stringify({ items: [{ stepId: "s1", rubyText }] }) };
    }
    // reviewRubyAnnotations intentionally omitted.
  });
  assert.equal(adapter.mode, "real");
  assert.equal(typeof adapter.reviewRubyAnnotations, "undefined");
  const res = await runService({ adapter, composer: () => scaffoldingWithCandidate(plain, "えいがをみます") });

  // The lesson still succeeds; a missing reviewer must never fail generation.
  assert.equal(res.status, "ok", JSON.stringify(res.errorCodes || res));
  const ruby = res.generationResult.diagnostics.rubyAnnotation;
  // Fail-closed semantic outcome with the stable reviewer-unavailable code.
  assert.equal(ruby.status, "semantic_reviewer_unavailable");
  assert.equal(ruby.errorCode, ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE);
  // The candidate was collected and passed the structural gate before the
  // semantic gate discovered the reviewer was missing.
  assert.equal(ruby.candidateCount, 1);
  assert.equal(ruby.structurallyValidCount, 1);
  // Nothing was semantically approved and nothing was applied.
  assert.equal(ruby.semanticallyApprovedCount, 0);
  assert.equal(ruby.appliedCount, 0);

  // The rendered episode stays byte-for-byte plain across every downstream
  // surface: no ruby markup leaks into the composed text, playback, or synthesis.
  assert.equal(res.generationResult.episode.sections[0].steps[0].text, plain);
  assert.equal(res.generationResult.playbackSteps[0].text, plain);
  assert.equal(res.generationResult.playbackInstances[0].text, plain);
  assert.equal(res.generationResult.playbackInstances[0].speakableText, plain);
  assert.equal(res.generationResult.synthesisPlan.synthesisRequests[0].text, plain);

  // The serialized summary carries only bounded counts and status — never
  // Japanese, ruby markup, readings, provider output, prompt text, or exception
  // detail.
  const serialized = JSON.stringify(ruby);
  assert.equal(/[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(serialized), false);
  assert.equal(serialized.includes("<ruby>"), false);
  assert.equal(serialized.includes("<rt>"), false);
  assert.equal(serialized.includes("えいが"), false);
  assert.equal(serialized.includes("rawOutput"), false);
  assert.equal(serialized.includes("prompt"), false);
  assert.equal(serialized.toLowerCase().includes("stack"), false);
  assert.equal(serialized.toLowerCase().includes("error:"), false);
});
