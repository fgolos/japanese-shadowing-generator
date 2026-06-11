const test = require("node:test");
const assert = require("node:assert/strict");

const { expandPlaybackInstances } = require("../../server/generation/playbackInstanceExpander");
const { buildSynthesisPlan } = require("../../server/generation/synthesisPlanner");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { assembleLosslessLessonWav } = require("../../server/generation/losslessAudioAssembler");
const { parsePcmWavBuffer } = require("../../server/generation/wavUtils");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("../../server/generation/speechSynthesisDefaults");

test("integration pipeline expands, plans, synthesizes, and assembles lossless WAV", () => {
  const lesson = {
    title: "integration",
    topic: "integration",
    language: "ja",
    sections: [
      {
        id: "sec_1",
        type: "introduction",
        segments: [
          {
            id: "seg_a",
            text: "今日は練習します。",
            repeatCount: 2,
            pauseAfterMs: 300,
            synthesisSpeed: 1,
            practiceMode: "listen",
            chunkType: "sentence"
          },
          {
            id: "seg_b",
            text: "次の文です。",
            repeatCount: 1,
            pauseAfterMs: 200,
            synthesisSpeed: 0.9,
            practiceMode: "repeat_after",
            chunkType: "sentence"
          }
        ]
      }
    ]
  };

  const playbackInstances = expandPlaybackInstances(lesson);
  const plan = buildSynthesisPlan(playbackInstances, SPEECH_SYNTHESIS_DEFAULTS);

  const synthesizedByKey = {};
  for (const req of plan.synthesisRequests) {
    synthesizedByKey[req.synthesisKey] = synthesizeMockSpeechWav({
      synthesisKey: req.synthesisKey,
      text: req.text,
      synthesisSpeed: req.synthesisSpeed,
      voice: req.voice,
      locale: req.locale,
      outputFormat: req.outputFormat
    });
  }

  const assembled = assembleLosslessLessonWav({
    playbackInstances,
    instanceToSynthesis: plan.instanceToSynthesis,
    synthesizedByKey
  });

  const parsed = parsePcmWavBuffer(assembled.assembledWavBuffer);

  assert.equal(playbackInstances.length, 3);
  assert.equal(assembled.timingRecords.length, playbackInstances.length);
  assert.equal(parsed.sampleCount, assembled.totalSampleCount);
  assert.equal(assembled.timingRecords[1].startSample, assembled.timingRecords[0].endSample);
  assert.equal(assembled.timingRecords.at(-1).endSample, assembled.totalSampleCount);
});