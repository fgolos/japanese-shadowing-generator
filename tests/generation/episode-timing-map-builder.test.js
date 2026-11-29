const test = require("node:test");
const assert = require("node:assert/strict");

const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { assembleLosslessEpisodeWav } = require("../../server/generation/episodeAudioAssembler");
const { buildEpisodeTimingMap } = require("../../server/generation/episodeTimingMapBuilder");
const { createPcmWavBuffer, parsePcmWavBuffer } = require("../../server/generation/wavUtils");
const { FIXED_WAV_PCM_FORMAT } = require("../../server/generation/audioFormat");
const {
  OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
  OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION
} = require("../../server/generation/ownTextAdaptivePausePolicy");

function measuredOwnTextTimingFixture() {
  const entry = {
    pauseStepId: "pause-step",
    referenceStepId: "pause-step",
    formula: "slow_repeat",
    basis: "measured",
    referenceSpeechSamples: 24000,
    sampleRate: 24000,
    responseWindowMs: 1500,
    cueDurationMs: 56,
    pauseAfterMs: 1556
  };
  return {
    episode: {
      episode_type: "own_text_memorization",
      ownTextMemorization: {
        pausePolicy: {
          version: OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
          basis: "measured",
          entries: [entry]
        }
      }
    },
    playbackInstances: [{
      instanceId: "pause-instance",
      sourceStepId: entry.pauseStepId,
      sectionId: "own-sentence-drill",
      sectionType: "own_sentence_drill",
      playbackIndex: 0,
      occurrence: 1,
      pauseAfterMs: entry.pauseAfterMs,
      expectsLearnerResponse: true
    }],
    timingRecords: [{
      instanceId: "pause-instance",
      playbackIndex: 0,
      startSample: 0,
      speechEndSample: 24000,
      endSample: 61344,
      startMs: 0,
      speechEndMs: 1000,
      endMs: 2556,
      requestedPauseAfterMs: 1556,
      actualPauseAfterMs: 1556,
      requestedResponseWindowMs: 1500,
      actualResponseWindowMs: 1500,
      turnCueDurationMs: 56,
      responseStartSample: 25344,
      responseEndSample: 61344
    }],
    totalDurationMs: 2556
  };
}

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

test("measured own-text timing requires complete response windows matching the synthesized reference", () => {
  const missingWindow = measuredOwnTextTimingFixture();
  for (const field of [
    "requestedResponseWindowMs",
    "actualResponseWindowMs",
    "turnCueDurationMs",
    "responseStartSample",
    "responseEndSample"
  ]) {
    delete missingWindow.timingRecords[0][field];
  }
  assert.throws(
    () => buildEpisodeTimingMap(
      missingWindow.episode,
      missingWindow.playbackInstances,
      missingWindow.timingRecords,
      missingWindow.totalDurationMs
    ),
    { code: "TIMING_MAP_INVALID" }
  );

  const mismatchedReference = measuredOwnTextTimingFixture();
  mismatchedReference.episode.ownTextMemorization.pausePolicy.entries[0].referenceSpeechSamples += 1;
  assert.throws(
    () => buildEpisodeTimingMap(
      mismatchedReference.episode,
      mismatchedReference.playbackInstances,
      mismatchedReference.timingRecords,
      mismatchedReference.totalDurationMs
    ),
    { code: "TIMING_MAP_INVALID" }
  );
});

test("measured own-text timing rejects a consistent but shortened response window", () => {
  for (const shortenedSamples of [1, 2400]) {
    const fixture = measuredOwnTextTimingFixture();
    const record = fixture.timingRecords[0];
    record.endSample -= shortenedSamples;
    record.endMs = (record.endSample * 1000) / 24000;
    record.actualPauseAfterMs = record.endMs - record.speechEndMs;
    record.actualResponseWindowMs -= (shortenedSamples * 1000) / 24000;
    record.responseEndSample = record.endSample;
    fixture.totalDurationMs = record.endMs;

    assert.throws(
      () => buildEpisodeTimingMap(
        fixture.episode,
        fixture.playbackInstances,
        fixture.timingRecords,
        fixture.totalDurationMs
      ),
      { code: "TIMING_MAP_INVALID" }
    );
  }
});

test("v2 full-performance timing aggregates measured references without adding a cue", () => {
  const sampleRate = 24000;
  const speechWav = (sampleCount) => {
    const pcm = Buffer.alloc(sampleCount * FIXED_WAV_PCM_FORMAT.blockAlign);
    for (let index = 0; index < sampleCount; index += 1) {
      pcm.writeInt16LE(1200, index * FIXED_WAV_PCM_FORMAT.blockAlign);
    }
    return createPcmWavBuffer(pcm);
  };
  const references = [
    { referenceStepId: "performance-title", referenceSpeechSamples: sampleRate, sampleRate },
    { referenceStepId: "performance-paragraph", referenceSpeechSamples: sampleRate * 2, sampleRate }
  ];
  const episode = {
    episode_type: "own_text_memorization",
    ownTextMemorization: {
      pausePolicy: {
        version: OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION,
        basis: "measured",
        entries: [{
          pauseStepId: "performance-title",
          formula: "full_performance",
          references,
          referenceSpeechDurationMs: 3000,
          responseWindowMs: 6600,
          cueDurationMs: 0,
          pauseAfterMs: 6600
        }]
      }
    }
  };
  const playbackInstances = [
    {
      instanceId: "performance-title__1",
      sourceStepId: "performance-title",
      sectionType: "own_full_performance",
      playbackIndex: 0,
      role: "speaker_female_ja",
      synthesisSpeed: 1,
      pauseAfterMs: 6600,
      expectsLearnerResponse: true,
      pausePromptLabel: "full_performance"
    },
    {
      instanceId: "performance-paragraph__1",
      sourceStepId: "performance-paragraph",
      sectionType: "own_full_performance",
      playbackIndex: 1,
      role: "speaker_female_ja",
      synthesisSpeed: 1,
      pauseAfterMs: 0,
      expectsLearnerResponse: false
    }
  ];
  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: [
      { instanceId: "performance-title__1", synthesisKey: "title" },
      { instanceId: "performance-paragraph__1", synthesisKey: "paragraph" }
    ],
    synthesizedByKey: {
      title: { wavBuffer: speechWav(sampleRate) },
      paragraph: { wavBuffer: speechWav(sampleRate * 2) }
    },
    learnerResponseWindowsByInstance: new Map([["performance-title__1", 6600]])
  });
  const timing = assembled.timingRecords[0];
  assert.equal(timing.turnCueDurationMs, 0);
  assert.equal(timing.responseStartSample, timing.speechEndSample);
  assert.equal(timing.responseEndSample - timing.responseStartSample, 6600 * 24);

  const timingMap = buildEpisodeTimingMap(episode, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);
  assert.equal(timingMap.instances[0].actualResponseWindowMs, 6600);
  assert.equal(timingMap.instances[0].turnCueDurationMs, 0);

  assert.throws(() => assembleLosslessEpisodeWav({
    playbackInstances: [{ ...playbackInstances[0], pauseAfterMs: 6600 }],
    instanceToSynthesis: [{ instanceId: "performance-title__1", synthesisKey: "title" }],
    synthesizedByKey: { title: { wavBuffer: speechWav(sampleRate) } }
  }), { code: "INVALID_PLAYBACK_INSTANCES" });
});

test("learner-response pause begins with subtle audio cue while preserving total pause duration", () => {
  const playbackInstances = [
    {
      instanceId: "step-2__1",
      sourceStepId: "step-2",
      sectionId: "sec-1",
      sectionType: "setup",
      playbackIndex: 0,
      occurrence: 1,
      text: "旅行します。",
      role: "speaker_female_ja",
      synthesisSpeed: 1,
      pauseAfterMs: 400,
      interaction: "answer",
      expectsLearnerResponse: true
    }
  ];

  const synth = synthesizeMockSpeechWav({
    synthesisKey: "ep_syn_4",
    text: "旅行します。",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });

  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: [{ instanceId: "step-2__1", synthesisKey: "ep_syn_4" }],
    synthesizedByKey: { ep_syn_4: synth }
  });

  const parsed = parsePcmWavBuffer(assembled.assembledWavBuffer);
  const rec = assembled.timingRecords[0];
  const pauseStartByte = rec.speechEndSample * 2;
  const cueWindowByteEnd = Math.min(parsed.pcmBuffer.length, pauseStartByte + (Math.round((45 * 24000) / 1000) * 2));
  const pauseIntro = parsed.pcmBuffer.subarray(pauseStartByte, cueWindowByteEnd);

  let hasNonZeroSample = false;
  for (let index = 0; index + 1 < pauseIntro.length; index += 2) {
    if (pauseIntro.readInt16LE(index) !== 0) {
      hasNonZeroSample = true;
      break;
    }
  }

  assert.equal(hasNonZeroSample, true);
  assert.equal(rec.requestedPauseAfterMs, 400);
  assert.equal(rec.actualPauseAfterMs, (rec.endSample - rec.speechEndSample) * 1000 / 24000);
});

test("learner-response cue starts promptly after trimming synthesized trailing silence", () => {
  const playbackInstances = [
    {
      instanceId: "step-2__1",
      sourceStepId: "step-2",
      sectionId: "sec-1",
      sectionType: "setup",
      playbackIndex: 0,
      occurrence: 1,
      text: "旅行します。",
      role: "speaker_female_ja",
      synthesisSpeed: 1,
      pauseAfterMs: 400,
      interaction: "answer",
      expectsLearnerResponse: true
    }
  ];

  const synth = synthesizeMockSpeechWav({
    synthesisKey: "ep_syn_5",
    text: "旅行します。",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  });

  const parsedSource = parsePcmWavBuffer(synth.wavBuffer);
  const trailingPadSamples = Math.round((180 * parsedSource.sampleRate) / 1000);
  const paddedPcm = Buffer.concat([
    parsedSource.pcmBuffer,
    Buffer.alloc(trailingPadSamples * parsedSource.channels * parsedSource.bytesPerSample, 0)
  ]);
  const paddedWav = createPcmWavBuffer(paddedPcm, {
    sampleRate: parsedSource.sampleRate,
    channels: parsedSource.channels,
    bitsPerSample: parsedSource.bitsPerSample
  });

  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: [{ instanceId: "step-2__1", synthesisKey: "ep_syn_5" }],
    synthesizedByKey: {
      ep_syn_5: {
        ...synth,
        wavBuffer: paddedWav
      }
    }
  });

  const rec = assembled.timingRecords[0];
  const sourceDurationMs = parsedSource.durationMs;
  const paddedDurationMs = (paddedPcm.length / (parsedSource.channels * parsedSource.bytesPerSample) * 1000) / parsedSource.sampleRate;

  assert.ok(paddedDurationMs > sourceDurationMs + 150);
  assert.ok(rec.speechEndMs < paddedDurationMs - 100);
  assert.ok(Math.abs(rec.speechEndMs - sourceDurationMs) < 30);
});

test("own-text pause-only performance is exact continuous silence in the timing map", () => {
  const episode = {
    ...buildEpisode(),
    episode_type: "own_text_memorization",
    sections: [{
      id: "own-full-performance",
      type: "own_full_performance",
      steps: [{
        id: "performance-window",
        role: "speaker_female_ja",
        text: "",
        speechText: "",
        chunkType: "sentence",
        repeatCount: 1,
        pauseAfterMs: 90000,
        synthesisSpeed: 1,
        interaction: "answer",
        expectsLearnerResponse: true,
        pausePromptLabel: "full_performance"
      }]
    }]
  };
  const playbackInstances = [{
    instanceId: "performance-window__1",
    sourceStepId: "performance-window",
    sectionId: "own-full-performance",
    sectionType: "own_full_performance",
    playbackIndex: 0,
    occurrence: 1,
    text: "",
    role: "speaker_female_ja",
    synthesisSpeed: 1,
    pauseAfterMs: 90000,
    expectsLearnerResponse: true,
    pausePromptLabel: "full_performance",
    pauseOnly: true
  }];
  const assembled = assembleLosslessEpisodeWav({
    playbackInstances,
    instanceToSynthesis: [],
    synthesizedByKey: {}
  });
  const record = assembled.timingRecords[0];
  const timingMap = buildEpisodeTimingMap(episode, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  assert.equal(assembled.assembledPcmData.length, 90 * 24000 * 2);
  assert.equal(assembled.assembledPcmData.some((sample) => sample !== 0), false);
  assert.equal(record.startSample, 0);
  assert.equal(record.speechEndSample, 0);
  assert.equal(record.endSample, 90 * 24000);
  assert.equal(timingMap.instances[0].startSample, timingMap.instances[0].speechEndSample);
  assert.equal(timingMap.instances[0].endSample, 90 * 24000);
});

test("own-text pause-only performance rejects audio beyond the assembly budget before allocation", () => {
  assert.throws(
    () => assembleLosslessEpisodeWav({
      playbackInstances: [{
        instanceId: "performance-window__1",
        sourceStepId: "performance-window",
        sectionType: "own_full_performance",
        playbackIndex: 0,
        text: "",
        pauseAfterMs: 90000,
        pausePromptLabel: "full_performance",
        expectsLearnerResponse: true,
        pauseOnly: true
      }],
      instanceToSynthesis: [],
      synthesizedByKey: {}
    }, {
      limits: { MAX_PLAYBACK_INSTANCES: 10, MAX_ASSEMBLED_SAMPLES: 100, MAX_PCM_BYTES: 200 }
    }),
    (error) => error && error.code === "AUDIO_ASSEMBLY_TOO_LARGE"
  );
});