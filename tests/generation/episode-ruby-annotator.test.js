const test = require("node:test");
const assert = require("node:assert/strict");

const { annotateEpisodeTextWithRuby } = require("../../server/generation/episodeRubyAnnotator");

function buildScaffolding() {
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
              text: "昨夜、すしをたべた。",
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
        text: "昨夜、すしをたべた。",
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
        text: "昨夜、すしをたべた。",
        speakableText: "昨夜、すしをたべた。",
        synthesisSpeed: 0.94
      }
    ],
    synthesisPlan: {
      synthesisRequests: [
        {
          synthesisKey: "syn_1",
          text: "昨夜、すしをたべた。",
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

test("ruby annotation updates display text and synthesis speech text to the same reading", async () => {
  const scaffolding = buildScaffolding();
  const adapter = {
    async generateRubyAnnotations() {
      return {
        rawOutput: JSON.stringify({
          items: [
            {
              stepId: "s1",
              rubyText: "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。"
            }
          ]
        })
      };
    }
  };

  const result = await annotateEpisodeTextWithRuby(scaffolding, { adapter });

  assert.equal(result.playbackSteps[0].text, "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。");
  assert.equal(result.playbackSteps[0].speechText, "ゆうべ、すしをたべた。");
  assert.equal(result.playbackInstances[0].text, "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。");
  assert.equal(result.playbackInstances[0].speakableText, "ゆうべ、すしをたべた。");
  assert.equal(result.episode.sections[0].steps[0].text, "<ruby>昨夜<rt>ゆうべ</rt></ruby>、すしをたべた。");
  assert.equal(result.episode.sections[0].steps[0].speechText, "ゆうべ、すしをたべた。");
  assert.equal(result.synthesisPlan.synthesisRequests[0].text, "ゆうべ、すしをたべた。");
});
