"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createPlayer, createStore, STORE_KEY, MESSAGES } = require("../app/learning-player.js");
const Format = require("../app/learning-format.js");
const Api = require("../app/learning-api.js");

// The real player logic against a FAKE audio element: position, duration, ended and errors
// come from media events the test fires, never from a timer.

class FakeAudio {
  constructor() {
    this.listeners = {};
    this.src = "";
    this.currentTime = 0;
    this.duration = NaN;
    this.paused = true;
    this.ended = false;
    this.readyState = 0;
    this.playbackRate = 1;
    this.plays = 0;
    this.loads = [];
    this.durations = {};
  }
  addEventListener(type, listener) { (this.listeners[type] = this.listeners[type] || []).push(listener); }
  fire(type) { (this.listeners[type] || []).forEach((listener) => listener()); }
  load() {
    this.loads.push(this.src);
    this.currentTime = 0;
    this.duration = NaN;
    this.readyState = 0;
    this.ended = false;
  }
  play() { this.plays += 1; this.paused = false; this.fire("play"); return Promise.resolve(); }
  pause() { this.paused = true; this.fire("pause"); }
  // Test helpers that mimic the browser:
  loadMetadata(duration) { this.duration = duration; this.readyState = 1; this.fire("loadedmetadata"); }
  tickTo(seconds) { this.currentTime = seconds; this.fire("timeupdate"); }
  finish() { this.currentTime = this.duration; this.ended = true; this.paused = true; this.fire("pause"); this.fire("ended"); }
}

function memoryStorage(initial) {
  const map = new Map(initial ? [[STORE_KEY, JSON.stringify(initial)]] : []);
  return { getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), raw: () => JSON.parse(map.get(STORE_KEY) || "null") };
}

const RECORDS = {
  a: { id: "a", title: "A", durationSec: 100, playable: true, studyReady: true },
  b: { id: "b", title: "B", durationSec: 80, playable: true, studyReady: true },
  c: { id: "c", title: "C", durationSec: 60, playable: true, studyReady: true },
  tone: { id: "tone", title: "Tone", durationSec: 20, playable: true, studyReady: false },
  text: { id: "text", title: "Text", durationSec: 0, playable: false, studyReady: false }
};

function setup(options) {
  const audio = new FakeAudio();
  const storage = memoryStorage(options && options.saved);
  const records = { ...RECORDS, ...(options && options.records) };
  const player = createPlayer({
    audio,
    storage,
    audioUrl: (id) => `/audio/${id}`,
    getEpisode: (id) => records[id] || null
  });
  return { audio, storage, player, records };
}

test("nothing plays by itself: creating the player and preparing a resume never calls play()", () => {
  const { audio, player } = setup({ saved: { version: 1, positions: { a: 42 }, completed: {}, queue: [], resumeId: "a", speed: 1 } });
  assert.equal(audio.plays, 0);
  assert.equal(player.prepareResume(), true);
  audio.loadMetadata(100);
  assert.equal(audio.plays, 0);
  assert.equal(audio.currentTime, 42, "the saved position is restored once the metadata is known");
  assert.deepEqual([player.getState().playing, player.getState().position], [false, 42]);
});

test("playEpisode loads the real URL, plays, and restores the saved position after metadata", () => {
  const { audio, player, storage } = setup({ saved: { version: 1, positions: { a: 30 }, completed: {}, queue: [], resumeId: null, speed: 1 } });
  assert.equal(player.playEpisode("a"), true);
  assert.equal(audio.src, "/audio/a");
  assert.equal(audio.plays, 1);
  audio.loadMetadata(100);
  assert.equal(audio.currentTime, 30);
  audio.tickTo(31);
  assert.equal(player.getState().position, 31);

  player.playEpisode("a", { fromStart: true });
  audio.loadMetadata(100);
  assert.equal(audio.currentTime, 0);
  assert.equal(storage.raw().resumeId, "a");
});

test("position is saved at most every couple of seconds and on pause, and resume survives a new player", () => {
  const { audio, player, storage } = setup();
  player.playEpisode("a");
  audio.loadMetadata(100);
  audio.tickTo(1);
  assert.equal(storage.raw().positions.a, 0, "not saved on every tick");
  audio.tickTo(5);
  assert.equal(storage.raw().positions.a, 5);
  audio.tickTo(6.5);
  player.pause();
  assert.equal(storage.raw().positions.a, 6);

  const reopened = createPlayer({ audio: new FakeAudio(), storage, audioUrl: (id) => `/audio/${id}`, getEpisode: (id) => RECORDS[id] || null });
  assert.equal(reopened.getState().resumeId, "a");
  assert.equal(reopened.getState().resumePosition, 6);
  assert.equal(reopened.getState().playing, false);
});

test("seek and skip use the real element, clamp to the file, and wait for metadata when it is not loaded yet", () => {
  const { audio, player } = setup();
  player.playEpisode("a");
  player.seek(40);
  assert.equal(audio.currentTime, 0, "metadata is not loaded: the seek is applied once it is");
  audio.loadMetadata(100);
  assert.equal(audio.currentTime, 40);

  player.skip(15);
  assert.equal(audio.currentTime, 55);
  player.skip(-100);
  assert.equal(audio.currentTime, 0);
  player.seek(9999);
  assert.equal(audio.currentTime, 100);
});

test("speed is applied to the element and kept", () => {
  const { audio, player, storage } = setup();
  player.playEpisode("a");
  assert.equal(player.cycleSpeed(), 1.25);
  assert.equal(audio.playbackRate, 1.25);
  assert.equal(storage.raw().speed, 1.25);
  player.setSpeed(3);
  assert.equal(audio.playbackRate, 1.25, "unsupported speeds are ignored");
  player.playEpisode("b");
  assert.equal(audio.playbackRate, 1.25, "a new episode keeps the speed");
});

test("the queue plays sequentially on the genuine ended event and marks episodes listened", () => {
  const { audio, player, storage } = setup();
  player.enqueue("a");
  player.enqueue("b");
  assert.equal(player.startQueue(), true);
  audio.loadMetadata(100);
  audio.finish();

  assert.equal(audio.src, "/audio/b");
  assert.equal(player.getState().playing, true);
  assert.equal(audio.plays, 2);
  assert.equal(storage.raw().completed.a, true);
  assert.equal(storage.raw().positions.a, 0, "a finished episode restarts from the top next time");

  audio.loadMetadata(80);
  audio.finish();
  assert.equal(player.getState().playing, false, "the queue ends");
  assert.equal(storage.raw().resumeId, null);
  assert.equal(audio.plays, 2, "nothing is played after the last episode");
});

test("only study-ready episodes can be queued: test audio and text-only records are refused", () => {
  const { player } = setup();
  assert.deepEqual(player.enqueue("tone"), { added: false, reason: "not_ready" });
  assert.deepEqual(player.enqueue("text"), { added: false, reason: "not_ready" });
  assert.deepEqual(player.enqueue("missing"), { added: false, reason: "not_ready" });
  assert.equal(player.enqueue("a").added, true);
  assert.equal(player.enqueue("a").already, true);
  assert.deepEqual(player.getState().queue.map((record) => record.id), ["a"]);
  // A test recording can still be played on its own, but a text-only one never.
  assert.equal(player.playEpisode("tone"), true);
  assert.equal(player.playEpisode("text"), false);
});

test("queue order: move, remove, clear, and the limits at both ends", () => {
  const { player } = setup();
  ["a", "b", "c"].forEach((id) => player.enqueue(id));
  const order = () => player.getState().queue.map((record) => record.id);
  assert.equal(player.move("a", -1), false);
  assert.equal(player.move("c", 1), false);
  player.move("c", -1);
  assert.deepEqual(order(), ["a", "c", "b"]);
  player.dequeue("c");
  assert.deepEqual(order(), ["a", "b"]);
  player.clearQueue();
  assert.deepEqual(order(), []);
  assert.equal(player.startQueue(), false);
});

test("previous restarts the episode first, then goes back; next moves forward only inside the queue", () => {
  const { audio, player } = setup();
  ["a", "b"].forEach((id) => player.enqueue(id));
  player.playEpisode("b");
  audio.loadMetadata(80);
  audio.tickTo(30);
  player.previous();
  assert.equal(audio.currentTime, 0);
  player.previous();
  assert.equal(audio.src, "/audio/a");
  assert.equal(player.next(), true);
  assert.equal(audio.src, "/audio/b");
  assert.equal(player.next(), false);
});

test("a load error says so, skips the broken item inside a queue and carries on", () => {
  const { audio, player } = setup();
  ["a", "b"].forEach((id) => player.enqueue(id));
  player.startQueue();
  audio.fire("error");

  const state = player.getState();
  assert.equal(audio.src, "/audio/b", "moved on to the next queued episode");
  assert.equal(state.error.message, MESSAGES.loadFailed);
  assert.equal(state.error.id, "a");
  assert.deepEqual(state.queue.map((record) => record.id), ["b"], "the broken one is no longer offered");
  assert.equal(player.playEpisode("a"), false, "and cannot be started again this session");
});

test("a load error outside a queue just stops, with a message", () => {
  const { audio, player } = setup();
  player.playEpisode("a");
  audio.fire("error");
  assert.deepEqual([player.getState().playing, player.getState().error.message], [false, MESSAGES.loadFailed]);
});

test("a browser that refuses to autoplay is not reported as a broken file", async () => {
  const { audio, player } = setup();
  audio.play = () => Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" }));
  player.playEpisode("a");
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([player.getState().playing, player.getState().error], [false, null]);
});

test("reconcile forgets deleted, not-ready and unknown ids from the saved queue and resume", () => {
  const saved = { version: 1, positions: { gone: 10, tone: 5 }, completed: {}, queue: ["a", "gone", "tone", "text", "b"], resumeId: "gone", speed: 1 };
  const { player, storage } = setup({ saved });
  assert.equal(player.prepareResume(), false, "a deleted resume episode is not loaded");
  player.reconcile();
  assert.deepEqual(storage.raw().queue, ["a", "b"]);
  assert.equal(storage.raw().resumeId, null);
  assert.deepEqual(player.getState().queue.map((record) => record.id), ["a", "b"]);
});

test("storage that is broken or unavailable behaves like an empty store", () => {
  const broken = { getItem: () => "{not json", setItem: () => {} };
  assert.deepEqual(createStore(broken).load().queue, []);
  const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); } };
  const store = createStore(throwing);
  store.update((state) => { state.queue = ["a"]; });
  assert.deepEqual(store.load().queue, ["a"]);
});

test("format and API helpers: Russian text, search queries and the generator link", () => {
  assert.equal(Format.formatTime(192), "03:12");
  assert.equal(Format.formatMinutes(0), "");
  assert.equal(Format.formatMinutes(200), "3 мин");
  assert.equal(Format.pluralRu(3, "занятие", "занятия", "занятий"), "занятия");
  assert.equal(Format.formatDay("2026-11-19T10:00:00Z", new Date("2026-11-19T12:00:00Z")), "сегодня");
  assert.equal(Format.formatDay("2026-11-18T10:00:00Z", new Date("2026-11-19T12:00:00Z")), "вчера");
  assert.equal(Format.esc("<b>\"x\"</b>"), "&lt;b&gt;&quot;x&quot;&lt;/b&gt;");

  assert.equal(Api.audioUrl("11111111-1111-4111-8111-111111111111"), "/api/library/lessons/11111111-1111-4111-8111-111111111111/audio");
  assert.equal(Api.buildSearchQuery({ topicIds: ["x", "y"], studyReadyOnly: true }), "topics=x%2Cy&ready=true");
  assert.equal(Api.buildSearchQuery({ mixedReview: { currentTopicIds: ["a"], reviewTopicIds: ["b", "c"] } }), "current=a&review=b%2Cc");
  assert.equal(Api.buildSearchQuery({}), "");
  assert.equal(Api.buildCreateUrl({ lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] }), "/create?lesson=25&topics=mn-25-tara%2Cmn-25-temo");
  assert.equal(Api.buildCreateUrl({ mixedReview: { currentTopicIds: ["a"], reviewTopicIds: ["b"] } }), "/create?current=a&review=b");
  assert.equal(Api.buildCreateUrl(null), "/create");
  assert.equal(Api.buildCreateUrl({ lessonNumber: 25, topicIds: [] }), "/create");
});
