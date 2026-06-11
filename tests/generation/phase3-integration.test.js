const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

const { expandPlaybackInstances } = require("../../server/generation/playbackInstanceExpander");
const { buildSynthesisPlan } = require("../../server/generation/synthesisPlanner");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { assembleLosslessLessonWav } = require("../../server/generation/losslessAudioAssembler");
const { encodeAndProbeLessonMp3 } = require("../../server/generation/encodeAndProbeLessonMp3");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("../../server/generation/speechSynthesisDefaults");

function isExecutableAvailable(command, args) {
  const res = spawnSync(command, args, { encoding: "utf8" });
  return !res.error && res.status === 0;
}

test("phase3 integration encodes assembled lesson WAV to MP3 and validates duration", async (t) => {
  const ffmpegAvailable = isExecutableAvailable("ffmpeg", ["-version"]);
  const ffprobeAvailable = isExecutableAvailable("ffprobe", ["-version"]);
  if (!ffmpegAvailable || !ffprobeAvailable) {
    t.skip("ffmpeg/ffprobe unavailable; skipping Phase 3 integration encode/probe step");
    return;
  }

  const lesson = {
    title: "phase3 integration",
    topic: "phase3 integration",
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

  const mp3 = await encodeAndProbeLessonMp3(assembled.assembledWavBuffer, {
    sourceDurationMs: assembled.totalDurationMs,
    ffmpegPath: "ffmpeg",
    ffprobePath: "ffprobe",
    durationToleranceMs: 100
  });

  assert.ok(mp3.mp3Buffer.length > 0);
  assert.ok(mp3.probe.durationMs > 0);
  assert.ok(mp3.durationValidation.deltaMs <= 100);
});
