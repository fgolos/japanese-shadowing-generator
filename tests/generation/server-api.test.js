const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { createLibraryStore } = require("../../server/generation/libraryStore");

function httpRequest(port, method, route, body, headers) {
  return new Promise((resolve, reject) => {
    const req = require("node:http").request({
      host: "127.0.0.1",
      port,
      path: route,
      method,
      headers: headers || {}
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ statusCode: res.statusCode, body: text });
      });
    });
    req.on("error", reject);
    if (typeof body !== "undefined") {
      req.write(body);
    }
    req.end();
  });
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createTempLibraryStore() {
  return createLibraryStore({ libraryRoot: makeTempDir("server-api-test-lib-") });
}

function buildEpisodeRoleOptions() {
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

test("server rejects malformed JSON request body", async () => {
  const server = createAppServer({ libraryStore: createTempLibraryStore() });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      "{ bad",
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 400);
    const parsed = JSON.parse(res.body);
    assert.ok(parsed.errorCodes.includes("INVALID_JSON_REQUEST_BODY"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server rejects oversized request body", async () => {
  const server = createAppServer({ libraryStore: createTempLibraryStore() });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const hugeTopic = "a".repeat(70 * 1024);
    const body = JSON.stringify({ topic: hugeTopic });
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 413);
    const parsed = JSON.parse(res.body);
    assert.ok(parsed.errorCodes.includes("REQUEST_BODY_TOO_LARGE"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server accepts oversized body only for textbook exercise generation format", async () => {
  const seen = { input: null };
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async (input) => {
        seen.input = input;
        return {
          status: "ok",
          requestId: "textbook-large-request",
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          episodeGenerationMode: "real",
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              format: "podcast_drill",
              episode_type: "transformation_drill",
              title: "Textbook",
              topic: "Textbook exercise",
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: {}
          },
          userMessage: "ok"
        };
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved-textbook-body", savedAt: new Date().toISOString() })
    }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const largeDataUrl = "data:image/png;base64," + "A".repeat(80 * 1024);
    const body = JSON.stringify({
      topic: "",
      formatVersion: "episode_v1",
      episodeType: "podcast_drill",
      episodeGenerationMode: "real",
      canonicalEpisodeType: "transformation_drill",
      generationFormat: "textbook_exercise_drill_real",
      targetDurationSec: 300,
      image: {
        mimeType: "image/png",
        dataUrl: largeDataUrl
      }
    });

    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json" }
    );

    assert.equal(res.statusCode, 200, res.body);
    assert.equal(seen.input.canonicalEpisodeType, "transformation_drill");
    assert.equal(seen.input.image.mimeType, "image/png");
    assert.ok(String(seen.input.image.dataUrl || "").startsWith("data:image/png;base64,"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server allows missing topic for textbook exercise generation request", async () => {
  const seen = { topic: null, generationFormat: null };
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async (input) => {
        seen.topic = input.topic;
        seen.generationFormat = input.generationFormat;
        return {
          status: "ok",
          requestId: "textbook-no-topic",
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          episodeGenerationMode: "real",
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              format: "podcast_drill",
              episode_type: "transformation_drill",
              title: "Textbook",
              topic: "Textbook exercise",
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: {}
          },
          userMessage: "ok"
        };
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved-textbook-no-topic", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "real",
        canonicalEpisodeType: "transformation_drill",
        generationFormat: "textbook_exercise_drill_real",
        targetDurationSec: 300,
        image: {
          mimeType: "image/png",
          dataUrl: "data:image/png;base64,AAAA"
        }
      }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200, res.body);
    assert.equal(seen.topic, "");
    assert.equal(seen.generationFormat, "textbook_exercise_drill_real");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Unicode ～ topic survives request parsing for canonical podcast-drill real mode", async () => {
  const seen = { topic: null, settings: null };
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, settings, formatVersion, episodeType, episodeGenerationMode }) => {
        seen.topic = topic;
        seen.settings = settings;
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: Unicode",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 300 }
          },
          userMessage: "ok"
        };
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved-1", savedAt: new Date().toISOString() })
    }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({ topic: "～たり～たりする" });
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    if (res.statusCode !== 200) {
      process.stdout.write(`\nDEBUG progressive route response: ${res.body}\n`);
    }

    assert.equal(res.statusCode, 200, res.body);
    assert.equal(seen.topic, "～たり～たりする");
    assert.equal(seen.settings, undefined);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server response includes canonical episode diagnostics metadata", async () => {
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 300 }
          },
          diagnostics: {
            generationMode: "mock",
            speechMode: "transcript_only",
            provider: "transcript_only"
          },
          userMessage: "ok"
        };
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved-2", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "週末" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.equal(parsed.diagnostics.speechMode, "transcript_only");
    assert.equal(parsed.diagnostics.provider, "transcript_only");
    assert.ok(parsed.generationResult);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server accepts optional settings payload in canonical podcast-drill real mode", async () => {
  const seen = { topic: null, settings: null };
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, settings, formatVersion, episodeType, episodeGenerationMode }) => {
        seen.topic = topic;
        seen.settings = settings;
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: { requestedTopic: topic, promptTopicLine: `requestedTopic: ${topic}`, repairApplied: false, errorCodes: [] },
          userMessage: "ok"
        };
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved-3", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({
      topic: "週末",
      settings: {
        targetDurationSec: 420,
        learnerLevel: "lower_intermediate",
        lessonFocus: "conversation_flow",
        repetitionIntensity: "heavy",
        pauseStyle: "long"
      }
    });

    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(seen.topic, "週末");
    assert.equal(seen.settings.targetDurationSec, 420);
    assert.equal(seen.settings.learnerLevel, "lower_intermediate");
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server forwards progressive_grammar_drill selection and grammar target", async () => {
  const seen = {};
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async (input) => {
        Object.assign(seen, input);
        return {
          status: "ok",
          requestId: "test-progressive",
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          episodeGenerationMode: "real",
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              format: "podcast_drill",
              episode_type: "progressive_grammar_drill",
              title: "Progressive Sentence Drill",
              topic: "〜たり〜たりする",
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: "〜たり〜たりする" },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [
                { id: "sec-1", type: "brief_intro", steps: [] },
                { id: "sec-2", type: "progressive_sentences", steps: [] },
                { id: "sec-3", type: "brief_outro", steps: [] }
              ],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: { requestedTopic: input.topic, promptTopicLine: "requestedTopic: x", repairApplied: false, errorCodes: [] },
          userMessage: "ok"
        };
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved-progressive", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({
      topic: "〜たり〜たりする",
      formatVersion: "episode_v1",
      episodeType: "podcast_drill",
      episodeGenerationMode: "real",
      canonicalEpisodeType: "progressive_grammar_drill",
      grammarTarget: "〜たり〜たりする"
    });

    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(seen.canonicalEpisodeType, "progressive_grammar_drill");
    assert.equal(seen.grammarTarget, "〜たり〜たりする");
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.generationResult.episode.episode_type, "progressive_grammar_drill");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("progressive real route calls progressive pass1 and returns pair-based episode", async () => {
  let progressivePass1Calls = 0;
  const injectedFirstPair = {
    englishMeaning: "UNIQUE ENGLISH MEANING: I alternate study and rest.",
    japaneseSentence: "私は勉強したり、休んだりします。",
    estimatedJapaneseSpeechDurationMs: 4700
  };
  const progressiveGrammarDrillPass1Generator = {
    generatePass1: async () => {
      progressivePass1Calls += 1;
      return {
        ok: true,
        pass1Result: {
          sentencePairs: [
            injectedFirstPair,
            { englishMeaning: "In the morning, I walk and drink coffee.", japaneseSentence: "朝は散歩したり、コーヒーを飲んだりします。", estimatedJapaneseSpeechDurationMs: 2500 },
            { englishMeaning: "At night, I listen to music and write my diary.", japaneseSentence: "夜は音楽を聞いたり、日記を書いたりします。", estimatedJapaneseSpeechDurationMs: 2500 },
            { englishMeaning: "On holidays, I cook and meet friends.", japaneseSentence: "休みの日は料理をしたり、友だちに会ったりします。", estimatedJapaneseSpeechDurationMs: 2800 }
          ],
          diagnostics: [],
          warnings: []
        }
      };
    }
  };

  const server = createAppServer({
    serviceEpisodePreviewReal: createGenerateLessonService(process.env, {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: buildEpisodeRoleOptions(),
      progressiveGrammarDrillPass1Generator,
      podcastDrillAudioGenerator: null
    }),
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "saved-progressive-route", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({
      topic: "～たり～たりする",
      formatVersion: "episode_v1",
      episodeType: "podcast_drill",
      episodeGenerationMode: "real",
      canonicalEpisodeType: "progressive_grammar_drill",
      grammarTarget: "～たり～たりする",
      learnerLevel: "genki_16"
    });

    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.generationResult.episode.episode_type, "progressive_grammar_drill");
    assert.equal(parsed.generationResult.episode.sections[1].steps[0].text, injectedFirstPair.englishMeaning);
    assert.equal(parsed.generationResult.episode.sections[1].steps[1].text, injectedFirstPair.japaneseSentence);
    assert.equal(progressivePass1Calls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server rejects invalid explicit generation settings", async () => {
  const server = createAppServer({
    generateAudioPackage: async () => {
      throw new Error("audio package must not run for invalid settings");
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const body = JSON.stringify({
      topic: "週末",
      settings: {
        targetDurationSec: 999,
        learnerLevel: "invalid"
      }
    });

    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      body,
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 400);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("INVALID_GENERATION_SETTINGS"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("topic-only POST maps to canonical podcast drill real mode", async () => {
  let previewCalls = 0;
  let realCalls = 0;

  const server = createAppServer({
    serviceEpisodePreview: {
      generateLesson: async () => {
        previewCalls += 1;
        throw new Error("deterministic preview service should not be called");
      }
    },
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        realCalls += 1;
        assert.equal(topic, "週末");
        assert.equal(formatVersion, "episode_v1");
        assert.equal(episodeType, "podcast_drill");
        assert.equal(episodeGenerationMode, "real");
        return {
          status: "ok",
          requestId: "episode-real-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: 週末",
              topic,
              language: "ja",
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
                { id: "sec-1", type: "setup", steps: [] },
                { id: "sec-2", type: "phrase_warmup", steps: [] },
                { id: "sec-3", type: "sentence_build", steps: [] },
                { id: "sec-4", type: "controlled_variation", steps: [] },
                { id: "sec-5", type: "mini_dialogue", steps: [] },
                { id: "sec-6", type: "final_natural_pass", steps: [] }
              ],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: {
              playbackStepCount: 0,
              playbackInstanceCount: 0,
              uniqueSynthesisRequestCount: 0,
              compositionStages: [
                "episode_contract",
                "playback_step_adapter",
                "playback_instance_expander",
                "episode_synthesis_planner"
              ]
            }
          },
          validationMeta: {
            requestedTopic: topic,
            generationPath: "episode_podcast_drill_real",
            episodeGenerationMode: "real",
            errorCodes: [],
            warningCodes: []
          },
          diagnostics: {
            generationMode: "mock",
            speechMode: "transcript_only",
            provider: "transcript_only"
          },
          userMessage: "Podcast drill transcript generated successfully."
        };
      }
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "週末" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
    assert.equal(parsed.audio, undefined);
    assert.equal(parsed.script, undefined);
    assert.equal(parsed.sync, undefined);
    assert.equal(realCalls, 1);
    assert.equal(previewCalls, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("episode opt-in returns preview payload without audio artifacts and saves episode preview to library", async () => {
  let previewCalls = 0;
  let legacyCalls = 0;
  let artifactWrites = 0;
  let librarySaves = 0;
  const savedPackages = [];
  const previewInputs = [];

  const server = createAppServer({
    service: {
      generateLesson: async () => {
        legacyCalls += 1;
        throw new Error("legacy service should not be called");
      }
    },
    serviceEpisodePreview: {
      generateLesson: async ({ topic, episodeType, formatVersion, episodeGenerationMode }) => {
        previewCalls += 1;
        previewInputs.push({ topic, episodeType, formatVersion, episodeGenerationMode });
        return {
          status: "ok",
          requestId: "episode-preview-req",
          userMessage: "Episode preview generated.",
          validationMeta: {
            requestedTopic: topic,
            generationPath: "episode_scaffolding",
            errorCodes: [],
            warningCodes: []
          },
          generationResult: {
            kind: "episode_v1_scaffolding",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: 週末",
              topic,
              language: "ja",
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
                  type: "phrase_warmup",
                  steps: [
                    {
                      id: "s1",
                      role: "narrator_en",
                      text: "Warmup",
                      speechText: null,
                      pronunciation_kana: null,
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
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: {
              playbackStepCount: 0,
              playbackInstanceCount: 0,
              uniqueSynthesisRequestCount: 0,
              compositionStages: [
                "episode_contract",
                "playback_step_adapter",
                "playback_instance_expander",
                "episode_synthesis_planner"
              ]
            }
          }
        };
      }
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      writeArtifacts: async () => {
        artifactWrites += 1;
        throw new Error("artifact writes should not run for episode preview");
      },
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    generateAudioPackage: async () => {
      throw new Error("audio generation must not run for episode preview");
    },
    libraryStore: {
      saveLessonPackage: async (pkg) => {
        librarySaves += 1;
        savedPackages.push(pkg);
        return { lessonId: "episode-lib-1", savedAt: new Date().toISOString() };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        topic: "週末",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "deterministic"
      }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.requestId, "episode-preview-req");
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "deterministic");
    assert.ok(parsed.generationResult);
    assert.equal(parsed.audio, undefined);
    assert.equal(parsed.script, undefined);
    assert.equal(parsed.sync, undefined);
    assert.equal(previewCalls, 1);
    assert.equal(legacyCalls, 0);
    assert.equal(artifactWrites, 0);
    assert.equal(librarySaves, 1);
    assert.equal(savedPackages.length, 1);
    assert.equal(savedPackages[0].storageKind, "episode_scaffold_preview");
    assert.equal(savedPackages[0].formatVersion, "episode_v1");
    assert.equal(savedPackages[0].episodeType, "podcast_drill");
    assert.equal(savedPackages[0].requestId, "episode-preview-req");
    assert.ok(savedPackages[0].generationResult);
    assert.equal(previewInputs.length, 1);
    assert.equal(previewInputs[0].episodeGenerationMode, "deterministic");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("episode opt-in with deterministic mode preserves preview payload behavior", async () => {
  let artifactWrites = 0;
  let librarySaves = 0;

  const server = createAppServer({
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      writeArtifacts: async () => {
        artifactWrites += 1;
        throw new Error("artifact writes should not run for real preview route");
      },
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    generateAudioPackage: async () => {
      throw new Error("audio generation must not run for real preview route");
    },
    libraryStore: {
      saveLessonPackage: async () => {
        librarySaves += 1;
        return { lessonId: "episode-lib-2", savedAt: new Date().toISOString() };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        topic: "weekend plans",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "deterministic"
      }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "deterministic");
    assert.ok(parsed.generationResult);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.generationResult.episode, "episodeType"), false);
    assert.equal(parsed.generationResult.episode.sections.length, 5);
    assert.equal(parsed.audio, undefined);
    assert.equal(parsed.script, undefined);
    assert.equal(parsed.sync, undefined);
    assert.equal(artifactWrites, 0);
    assert.equal(librarySaves, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("episode opt-in with real mode returns episode_v1 payload and saves to library", async () => {
  const previousGenerationMode = process.env.GENERATION_MODE;
  process.env.GENERATION_MODE = "mock";

  let legacyCalls = 0;
  let previewCalls = 0;
  let realCalls = 0;
  let artifactWrites = 0;
  let librarySaves = 0;

  const server = createAppServer({
    service: {
      generateLesson: async () => {
        legacyCalls += 1;
        throw new Error("legacy service should not be called for episode real mode");
      }
    },
    serviceEpisodePreview: {
      generateLesson: async () => {
        previewCalls += 1;
        throw new Error("deterministic preview service should not run for episode real mode");
      }
    },
    serviceEpisodePreviewReal: {
      generateLesson: async (options) => {
        realCalls += 1;
        // Mock implementation that returns a valid episode_v1 podcast_drill structure
        return {
          status: "ok",
          requestId: "test-real-request",
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              format: "podcast_drill",
              episode_type: "shadowing_marathon",
              sections: [
                { id: "s1", type: "setup", steps: [] },
                { id: "s2", type: "phrase_warmup", steps: [] },
                { id: "s3", type: "sentence_build", steps: [] },
                { id: "s4", type: "controlled_variation", steps: [] },
                { id: "s5", type: "mini_dialogue", steps: [] },
                { id: "s6", type: "final_natural_pass", steps: [] }
              ],
              speakerMap: {},
              steps: []
            },
            playbackInstances: [],
            synthesisPlan: null
          },
          validationMeta: {
            generationPath: "episode_podcast_drill_real",
            episodeGenerationMode: "real"
          }
        };
      }
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      writeArtifacts: async () => {
        artifactWrites += 1;
        throw new Error("artifact writes should not run for episode transcript mode");
      },
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    generateAudioPackage: async () => {
      throw new Error("audio generation must not run for episode transcript mode");
    },
    libraryStore: {
      saveLessonPackage: async () => {
        librarySaves += 1;
        return { lessonId: "episode-lib-real", savedAt: new Date().toISOString() };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        topic: "weekend plans",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "real"
      }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
    assert.equal(parsed.generationResult.episode.formatVersion, "episode_v1");
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.generationResult.episode, "episodeType"), false);
    assert.equal(Array.isArray(parsed.generationResult.episode.sections), true);
    assert.equal(parsed.generationResult.episode.sections.length, 6);
    assert.equal(parsed.validationMeta.generationPath, "episode_podcast_drill_real");
    assert.equal(parsed.validationMeta.episodeGenerationMode, "real");
    assert.equal(parsed.audio, undefined);
    assert.equal(parsed.script, undefined);
    assert.equal(parsed.sync, undefined);
    assert.equal(legacyCalls, 0);
    assert.equal(previewCalls, 0);
    assert.equal(artifactWrites, 0);
    assert.equal(librarySaves, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (typeof previousGenerationMode === "undefined") {
      delete process.env.GENERATION_MODE;
    } else {
      process.env.GENERATION_MODE = previousGenerationMode;
    }
  }
});

test("episode real mode preserves audio and sync metadata when service provides them", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "episode-real-media-"));
  const artifactDir = path.join(tempDir, "artifacts");
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(path.join(artifactDir, "lesson.mp3"), Buffer.from([1, 2, 3]));
  fs.writeFileSync(path.join(artifactDir, "lesson.txt"), "speaker_female_ja: 旅行", "utf8");

  const savedPackages = [];
  const server = createAppServer({
    serviceEpisodePreviewReal: {
      generateLesson: async () => ({
        status: "ok",
        requestId: "test-real-with-audio",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "real",
        generationResult: {
          kind: "episode_v1_podcast_drill_real",
          formatVersion: "episode_v1",
          episode: {
            formatVersion: "episode_v1",
            format: "podcast_drill",
            episode_type: "shadowing_marathon",
            sections: [
              { id: "s1", type: "setup", steps: [] },
              { id: "s2", type: "phrase_warmup", steps: [] },
              { id: "s3", type: "sentence_build", steps: [] },
              { id: "s4", type: "controlled_variation", steps: [] },
              { id: "s5", type: "mini_dialogue", steps: [] },
              { id: "s6", type: "final_natural_pass", steps: [] }
            ],
            speakerMap: {},
            steps: []
          },
          playbackInstances: [],
          synthesisPlan: null
        },
        audio: {
          src: "/artifacts/test-real-with-audio/lesson.mp3",
          downloadName: "lesson.mp3"
        },
        script: {
          src: "/artifacts/test-real-with-audio/lesson.txt",
          downloadName: "lesson.txt"
        },
        sync: {
          sampleRate: 24000,
          durationMs: 1200,
          instances: [{ sourceSegmentId: "s1" }]
        },
        diagnostics: {
          generationMode: "mock",
          speechMode: "mock",
          provider: "mock",
          mp3DurationMs: 1200,
          syncDurationMs: 1200,
          durationDeltaMs: 0
        },
        validationMeta: {
          generationPath: "episode_podcast_drill_real",
          episodeGenerationMode: "real"
        }
      })
    },
    serviceEpisodePreview: {
      generateLesson: async () => {
        throw new Error("deterministic preview service should not run for episode real mode");
      }
    },
    service: {
      generateLesson: async () => {
        throw new Error("legacy service should not be called for episode real mode");
      }
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 }),
      getArtifactPaths: () => ({
        mp3Path: path.join(artifactDir, "lesson.mp3"),
        scriptPath: path.join(artifactDir, "lesson.txt")
      }),
      removeRequestArtifacts: async () => null,
      statArtifact: async () => {
        throw new Error("not needed");
      }
    },
    libraryStore: {
      saveLessonPackage: async (pkg) => {
        savedPackages.push(pkg);
        return { lessonId: "episode-real-lib-1", savedAt: new Date().toISOString() };
      },
      listLessons: async () => [],
      readLesson: async () => {
        throw new Error("not needed");
      },
      deleteLesson: async () => ({ lessonId: "x" })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        topic: "weekend plans",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "real"
      }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
    assert.equal(parsed.audio.src, "/artifacts/test-real-with-audio/lesson.mp3");
    assert.equal(parsed.script.src, "/artifacts/test-real-with-audio/lesson.txt");
    assert.equal(parsed.sync.sampleRate, 24000);
    assert.equal(Array.isArray(parsed.sync.instances), true);
    assert.equal(parsed.sync.instances.length, 1);
    assert.equal(savedPackages.length, 1);
    assert.equal(savedPackages[0].storageKind, "episode_real_package");
    assert.ok(savedPackages[0].generationResult);
    assert.ok(savedPackages[0].sync);
    assert.ok(Buffer.isBuffer(savedPackages[0].audioBuffer));
    assert.equal(savedPackages[0].scriptText, "speaker_female_ja: 旅行");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("episode real mode returns clear error when Pass 1 fails", async () => {
  const realService = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: buildEpisodeRoleOptions(),
      podcastDrillPass1Generator: {
        generatePass1: async () => ({
          ok: false,
          errorCode: "PODCAST_DRILL_PASS1_INVALID_JSON",
          diagnostics: ["PODCAST_DRILL_PASS1_INVALID_JSON"]
        })
      }
    }
  );

  const server = createAppServer({
    serviceEpisodePreviewReal: realService,
    generateAudioPackage: async () => {
      throw new Error("audio generation must not run for podcast drill transcript errors");
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        topic: "weekend plans",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "real"
      }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 422);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.ok(parsed.errorCodes.includes("PODCAST_DRILL_PASS1_INVALID_JSON"));
    assert.equal(parsed.validationMeta.episodeGenerationMode, "real");
    assert.equal(parsed.validationMeta.podcastDrillRealError.stage, "pass1_generation");
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
    assert.equal(parsed.generationResult.episode, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("episode real mode returns clear error when Pass 2 validation fails and preserves warnings", async () => {
  const realService = createGenerateLessonService(
    { GENERATION_MODE: "mock" },
    {
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: buildEpisodeRoleOptions(),
      podcastDrillPass1Generator: {
        generatePass1: async () => ({
          ok: true,
          pass1Result: {
            topic: "weekend plans",
            grammarFocus: null,
            learnerBoundary: {
              boundaryText: null,
              bannedConcepts: []
            },
            dialogueLines: ["今日は何をしますか。"],
            anchorVocabulary: ["今日"],
            anchorGrammar: ["～ます"],
            diagnostics: ["pass1_ok"],
            warnings: ["PASS1_WARNING_TEST"]
          }
        })
      },
      podcastDrillPass2Assembler: {
        assemblePass2Episode: () => ({
          ok: false,
          errorCode: "PODCAST_DRILL_PASS2_EPISODE_INVALID",
          diagnostics: ["/sections must have required shape"]
        })
      }
    }
  );

  const server = createAppServer({
    serviceEpisodePreviewReal: realService,
    generateAudioPackage: async () => {
      throw new Error("audio generation must not run for podcast drill transcript errors");
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({
        topic: "weekend plans",
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: "real"
      }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 422);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.ok(parsed.errorCodes.includes("PODCAST_DRILL_PASS2_EPISODE_INVALID"));
    assert.equal(parsed.validationMeta.episodeGenerationMode, "real");
    assert.equal(parsed.validationMeta.podcastDrillRealError.stage, "pass2_assembly");
    assert.deepEqual(parsed.validationMeta.warningCodes, ["PASS1_WARNING_TEST"]);
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
    assert.equal(parsed.audio, undefined);
    assert.equal(parsed.script, undefined);
    assert.equal(parsed.sync, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server rejects unsupported episode opt-in combinations with 400", async () => {
  let legacyCalls = 0;
  let previewCalls = 0;

  const server = createAppServer({
    service: {
      generateLesson: async () => {
        legacyCalls += 1;
        throw new Error("legacy service should not be called for invalid mode");
      }
    },
    serviceEpisodePreview: {
      generateLesson: async () => {
        previewCalls += 1;
        throw new Error("preview service should not be called for invalid mode");
      }
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    },
    libraryStore: {
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const invalidBodies = [
      { topic: "週末", formatVersion: "episode_v1" },
      { topic: "週末", episodeType: "podcast_drill" },
      { topic: "週末", formatVersion: "episode_v2", episodeType: "podcast_drill" },
      { topic: "週末", formatVersion: "episode_v1", episodeType: "shadowing" },
      { topic: "週末", formatVersion: "episode_v1", episodeType: "podcast_drill", episodeGenerationMode: "future" }
    ];

    for (const body of invalidBodies) {
      const res = await httpRequest(
        port,
        "POST",
        "/api/generate-lesson",
        JSON.stringify(body),
        { "Content-Type": "application/json; charset=utf-8" }
      );

      assert.equal(res.statusCode, 400);
      const parsed = JSON.parse(res.body);
      assert.equal(parsed.status, "error");
      assert.equal(parsed.retryable, false);
      assert.ok(Array.isArray(parsed.errorCodes));
      assert.ok(parsed.errorCodes.includes("UNSUPPORTED_GENERATION_MODE"));
    }

    assert.equal(legacyCalls, 0);
    assert.equal(previewCalls, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server auto-saves successful canonical episode generation to library", async () => {
  const savedPackages = [];

  const mockLibraryStore = {
    saveLessonPackage: async (pkg) => {
      savedPackages.push(pkg);
      return { lessonId: "test-lesson-id", savedAt: new Date().toISOString() };
    }
  };

  const server = createAppServer({
    libraryStore: mockLibraryStore,
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: Test",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 60 }
          },
          diagnostics: {
            generationMode: "mock",
            speechMode: "transcript_only",
            provider: "transcript_only"
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(savedPackages.length, 1, "Library save should be called once");

    const saved = savedPackages[0];
    assert.equal(saved.formatVersion, "episode_v1");
    assert.equal(saved.episodeType, "podcast_drill");
    assert.equal(saved.storageKind, "episode_scaffold_preview");
    assert.ok(saved.generationResult, "Package must include generationResult");
    assert.ok(saved.settings, "Package must include settings");
    assert.ok(saved.diagnostics, "Package must include diagnostics");
    assert.ok(saved.validationMeta, "Package must include validationMeta");
    assert.equal(saved.requestId, "test-request-id", "Package must include requestId");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns canonical episode response with auto-save", async () => {
  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        return { lessonId: "test-lesson-id", savedAt: new Date().toISOString() };
      }
    },
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: Test",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 60 }
          },
          diagnostics: {
            generationMode: "mock",
            speechMode: "transcript_only",
            provider: "transcript_only"
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);

    assert.equal(parsed.status, "ok");
    assert.ok(parsed.requestId);
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.ok(parsed.generationResult);
    assert.equal(parsed.generationResult.kind, "episode_v1_podcast_drill_real");
    assert.ok(parsed.diagnostics);
    assert.ok(parsed.validationMeta);

    assert.equal(parsed.diagnostics.generationMode, "mock");
    assert.equal(parsed.diagnostics.speechMode, "transcript_only");
    assert.ok(!parsed.diagnostics.apiKey, "API keys should not be in response");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server generation succeeds even if canonical library save fails", async () => {
  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        throw new Error("Intentional library save failure for testing");
      }
    },
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: Test",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 60 }
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    // Generation should still succeed even if library save fails
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.ok(parsed.generationResult);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("library save receives sanitized diagnostics from response", async () => {
  const savedPackages = [];

  const mockLibraryStore = {
    saveLessonPackage: async (pkg) => {
      savedPackages.push(pkg);
      return { lessonId: "test-lesson-id", savedAt: new Date().toISOString() };
    }
  };

  const server = createAppServer({
    libraryStore: mockLibraryStore,
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    },
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Test",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `topic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 60 }
          },
          diagnostics: {
            generationMode: "mock",
            speechMode: "mock",
            provider: "mock",
            playbackInstanceCount: 0,
            uniqueSynthesisRequestCount: 0,
            mp3DurationMs: 0,
            syncDurationMs: 0,
            durationDeltaMs: 0
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    );

    assert.equal(res.statusCode, 200);
    assert.equal(savedPackages.length, 1);

    const saved = savedPackages[0];
    // Verify only safe diagnostics fields are in the package
    assert.equal(saved.diagnostics.generationMode, "mock");
    assert.equal(saved.diagnostics.speechMode, "mock");
    assert.equal(saved.diagnostics.provider, "mock");
    assert.ok(Number.isFinite(saved.diagnostics.playbackInstanceCount));
    assert.ok(Number.isFinite(saved.diagnostics.uniqueSynthesisRequestCount));
    assert.ok(Number.isFinite(saved.diagnostics.mp3DurationMs));
    assert.ok(Number.isFinite(saved.diagnostics.syncDurationMs));
    assert.ok(Number.isFinite(saved.diagnostics.durationDeltaMs));

    // Response diagnostics should NOT include secret-like fields
    assert.ok(!saved.diagnostics.apiKey);
    assert.ok(!saved.diagnostics.azureSubscriptionKey);
    assert.ok(!saved.diagnostics.endpoint);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server waits for canonical library save resolution before sending success response", async () => {
  const saveStarted = createDeferred();
  const saveDeferred = createDeferred();

  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        saveStarted.resolve();
        return saveDeferred.promise;
      }
    },
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: Test",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 60 }
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    let completed = false;
    const pendingResponse = httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    ).then((res) => {
      completed = true;
      return res;
    });

    await saveStarted.promise;
    await Promise.resolve();
    assert.equal(completed, false, "response should wait for awaited library save");

    saveDeferred.resolve({ lessonId: "test-lesson-id", savedAt: new Date().toISOString() });
    const res = await pendingResponse;
    assert.equal(res.statusCode, 200);

    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.ok(parsed.generationResult);
    assert.ok(parsed.validationMeta);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server waits for canonical library save rejection and still returns success", async () => {
  const saveStarted = createDeferred();
  const saveDeferred = createDeferred();

  const server = createAppServer({
    libraryStore: {
      saveLessonPackage: async () => {
        saveStarted.resolve();
        return saveDeferred.promise;
      }
    },
    serviceEpisodePreviewReal: {
      generateLesson: async ({ topic, formatVersion, episodeType, episodeGenerationMode }) => {
        return {
          status: "ok",
          requestId: "test-request-id",
          formatVersion,
          episodeType,
          episodeGenerationMode,
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion,
            episode: {
              formatVersion,
              episodeType,
              title: "Podcast Drill: Test",
              topic,
              language: "ja",
              learnerBoundary: { boundaryText: null, bannedConcepts: [], grammarFocus: null },
              speakerMap: { narrator_en: null, speaker_male_ja: null, speaker_female_ja: null },
              sections: [],
              generationWarnings: []
            },
            playbackSteps: [],
            playbackInstances: [],
            synthesisPlan: { synthesisRequests: [], instanceToSynthesis: [] },
            diagnostics: { playbackStepCount: 0, playbackInstanceCount: 0, uniqueSynthesisRequestCount: 0 }
          },
          validationMeta: {
            requestedTopic: topic,
            promptTopicLine: `requestedTopic: ${topic}`,
            repairApplied: false,
            errorCodes: [],
            settings: { targetDurationSec: 60 }
          },
          userMessage: "ok"
        };
      }
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    let completed = false;
    const pendingResponse = httpRequest(
      port,
      "POST",
      "/api/generate-lesson",
      JSON.stringify({ topic: "test topic" }),
      { "Content-Type": "application/json; charset=utf-8" }
    ).then((res) => {
      completed = true;
      return res;
    });

    await saveStarted.promise;
    await Promise.resolve();
    assert.equal(completed, false, "response should wait until save reject is observed");

    const error = new Error("Intentional deferred save failure");
    error.code = "LIBRARY_LESSON_SAVE_FAILED";
    saveDeferred.reject(error);

    const res = await pendingResponse;
    assert.equal(res.statusCode, 200);

    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.equal(parsed.episodeGenerationMode, "real");
    assert.ok(parsed.generationResult);
    assert.ok(parsed.validationMeta);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server lists saved lessons from library store", async () => {
  const mockLessons = [
    {
      lessonId: "11111111-1111-1111-1111-111111111111",
      title: "Weekend plans",
      topic: "週末",
      savedAt: "2026-06-11T12:00:00.000Z"
    }
  ];

  const server = createAppServer({
    libraryStore: {
      listLessons: async () => mockLessons,
      readLesson: async () => {
        throw new Error("not used");
      },
      deleteLesson: async () => {
        throw new Error("not used");
      },
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/api/library/lessons");
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.deepEqual(parsed.lessons, mockLessons);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns library lesson detail by lessonId", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return {
          lessonId,
          lesson: { title: "Saved", topic: "旅行", language: "ja", sections: [], generationWarnings: [] },
          sync: { sampleRate: 24000, durationMs: 1000, instances: [] },
          scriptText: "script text",
          audioBuffer: Buffer.from([1, 2, 3]),
          audioByteLength: 3,
          metadata: { lessonId, generationRequestId: "req-1", savedAt: "2026-06-11T12:00:00.000Z" },
          settings: { targetDurationSec: 300 },
          diagnostics: { generationMode: "mock", speechMode: "mock" },
          validationMeta: { repairApplied: false, errorCodes: [] }
        };
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "11111111-1111-1111-1111-111111111111";

  try {
    const res = await httpRequest(port, "GET", `/api/library/lessons/${lessonId}`);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(seenLessonId, lessonId);
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(parsed.scriptText, "script text");
    assert.equal(parsed.audio.byteLength, 3);
    assert.equal(parsed.audio.contentType, "audio/mpeg");
    assert.equal(parsed.audio.base64, "AQID");
    assert.ok(parsed.lesson);
    assert.ok(parsed.sync);
    assert.ok(parsed.metadata);
    assert.ok(parsed.settings);
    assert.ok(parsed.diagnostics);
    assert.ok(parsed.validationMeta);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns episode preview library detail without legacy audio/script/sync fields", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return {
          lessonId,
          storageKind: "episode_scaffold_preview",
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          generationResult: {
            kind: "episode_v1_scaffolding",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              episodeType: "podcast_drill",
              title: "Podcast Drill: Travel",
              topic: "travel",
              language: "ja",
              sections: []
            }
          },
          metadata: { lessonId, generationRequestId: "req-episode-1", storageKind: "episode_scaffold_preview" },
          settings: { targetDurationSec: 300 },
          diagnostics: { generationMode: "mock" },
          validationMeta: { repairApplied: false, errorCodes: [] }
        };
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "11111111-1111-1111-1111-111111111111";

  try {
    const res = await httpRequest(port, "GET", `/api/library/lessons/${lessonId}`);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(seenLessonId, lessonId);
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.ok(parsed.generationResult);
    assert.equal(parsed.audio, undefined);
    assert.equal(parsed.scriptText, undefined);
    assert.equal(parsed.sync, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns episode real library detail with media and sync fields", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return {
          lessonId,
          storageKind: "episode_real_package",
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          generationResult: {
            kind: "episode_v1_podcast_drill_real",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              episodeType: "podcast_drill",
              title: "Podcast Drill: Travel",
              topic: "travel",
              language: "ja",
              sections: []
            }
          },
          sync: {
            sampleRate: 24000,
            durationMs: 1200,
            instances: [{
              sourceStepId: "step-1",
              startMs: 0,
              speechEndMs: 900,
              endMs: 1200,
              requestedPauseAfterMs: 300,
              actualPauseAfterMs: 300
            }]
          },
          scriptText: "speaker_female_ja: 旅行",
          audioBuffer: Buffer.from([1, 2, 3]),
          audioByteLength: 3,
          metadata: { lessonId, generationRequestId: "req-episode-real-1", storageKind: "episode_real_package" },
          settings: { targetDurationSec: 300 },
          diagnostics: { generationMode: "real", speechMode: "mock" },
          validationMeta: { repairApplied: false, errorCodes: [] }
        };
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "22222222-2222-2222-2222-222222222222";

  try {
    const res = await httpRequest(port, "GET", `/api/library/lessons/${lessonId}`);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(seenLessonId, lessonId);
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(parsed.formatVersion, "episode_v1");
    assert.equal(parsed.episodeType, "podcast_drill");
    assert.ok(parsed.generationResult);
    assert.ok(parsed.sync);
    assert.equal(parsed.sync.instances[0].requestedPauseAfterMs, 300);
    assert.equal(parsed.sync.instances[0].actualPauseAfterMs, 300);
    assert.equal(parsed.scriptText, "speaker_female_ja: 旅行");
    assert.ok(parsed.audio);
    assert.equal(parsed.audio.byteLength, 3);
    assert.equal(parsed.audio.base64, "AQID");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server deletes library lesson by lessonId", async () => {
  let seenLessonId = null;
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async () => {
        throw new Error("not used");
      },
      deleteLesson: async (lessonId) => {
        seenLessonId = lessonId;
        return { lessonId };
      },
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const lessonId = "11111111-1111-1111-1111-111111111111";

  try {
    const res = await httpRequest(port, "DELETE", `/api/library/lessons/${lessonId}`);
    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.lessonId, lessonId);
    assert.equal(seenLessonId, lessonId);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns 404 for missing library lesson detail", async () => {
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async () => {
        const error = new Error("missing");
        error.code = "LIBRARY_LESSON_NOT_FOUND";
        throw error;
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/api/library/lessons/11111111-1111-1111-1111-111111111111");
    assert.equal(res.statusCode, 404);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("LIBRARY_LESSON_NOT_FOUND"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("server returns 400 for invalid library lessonId", async () => {
  const server = createAppServer({
    libraryStore: {
      listLessons: async () => [],
      readLesson: async () => {
        const error = new Error("invalid");
        error.code = "LIBRARY_INVALID_LESSON_ID";
        throw error;
      },
      deleteLesson: async () => ({ lessonId: "x" }),
      saveLessonPackage: async () => ({ lessonId: "x", savedAt: new Date().toISOString() })
    },
    artifactStore: {
      cleanupExpiredArtifacts: async () => ({ ok: true, removedCount: 0, ttlMs: 1000 })
    }
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;

  try {
    const res = await httpRequest(port, "GET", "/api/library/lessons/not-a-uuid");
    assert.equal(res.statusCode, 400);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, "error");
    assert.equal(parsed.retryable, false);
    assert.ok(parsed.errorCodes.includes("LIBRARY_INVALID_LESSON_ID"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
