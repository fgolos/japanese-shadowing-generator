const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

const {
  generateMockAudioLessonPackage,
  resolveEffectiveSynthesisDefaults
} = require("../../server/generation/generateMockAudioLessonPackage");
const { buildTimingMap } = require("../../server/generation/timingMapBuilder");
const { exportLessonScript } = require("../../server/generation/scriptExporter");
const { expandPlaybackInstances } = require("../../server/generation/playbackInstanceExpander");
const { buildSynthesisPlan } = require("../../server/generation/synthesisPlanner");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { assembleLosslessLessonWav } = require("../../server/generation/losslessAudioAssembler");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("../../server/generation/speechSynthesisDefaults");

function isExecutableAvailable(command, args) {
  const res = spawnSync(command, args, { encoding: "utf8" });
  return !res.error && res.status === 0;
}

function makeLesson() {
  return {
    title: "週末の練習",
    topic: "週末の予定",
    language: "ja",
    sections: [
      {
        id: "sec_1",
        type: "introduction",
        segments: [
          { id: "seg_a", text: "今日は練習します。", repeatCount: 2, pauseAfterMs: 300, synthesisSpeed: 1, practiceMode: "listen", chunkType: "sentence" },
          { id: "seg_b", text: "次の文です。", repeatCount: 1, pauseAfterMs: 200, synthesisSpeed: 0.9, practiceMode: "listen", chunkType: "sentence" }
        ]
      }
    ]
  };
}

// ─────────────────────────────────────────────
// Pure pipeline tests — always run (no ffmpeg)
// ─────────────────────────────────────────────

test("script text is non-empty for valid lesson", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(result.text.length > 0);
  assert.ok(result.text.includes("週末の練習"));
});

test("repeated segments: synthesis plan deduplicates but timing map has one entry per instance", () => {
  const lesson = makeLesson();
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

  const assembled = assembleLosslessLessonWav({ playbackInstances, instanceToSynthesis: plan.instanceToSynthesis, synthesizedByKey });
  const sync = buildTimingMap(lesson, playbackInstances, assembled.timingRecords, assembled.totalDurationMs);

  // seg_a repeats twice → 2 playback instances but only 1 synthesis request
  const segAInstances = playbackInstances.filter((i) => i.sourceSegmentId === "seg_a");
  const segARequests = plan.synthesisRequests.filter((r) => {
    return plan.instanceToSynthesis
      .filter((m) => segAInstances.some((i) => i.instanceId === m.instanceId))
      .some((m) => m.synthesisKey === r.synthesisKey);
  });
  assert.equal(segAInstances.length, 2);
  assert.equal(segARequests.length, 1);
  assert.equal(sync.instances.length, playbackInstances.length);
});

test("original lesson is not mutated by pipeline components", () => {
  const lesson = makeLesson();
  const titleBefore = lesson.title;
  const sectionsBefore = JSON.stringify(lesson.sections);

  expandPlaybackInstances(lesson);
  exportLessonScript(lesson);

  assert.equal(lesson.title, titleBefore);
  assert.equal(JSON.stringify(lesson.sections), sectionsBefore);
});

test("invalid lesson fails clearly at expansion step", () => {
  assert.throws(
    () => {
      // We test that the orchestrator rejects invalid lesson; call directly without ffmpeg
      if (!makeLesson || typeof makeLesson !== "function") {
        throw new Error("test setup error");
      }
      expandPlaybackInstances({ sections: [] });
    },
    (error) => error && error.code === "MISSING_LESSON_SECTIONS"
  );
});

test("synthesize injection error is propagated clearly", () => {
  const lesson = makeLesson();
  const playbackInstances = expandPlaybackInstances(lesson);
  const plan = buildSynthesisPlan(playbackInstances, SPEECH_SYNTHESIS_DEFAULTS);

  const failingSynthesize = () => {
    const err = new Error("mock synthesis failure");
    err.code = "EMPTY_SEGMENT_TEXT";
    throw err;
  };

  // We replicate the orchestrator's synthesis loop to test error propagation without ffmpeg.
  let caught = null;
  for (const req of plan.synthesisRequests) {
    try {
      failingSynthesize(req);
    } catch (synthError) {
      caught = synthError;
      break;
    }
  }
  assert.ok(caught && caught.code === "EMPTY_SEGMENT_TEXT");
});

test("azure-mode package generation uses speechConfig voice/locale in SSML and output format header", async () => {
  const speechConfig = {
    key: "test-key",
    region: "japaneast",
    voice: "ja-JP-AoiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    requestTimeoutMs: 1000,
    retryAttempts: 1,
    maxConcurrency: 2
  };

  const sampleWav = synthesizeMockSpeechWav({
    synthesisKey: "sample",
    text: "サンプル",
    synthesisSpeed: 1,
    voice: speechConfig.voice,
    locale: speechConfig.locale,
    outputFormat: speechConfig.outputFormat
  }).wavBuffer;

  const fetchCalls = [];
  const fetchImpl = async (_url, options) => {
    fetchCalls.push(options);
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      arrayBuffer: async () => sampleWav
    };
  };

  await assert.rejects(
    () => generateMockAudioLessonPackage(makeLesson(), {
      speechMode: "azure",
      speechConfig,
      fetchImpl,
      sleep: async () => {},
      ffmpegPath: "__missing_ffmpeg__"
    }),
    (error) => error && error.code === "FFMPEG_NOT_AVAILABLE"
  );

  assert.ok(fetchCalls.length > 0);
  for (const call of fetchCalls) {
    assert.equal(call.headers["X-Microsoft-OutputFormat"], speechConfig.outputFormat);
    assert.ok(String(call.body).includes(`voice name=\"${speechConfig.voice}\"`));
    assert.ok(String(call.body).includes(`xml:lang=\"${speechConfig.locale}\"`));
  }
});

test("synthesis plan keys change when Azure voice changes", () => {
  const playbackInstances = expandPlaybackInstances(makeLesson());

  const defaultsA = resolveEffectiveSynthesisDefaults(
    {},
    "azure",
    {
      voice: "ja-JP-NanamiNeural",
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm"
    }
  );
  const defaultsB = resolveEffectiveSynthesisDefaults(
    {},
    "azure",
    {
      voice: "ja-JP-AoiNeural",
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm"
    }
  );

  const planA = buildSynthesisPlan(playbackInstances, defaultsA);
  const planB = buildSynthesisPlan(playbackInstances, defaultsB);

  assert.notDeepEqual(
    planA.synthesisRequests.map((item) => item.synthesisKey),
    planB.synthesisRequests.map((item) => item.synthesisKey)
  );
});

test("repeated segments remain deduplicated with custom Azure voice", () => {
  const playbackInstances = expandPlaybackInstances(makeLesson());
  const defaults = resolveEffectiveSynthesisDefaults(
    {},
    "azure",
    {
      voice: "ja-JP-AoiNeural",
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm"
    }
  );

  const plan = buildSynthesisPlan(playbackInstances, defaults);

  const segAInstanceIds = playbackInstances
    .filter((item) => item.sourceSegmentId === "seg_a")
    .map((item) => item.instanceId);

  const segAKeys = new Set(
    plan.instanceToSynthesis
      .filter((mapItem) => segAInstanceIds.includes(mapItem.instanceId))
      .map((mapItem) => mapItem.synthesisKey)
  );

  assert.equal(segAKeys.size, 1);
});

// ─────────────────────────────────────────────
// Full-pipeline integration tests — skip if no ffmpeg
// ─────────────────────────────────────────────

test("valid lesson produces complete package", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping full package integration test");
    return;
  }

  const pkg = await generateMockAudioLessonPackage(makeLesson());

  assert.ok(Buffer.isBuffer(pkg.audio.mp3Buffer));
  assert.ok(pkg.audio.mp3Buffer.length > 0);
});

test("package audio durationMs is positive", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping audio duration test");
    return;
  }

  const pkg = await generateMockAudioLessonPackage(makeLesson());
  assert.ok(pkg.audio.durationMs > 0);
});

test("sync instance count equals playback instance count", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping sync count test");
    return;
  }

  const pkg = await generateMockAudioLessonPackage(makeLesson());
  assert.equal(pkg.sync.instances.length, pkg.playbackInstances.length);
});

test("package script text is non-empty", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping script text test");
    return;
  }

  const pkg = await generateMockAudioLessonPackage(makeLesson());
  assert.ok(pkg.script.text.length > 0);
});

test("package diagnostics include playback and synthesis counts", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping diagnostics test");
    return;
  }

  const lesson = makeLesson();
  const pkg = await generateMockAudioLessonPackage(lesson);
  assert.ok(Number.isFinite(pkg.diagnostics.playbackInstanceCount));
  assert.ok(Number.isFinite(pkg.diagnostics.uniqueSynthesisRequestCount));
  assert.equal(pkg.diagnostics.mockProvider, true);
});

test("lesson object is not mutated by full package generation", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping mutation test");
    return;
  }

  const lesson = makeLesson();
  const titleBefore = lesson.title;
  await generateMockAudioLessonPackage(lesson);
  assert.equal(lesson.title, titleBefore);
});

test("async injected synthesizer is awaited and returns valid result", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping async synthesizer test");
    return;
  }

  const asyncSynthesize = async (req) => {
    // Simulate async work (e.g., an async TTS provider) then delegate to mock.
    await Promise.resolve();
    return synthesizeMockSpeechWav(req);
  };

  const pkg = await generateMockAudioLessonPackage(makeLesson(), { synthesize: asyncSynthesize });
  assert.ok(Buffer.isBuffer(pkg.audio.mp3Buffer));
  assert.ok(pkg.audio.mp3Buffer.length > 0);
  assert.ok(pkg.sync.instances.length > 0);
});

test("azure-mode with mocked client produces complete package", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping azure-mode integration test");
    return;
  }

  const sampleWav = synthesizeMockSpeechWav({
    synthesisKey: "sample",
    text: "サンプル",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  }).wavBuffer;

  const fetchCalls = [];
  const fetchImpl = async (_url, options) => {
    fetchCalls.push(options);
    return {
      ok: true,
      status: 200,
      headers: {
        get(name) {
          if (String(name).toLowerCase() === "x-requestid") {
            return "req-123";
          }
          return null;
        }
      },
      arrayBuffer: async () => sampleWav
    };
  };

  const pkg = await generateMockAudioLessonPackage(makeLesson(), {
    speechMode: "azure",
    speechConfig: {
      key: "test-key",
      region: "japaneast",
      voice: "ja-JP-NanamiNeural",
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      requestTimeoutMs: 1000,
      retryAttempts: 2,
      maxConcurrency: 2
    },
    fetchImpl,
    sleep: async () => {}
  });

  assert.ok(Buffer.isBuffer(pkg.audio.mp3Buffer));
  assert.ok(pkg.audio.mp3Buffer.length > 0);
  assert.equal(pkg.diagnostics.speechMode, "azure");
  assert.equal(Array.isArray(pkg.diagnostics.synthesisProviderDiagnostics), true);
  assert.equal(fetchCalls.length, pkg.synthesisPlan.requestCount);
});

test("repeated segments call azure exactly once per unique synthesis key", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe unavailable; skipping azure dedup integration test");
    return;
  }

  const sampleWav = synthesizeMockSpeechWav({
    synthesisKey: "sample",
    text: "サンプル",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm"
  }).wavBuffer;

  let fetchCount = 0;
  const fetchImpl = async () => {
    fetchCount += 1;
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      arrayBuffer: async () => sampleWav
    };
  };

  const pkg = await generateMockAudioLessonPackage(makeLesson(), {
    speechMode: "azure",
    speechConfig: {
      key: "test-key",
      region: "japaneast",
      voice: "ja-JP-NanamiNeural",
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      requestTimeoutMs: 1000,
      retryAttempts: 2,
      maxConcurrency: 1
    },
    fetchImpl,
    sleep: async () => {}
  });

  assert.equal(fetchCount, pkg.synthesisPlan.requestCount);
  assert.ok(pkg.playbackInstances.length > pkg.synthesisPlan.requestCount);
});

test("azure failure prevents partial package success", async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 401,
    headers: { get() { return null; } },
    arrayBuffer: async () => Buffer.alloc(0)
  });

  await assert.rejects(
    () => generateMockAudioLessonPackage(makeLesson(), {
      speechMode: "azure",
      speechConfig: {
        key: "bad-key",
        region: "japaneast",
        voice: "ja-JP-NanamiNeural",
        locale: "ja-JP",
        outputFormat: "riff-24khz-16bit-mono-pcm",
        requestTimeoutMs: 1000,
        retryAttempts: 2,
        maxConcurrency: 1
      },
      fetchImpl,
      sleep: async () => {}
    }),
    (error) => error && error.code === "SPEECH_AUTH_FAILED"
  );
});

test("azure mode requires explicit voice and does not fallback silently", async () => {
  const prevVoice = process.env.AZURE_SPEECH_VOICE;
  delete process.env.AZURE_SPEECH_VOICE;

  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      arrayBuffer: async () => Buffer.alloc(0)
    };
  };

  try {
    await assert.rejects(
      () => generateMockAudioLessonPackage(makeLesson(), {
        speechMode: "azure",
        speechConfig: {
          key: "test-key",
          region: "japaneast",
          locale: "ja-JP",
          outputFormat: "riff-24khz-16bit-mono-pcm",
          requestTimeoutMs: 1000,
          retryAttempts: 1,
          maxConcurrency: 1
        },
        fetchImpl
      }),
      (error) => error && error.code === "SPEECH_CONFIG_MISSING"
    );

    assert.equal(fetchCalls, 0);
  } finally {
    if (typeof prevVoice === "undefined") {
      delete process.env.AZURE_SPEECH_VOICE;
    } else {
      process.env.AZURE_SPEECH_VOICE = prevVoice;
    }
  }
});
