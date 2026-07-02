const test = require("node:test");
const assert = require("node:assert/strict");

const { annotateEpisodeTextWithRuby } = require("../../server/generation/episodeRubyAnnotator");

function buildScaffolding(originalText) {
  const text = originalText || "昨夜、すしをたべた。";
  return {
    episode: {
      title: "Ruby Sync Test",
      sections: [
        {
          id: "sec-1",
          steps: [
            {
              id: "s1",
              role: "speaker_female_ja",
              text,
              speechText: null,
              pronunciation_kana: null
            }
          ]
        }
      ]
    },
    playbackSteps: [
      {
        stepId: "s1",
        sectionId: "sec-1",
        sectionType: "drill",
        playbackOrder: 0,
        role: "speaker_female_ja",
        text,
        speechText: null,
        pronunciation_kana: null,
        repeatCount: 1,
        pauseAfterMs: 0,
        synthesisSpeed: 0.94,
        interaction: "listen",
        expectsLearnerResponse: false
      }
    ],
    playbackInstances: [
      {
        instanceId: "s1__1",
        sourceStepId: "s1",
        role: "speaker_female_ja",
        text,
        speakableText: text,
        synthesisSpeed: 0.94
      }
    ],
    synthesisPlan: {
      synthesisRequests: [
        {
          synthesisKey: "syn_1",
          text,
          synthesisSpeed: 0.94,
          role: "speaker_female_ja",
          playbackInstanceIds: ["s1__1"]
        }
      ],
      instanceToSynthesis: [
        {
          instanceId: "s1__1",
          role: "speaker_female_ja",
          synthesisKey: "syn_1"
        }
      ]
    }
  };
}

test("ruby annotation updates display text and sets original Japanese as synthesis text for Azure TTS", async () => {
  const scaffolding = buildScaffolding("昨夜、すしをたべた。");
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          items: [{ stepId: "s1", rubyText: "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。" }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  assert.equal(result.playbackSteps[0].text, "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。");
  assert.equal(result.playbackSteps[0].speechText, "昨夜、すしをたべた。");
  assert.equal(result.playbackInstances[0].text, "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。");
  assert.equal(result.playbackInstances[0].speakableText, "昨夜、すしをたべた。");
  assert.equal(result.episode.sections[0].steps[0].text, "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。");
  assert.equal(result.episode.sections[0].steps[0].speechText, "昨夜、すしをたべた。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "昨夜、すしをたべた。");
});

test("ruby annotation sets original Japanese text as speechText, preserving を for Azure TTS", async () => {
  const scaffolding = buildScaffolding("映画を見ます。");
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          items: [{ stepId: "s1", rubyText: "<ruby>映画<rt>えいが</rt></ruby>を<ruby>見<rt>み</rt></ruby>ます。" }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  assert.equal(result.playbackSteps[0].speechText, "映画を見ます。");
  assert.equal(result.playbackInstances[0].speakableText, "映画を見ます。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "映画を見ます。");
});

test("ruby annotation sets original Japanese text as speechText, preserving は for Azure TTS particle detection", async () => {
  const scaffolding = buildScaffolding("明日は天気がいいといいですね。");
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          items: [{ stepId: "s1", rubyText: "<ruby>明日<rt>あした</rt></ruby>は<ruby>天気<rt>てんき</rt></ruby>がいいといいですね。" }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  assert.equal(result.playbackSteps[0].speechText, "明日は天気がいいといいですね。");
  assert.equal(result.playbackInstances[0].speakableText, "明日は天気がいいといいですね。");
  assert.equal(result.episode.sections[0].steps[0].speechText, "明日は天気がいいといいですね。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "明日は天気がいいといいですね。");
});

test("ruby annotation passes original Japanese text so Azure TTS reads 早く as はやく after は (朝は早く case)", async () => {
  const scaffolding = buildScaffolding("明日の朝は早く起きられるといいんですが。");
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          items: [{ stepId: "s1", rubyText: "<ruby>明日<rt>あした</rt></ruby>の<ruby>朝<rt>あさ</rt></ruby>は<ruby>早く<rt>はやく</rt></ruby><ruby>起きられる<rt>おきられる</rt></ruby>といいんですが。" }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  // speechText = original Japanese; Azure reads 早く as a word (はやく) and は as particle (ワ).
  assert.equal(result.playbackSteps[0].speechText, "明日の朝は早く起きられるといいんですが。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "明日の朝は早く起きられるといいんですが。");
});

test("ruby annotation passes original Japanese text so Azure TTS reads 早く as はやく after が (お子さん case)", async () => {
  const scaffolding = buildScaffolding("お子さんが早く元気になるといいですね。");
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          items: [{ stepId: "s1", rubyText: "お<ruby>子<rt>こ</rt></ruby>さんが<ruby>早く<rt>はやく</rt></ruby><ruby>元気<rt>げんき</rt></ruby>になるといいですね。" }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  // In kana-only context がはやく, Azure would misread は as particle ワ → わやく.
  // With original kanji text, Azure knows 早く is a word and reads correctly.
  assert.equal(result.playbackSteps[0].speechText, "お子さんが早く元気になるといいですね。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "お子さんが早く元気になるといいですね。");
});

test("ruby annotation sets original Japanese text as speechText, preserving へ for Azure TTS", async () => {
  const scaffolding = buildScaffolding("学校へ行きます。");
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          items: [{ stepId: "s1", rubyText: "<ruby>学校<rt>がっこう</rt></ruby>へ<ruby>行<rt>い</rt></ruby>きます。" }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  // Original Japanese text passed to Azure; は、へ、を handled correctly by Azure's language model.
  assert.equal(result.playbackSteps[0].speechText, "学校へ行きます。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "学校へ行きます。");
});

test("ruby annotation rejects provider markup that trims source whitespace (atomic)", async () => {
  const original = "  昨夜、すしをたべた。  ";
  const scaffolding = buildScaffolding(original);
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          // Provider dropped the leading/trailing whitespace in the base layer.
          items: [{ stepId: "s1", rubyText: "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。" }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  // Atomic rejection: nothing is applied; the exact original text is preserved.
  assert.equal(result.playbackSteps[0].text, original);
  assert.equal(result.playbackSteps[0].speechText, null);
  assert.equal(result.playbackInstances[0].text, original);
  assert.equal(result.playbackInstances[0].speakableText, original);
  assert.equal(result.episode.sections[0].steps[0].text, original);
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, original);
});

test("ruby annotation accepts markup preserving leading, trailing and internal whitespace", async () => {
  const original = "  昨夜　、 すしを たべた。 ";
  const scaffolding = buildScaffolding(original);
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          // Base layer keeps every original space exactly.
          items: [{ stepId: "s1", rubyText: "  <ruby>昨夜<rt>ゆうべ</rt></ruby>　、 すしを たべた。 " }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  assert.equal(result.playbackSteps[0].text, "  <ruby>昨夜<rt>ゆうべ</rt></ruby>　、 すしを たべた。 ");
  // Episode, steps, instances and speechText preserve the exact original base text.
  assert.equal(result.playbackSteps[0].speechText, original);
  assert.equal(result.playbackInstances[0].speakableText, original);
  assert.equal(result.episode.sections[0].steps[0].speechText, original);
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, original);
});

test("ruby annotation sends the exact untrimmed source text to the provider", async () => {
  const original = "  昨夜、すしをたべた。  ";
  const scaffolding = buildScaffolding(original);
  let receivedPrompt = null;
  const adapter = {
    async generateRubyAnnotations(request) {
      receivedPrompt = request && request.prompt;
      return {
        rawOutput: JSON.stringify({
          items: [{ stepId: "s1", rubyText: "  <ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。  " }]
        })
      };
    }
  };
  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter, mode: "mock" });
  // The prompt embeds JSON of the candidates; the exact untrimmed text must be present.
  assert.equal(typeof receivedPrompt, "string");
  assert.ok(receivedPrompt.includes(JSON.stringify(original)));
  // And the accepted annotation round-trips to the exact original base text.
  assert.equal(result.playbackSteps[0].speechText, original);
});

