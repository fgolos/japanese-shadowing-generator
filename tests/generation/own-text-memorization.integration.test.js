"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { createAppServer } = require("../../server/index");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createConfiguredPlannedEpisodeRuntime } = require("../../server/generation/plannedEpisodeRuntime");
const { createPlannedGenerationExecutor } = require("../../server/generation/plannedGenerationExecutor");
const { createPlannedEpisodeGenerationOrchestrator } = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { generatePodcastDrillAudioPackage } = require("../../server/generation/generatePodcastDrillAudioPackage");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const { buildOwnTextPlanRevision } = require("../../server/generation/ownTextMemorizationCompiler");

const SYNTHESIS_OPTIONS = {
  defaults: {
    locale: "ja-JP",
    outputFormat: "riff-24khz-16bit-mono-pcm",
    synthesisSettingsVersion: 1
  },
  roleVoiceMap: {
    narrator_en: { voice: "en-US-JennyNeural", locale: "en-US" },
    narrator_ru: { voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" },
    speaker_male_ja: { voice: "ja-JP-KeitaNeural" },
    speaker_female_ja: { voice: "ja-JP-NanamiNeural" }
  }
};

const ORIGINAL_ISSUE_129_TEXT = "私が一番欲しい物\n\n"
  + "私が今一番欲しい物はドラえもんの「どこでもドア」です。\n"
  + "日本が大好きですが、リトアニアからとても遠いです。\n"
  + "それに、飛行機のチケットは高いです。\n\n"
  + "このドアがあったら、毎日日本へ行くことができます。\n"
  + "仕事が終わったら、京都に行って、そこで晩ご飯を食べたいです。\n"
  + "暇な時間が一時間だけでも、日本人の友だちと会うことができます。\n\n"
  + "日本人とたくさん話したいです。\n"
  + "そうしたら、日本語も上手になると思います。";

const ORIGINAL_MEANINGS = {
  S1: "Сейчас больше всего я хочу дверь куда угодно из Дораэмона.",
  S2: "Я очень люблю Японию, но Литва находится очень далеко.",
  S3: "Кроме того, билеты на самолёт дорогие.",
  S4: "Если бы у меня была эта дверь, я мог бы ездить в Японию каждый день.",
  S5: "После работы я хочу поехать в Киото и поужинать там.",
  S6: "Даже если у меня будет только час свободного времени, я смогу встретиться с японскими друзьями.",
  S7: "Я хочу много разговаривать с японцами.",
  S8: "Тогда, думаю, мой японский тоже станет лучше."
};

function isExecutableAvailable(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return !result.error && result.status === 0;
}

function httpRequest(port, method, route, body) {
  return new Promise((resolve, reject) => {
    const request = require("node:http").request({
      host: "127.0.0.1",
      port,
      path: route,
      method,
      headers: typeof body === "string" ? { "Content-Type": "application/json" } : {}
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        statusCode: response.statusCode,
        body: Buffer.concat(chunks).toString("utf8")
      }));
    });
    request.on("error", reject);
    if (typeof body !== "undefined") request.write(body);
    request.end();
  });
}

function makeRequest(source, titleMode, meanings, hints) {
  const title = titleMode === "first_block" ? source.split(/\r?\n\r?\n/u)[0].trim() : "";
  const confirmation = { titleMode, title, meanings, hints };
  return {
    input: { text: source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: {
      confirmed: true,
      ...confirmation,
      sourceRevision: buildOwnTextPlanRevision({ source, ...confirmation })
    }
  };
}

function createServerOptions(artifactRoot, libraryRoot, synthRequests, plannerCalls, rubyCalls) {
  const artifactStore = createArtifactStore({ artifactRoot });
  const libraryStore = createLibraryStore({ libraryRoot });
  const planner = {
    async planEpisode() {
      plannerCalls.count += 1;
      throw new Error("Own-text generation must not invoke the planner.");
    }
  };
  const generationService = createGenerateLessonService(
    { GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    {
      adapter: { mode: "mock" },
      episodeMode: "podcast_drill_real",
      episodeSynthesisOptions: SYNTHESIS_OPTIONS,
      rubyAnnotator: async (scaffolding) => {
        rubyCalls.count += 1;
        return scaffolding;
      },
      artifactStore,
      podcastDrillAudioGenerator: (scaffolding, options) => generatePodcastDrillAudioPackage(scaffolding, {
        ...options,
        ffmpegPath: "ffmpeg",
        ffprobePath: "ffprobe",
        synthesize: async (request) => {
          synthRequests.push({ ...request });
          return synthesizeMockSpeechWav(request);
        }
      })
    }
  );
  const executor = createPlannedGenerationExecutor({ generationService });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({ planner, executor });
  const plannedEpisodeRuntime = createConfiguredPlannedEpisodeRuntime({
    env: { EPISODE_PLANNER_MODE: "ai" },
    generationService,
    planner,
    executor,
    orchestrator
  });

  return {
    episodeGenerationService: generationService,
    artifactStore,
    libraryStore,
    plannedEpisodeRuntime
  };
}

async function withGenerationServer(run) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "own-text-e2e-"));
  const artifactRoot = path.join(base, "artifacts");
  const libraryRoot = path.join(base, "library");
  await fsp.mkdir(artifactRoot, { recursive: true });
  await fsp.mkdir(libraryRoot, { recursive: true });
  const synthRequests = [];
  const plannerCalls = { count: 0 };
  const rubyCalls = { count: 0 };
  const server = createAppServer(createServerOptions(artifactRoot, libraryRoot, synthRequests, plannerCalls, rubyCalls));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run({ server, artifactRoot, libraryRoot, synthRequests, plannerCalls, rubyCalls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("own-text original and no-title episodes synthesize, assemble, persist, reload, and play offline", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe not available in PATH");
    return;
  }

  await withGenerationServer(async ({ server, artifactRoot, synthRequests, plannerCalls, rubyCalls }) => {
    const port = server.address().port;
    const cases = [
      {
        source: ORIGINAL_ISSUE_129_TEXT,
        titleMode: "first_block",
        meanings: ORIGINAL_MEANINGS,
        hints: { P1: "私が今", P2: "このドア", P3: "日本人" },
        expectedSentences: [
          "私が今一番欲しい物はドラえもんの「どこでもドア」です。",
          "日本が大好きですが、リトアニアからとても遠いです。",
          "それに、飛行機のチケットは高いです。",
          "このドアがあったら、毎日日本へ行くことができます。",
          "仕事が終わったら、京都に行って、そこで晩ご飯を食べたいです。",
          "暇な時間が一時間だけでも、日本人の友だちと会うことができます。",
          "日本人とたくさん話したいです。",
          "そうしたら、日本語も上手になると思います。"
        ]
      },
      {
        source: "\n京都へ行きます。\n\n週末は本を読みます。\n",
        titleMode: "none",
        meanings: { S1: "Я поеду в Киото.", S2: "По выходным я читаю книги." },
        hints: { P1: "京都へ", P2: "週末" },
        expectedSentences: ["京都へ行きます。", "週末は本を読みます。"]
      }
    ];

    const savedLessonIds = [];
    for (const item of cases) {
      synthRequests.length = 0;
      const request = makeRequest(item.source, item.titleMode, item.meanings, item.hints);
      const response = await httpRequest(port, "POST", "/api/generate-episode", JSON.stringify(request));
      assert.equal(response.statusCode, 200, response.body);
      const payload = JSON.parse(response.body);
      assert.equal(payload.status, "ok", JSON.stringify(payload));
      assert.equal(payload.audio && payload.audio.src, `/artifacts/${payload.requestId}/lesson.mp3`);
      assert.equal(plannerCalls.count, 0, "source-bound own text bypasses the universal planner");
      assert.equal(rubyCalls.count, 0, "source-bound Japanese is not rewritten or annotated by a model");

      const episode = payload.generationResult.episode;
      assert.equal(episode.episode_type, "own_text_memorization");
      assert.equal(episode.ownTextMemorization.source, item.source);
      assert.deepEqual(episode.ownTextMemorization.sentences.map((sentence) => sentence.text), item.expectedSentences);
      assert.ok(fs.existsSync(path.join(artifactRoot, payload.requestId, "lesson.mp3")));
      assert.ok(fs.statSync(path.join(artifactRoot, payload.requestId, "lesson.mp3")).size > 0);

      for (const sentence of item.expectedSentences) {
        assert.ok(
          synthRequests.some((requestItem) => requestItem.text === sentence),
          `the exact source sentence reached mock synthesis: ${sentence}`
        );
      }
      assert.ok(synthRequests.every((requestItem) => requestItem.text.trim().length > 0));
      assert.ok(synthRequests.filter((requestItem) => /[\u3040-\u30ff\u4e00-\u9fff]/u.test(requestItem.text))
        .every((requestItem) => requestItem.voice === "ja-JP-NanamiNeural"));
      assert.ok(synthRequests.filter((requestItem) => /[\u0400-\u04ff]/u.test(requestItem.text))
        .every((requestItem) => requestItem.voice === "ru-RU-SvetlanaNeural"));

      const listResponse = await httpRequest(port, "GET", "/api/library/lessons");
      const lessons = JSON.parse(listResponse.body).lessons;
      const saved = lessons[0];
      assert.ok(saved && saved.lessonId);
      savedLessonIds.push(saved.lessonId);

      const lessonResponse = await httpRequest(
        port,
        "GET",
        `/api/library/lessons/${encodeURIComponent(saved.lessonId)}`
      );
      assert.equal(lessonResponse.statusCode, 200, lessonResponse.body);
      const reopened = JSON.parse(lessonResponse.body);
      assert.equal(reopened.status, "ok");
      assert.equal(reopened.generationResult.episode.episode_type, "own_text_memorization");
      assert.equal(reopened.generationResult.episode.ownTextMemorization.source, item.source);
      assert.ok(reopened.audio.base64.length > 0);
      assert.equal(reopened.sync.instances.length, episode.sections.flatMap((section) => section.steps).length);

      const sourceInputsResponse = await httpRequest(
        port,
        "GET",
        `/api/library/lessons/${encodeURIComponent(saved.lessonId)}/source-inputs`
      );
      const sourceInputs = JSON.parse(sourceInputsResponse.body).sourceInputs;
      assert.equal(sourceInputs.input.text, item.source);
      assert.deepEqual(sourceInputs.ownTextConfirmation.hints, item.hints);
      assert.equal(sourceInputs.ownTextConfirmation.title, item.titleMode === "none" ? "" : "私が一番欲しい物");

      const playResponse = await httpRequest(
        port,
        "POST",
        `/api/library/lessons/${encodeURIComponent(saved.lessonId)}/play`,
        ""
      );
      assert.equal(JSON.parse(playResponse.body).status, "ok");

      const performanceStep = episode.sections[4].steps[0];
      const performanceTiming = reopened.sync.instances.find((instance) => instance.sourceStepId === performanceStep.id);
      assert.ok(performanceTiming, "full-performance timing survives the library reload");
      if (item.titleMode === "none") {
        assert.equal(performanceTiming.startSample, performanceTiming.speechEndSample);
        assert.equal(
          performanceTiming.endSample - performanceTiming.startSample,
          90 * 24000,
          JSON.stringify(performanceTiming)
        );
        assert.equal(synthRequests.some((requestItem) => requestItem.text === ""), false);
      } else {
        assert.ok(performanceTiming.startSample < performanceTiming.speechEndSample);
        assert.equal(performanceTiming.endSample - performanceTiming.speechEndSample, 90 * 24000);
      }
    }

    assert.equal(savedLessonIds.length, 2);

    synthRequests.length = 0;
    const invalidBoundary = await httpRequest(port, "POST", "/api/generate-episode", JSON.stringify(
      makeRequest("京都へ行きます", "none", { S1: "Я поеду в Киото." }, { P1: "京都へ" })
    ));
    const invalidPayload = JSON.parse(invalidBoundary.body);
    assert.equal(invalidPayload.status, "error");
    assert.ok(invalidPayload.errorCodes.includes("OWN_TEXT_BOUNDARY_AMBIGUOUS"));
    assert.equal(synthRequests.length, 0, "invalid boundaries are rejected before mock TTS");

    const longSource = Array.from({ length: 25 }, () => "京都へ行きます。").join("");
    const longMeanings = {};
    for (let index = 1; index <= 25; index += 1) {
      longMeanings["S" + index] = "Я поеду в Киото.";
    }
    const oversized = await httpRequest(port, "POST", "/api/generate-episode", JSON.stringify(
      makeRequest(longSource, "none", longMeanings, { P1: "京都へ" })
    ));
    const oversizedPayload = JSON.parse(oversized.body);
    assert.equal(oversizedPayload.status, "error");
    assert.ok(oversizedPayload.errorCodes.includes("OWN_TEXT_EPISODE_TOO_LONG"));
    assert.equal(synthRequests.length, 0, "over-budget content is rejected before mock TTS");
  });
});
