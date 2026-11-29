"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { createAppServer } = require("../../server/index");
const { createGenerateLessonService } = require("../../server/generation/generateLessonService");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { createBackup, verifySnapshot, restoreSnapshot } = require("../../server/libraryBackup");
const { createConfiguredPlannedEpisodeRuntime } = require("../../server/generation/plannedEpisodeRuntime");
const { createPlannedGenerationExecutor } = require("../../server/generation/plannedGenerationExecutor");
const { createPlannedEpisodeGenerationOrchestrator } = require("../../server/generation/plannedEpisodeGenerationOrchestrator");
const { generatePodcastDrillAudioPackage } = require("../../server/generation/generatePodcastDrillAudioPackage");
const { buildPlaybackStepsFromEpisode } = require("../../server/generation/episodePlaybackStepAdapter");
const { expandEpisodePlaybackInstances } = require("../../server/generation/episodePlaybackInstanceExpander");
const { buildEpisodeSynthesisPlan } = require("../../server/generation/episodeSynthesisPlanner");
const { synthesizeMockSpeechWav } = require("../../server/generation/mockSpeechSynthesizer");
const {
  buildOwnTextPlanRevision,
  compileOwnTextMemorization
} = require("../../server/generation/ownTextMemorizationCompiler");
const { createPcmWavBuffer } = require("../../server/generation/wavUtils");
const { FIXED_WAV_PCM_FORMAT } = require("../../server/generation/audioFormat");
const { DEFAULT_MP3_DURATION_TOLERANCE_MS } = require("../../server/generation/mp3Config");
const { createApprovalStore } = require("../../server/publication/approvalStore");
const { approveEpisode, exportPackage } = require("../../server/publication/publicationPackage");
const publisher = require("../../scripts/cloud-publish");
const { startMockSupabase } = require("./support/mockSupabase");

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

function synthesizeTimedSpeechWav(durationMs) {
  const sampleCount = durationMs * FIXED_WAV_PCM_FORMAT.sampleRate / 1000;
  const pcm = Buffer.alloc(sampleCount * FIXED_WAV_PCM_FORMAT.blockAlign);
  for (let index = 0; index < sampleCount; index += 1) {
    pcm.writeInt16LE(1200, index * FIXED_WAV_PCM_FORMAT.blockAlign);
  }
  return createPcmWavBuffer(pcm);
}

function isExecutableAvailable(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return !result.error && result.status === 0;
}

function probeMp3DurationMs(filePath) {
  const result = spawnSync("ffprobe", [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "json",
    filePath
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const durationSec = Number(JSON.parse(result.stdout).format.duration);
  assert.ok(Number.isFinite(durationSec) && durationSec > 0, "ffprobe returns a positive MP3 duration");
  return durationSec * 1000;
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

function httpBufferRequest(port, route) {
  return new Promise((resolve, reject) => {
    const request = require("node:http").request({
      host: "127.0.0.1",
      port,
      path: route,
      method: "GET"
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        statusCode: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks)
      }));
    });
    request.on("error", reject);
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

function createServerOptions(artifactRoot, libraryRoot, synthRequests, plannerCalls, rubyCalls, failures) {
  const artifactStore = createArtifactStore({ artifactRoot });
  const libraryStore = createLibraryStore({ libraryRoot });
  const replaceLessonPackage = libraryStore.replaceLessonPackage;
  libraryStore.replaceLessonPackage = async (...args) => {
    if (failures.save) throw new Error("Injected library save failure");
    return replaceLessonPackage(...args);
  };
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
          if (failures.synthesis) throw new Error("Injected synthesis failure");
          if (request.voice === "ja-JP-NanamiNeural" && request.text === "京都へ行きます。") {
            if (failures.invalidWav) {
              return { synthesisKey: request.synthesisKey, wavBuffer: Buffer.from("not a PCM WAV") };
            }
            if (failures.missingWav) return { synthesisKey: request.synthesisKey };
            if (failures.wrongSynthesisMapping) {
              return {
                synthesisKey: request.synthesisKey + "-wrong",
                wavBuffer: synthesizeTimedSpeechWav(request.synthesisSpeed === 0.8 ? 5000 : 4000)
              };
            }
            const durationMs = failures.shortMeasuredSpeech
              ? 100
              : failures.measuredOverLimit
                ? (request.synthesisSpeed === 0.8 ? 10000 : 8000)
                : (request.synthesisSpeed === 0.8 ? 5000 : 4000);
            return {
              synthesisKey: request.synthesisKey,
              wavBuffer: synthesizeTimedSpeechWav(durationMs)
            };
          }
          return synthesizeMockSpeechWav(request);
        }
      })
    }
  );
  const executor = createPlannedGenerationExecutor({ generationService });
  const orchestrator = createPlannedEpisodeGenerationOrchestrator({
    planner,
    executor,
    ownTextMeaningAdapter: {
      async generateOwnTextMeanings({ sentences }) {
        const meanings = sentences[0].text === "京都へ行きます。"
          ? { S1: "Я поеду в Киото.", S2: "По выходным я читаю книги." }
          : ORIGINAL_MEANINGS;
        return { rawOutput: JSON.stringify(sentences.map(({ id }) => ({ id, meaning: meanings[id] }))) };
      }
    }
  });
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
  const failures = {
    synthesis: false,
    save: false,
    invalidWav: false,
    missingWav: false,
    wrongSynthesisMapping: false,
    measuredOverLimit: false,
    shortMeasuredSpeech: false
  };
  const server = createAppServer(createServerOptions(artifactRoot, libraryRoot, synthRequests, plannerCalls, rubyCalls, failures));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let serverStopped = false;
  const stopServer = async () => {
    if (serverStopped) return;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    serverStopped = true;
  };
  try {
    await run({ server, artifactRoot, libraryRoot, base, synthRequests, plannerCalls, rubyCalls, failures, stopServer });
  } finally {
    if (!serverStopped && server.listening) await stopServer();
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("own-text episodes generate and survive a verified offline backup, restore, and rollback", async (t) => {
  if (!isExecutableAvailable("ffmpeg", ["-version"]) || !isExecutableAvailable("ffprobe", ["-version"])) {
    t.skip("ffmpeg/ffprobe not available in PATH");
    return;
  }

  await withGenerationServer(async ({ server, artifactRoot, libraryRoot, base, synthRequests, plannerCalls, rubyCalls, failures, stopServer }) => {
    const port = server.address().port;
    const cases = [
      {
        source: ORIGINAL_ISSUE_129_TEXT,
        titleMode: "first_block",
        meanings: ORIGINAL_MEANINGS,
        hints: { P1: "私が今一番欲しい物は", P2: "このドアがあったら、", P3: "日本人とたくさん" },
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
        source: "\n京都へ行きます。週末は本を読みます。\n",
        titleMode: "none",
        meanings: { S1: "Я поеду в Киото.", S2: "По выходным я читаю книги." },
        hints: { P1: "京都へ" },
        expectedSentences: ["京都へ行きます。", "週末は本を読みます。"]
      },
      {
        source: "\n京都へ行きます。\n",
        titleMode: "none",
        meanings: { S1: "Я поеду в Киото." },
        hints: { P1: "京都へ" },
        expectedSentences: ["京都へ行きます。"],
        shortSpeech: true
      }
    ];

    const savedLessonIds = [];
    for (const item of cases) {
      synthRequests.length = 0;
      failures.shortMeasuredSpeech = item.shortSpeech === true;
      const request = { input: { text: item.source, images: [] }, practiceFormat: "own_text_memorization" };
      const response = await httpRequest(port, "POST", "/api/generate-episode", JSON.stringify(request));
      failures.shortMeasuredSpeech = false;
      assert.equal(response.statusCode, 200, response.body);
      const payload = JSON.parse(response.body);
      assert.equal(payload.status, "ok", JSON.stringify(payload));
      assert.equal(payload.audio && payload.audio.src, `/artifacts/${payload.requestId}/lesson.mp3`);
      assert.equal(plannerCalls.count, 0, "source-bound own text bypasses the universal planner");
      assert.equal(rubyCalls.count, 0, "source-bound Japanese is not rewritten or annotated by a model");

      const episode = payload.generationResult.episode;
      assert.equal(episode.episode_type, "own_text_memorization");
      assert.equal(episode.ownTextMemorization.source, item.source);
      assert.equal(episode.ownTextMemorization.titleMode, item.titleMode);
      assert.deepEqual(episode.ownTextMemorization.sentences.map((sentence) => sentence.text), item.expectedSentences);
      assert.deepEqual(episode.ownTextMemorization.confirmedMeanings, item.meanings);
      assert.equal(episode.ownTextMemorization.pausePolicy.version, "own-text-adaptive-pauses-v2");
      assert.equal(episode.ownTextMemorization.pausePolicy.basis, "measured");
      const v2Formulas = {
        slow_repeat: { multiplier: 1.05, allowanceMs: 400, minimumMs: 1000, cueMs: 56 },
        normal_repeat: { multiplier: 1.05, allowanceMs: 300, minimumMs: 1000, cueMs: 56 },
        meaning_recall: { multiplier: 1.1, allowanceMs: 750, minimumMs: 1500, cueMs: 56 },
        paragraph_recall: { multiplier: 1.15, allowanceMs: 1500, minimumMs: 3000, cueMs: 56 },
        full_performance: { multiplier: 1.2, allowanceMs: 3000, minimumMs: 5000, cueMs: 0 }
      };
      for (const entry of episode.ownTextMemorization.pausePolicy.entries) {
        const formula = v2Formulas[entry.formula];
        const referenceDurationMs = entry.references.reduce((total, reference) =>
          total + reference.referenceSpeechSamples * 1000 / reference.sampleRate, 0);
        assert.ok(formula, `supported v2 formula ${entry.formula}`);
        assert.equal(entry.responseWindowMs, Math.ceil(
          Math.max(formula.minimumMs, formula.multiplier * referenceDurationMs + formula.allowanceMs) / 100
        ) * 100);
        assert.equal(entry.cueDurationMs, formula.cueMs);
      }
      assert.equal(payload.generationResult.diagnostics.measuredDurationBudget.status, "observational");
      assert.ok(payload.generationResult.diagnostics.measuredDurationBudget.measuredSpeechItemCount > 0);
      assert.equal(payload.generationResult.diagnostics.durationReview.calibrationStatus, "observational");
      assert.ok(fs.existsSync(path.join(artifactRoot, payload.requestId, "lesson.mp3")));
      assert.ok(fs.statSync(path.join(artifactRoot, payload.requestId, "lesson.mp3")).size > 0);

      const ja = (text, synthesisSpeed = 1) => ({ text, synthesisSpeed, voice: "ja-JP-NanamiNeural", locale: "ja-JP" });
      const ru = (text) => ({ text, synthesisSpeed: 1, voice: "ru-RU-SvetlanaNeural", locale: "ru-RU" });
      const blocks = item.source.trim().split(/\r?\n\r?\n/u);
      const title = item.titleMode === "first_block" ? blocks.shift() : "";
      const expectedRequests = [
        ru("Сначала послушай весь текст."),
        ...(title ? [ja(title)] : []),
        ...blocks.map((paragraph) => ja(paragraph)),
        ru("Теперь повторяй каждое предложение: сначала медленно, затем в обычном темпе."),
        ...item.expectedSentences.flatMap((sentence, index) => [
          ru(item.meanings[`S${index + 1}`]), ja(sentence, 0.8), ja(sentence)
        ]),
        ru("Услышав русский смысл, вспомни предложение по-японски. Затем проверь себя."),
        ru("По началу абзаца попробуй произнести его целиком. Затем послушай оригинал."),
        ...episode.ownTextMemorization.paragraphs.map((paragraph) => ja(paragraph.hint)),
        ru("А теперь произнеси весь текст по памяти. После паузы послушай оригинал."),
        ru("На этом занятие закончено. До следующей встречи!")
      ];
      const uniqueRequests = [...new Map(expectedRequests.map((entry) => [JSON.stringify(entry), entry])).values()];
      assert.deepEqual(synthRequests.map(({ text, synthesisSpeed, voice, locale }) => ({ text, synthesisSpeed, voice, locale })), uniqueRequests);

      const listResponse = await httpRequest(port, "GET", "/api/library/lessons");
      const lessons = JSON.parse(listResponse.body).lessons;
      const saved = lessons[0];
      assert.ok(saved && saved.lessonId);
      assert.equal(saved.displayName, item.titleMode === "none" ? "Собственный текст" : "私が一番欲しい物");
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
      assert.deepEqual(sourceInputs.ownTextConfirmation.hints, Object.fromEntries(
        episode.ownTextMemorization.paragraphs.map((paragraph) => [paragraph.id, paragraph.hint])
      ));
      assert.equal(sourceInputs.ownTextConfirmation.title, item.titleMode === "none" ? "" : "私が一番欲しい物");

      const playResponse = await httpRequest(
        port,
        "POST",
        `/api/library/lessons/${encodeURIComponent(saved.lessonId)}/play`,
        ""
      );
      assert.equal(JSON.parse(playResponse.body).status, "ok");

      const performanceStep = episode.sections[4].steps[1];
      const performanceTiming = reopened.sync.instances.find((instance) => instance.sourceStepId === performanceStep.id);
      const performanceEntry = episode.ownTextMemorization.pausePolicy.entries
        .find((entry) => entry.formula === "full_performance");
      assert.ok(performanceTiming, "full-performance timing survives the library reload");
      assert.ok(performanceEntry, "full-performance has a measured aggregate reference");
      assert.equal(performanceEntry.cueDurationMs, 0);
      assert.equal(performanceTiming.requestedResponseWindowMs, performanceEntry.responseWindowMs);
      assert.equal(performanceTiming.endSample - performanceTiming.speechEndSample, performanceEntry.responseWindowMs * 24);
      if (item.titleMode === "none") {
        assert.equal(performanceTiming.startSample, performanceTiming.speechEndSample);
        assert.equal(performanceTiming.endSample - performanceTiming.startSample, performanceEntry.responseWindowMs * 24);
        assert.equal(synthRequests.some((requestItem) => requestItem.text === ""), false);
      } else {
        assert.ok(performanceTiming.startSample < performanceTiming.speechEndSample);
        assert.equal(performanceTiming.endSample - performanceTiming.speechEndSample, performanceEntry.responseWindowMs * 24);
      }
      const transcriptResponse = await httpRequest(port, "GET", `/api/library/lessons/${saved.lessonId}/transcript?rev=initial`);
      assert.equal(transcriptResponse.statusCode, 200, transcriptResponse.body);
      const transcript = JSON.parse(transcriptResponse.body);
      assert.equal(transcript.revision, "initial");
      assert.equal(transcript.hasSync, true);
      assert.doesNotMatch(transcriptResponse.body, /pausePolicy|referenceSpeechSamples|sourceRevision/);
      const transcriptTiming = transcript.sync.instances.find((instance) => instance.sourceStepId === performanceStep.id);
      assert.ok(Math.abs(
        transcriptTiming.endMs - transcriptTiming.speechEndMs - performanceEntry.pauseAfterMs
      ) < 0.001);
      for (const entry of episode.ownTextMemorization.pausePolicy.entries) {
        const syncEntry = reopened.sync.instances.find((instance) => instance.sourceStepId === entry.pauseStepId);
        const transcriptStep = transcript.episode.sections.flatMap((section) => section.steps)
          .find((step) => step.id === entry.pauseStepId);
        const transcriptSync = transcript.sync.instances.find((instance) => instance.sourceStepId === entry.pauseStepId);
        assert.ok(syncEntry, `adaptive pause sync exists for ${entry.pauseStepId}`);
        assert.ok(transcriptStep, `transcript step exists for ${entry.pauseStepId}`);
        assert.ok(transcriptSync, `transcript sync exists for ${entry.pauseStepId}`);
        assert.equal(transcriptStep.pauseAfterMs, entry.pauseAfterMs);
        assert.ok(Math.abs(transcriptSync.endMs - transcriptSync.speechEndMs - entry.pauseAfterMs) < 0.001);
        assert.equal(syncEntry.requestedResponseWindowMs, entry.responseWindowMs);
        assert.equal(syncEntry.actualResponseWindowMs, entry.responseWindowMs);
        assert.equal(syncEntry.turnCueDurationMs, entry.cueDurationMs);
        assert.equal(syncEntry.requestedPauseAfterMs, entry.pauseAfterMs);
        assert.equal(syncEntry.actualPauseAfterMs, entry.pauseAfterMs);
        assert.equal(syncEntry.responseStartSample, syncEntry.speechEndSample + entry.cueDurationMs * 24);
        assert.equal(syncEntry.responseEndSample, syncEntry.endSample);
        assert.equal(syncEntry.responseEndSample - syncEntry.responseStartSample, entry.responseWindowMs * 24);
        for (const reference of entry.references) {
          const referenceTiming = reopened.sync.instances.find((instance) => instance.sourceStepId === reference.referenceStepId);
          assert.ok(referenceTiming, `measured reference sync exists for ${reference.referenceStepId}`);
          assert.equal(referenceTiming.speechEndSample - referenceTiming.startSample, reference.referenceSpeechSamples);
        }
      }
      if (item.titleMode === "none") {
        const policyEntries = episode.ownTextMemorization.pausePolicy.entries;
        const slow = policyEntries.find((entry) => entry.formula === "slow_repeat"
          && episode.sections[1].steps.find((step) => step.id === entry.pauseStepId).text === "京都へ行きます。");
        const normal = policyEntries.find((entry) => entry.formula === "normal_repeat"
          && episode.sections[1].steps.find((step) => step.id === entry.pauseStepId).text === "京都へ行きます。");
        const recall = policyEntries.find((entry) => entry.formula === "meaning_recall"
          && episode.sections[2].steps.find((step) => step.id === entry.pauseStepId).text === item.meanings.S1);
        const recallIndex = episode.sections[2].steps.findIndex((step) => step.id === recall.pauseStepId);
        assert.equal(recall.references[0].referenceStepId, episode.sections[2].steps[recallIndex + 1].id);
        if (item.shortSpeech) {
          assert.equal(slow.references[0].referenceSpeechSamples, 100 * 24);
          assert.equal(slow.references[0].referenceStepId, normal.pauseStepId);
          assert.equal(slow.responseWindowMs, 1000);
          assert.equal(slow.pauseAfterMs, 1056);
          assert.equal(normal.references[0].referenceSpeechSamples, 100 * 24);
          assert.equal(normal.responseWindowMs, 1000);
          assert.equal(normal.pauseAfterMs, 1056);
          assert.equal(recall.references[0].referenceSpeechSamples, 100 * 24);
          assert.equal(recall.responseWindowMs, 1500);
          assert.equal(recall.pauseAfterMs, 1556);
          const paragraph = episode.ownTextMemorization.pausePolicy.entries
            .find((entry) => entry.formula === "paragraph_recall");
          assert.equal(paragraph.references[0].referenceSpeechSamples, 100 * 24);
          assert.equal(paragraph.responseWindowMs, 3000);
          assert.equal(paragraph.pauseAfterMs, 3056);
          assert.equal(performanceEntry.references[0].referenceSpeechSamples, 100 * 24);
          assert.equal(performanceEntry.responseWindowMs, 5000);
          assert.equal(performanceEntry.pauseAfterMs, 5000);
        }
      }
      assert.equal(reopened.sync.instances[0].startSample, 0);
      for (let index = 1; index < reopened.sync.instances.length; index += 1) {
        assert.equal(reopened.sync.instances[index].startSample, reopened.sync.instances[index - 1].endSample);
      }
      if (item.titleMode === "first_block") {
        const adaptivePauseTotal = episode.ownTextMemorization.pausePolicy.entries
          .reduce((total, entry) => total + entry.pauseAfterMs, 0);
        assert.equal(
          reopened.sync.instances.reduce((total, instance) => total + instance.endSample - instance.speechEndSample, 0),
          adaptivePauseTotal * 24
        );
      }
    }

    assert.equal(savedLessonIds.length, 3);

    // Mock audio is intentionally ineligible for publication. Copy its actual generated
    // packages into a separate synthetic "real" fixture to exercise the publisher gate.
    const sourceStore = createLibraryStore({ libraryRoot });
    const publicationLibrary = path.join(base, "publication-library");
    const publicationStore = createLibraryStore({ libraryRoot: publicationLibrary });
    const approvals = createApprovalStore({ libraryRoot: publicationLibrary });
    for (const id of savedLessonIds) {
      const record = await sourceStore.readLesson(id);
      const sourceInputs = await sourceStore.readLessonSourceInputs(id);
      const copy = await publicationStore.saveLessonPackage({
        ...record, sourceInputs, requestId: "synthetic-publication",
        diagnostics: { ...record.diagnostics, generationMode: "real", speechMode: "azure" }
      });
      await approveEpisode({ libraryStore: publicationStore, approvalStore: approvals, lessonId: copy.lessonId });
    }
    const packageDir = path.join(base, "export");
    await exportPackage({ libraryStore: publicationStore, approvalStore: approvals, outDir: packageDir });
    const mock = await startMockSupabase();
    try {
      const lines = [];
      const run = (args) => publisher.main(args, {
        env: { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test" },
        libraryStore: publicationStore, approvalStore: approvals,
        promptPassword: async () => "owner-password-1",
        confirm: async (id) => id,
        log: (line) => lines.push(line)
      });
      assert.equal(await run(["--package", packageDir]), 0, lines.join("\n"));
      const planFile = (/Plan saved to (.+)$/m.exec(lines.join("\n")) || [])[1];
      assert.ok(planFile);
      assert.equal(await run(["apply", "--plan", planFile, "--package", packageDir]), 0, lines.join("\n"));
      const manifest = JSON.parse(await fsp.readFile(path.join(packageDir, "manifest.json"), "utf8"));
      assert.equal(manifest.episodes.length, 3);
      for (const entry of manifest.episodes) {
        const row = mock.transcripts.get(`${entry.id}|${entry.revision}`);
        assert.ok(row);
        const body = JSON.parse(row.body);
        const publishedRecord = await publicationStore.readLesson(entry.id);
        const pausePolicy = publishedRecord.generationResult.episode.ownTextMemorization.pausePolicy;
        assert.equal(body.revision, entry.revision);
        assert.equal(body.hasSync, true);
        assert.equal(row.has_sync, true);
        const performance = body.episode.sections.find((section) => section.type === "own_full_performance");
        const timing = body.sync.instances.find((instance) => instance.sourceStepId === performance.steps[1].id);
        const performanceEntry = pausePolicy.entries.find((pauseEntry) => pauseEntry.formula === "full_performance");
        const localPerformanceTiming = publishedRecord.sync.instances
          .find((instance) => instance.sourceStepId === performance.steps[1].id);
        assert.ok(Math.abs(timing.endMs - timing.speechEndMs - performanceEntry.pauseAfterMs) < 0.001);
        assert.equal(localPerformanceTiming.actualResponseWindowMs, performanceEntry.responseWindowMs);
        assert.equal(localPerformanceTiming.turnCueDurationMs, 0);
        if (performance.steps[1].text === "") assert.equal(timing.startMs, timing.speechEndMs);
        for (const pauseEntry of pausePolicy.entries) {
          const transcriptStep = body.episode.sections.flatMap((section) => section.steps)
            .find((step) => step.id === pauseEntry.pauseStepId);
          const transcriptSync = body.sync.instances.find((instance) => instance.sourceStepId === pauseEntry.pauseStepId);
          const localSync = publishedRecord.sync.instances.find((instance) => instance.sourceStepId === pauseEntry.pauseStepId);
          assert.ok(transcriptStep, `published transcript retains adaptive step ${pauseEntry.pauseStepId}`);
          assert.ok(transcriptSync, `published transcript retains adaptive timing ${pauseEntry.pauseStepId}`);
          assert.ok(localSync, `local sync retains measured adaptive timing ${pauseEntry.pauseStepId}`);
          assert.equal(transcriptStep.pauseAfterMs, pauseEntry.pauseAfterMs);
          assert.ok(Math.abs(transcriptSync.endMs - transcriptSync.speechEndMs - pauseEntry.pauseAfterMs) < 0.001);
          assert.equal(localSync.actualResponseWindowMs, pauseEntry.responseWindowMs);
          assert.ok(Math.abs(
            transcriptSync.endMs - transcriptSync.speechEndMs - localSync.actualPauseAfterMs
          ) < 0.001);
          for (const reference of pauseEntry.references) {
            const referenceTiming = publishedRecord.sync.instances.find((instance) =>
              instance.sourceStepId === reference.referenceStepId);
            assert.equal(referenceTiming.speechEndSample - referenceTiming.startSample, reference.referenceSpeechSamples);
          }
        }
        assert.doesNotMatch(row.body, /sourceInputs|ownTextConfirmation|sourceRevision|pausePolicy|referenceSpeechSamples|diagnostics/);
        assert.equal(mock.episodes.get(entry.id).audio_path, `episodes/${entry.id}/${entry.revision}.mp3`);
        assert.doesNotMatch(JSON.stringify(mock.episodes.get(entry.id)), /sourceInputs|ownTextConfirmation|sourceRevision|diagnostics/);
      }
      assert.doesNotMatch(JSON.stringify(manifest), /sourceInputs|ownTextConfirmation|sourceRevision|pausePolicy|referenceSpeechSamples|diagnostics/);
    } finally {
      await mock.close();
    }

    const target = savedLessonIds[1];
    const originalRecord = await sourceStore.readLesson(target);
    const originalSourceInputs = await sourceStore.readLessonSourceInputs(target);
    const replacementRequest = makeRequest(cases[1].source, cases[1].titleMode, cases[1].meanings, cases[1].hints);
    for (const [failure, expectedErrorCode] of [
      ["synthesis", null],
      ["save", null],
      ["invalidWav", "OWN_TEXT_ADAPTIVE_PAUSE_CALIBRATION_FAILED"],
      ["missingWav", "OWN_TEXT_ADAPTIVE_PAUSE_CALIBRATION_FAILED"],
      ["wrongSynthesisMapping", "OWN_TEXT_ADAPTIVE_PAUSE_CALIBRATION_FAILED"]
    ]) {
      const artifactDirectories = fs.readdirSync(artifactRoot).sort();
      failures[failure] = true;
      const failed = await httpRequest(port, "POST", `/api/library/lessons/${target}/regenerate`, JSON.stringify(replacementRequest));
      failures[failure] = false;
      const failurePayload = JSON.parse(failed.body);
      assert.equal(failurePayload.status, "error", failure);
      if (expectedErrorCode) assert.ok(failurePayload.errorCodes.includes(expectedErrorCode), JSON.stringify(failurePayload));
      assert.deepEqual(await sourceStore.readLesson(target), originalRecord, `${failure} leaves the existing version intact`);
      assert.equal((await sourceStore.listLessons()).length, 3, `${failure} creates no duplicate`);
      if (expectedErrorCode) {
        assert.deepEqual(fs.readdirSync(artifactRoot).sort(), artifactDirectories, `${failure} fails before artifact persistence`);
      }
    }

    const overLimitSentenceCount = 30;
    const overLimitSource = Array.from({ length: overLimitSentenceCount }, () => "京都へ行きます。").join("");
    const overLimitMeanings = {};
    for (let index = 1; index <= overLimitSentenceCount; index += 1) {
      overLimitMeanings["S" + index] = "Я поеду в Киото.";
    }
    const overLimitRequest = makeRequest(overLimitSource, "none", overLimitMeanings, { P1: "京都へ" });
    const artifactDirectoriesBeforeOverLimit = fs.readdirSync(artifactRoot).sort();
    failures.measuredOverLimit = true;
    const overLimitResponse = await httpRequest(
      port,
      "POST",
      `/api/library/lessons/${target}/regenerate`,
      JSON.stringify(overLimitRequest)
    );
    failures.measuredOverLimit = false;
    const overLimitPayload = JSON.parse(overLimitResponse.body);
    assert.equal(overLimitPayload.status, "error");
    assert.ok(overLimitPayload.errorCodes.includes("AUDIO_ASSEMBLY_TOO_LARGE"), JSON.stringify(overLimitPayload));
    assert.deepEqual(await sourceStore.readLesson(target), originalRecord, "measured over-limit audio leaves the existing version intact");
    assert.equal((await sourceStore.listLessons()).length, 3, "measured over-limit audio creates no duplicate");
    assert.deepEqual(fs.readdirSync(artifactRoot).sort(), artifactDirectoriesBeforeOverLimit, "over-limit assembly fails before artifact persistence");

    const legacyRequest = makeRequest(
      "京都へ行きます。",
      "none",
      { S1: "Я поеду в Киото." },
      { P1: "京都へ" }
    );
    const legacyCompilation = compileOwnTextMemorization(legacyRequest, { legacyPlan: true });
    assert.equal(legacyCompilation.ok, true, JSON.stringify(legacyCompilation));
    const legacyPlaybackSteps = buildPlaybackStepsFromEpisode(legacyCompilation.episode).playbackSteps;
    const legacyPlaybackInstances = expandEpisodePlaybackInstances(legacyPlaybackSteps);
    const legacySynthesisPlan = buildEpisodeSynthesisPlan(legacyPlaybackInstances, SYNTHESIS_OPTIONS);
    const legacyAudioPackage = await generatePodcastDrillAudioPackage({
      episode: legacyCompilation.episode,
      playbackSteps: legacyPlaybackSteps,
      durationBudgetSourcePlaybackSteps: legacyPlaybackSteps,
      playbackInstances: legacyPlaybackInstances,
      synthesisPlan: legacySynthesisPlan
    }, {
      ffmpegPath: "ffmpeg",
      ffprobePath: "ffprobe",
      synthesize: (synthesisRequest) => synthesizeMockSpeechWav(synthesisRequest)
    });
    assert.equal(legacyAudioPackage.measuredDurationBudget.status, "observational");
    assert.ok(legacyAudioPackage.measuredDurationBudget.measuredSpeechItemCount > 0);

    synthRequests.length = 0;
    const invalidBoundary = await httpRequest(port, "POST", "/api/generate-episode", JSON.stringify(
      makeRequest("京都へ行きます", "none", { S1: "Я поеду в Киото." }, { P1: "京都へ" })
    ));
    const invalidPayload = JSON.parse(invalidBoundary.body);
    assert.equal(invalidPayload.status, "error");
    assert.ok(invalidPayload.errorCodes.includes("OWN_TEXT_BOUNDARY_AMBIGUOUS"));
    assert.equal(synthRequests.length, 0, "invalid boundaries are rejected before mock TTS");

    const longSource = Array.from({ length: 60 }, () => "京都へ行きます。").join("");
    const longMeanings = {};
    for (let index = 1; index <= 60; index += 1) {
      longMeanings["S" + index] = "Я поеду в Киото.";
    }
    const oversized = await httpRequest(port, "POST", "/api/generate-episode", JSON.stringify(
      makeRequest(longSource, "none", longMeanings, { P1: "京都へ" })
    ));
    const oversizedPayload = JSON.parse(oversized.body);
    assert.equal(oversizedPayload.status, "error");
    assert.ok(oversizedPayload.errorCodes.includes("OWN_TEXT_EPISODE_TOO_LONG"), JSON.stringify(oversizedPayload));
    assert.equal(synthRequests.length, 0, "over-budget content is rejected before mock TTS");

    const successfulRegeneration = await httpRequest(
      port,
      "POST",
      `/api/library/lessons/${target}/regenerate`,
      JSON.stringify(replacementRequest)
    );
    assert.equal(successfulRegeneration.statusCode, 200, successfulRegeneration.body);
    assert.equal(JSON.parse(successfulRegeneration.body).status, "ok");
    const currentRecord = await sourceStore.readLesson(target);
    const currentSourceInputs = await sourceStore.readLessonSourceInputs(target);
    assert.equal(currentRecord.hasPreviousVersion, true);
    assert.equal(currentRecord.generationResult.episode.ownTextMemorization.pausePolicy.version, "own-text-adaptive-pauses-v2");

    await stopServer();
    const publicationRoot = path.join(base, "backup-publication");
    const studyContextPath = path.join(base, "backup-study-context.json");
    await fsp.mkdir(publicationRoot, { recursive: true });
    const snapshotRoot = path.join(base, "verified-snapshot");
    const backup = await createBackup({
      libraryRoot,
      publicationRoot,
      studyContextPath,
      artifactRoot,
      destination: snapshotRoot,
      confirmedWritersStopped: true,
      repoRoot: path.resolve(__dirname, "../..")
    });
    assert.equal(backup.verified.ok, true);
    assert.equal(backup.manifest.semanticSummary.library.previousPackages, 1);
    assert.equal((await verifySnapshot(snapshotRoot)).ok, true);

    const restoredRoot = path.join(base, "restored-library-set");
    await restoreSnapshot({
      snapshotRoot,
      targetRoot: restoredRoot,
      libraryRoot,
      publicationRoot,
      studyContextPath,
      artifactRoot
    });
    const originalLibraryOffline = path.join(base, "source-library-offline");
    await fsp.rename(libraryRoot, originalLibraryOffline);
    await assert.rejects(() => fsp.lstat(libraryRoot), { code: "ENOENT" });

    const restoredLibraryRoot = path.join(restoredRoot, "library");
    const restoredArtifactRoot = path.join(base, "restored-artifacts");
    const restoredOptions = createServerOptions(
      restoredArtifactRoot,
      restoredLibraryRoot,
      [],
      { count: 0 },
      { count: 0 },
      {
        synthesis: false,
        save: false,
        invalidWav: false,
        missingWav: false,
        wrongSynthesisMapping: false,
        measuredOverLimit: false,
        shortMeasuredSpeech: false
      }
    );
    const restoredStore = restoredOptions.libraryStore;
    const restoredServer = createAppServer({
      ...restoredOptions,
      env: { APP_MODE: "mock" },
      studyContextStore: createStudyContextStore({
        filePath: path.join(restoredRoot, "study-context", path.basename(studyContextPath))
      })
    });
    await new Promise((resolve) => restoredServer.listen(0, "127.0.0.1", resolve));
    try {
      const restoredPort = restoredServer.address().port;
      const listResponse = await httpRequest(restoredPort, "GET", "/api/library/lessons");
      assert.equal(listResponse.statusCode, 200, listResponse.body);
      assert.ok(JSON.parse(listResponse.body).lessons.some((lesson) => lesson.lessonId === target));

      const restoredRecord = await restoredStore.readLesson(target);
      assert.equal(restoredRecord.hasPreviousVersion, true);
      const restoredEpisode = restoredRecord.generationResult.episode;
      const pausePolicy = restoredEpisode.ownTextMemorization.pausePolicy;
      assert.equal(pausePolicy.version, "own-text-adaptive-pauses-v2");
      assert.equal(restoredEpisode.ownTextMemorization.titleMode, "none");

      const audioResponse = await httpBufferRequest(
        restoredPort,
        `/api/library/lessons/${target}/audio`
      );
      assert.equal(audioResponse.statusCode, 200);
      assert.equal(audioResponse.headers["content-type"], "audio/mpeg");
      const expectedAudioSha = crypto.createHash("sha256").update(currentRecord.audioBuffer).digest("hex");
      assert.equal(crypto.createHash("sha256").update(audioResponse.body).digest("hex"), expectedAudioSha);
      const restoredAudio = await restoredStore.getLessonAudioFile(target);
      const probedDurationMs = probeMp3DurationMs(restoredAudio.filePath);
      assert.ok(Math.abs(probedDurationMs - restoredRecord.sync.durationMs) <= DEFAULT_MP3_DURATION_TOLERANCE_MS);

      const playbackSteps = restoredEpisode.sections.flatMap((section) => section.steps);
      assert.equal(restoredRecord.sync.instances.length, playbackSteps.length);
      assert.ok(restoredRecord.sync.instances.every((instance) =>
        instance.startMs <= instance.speechEndMs && instance.speechEndMs <= instance.endMs
      ));
      const performanceStep = restoredEpisode.sections[4].steps[1];
      const performanceEntry = pausePolicy.entries.find((entry) => entry.formula === "full_performance");
      const performanceTiming = restoredRecord.sync.instances
        .find((instance) => instance.sourceStepId === performanceStep.id);
      assert.ok(performanceEntry && performanceTiming);
      assert.equal(performanceEntry.cueDurationMs, 0);
      assert.equal(performanceTiming.startSample, performanceTiming.speechEndSample);
      assert.equal(
        performanceTiming.endSample - performanceTiming.speechEndSample,
        performanceEntry.responseWindowMs * 24
      );
      assert.equal(performanceTiming.actualResponseWindowMs, performanceEntry.responseWindowMs);

      const transcriptResponse = await httpRequest(
        restoredPort,
        "GET",
        `/api/library/lessons/${target}/transcript`
      );
      assert.equal(transcriptResponse.statusCode, 200, transcriptResponse.body);
      const transcript = JSON.parse(transcriptResponse.body);
      assert.equal(transcript.hasSync, true);
      assert.equal(transcript.sync.instances.length, restoredRecord.sync.instances.length);
      assert.equal(transcript.episode.sections.flatMap((section) => section.steps).length, playbackSteps.length);

      const sourceInputsResponse = await httpRequest(
        restoredPort,
        "GET",
        `/api/library/lessons/${target}/source-inputs`
      );
      assert.equal(sourceInputsResponse.statusCode, 200, sourceInputsResponse.body);
      const restoredSourceInputs = JSON.parse(sourceInputsResponse.body).sourceInputs;
      assert.deepEqual(restoredSourceInputs.input, currentSourceInputs.input);
      assert.equal(restoredSourceInputs.practiceFormat, currentSourceInputs.practiceFormat);
      assert.equal(restoredSourceInputs.practiceLength, currentSourceInputs.practiceLength);
      assert.deepEqual(restoredSourceInputs.ownTextConfirmation, currentSourceInputs.ownTextConfirmation);

      const rollbackResponse = await httpRequest(
        restoredPort,
        "POST",
        `/api/library/lessons/${target}/restore-previous`,
        ""
      );
      assert.equal(rollbackResponse.statusCode, 200, rollbackResponse.body);
      assert.equal(JSON.parse(rollbackResponse.body).status, "ok");
      const rolledBackRecord = await restoredStore.readLesson(target);
      assert.deepEqual(rolledBackRecord.audioBuffer, originalRecord.audioBuffer);
      assert.deepEqual(rolledBackRecord.sync, originalRecord.sync);
      assert.deepEqual(rolledBackRecord.generationResult, originalRecord.generationResult);
      assert.deepEqual(await restoredStore.readLessonSourceInputs(target), originalSourceInputs);
      const rolledBackAudio = await httpBufferRequest(
        restoredPort,
        `/api/library/lessons/${target}/audio`
      );
      assert.equal(crypto.createHash("sha256").update(rolledBackAudio.body).digest("hex"),
        crypto.createHash("sha256").update(originalRecord.audioBuffer).digest("hex"));
    } finally {
      await new Promise((resolve) => restoredServer.close(resolve));
    }

    const sourceOfflineStore = createLibraryStore({ libraryRoot: originalLibraryOffline });
    assert.deepEqual((await sourceOfflineStore.readLesson(target)).audioBuffer, currentRecord.audioBuffer);
  });
});
