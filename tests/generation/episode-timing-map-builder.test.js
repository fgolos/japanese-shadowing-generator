const test = require("node:test");
const assert = require("node:assert/strict");

const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { assembleLosslessEpisodeWav } = require("../../server/generation/episodeAudioAssembler");
const { buildEpisodeTimingMap } = require("../../server/generation/episodeTimingMapBuilder");

function buildEpisode() {
  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: "shadowing_marathon",
    title: "Shadowing Marathon: Travel",
    topic: "travel",
    language: "ja",
    sections: [
      {
        id: "sec-1",
        type: "setup",
        steps: [
          {
            id: "step-1",
            role: "narrator_en",
            text: "Today's shadowing topic: travel.",
            repeatCount: 1,
            pauseAfterMs: 700,
            synthesisSpeed: 0.9,
            interaction: "listen",
            expectsLearnerResponse: false,
            chunkType: "sentence"
          }
        ]
      }
    ]
  };
}

function buildPlaybackInstances() {
  return [
    {
      instanceId: "step-1__1",
      sourceStepId: "step-1",
      sectionId: "sec-1",
      sectionType: "setup",
      playbackIndex: 0,
      occurrence: 1,
      text: "Today's shadowing topic: travel.",
      role: "narrator_en",
      synthesisSpeed: 0.9,
      pauseAfterMs: 701
    }
  ];
}

test("episode timing map preserves requested and actual pause metadata", () => {
  const episode = buildEpisode();
  const playbackInstances = buildPlaybackInstances();
  const synth = synthesizeMockSpeechWav({
    synthesisKey: "ep_syn_1",
    text: "Today's shadowing topic: travel.",
    synthesisSpeed: 0.9,
    voice: "en-US-JennyNeural",
    locale: "en-US",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });

  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: [{ instanceId: "step-1__1", synthesisKey: "ep_syn_1" }],
    synthesizedByKey: { ep_syn_1: synth }
  });

  const map = buildEpisodeTimingMap(
    episode,
    playbackInstances,
    assembled.timingRecords,
    assembled.totalDurationMs
  );

  assert.equal(map.instances.length, 1);
  assert.equal(map.instances[0].requestedPauseAfterMs, 701);
  assert.equal(map.instances[0].actualPauseAfterMs, assembled.timingRecords[0].actualPauseAfterMs);
  assert.ok(map.instances[0].actualPauseAfterMs > 0);
  assert.equal(map.instances[0].speechEndMs < map.instances[0].endMs, true);
});

test("episode timing map derives actual pause from endMs when explicit actualPauseAfterMs is missing", () => {
  const episode = buildEpisode();
  const playbackInstances = buildPlaybackInstances();
  const synth = synthesizeMockSpeechWav({
    synthesisKey: "ep_syn_2",
    text: "Today's shadowing topic: travel.",
    synthesisSpeed: 0.9,
    voice: "en-US-JennyNeural",
    locale: "en-US",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });

  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: [{ instanceId: "step-1__1", synthesisKey: "ep_syn_2" }],
    synthesizedByKey: { ep_syn_2: synth }
  });

  delete assembled.timingRecords[0].actualPauseAfterMs;

  const map = buildEpisodeTimingMap(
    episode,
    playbackInstances,
    assembled.timingRecords,
    assembled.totalDurationMs
  );

  const expectedActualPauseAfterMs = assembled.timingRecords[0].endMs - assembled.timingRecords[0].speechEndMs;
  assert.equal(map.instances[0].requestedPauseAfterMs, 701);
  assert.equal(map.instances[0].actualPauseAfterMs, expectedActualPauseAfterMs);
});

test("episode timing map rejects negative pause metadata when present", () => {
  const episode = buildEpisode();
  const playbackInstances = buildPlaybackInstances();
  const synth = synthesizeMockSpeechWav({
    synthesisKey: "ep_syn_3",
    text: "Today's shadowing topic: travel.",
    synthesisSpeed: 0.9,
    voice: "en-US-JennyNeural",
    locale: "en-US",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });

  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: [{ instanceId: "step-1__1", synthesisKey: "ep_syn_3" }],
    synthesizedByKey: { ep_syn_3: synth }
  });

  const negativeRequested = JSON.parse(JSON.stringify(assembled.timingRecords));
  negativeRequested[0].requestedPauseAfterMs = -1;
  assert.throws(
    () => buildEpisodeTimingMap(episode, playbackInstances, negativeRequested, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID" && error.message.includes("requestedPauseAfterMs")
  );

  const negativeActual = JSON.parse(JSON.stringify(assembled.timingRecords));
  negativeActual[0].actualPauseAfterMs = -1;
  assert.throws(
    () => buildEpisodeTimingMap(episode, playbackInstances, negativeActual, assembled.totalDurationMs),
    (error) => error && error.code === "TIMING_MAP_INVALID" && error.message.includes("actualPauseAfterMs")
  );
});