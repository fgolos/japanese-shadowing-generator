"use strict";

// The disposable world of the desktop UI tests (issues #49 and #57): the real app server in mock mode over a temp
// library, serving the real pages into jsdom. jsdom has no media engine and no layout, so the <audio> element is a
// small fake that fires the events a browser would, and scrolling is recorded instead of performed. Real playback and
// layout are checked separately in a real browser.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { JSDOM, VirtualConsole } = require("jsdom");

const { createAppServer } = require("../../../server/index");
const { createLibraryStore } = require("../../../server/generation/libraryStore");
const { createArtifactStore } = require("../../../server/generation/artifactStore");
const { createStudyContextStore } = require("../../../server/studyContextStore");
const { getMinnaCatalog } = require("../../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../../server/generation/studySelection");
const { buildTranscriptPayload } = require("../../../server/generation/transcriptView");
const { toLibraryRecord } = require("../../../server/generation/libraryEpisodeView");
const { createCloudLibraryService } = require("../../../server/cloudLibrary/cloudLibraryService");
const { CONSENT_CATEGORIES } = require("../../../server/cloudLibrary/cloudLibraryStore");
const { createMockCloudLibrary } = require("../../../evaluation/src/mockCloudLibrary");

const STUDY = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, getMinnaCatalog());

async function waitFor(check, description, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// ---------------------------------------------------------------------------
// Fixture: an episode with sections, furigana, both voices, a narrator and repeated lines with learner pauses.
// Every repetition is its own sync instance: 2 s of speech, then the pause.
// ---------------------------------------------------------------------------

const RUBY_LINE = "<ruby>雨<rt>あめ</rt></ruby>が<ruby>降<rt>ふ</rt></ruby>ったら、<ruby>出<rt>で</rt></ruby>かけません。";
const UNSAFE_LINE = "<b onclick=\"steal()\">駅</b>に<ruby>着<rt>つ</rt></ruby>いたら、<script>steal()</script>電話します。";
// What the page may show of it: the words, with the furigana, and nothing that runs.
const UNSAFE_TEXT = "駅に着ついたら、steal()電話します。";

const SECTIONS = [
  { id: "intro", type: "brief_intro", steps: [
    { id: "intro-1", role: "narrator_ru", interaction: "listen", text: "Сегодня тренируем ～たら.", repeatCount: 1, pauseAfterMs: 0 }
  ] },
  { id: "listen", type: "recognition_drill", steps: [
    { id: "listen-ru", role: "narrator_ru", interaction: "listen", text: "Если пойдёт дождь, я не пойду гулять.", repeatCount: 1, pauseAfterMs: 0 },
    { id: "listen-ja", role: "speaker_female_ja", interaction: "listen", text: RUBY_LINE, repeatCount: 1, pauseAfterMs: 0 }
  ] },
  { id: "repeat", type: "progressive_sentences", steps: [
    { id: "repeat-0", role: "speaker_female_ja", interaction: "repeat", text: RUBY_LINE, repeatCount: 2, pauseAfterMs: 2500 },
    { id: "repeat-1", role: "speaker_male_ja", interaction: "repeat", text: UNSAFE_LINE, repeatCount: 2, pauseAfterMs: 2500 }
  ] },
  { id: "outro", type: "brief_outro", steps: [
    { id: "outro-1", role: "narrator_ja", interaction: "listen", text: "お<ruby>疲<rt>つか</rt></ruby>れ<ruby>様<rt>さま</rt></ruby>でした。", repeatCount: 1, pauseAfterMs: 0 }
  ] }
];

function buildSync() {
  const instances = [];
  let cursor = 0;
  for (const section of SECTIONS) {
    for (const step of section.steps) {
      for (let repeat = 0; repeat < step.repeatCount; repeat += 1) {
        const speechEndMs = cursor + 2000;
        instances.push({ instanceId: `${step.id}#${repeat + 1}`, sourceStepId: step.id, playbackIndex: instances.length, startMs: cursor, speechEndMs, endMs: speechEndMs + step.pauseAfterMs });
        cursor = speechEndMs + step.pauseAfterMs;
      }
    }
  }
  return { instances, durationMs: cursor };
}

const SYNC = buildSync();
const DURATION = SYNC.durationMs / 1000; // 26 s
// intro 0-2 | listen-ru 2-4 | listen-ja 4-6 | repeat-0 6-8 (pause to 10.5), 10.5-12.5 (to 15)
// | repeat-1 15-17 (to 19.5), 19.5-21.5 (to 24) | outro 24-26

// A second episode, with its own text and the same 26 s timeline, so that switching episodes is visible in the text.
const SECTIONS_B = [
  { id: "b-main", type: "progressive_sentences", steps: [
    { id: "b-1", role: "speaker_male_ja", interaction: "repeat", text: "<ruby>水<rt>みず</rt></ruby>をください。", repeatCount: 1, pauseAfterMs: 10000 },
    { id: "b-2", role: "speaker_female_ja", interaction: "repeat", text: "<ruby>茶<rt>ちゃ</rt></ruby>をください。", repeatCount: 1, pauseAfterMs: 12000 }
  ] }
];
const SYNC_B = {
  durationMs: 26000,
  instances: [
    { instanceId: "b1", sourceStepId: "b-1", playbackIndex: 0, startMs: 0, speechEndMs: 2000, endMs: 12000 },
    { instanceId: "b2", sourceStepId: "b-2", playbackIndex: 1, startMs: 12000, speechEndMs: 14000, endMs: 26000 }
  ]
};

function episodePackage({ title, textOnly = false, sections = SECTIONS, sync = SYNC, study = STUDY }) {
  const base = {
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    settings: {},
    diagnostics: textOnly ? { generationMode: "mock", speechMode: "mock" } : { generationMode: "real", speechMode: "azure" },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: DURATION },
    requestId: `req-${title}`
  };
  const episode = { format: "podcast_drill", episode_type: "progressive_grammar_drill", title, topic: title, language: "ja", sections };
  if (textOnly) {
    return { ...base, storageKind: "episode_scaffold_preview", generationResult: { kind: "episode_v1_scaffolding", formatVersion: "episode_v1", episode } };
  }
  return {
    ...base,
    storageKind: "episode_real_package",
    generationResult: { kind: "episode_v1_podcast_drill_real", formatVersion: "episode_v1", episode },
    sync: { sampleRate: 8000, durationMs: sync.durationMs, instances: sync.instances },
    scriptText: "text",
    audioBuffer: Buffer.from("fake-mp3-" + title),
    ...(study ? { study } : {})
  };
}

async function seed(store) {
  return {
    drill: (await store.saveLessonPackage(episodePackage({ title: "Слушаю и повторяю: ～たら" }))).lessonId,
    second: (await store.saveLessonPackage(episodePackage({ title: "Второе: просьба", sections: SECTIONS_B, sync: SYNC_B }))).lessonId,
    textOnly: (await store.saveLessonPackage(episodePackage({ title: "Только текст", textOnly: true }))).lessonId
  };
}

async function seedCloudEpisode(remote, store, lessonId) {
  const record = await store.readLesson(lessonId);
  const files = await store.readCloudLibraryOriginals(lessonId);
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const originals = [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const inventory = originals.map(([name, bytes]) => [name, hash(bytes)]);
  const revision = hash(JSON.stringify([1, lessonId, inventory]));
  const transcript = buildTranscriptPayload({
    lessonId, revision, storageKind: record.storageKind,
    episode: record.generationResult.episode, sync: record.sync,
    customDisplayName: record.validationMeta.displayTitle
  });
  files.set("transcript.json", Buffer.from(JSON.stringify(transcript)));
  const packageFiles = [...originals, ["transcript.json", files.get("transcript.json")]];
  const packageHash = createHash("sha256").update(`${lessonId}:${revision}:`);
  const entries = packageFiles.map(([relativePath, bytes]) => {
    const sha256 = hash(bytes);
    packageHash.update(relativePath).update(Buffer.from(sha256, "hex")).update(bytes);
    const role = relativePath === "audio.mp3" ? "audio" : relativePath === "transcript.json" ? "transcript"
      : relativePath === "sync.json" ? "sync" : relativePath === "generation-result.json" ? "episode"
      : relativePath.startsWith("source-inputs/") ? "source_input" : "metadata";
    return { relativePath, role, size: bytes.length, sha256 };
  });
  const summary = toLibraryRecord({
    lessonId, storageKind: record.storageKind, study: record.study,
    title: record.generationResult.episode.title, displayName: record.validationMeta.displayTitle,
    canonicalEpisodeType: record.generationResult.episode.episode_type, episodeStats: record.diagnostics
  });
  const manifest = {
    schemaVersion: 1, episodeId: lessonId, packageRevision: revision,
    packageSha256: packageHash.digest("hex"), audioRevision: hash(record.audioBuffer),
    audioSize: record.audioBuffer.length, audioSha256: hash(record.audioBuffer), title: summary.title,
    studyReady: summary.studyReady, audioKind: summary.audioKind, durationSec: record.sync.durationMs / 1000,
    format: summary.format, goal: summary.goal, intent: summary.intent, lessonNumber: summary.lessonNumber,
    currentTopicIds: summary.currentTopicIds, reviewTopicIds: summary.reviewTopicIds,
    requestedTopicIds: summary.requestedTopicIds, files: entries
  };
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
  await remote.commitCloudLibraryOperation({
    operationId: randomUUID(), episodeId: lessonId, revisionId: revision,
    expectedCatalogRevision: null, expectedSwitchId: null,
    createdAt: new Date().toISOString(), manifest,
    files: [...files].map(([relativePath]) => ({ relativePath }))
  }, name => files.get(name));
  return { id: `cloud-${lessonId}`, revision };
}

async function createCloudFixture(base, store, studyContextFile) {
  const remote = createMockCloudLibrary();
  const service = createCloudLibraryService({
    env: {}, libraryStore: store, remote,
    spoolRoot: path.join(base, "spool"), cacheRoot: path.join(base, "cache"),
    consentPath: path.join(base, "consent.json"),
    protectedRoots: [path.join(base, "artifacts"), path.join(base, "publication"), studyContextFile]
  });
  await service.acceptConsent(CONSENT_CATEGORIES);
  return { remote, service, seedEpisode: lessonId => seedCloudEpisode(remote, store, lessonId) };
}

// A stand-in for the browser's media element, installed before the page's scripts run.
function installFakeMedia(window, media) {
  const proto = window.HTMLMediaElement.prototype;
  const state = new WeakMap();
  const of = (element) => {
    if (!state.has(element)) {
      state.set(element, { currentTime: 0, duration: NaN, paused: true, playbackRate: 1, volume: 1, readyState: 0, ended: false });
    }
    return state.get(element);
  };
  for (const key of ["currentTime", "duration", "paused", "playbackRate", "volume", "readyState", "ended"]) {
    Object.defineProperty(proto, key, { configurable: true, get() { return of(this)[key]; }, set(value) { of(this)[key] = value; } });
  }
  proto.load = function load() {
    const st = of(this);
    st.currentTime = 0; st.duration = NaN; st.paused = true; st.readyState = 0; st.ended = false;
    if (!this.getAttribute("src")) {
      return;
    }
    window.setTimeout(() => {
      st.duration = media.duration; st.readyState = 1;
      this.dispatchEvent(new window.Event("loadedmetadata"));
    }, 0);
  };
  proto.play = function play() {
    of(this).paused = false;
    media.plays += 1;
    this.dispatchEvent(new window.Event("play"));
    return Promise.resolve();
  };
  proto.pause = function pause() {
    if (!of(this).paused) {
      of(this).paused = true;
      this.dispatchEvent(new window.Event("pause"));
    }
  };
}

// Ports that fetch (and so jsdom) refuses to talk to. The system may hand one of them to a test server.
const BLOCKED_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

async function listenOnUsablePort(server) {
  for (;;) {
    await new Promise((resolve) => server.listen(0, resolve));
    if (!BLOCKED_PORTS.has(server.address().port)) {
      return;
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

async function withServer(fn, serverOptions) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-shell-"));
  const store = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const originals = await seed(store);
  const studyContextFile = path.join(base, "study-context.json");
  fs.writeFileSync(studyContextFile, JSON.stringify({
    schemaVersion: 2, course: "minna_no_nihongo_2nd", currentLesson: 25, currentLessonStatus: "studying",
    currentFocusTopicIds: ["mn-25-tara"], reviewTopicIds: [], legacyFocusText: [], languageForCues: "ru"
  }));
  const cloud = await createCloudFixture(base, store, studyContextFile);
  const drill = await cloud.seedEpisode(originals.drill);
  const second = await cloud.seedEpisode(originals.second);
  const ids = { drill: drill.id, second: second.id, textOnly: originals.textOnly,
    revisions: { drill: drill.revision, second: second.revision } };
  const server = createAppServer(Object.assign({
    env: { ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore: store,
    studyContextStore: createStudyContextStore({ filePath: studyContextFile }),
    cloudLibraryRemote: cloud.remote,
    cloudLibraryService: cloud.service
  }, serverOptions || {}));
  await listenOnUsablePort(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const pages = [];

  // Opens a page of the real server in jsdom. options.storage: localStorage entries set before the scripts run.
  // options.intercept(url, init): return a promise to answer a request instead of the server.
  async function open(url, options = {}) {
    const media = { plays: 0, duration: DURATION };
    const scrolled = [];
    const scrollOptions = [];
    const pending = { count: 0 };
    const fetches = [];
    const dom = await JSDOM.fromURL(`${origin}${url}`, {
      runScripts: "dangerously",
      resources: "usable",
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: options.width || 1280 });
        installFakeMedia(window, media);
        // No layout in jsdom: remember which transcript line was scrolled to.
        window.Element.prototype.scrollIntoView = function scrollIntoView(scrollArgument) {
          scrolled.push(this.dataset ? this.dataset.segmentId : "");
          scrollOptions.push(scrollArgument);
        };
        // options.reducedMotion: the system asks for less motion.
        if (options.reducedMotion) {
          window.matchMedia = (query) => ({ matches: /prefers-reduced-motion/.test(query), media: query, addEventListener() {}, removeEventListener() {} });
        }
        // options.hub: pages that share a hub hear each other's BroadcastChannel messages, as tabs of one browser do.
        if (options.hub) {
          window.BroadcastChannel = options.hub.channelClass(window);
        }
        for (const [key, value] of Object.entries(options.storage || {})) {
          window.localStorage.setItem(key, value);
        }
        // Requests in flight are counted, so a page is never closed in the middle of its own start-up.
        window.fetch = (resource, init) => {
          const requestInit = { ...(init || {}) };
          const headers = new Headers(requestInit.headers || {});
          headers.set("Origin", origin);
          headers.set("Sec-Fetch-Site", "same-origin");
          requestInit.headers = headers;
          fetches.push({
            url: String(resource), method: requestInit.method || "GET",
            headers: Object.fromEntries(headers.entries())
          });
          const held = options.intercept ? options.intercept(String(resource), requestInit) : undefined;
          if (held) {
            return held;
          }
          pending.count += 1;
          const settle = () => { pending.count -= 1; };
          const request = fetch(new URL(resource, origin), requestInit).then(async (response) => {
            // Read the body here, so "no request in flight" also means "no body still arriving".
            const body = Buffer.from(await response.arrayBuffer());
            return new Response(response.status === 204 || response.status === 304 ? null : body, { status: response.status, statusText: response.statusText, headers: response.headers });
          });
          request.then(settle, settle);
          return request;
        };
      }
    });
    pages.push({ dom, pending });
    const { document } = dom.window;
    const page = {
      dom, document, media, scrolled, scrollOptions, ids, fetches, base,
      $: (selector) => document.querySelector(selector),
      all: (selector) => [...document.querySelectorAll(selector)],
      audio: () => document.getElementById("lessonAudio"),
      lines: () => [...document.querySelectorAll("#transcriptList .segment-button")],
      line: (id) => document.querySelector(`#transcriptList .segment-button[data-segment-id="${id}"]`),
      activeIds: () => [...document.querySelectorAll("#transcriptList .segment-button.active")].map((button) => button.dataset.segmentId),
      dots: (id) => [...document.querySelectorAll(`#transcriptList .segment-repeat-dots[data-segment-id="${id}"] .segment-repeat-dot`)]
        .map((dot) => ["is-pending", "is-active", "is-active-pause", "is-done"].find((name) => dot.classList.contains(name))),
      // The browser reports a new playback position.
      playhead(seconds) {
        page.audio().currentTime = seconds;
        page.audio().dispatchEvent(new dom.window.Event("timeupdate"));
      },
      key(code, target) {
        const event = new dom.window.KeyboardEvent("keydown", { code, key: code, bubbles: true, cancelable: true });
        (target || document.body).dispatchEvent(event);
        return event;
      },
      nav: () => [...document.querySelectorAll("#nav a")].map((link) => ({
        text: (link.querySelector(".brand-name") || link).textContent.trim(), href: link.getAttribute("href"), current: link.getAttribute("aria-current")
      })),
      async episodeReady() {
        await waitFor(() => page.lines().length > 0 && page.audio().duration > 0 && !page.lines()[0].disabled, "the episode with its text and audio");
      }
    };
    return page;
  }

  try {
    await fn({ origin, ids, open, base, store });
  } finally {
    // Let every page finish what it started (its start-up makes several requests in a row) before closing it:
    // a closed jsdom window has no document or history left for a late continuation to use.
    for (const { dom, pending } of pages) {
      for (let quiet = 0; quiet < 3;) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        quiet = pending.count === 0 ? quiet + 1 : 0;
      }
      dom.window.close();
    }
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}


// Tabs of one browser: every channel hears the others (never itself), asynchronously, like the real thing.
function createHub() {
  const channels = [];
  return {
    channelClass(window) {
      return class FakeBroadcastChannel {
        constructor(name) {
          this.name = name;
          this.handlers = [];
          this.window = window;
          channels.push(this);
        }
        addEventListener(type, handler) { if (type === "message") { this.handlers.push(handler); } }
        postMessage(data) {
          channels.filter((other) => other !== this && other.name === this.name).forEach((other) => {
            window.setTimeout(() => other.handlers.forEach((handler) => handler({ data: JSON.parse(JSON.stringify(data)) })), 0);
          });
        }
        close() { channels.splice(channels.indexOf(this), 1); }
      };
    }
  };
}

module.exports = { createCloudFixture, createHub, waitFor, withServer, episodePackage, SECTIONS, SECTIONS_B, SYNC, SYNC_B, DURATION, STUDY, RUBY_LINE, UNSAFE_LINE, UNSAFE_TEXT };
