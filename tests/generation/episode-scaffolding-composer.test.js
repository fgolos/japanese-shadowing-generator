const test = require("node:test");
const assert = require("node:assert/strict");

const {
  composeEpisodeScaffolding,
  EPISODE_SCAFFOLDING_COMPOSITION_ERROR_CODE
} = require("../../server/generation/episodeScaffoldingComposer");

const STEP_TEXT = "\u4eca\u65e5\u306f\u9031\u672b\u306e\u4e88\u5b9a\u3092\u8a71\u3057\u307e\u3059\u3002";
const STEP_KANA = "\u304d\u3087\u3046\u306f\u3057\u3085\u3046\u307e\u3064\u306e\u3088\u3066\u3044\u3092\u306f\u306a\u3057\u307e\u3059\u3002";
const STEP_SPEECH = "\u304d\u3087\u3046\u306f\u3057\u3085\u3046\u307e\u3064\u306e\u3088\u3066\u3044\u3092\u306f\u306a\u3057\u307e\u3059";

function buildRoleOptions() {
  return {
    defaults: {
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      synthesisSettingsVersion: 1
    },
    roleVoiceMap: {
      narrator_en: {
        voice: "en-US-JennyNeural",
        locale: "en-US"
      },
      speaker_male_ja: {
        voice: "ja-JP-KeitaNeural"
      },
      speaker_female_ja: {
        voice: "ja-JP-NanamiNeural"
      }
    }
  };
}

function buildEpisodeInput() {
  const phraseLines = [
    STEP_TEXT,
    "本を読んだり",
    "料理をしたり",
    "友だちと話したり",
    "家でゆっくりしたり",
    "カフェに行ったり"
  ];
  const sentenceLines = [
    "週末は映画を見たり、本を読んだりします。",
    "休みの日は料理をしたり、カフェに行ったりします。",
    "夜は音楽を聞いたり、日記を書いたりします。",
    "朝は散歩をしたり、コーヒーを飲んだりします。"
  ];
  const miniDialogueLines = [
    "週末は何をしますか。",
    "午前は公園を歩いたりします。",
    "午後は本を読んだり、カフェに行ったりします。",
    "夜は音楽を聞いたり、日記を書いたりします。"
  ];

  return {
    format: "podcast_drill",
    episode_type: "shadowing_marathon",
    title: "Weekend plans",
    topic: "\u9031\u672b",
    learnerBoundary: {
      boundaryText: null,
      bannedConcepts: [],
      grammarFocus: null
    },
    speakerMap: {
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections: [
      {
        id: "sec-1",
        type: "setup",
        steps: [
          {
            id: "step-1",
            role: "narrator_en",
            text: "Today we practice weekend plans.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 100,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }
        ]
      },
      {
        id: "sec-2",
        type: "phrase_warmup",
        steps: phraseLines.map((line, index) => ({
          id: index === 0 ? "step-2" : `step-2-${index + 1}`,
          role: index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja",
          text: line,
          speechText: null,
          pronunciation_kana: index === 0 ? STEP_KANA : null,
          chunkType: "phrase",
          repeatCount: index === 0 ? 2 : 1,
          pauseAfterMs: 1200,
          synthesisSpeed: 0.95,
          interaction: "repeat",
          expectsLearnerResponse: true,
          pausePromptLabel: "repeat"
        }))
      },
      {
        id: "sec-3",
        type: "sentence_build",
        steps: [
          {
            id: "step-3",
            role: "narrator_en",
            text: "Now repeat once.",
            speechText: "  Repeat once for timing.  ",
            pronunciation_kana: "\u30ea\u30d4\u30fc\u30c8",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...sentenceLines.map((line, index) => ({
            id: `step-3-${index + 2}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1200,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }))
        ]
      },
      {
        id: "sec-4",
        type: "controlled_variation",
        steps: sentenceLines.flatMap((line, index) => [
          {
            id: index === 0 ? "step-4" : `step-4-${index * 2 + 1}`,
            role: "narrator_en",
            text: [
              "Say: On weekends, I watch movies and read books.",
              "Say: At night, I listen to music and write in my journal.",
              "Say: On holidays, I walk in the park and drink coffee.",
              "Say: In the morning, I check the news and write notes."
            ][index],
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 100,
            synthesisSpeed: 1,
            interaction: "answer",
            expectsLearnerResponse: true,
            pausePromptLabel: "answer"
          },
          {
            id: `step-4-${index * 2 + 2}`,
            role: index % 2 === 0 ? "speaker_female_ja" : "speaker_male_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1200,
            synthesisSpeed: 0.95,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          }
        ])
      },
      {
        id: "sec-5",
        type: "mini_dialogue",
        steps: [
          {
            id: "step-5",
            role: "narrator_en",
            text: "Stage 1: Listen to the full dialogue at clear speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 300,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: index === 0 ? "step-5-2" : `step-5-${index + 2}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 0.94,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          })),
          {
            id: "step-5-6",
            role: "narrator_en",
            text: "Stage 2: Repeat each line after the pause.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 600,
            synthesisSpeed: 0.95,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: index === 0 ? "step-5-repeat-1" : `step-5-repeat-${index + 1}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 1100,
            synthesisSpeed: 0.94,
            interaction: "repeat",
            expectsLearnerResponse: true,
            pausePromptLabel: "repeat"
          })),
          {
            id: "step-5-11",
            role: "narrator_en",
            text: "Stage 3: Listen to the full dialogue at natural speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 300,
            synthesisSpeed: 0.97,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          ...miniDialogueLines.map((line, index) => ({
            id: `step-5-natural-${index + 1}`,
            role: index % 2 === 0 ? "speaker_male_ja" : "speaker_female_ja",
            text: line,
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }))
        ]
      },
      {
        id: "sec-6",
        type: "final_natural_pass",
        steps: [
          {
            id: "step-6-intro",
            role: "narrator_en",
            text: "Now listen one more time at natural speed.",
            speechText: null,
            pronunciation_kana: null,
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 400,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          },
          {
            id: "step-6",
            role: "speaker_female_ja",
            text: "週末は映画を見たり、本を読んだりします。",
            speechText: null,
            pronunciation_kana: "しゅうまつはえいがをみたり、ほんをよんだりします。",
            chunkType: "sentence",
            repeatCount: 1,
            pauseAfterMs: 0,
            synthesisSpeed: 1,
            interaction: "listen",
            expectsLearnerResponse: false,
            pausePromptLabel: null
          }
        ]
      }
    ],
    generationWarnings: []
  };
}

test("valid episode_v1 composes through all scaffolding stages", () => {
  const result = composeEpisodeScaffolding(buildEpisodeInput(), buildRoleOptions());

  assert.equal(result.episode.formatVersion, "episode_v1");
  assert.equal(result.repeatExpansionDeferred, true);
  assert.ok(result.playbackSteps.length > 6);
  assert.ok(result.playbackInstances.length > result.playbackSteps.length - 1);
  assert.ok(Array.isArray(result.synthesisPlan.synthesisRequests));
  assert.ok(Array.isArray(result.synthesisPlan.instanceToSynthesis));
});

test("synthesis plan uses role voice mapping", () => {
  const result = composeEpisodeScaffolding(buildEpisodeInput(), buildRoleOptions());
  const byRole = new Map(result.synthesisPlan.synthesisRequests.map((item) => [item.role, item]));

  assert.equal(byRole.get("speaker_female_ja").voice, "ja-JP-NanamiNeural");
  assert.equal(byRole.get("speaker_female_ja").locale, "ja-JP");
  assert.equal(byRole.get("narrator_en").voice, "en-US-JennyNeural");
  assert.equal(byRole.get("narrator_en").locale, "en-US");
});

test("repeatCount creates expected playback instances", () => {
  const result = composeEpisodeScaffolding(buildEpisodeInput(), buildRoleOptions());
  const instanceIds = result.playbackInstances.map((item) => item.instanceId);

  assert.ok(instanceIds.includes("step-1__1"));
  assert.ok(instanceIds.includes("step-2__1"));
  assert.ok(instanceIds.includes("step-2__2"));
  assert.ok(instanceIds.includes("step-3__1"));
  assert.ok(instanceIds.includes("step-4__1"));
  assert.ok(instanceIds.includes("step-5__1"));
  assert.ok(instanceIds.includes("step-6__1"));
});

test("speechText and pronunciation_kana affect synthesis text", () => {
  const result = composeEpisodeScaffolding(buildEpisodeInput(), buildRoleOptions());
  const texts = result.synthesisPlan.synthesisRequests.map((item) => item.text);

  assert.ok(texts.includes(STEP_KANA));
  assert.ok(texts.includes("Repeat once for timing."));
  assert.ok(texts.some((text) => /^Say:/i.test(text)));
  assert.ok(!texts.includes(STEP_TEXT));
});

test("invalid episode contract fails clearly", () => {
  const invalidInput = buildEpisodeInput();
  invalidInput.sections = [];

  assert.throws(
    () => composeEpisodeScaffolding(invalidInput, buildRoleOptions()),
    (error) => {
      assert.equal(error && error.code, EPISODE_SCAFFOLDING_COMPOSITION_ERROR_CODE);
      return /episode_contract/.test(String(error && error.message))
        && /EPISODE_CONTRACT_INVALID/.test(String(error && error.message));
    }
  );
});

test("missing role voice mapping fails clearly", () => {
  const options = buildRoleOptions();
  delete options.roleVoiceMap.narrator_en;

  assert.throws(
    () => composeEpisodeScaffolding(buildEpisodeInput(), options),
    (error) => {
      assert.equal(error && error.code, EPISODE_SCAFFOLDING_COMPOSITION_ERROR_CODE);
      return /episode_synthesis_planner/.test(String(error && error.message))
        && /Missing voice mapping/.test(String(error && error.message));
    }
  );
});
