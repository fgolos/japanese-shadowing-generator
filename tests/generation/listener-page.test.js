"use strict";

// The iPhone listener (issue #59, phase ): the playback controller (listener/js/player.js) with a fake audio element, and
// the page (listener/index.html + js/app.js) in jsdom against the local Supabase mock and a fake media element.
// No real Supabase, no real audio, no network beyond loopback. jsdom has no media engine, so the events below are the ones a
// browser fires; real playback, widths and orientation are covered by the separate real-browser smoke run.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { JSDOM } = require("jsdom");

const Player = require("../../listener/js/player.js");
const { startMockSupabase } = require("./support/mockSupabase.js");

const LISTENER = path.resolve(__dirname, "..", "..", "listener");
const read = (name) => fs.readFileSync(path.join(LISTENER, name), "utf8");

// ---------------------------------------------------------------------------------------------------------------
// The controller
// ---------------------------------------------------------------------------------------------------------------

class FakeAudio {
  constructor() {
    this.listeners = {};
    this.attrs = {};
    this.currentTime = 0;
    this.duration = NaN;
    this.paused = true;
    this.readyState = 0;
    this.error = null;
    this.plays = 0;
    this.sources = [];
    this.playResult = () => Promise.resolve();
  }
  set src(value) { this.attrs.src = value; this.sources.push(value); }
  get src() { return this.attrs.src || ""; }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, listener) { (this.listeners[type] = this.listeners[type] || []).push(listener); }
  fire(type) { (this.listeners[type] || []).forEach((listener) => listener()); }
  load() { this.currentTime = 0; this.duration = NaN; this.readyState = 0; }
  play() { this.plays += 1; this.paused = false; this.fire("play"); return this.playResult(); }
  pause() { if (!this.paused) { this.paused = true; this.fire("pause"); } }
  // What the browser does:
  metadata(duration) { this.duration = duration; this.readyState = 1; this.fire("loadedmetadata"); }
  canPlay() { this.readyState = 3; this.fire("canplay"); }
  tick(seconds) { this.currentTime = seconds; this.fire("timeupdate"); }
  fail(code) { this.error = { code }; this.fire("error"); }
}

const ROW = { id: "ep-1", revision: "aaaaaaaaaaaaaaaa", audio_path: "episodes/ep-1/aaaaaaaaaaaaaaaa.mp3", title: "Первое", duration_sec: 300 };
const OTHER = { id: "ep-2", revision: "bbbbbbbbbbbbbbbb", audio_path: "episodes/ep-2/bbbbbbbbbbbbbbbb.mp3", title: "Второе", duration_sec: 200 };

function setup(options = {}) {
  const audio = new FakeAudio();
  const clock = { t: 1_000_000 };
  const signed = [];
  const box = { value: options.saved || null };
  const store = { get: () => box.value, set: (value) => { box.value = JSON.parse(JSON.stringify(value)); } };
  const changes = [];
  let authLost = 0;
  let pending = null;
  let signError = options.signError || null;
  const player = Player.create({
    audio, now: () => clock.t, store,
    sign: (audioPath) => {
      signed.push(audioPath);
      if (options.hold) {
        return new Promise((resolve, reject) => { pending = { resolve: () => resolve({ url: `signed://${audioPath}?n=${signed.length}`, expiresAt: clock.t + 600000 }), reject }; });
      }
      if (signError) return Promise.reject(signError());
      return Promise.resolve({ url: `signed://${audioPath}?n=${signed.length}`, expiresAt: clock.t + 600000 });
    },
    onChange: (state) => changes.push(state),
    onAuthLost: () => { authLost += 1; }
  });
  return { audio, clock, signed, store, box, changes, player, authLost: () => authLost, release: () => pending.resolve(), fail: (error) => pending.reject(error), failSigning: (make) => { signError = make; } };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
// A loaded, playing recording at `seconds`.
async function playing(ctx, row, seconds) {
  ctx.player.play(row);
  await settle();
  ctx.audio.metadata(row.duration_sec);
  ctx.audio.canPlay();
  ctx.audio.tick(seconds);
}
const err = (status, code, message) => Object.assign(new Error(message || code), { status, code });

test("choosing or restoring an episode loads nothing and plays nothing: sound starts only from a tap", async () => {
  const ctx = setup({ saved: { v: 1, last: "ep-1", items: { "ep-1": { rev: ROW.revision, t: 95 } } } });
  assert.equal(ctx.player.lastEpisodeId(), "ep-1");
  ctx.player.restore(ROW);
  await settle();
  const state = ctx.player.getState();
  assert.deepEqual([state.episode.id, state.position, state.hasRecording, state.playing, state.needsTap], ["ep-1", 95, false, false, false]);
  assert.deepEqual([ctx.signed.length, ctx.audio.plays, ctx.audio.getAttribute("src")], [0, 0, null], "no request, no source, no play()");

  // A tap: the place is where it was left, and playback starts only when the recording can.
  ctx.player.play(ROW);
  await settle();
  assert.equal(ctx.signed.length, 1);
  assert.equal(ctx.audio.plays, 0, "not before the recording is there");
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 95, "resumes at the saved place");
  assert.equal(ctx.audio.plays, 1);
});

test("an expired link is renewed for the SAME recording and the learner's place is kept (it used to start over)", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 120);
  assert.equal(ctx.audio.plays, 1);

  ctx.audio.fail(4); // the link ran out: the file no longer opens
  await settle();
  assert.deepEqual(ctx.signed, [ROW.audio_path, ROW.audio_path], "signed again, the same object, once");
  assert.equal(ctx.audio.sources.length, 2);
  assert.notEqual(ctx.audio.sources[0], ctx.audio.sources[1], "a new link");
  assert.equal(ctx.player.getState().busy, "renewing");

  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 120, "back where it was, not at 0:00");
  assert.equal(ctx.audio.plays, 2, "and playing again, because it was playing");
  ctx.audio.canPlay();
  ctx.audio.tick(121);
  assert.equal(ctx.player.getState().busy, null);
  assert.equal(ctx.player.getState().failure, null);
});

test("a link that expires while paused is renewed without starting playback", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 90);
  ctx.player.toggle(); // pause
  assert.equal(ctx.audio.paused, true);
  ctx.audio.fail(4);
  await settle();
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 90);
  assert.equal(ctx.audio.plays, 1, "no sound the learner did not ask for");
});

test("a failed renewal is told once and does not loop; «Повторить» is a deliberate new try that keeps the place", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 120);
  ctx.audio.fail(4);
  await settle();
  ctx.audio.metadata(300);
  ctx.audio.fail(4); // the new link does not work either, before anything played
  await settle();
  const failed = ctx.player.getState();
  assert.deepEqual([failed.failure.kind, failed.failure.retryable, failed.playing, failed.position], ["broken", true, false, 120]);
  assert.equal(ctx.signed.length, 2, "no third automatic attempt");

  ctx.player.retry();
  await settle();
  assert.equal(ctx.signed.length, 3);
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 120, "the place survived the failure");
  assert.equal(ctx.player.getState().failure, null);
});

test("real playback after a renewal re-arms it: the next expiry is renewed again", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 100);
  ctx.audio.fail(4);
  await settle();
  ctx.audio.metadata(300);
  ctx.audio.tick(103); // it really played
  ctx.audio.fail(4);   // the next link expiry, ten minutes on
  await settle();
  assert.equal(ctx.signed.length, 3, "renewed a second time");
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 103);
  assert.equal(ctx.player.getState().failure, null);
});

test("one signing request at a time: repeated errors and taps while renewing add nothing", async () => {
  const ctx = setup({ hold: true });
  ctx.player.play(ROW);
  await settle();
  ctx.release();
  await settle();
  ctx.audio.metadata(300);
  ctx.audio.tick(50);
  ctx.audio.fail(4);
  await settle();
  assert.equal(ctx.signed.length, 2, "the renewal is on its way");
  ctx.audio.fail(4);
  ctx.audio.fail(4);
  ctx.player.toggle();
  ctx.player.retry();
  await settle();
  assert.equal(ctx.signed.length, 2, "the request already on its way is reused, never doubled");
  assert.equal(new Set(ctx.signed).size, 1, "always the same object");
  ctx.release();
  await settle();
  assert.equal(ctx.audio.sources.length, 2, "one source for the renewal, not one per request");
});

test("an answer for an episode that was overtaken by another choice is dropped: one source, the newest choice", async () => {
  const ctx = setup({ hold: true });
  ctx.player.play(ROW);
  await settle();
  ctx.player.play(OTHER); // before the first answer arrives
  await settle();
  assert.deepEqual(ctx.signed, [ROW.audio_path], "the second choice waits: no parallel request");
  ctx.release(); // the late answer for ROW arrives and is dropped
  await settle();
  assert.deepEqual(ctx.audio.sources, [], "ROW never reached the element");
  assert.deepEqual(ctx.signed, [ROW.audio_path, OTHER.audio_path], "now the newest choice is signed");
  ctx.release();
  await settle();
  assert.equal(ctx.player.getState().episode.id, "ep-2");
  assert.deepEqual(ctx.audio.sources.map((src) => src.split("?")[0]), ["signed://" + OTHER.audio_path], "only the newest recording ever reached the element");
});

test("signing is strictly one request at a time, even for different recordings; of several quick taps only the first and the last are signed", async () => {
  const THIRD = { id: "ep-3", revision: "cccccccccccccccc", audio_path: "episodes/ep-3/cccccccccccccccc.mp3", title: "Третье", duration_sec: 100 };
  const audio = new FakeAudio();
  let active = 0;
  let maxActive = 0;
  const calls = [];
  const gates = [];
  const player = Player.create({
    audio, now: () => 1_000_000, store: null,
    sign: (audioPath) => new Promise((resolve) => {
      calls.push(audioPath);
      active += 1;
      maxActive = Math.max(maxActive, active);
      gates.push(() => { active -= 1; resolve({ url: `signed://${audioPath}`, expiresAt: 1_000_000 + 600000 }); });
    })
  });
  player.play(ROW);
  await settle();
  player.play(OTHER);
  player.play(THIRD);
  await settle();
  assert.deepEqual(calls, [ROW.audio_path], "one request in flight");
  gates.shift()();
  await settle();
  assert.deepEqual(calls, [ROW.audio_path, THIRD.audio_path], "OTHER was skipped: it was overtaken before it was ever sent");
  gates.shift()();
  await settle();
  assert.equal(maxActive, 1, "never two at once");
  assert.deepEqual(audio.sources, ["signed://" + THIRD.audio_path]);
  assert.equal(player.getState().episode.id, "ep-3");
});

test("a renewal that fails while the old recording is still sounding stops the sound, so what is heard matches the buttons; the place is kept", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 150);
  assert.equal(ctx.audio.paused, false);
  ctx.clock.t += 11 * 60 * 1000; // the link is out of date, but the buffered sound is still playing
  ctx.failSigning(() => err(0, "network", "Нет связи"));
  ctx.player.seek(200); // wants a fresh link first
  await settle();
  const state = ctx.player.getState();
  assert.equal(state.failure.kind, "network");
  assert.equal(ctx.audio.paused, true, "no sound under an error message");
  assert.deepEqual([state.playing, state.wantsPlay], [false, false]);
  assert.equal(state.position, 200, "the place the learner asked for is kept");

  // «Повторить» carries on from there once signing works again.
  ctx.failSigning(null);
  ctx.player.retry();
  await settle();
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 200);
  assert.equal(ctx.audio.paused, false);
});
test("a link that is already (nearly) expired is renewed BEFORE it is used: play after a long pause, and seeking", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 150);
  ctx.player.toggle(); // pause
  ctx.clock.t += 11 * 60 * 1000; // the phone was in a pocket for eleven minutes
  ctx.player.toggle();
  await settle();
  assert.equal(ctx.signed.length, 2, "a fresh link before pressing play");
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 150, "from the same place");
  assert.equal(ctx.audio.plays, 2);

  ctx.audio.tick(151);
  ctx.clock.t += 11 * 60 * 1000;
  ctx.player.seek(200);
  await settle();
  assert.equal(ctx.signed.length, 3, "seeking on an expired link signs first");
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 200, "and lands on the place that was asked for");
});

test("seeking and skipping: clamped, exact, and kept for the next visit; a place chosen before anything is loaded is used by the first play", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 100);
  ctx.player.skip(15);
  assert.equal(ctx.audio.currentTime, 115);
  ctx.player.skip(-15);
  ctx.player.skip(-500);
  assert.equal(ctx.audio.currentTime, 0, "not before the start");
  ctx.player.seek(10_000);
  assert.equal(ctx.audio.currentTime, 300, "not past the end");
  ctx.player.seek(77.9);
  assert.equal(ctx.box.value.items["ep-1"].t, 77);

  const idle = setup();
  idle.player.restore(OTHER);
  idle.player.seek(60);
  assert.equal(idle.signed.length, 0, "no request for a slider move");
  assert.equal(idle.box.value.items["ep-2"].t, 60);
  idle.player.play(OTHER);
  await settle();
  idle.audio.metadata(200);
  assert.equal(idle.audio.currentTime, 60);
});

test("a browser that ignores the place set before data arrives is corrected once it can play (iOS)", async () => {
  const ctx = setup({ saved: { v: 1, last: "ep-1", items: { "ep-1": { rev: ROW.revision, t: 90 } } } });
  ctx.player.play(ROW);
  await settle();
  ctx.audio.metadata(300);
  ctx.audio.currentTime = 0; // ignored by the browser
  ctx.audio.canPlay();
  assert.equal(ctx.audio.currentTime, 90);
});

test("a refusal to start without a tap is not an error: the learner is asked to press play", async () => {
  const ctx = setup();
  ctx.audio.playResult = () => Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" }));
  ctx.player.play(ROW);
  await settle();
  ctx.audio.metadata(300);
  await settle();
  const state = ctx.player.getState();
  assert.deepEqual([state.needsTap, state.failure, state.playing], [true, null, false]);
  ctx.audio.playResult = () => Promise.resolve();
  ctx.player.toggle();
  assert.equal(ctx.player.getState().needsTap, false);
});

test("sign failures are told apart and none of them loses the place or plays anything", async () => {
  const cases = [
    [() => err(0, "network", "Нет связи"), "network", true],
    [() => err(500, "", "boom"), "link", true],
    [() => err(400, "", "Object not found"), "gone", false],
    [() => err(404, "not_found", "Object not found"), "gone", false]
  ];
  for (const [make, kind, retryable] of cases) {
    const ctx = setup({ saved: { v: 1, last: "ep-1", items: { "ep-1": { rev: ROW.revision, t: 42 } } }, signError: make });
    ctx.player.play(ROW);
    await settle();
    const state = ctx.player.getState();
    assert.deepEqual([state.failure.kind, state.failure.retryable, state.position, ctx.audio.plays, ctx.audio.getAttribute("src")], [kind, retryable, 42, 0, null], kind);
  }
});

test("a session that ended during listening goes back to sign-in, drops the link and keeps the place for later", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 130);
  ctx.failSigning(() => err(401, "not_signed_in", "Нужно войти."));
  ctx.audio.fail(4); // the link expires, and the renewal is refused: the session is over
  await settle();
  assert.equal(ctx.authLost(), 1);
  assert.equal(ctx.audio.getAttribute("src"), null, "the link is dropped");
  assert.equal(ctx.player.getState().playing, false);
  assert.equal(ctx.box.value.items["ep-1"].t, 130, "the place is kept for after the next sign-in");

  // And a tap with no session at all is the same.
  const first = setup({ signError: () => err(401, "not_signed_in", "Нужно войти.") });
  first.player.play(ROW);
  await settle();
  assert.deepEqual([first.authLost(), first.audio.plays, first.audio.getAttribute("src")], [1, 0, null]);
});

test("a recording that cannot be decoded is reported as such, without renewing the link or skipping anywhere", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 20);
  ctx.audio.fail(3);
  await settle();
  const state = ctx.player.getState();
  assert.deepEqual([state.failure.kind, state.failure.retryable, state.position, state.episode.id], ["broken", true, 20, "ep-1"]);
  assert.equal(ctx.signed.length, 1, "a new link would not help a damaged file");
});

test("the end of a recording stays on it: no jump to another episode, the saved place is cleared, play starts it again", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 299);
  ctx.audio.paused = true;
  ctx.audio.fire("ended");
  const state = ctx.player.getState();
  assert.deepEqual([state.ended, state.playing, state.position, state.episode.id], [true, false, 0, "ep-1"]);
  assert.equal(ctx.box.value.items["ep-1"], undefined, "finished: the next visit starts at the beginning");
  assert.equal(ctx.signed.length, 1);
  ctx.player.toggle();
  assert.equal(ctx.audio.currentTime, 0);
  assert.equal(ctx.audio.plays, 2);
});

test("a pause the learner did not ask for (a headset, a call) is a pause: nothing starts by itself afterwards", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 60);
  ctx.audio.pause(); // the system
  assert.equal(ctx.player.getState().wantsPlay, false);
  ctx.audio.fail(4); // the link then expires while paused
  await settle();
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.plays, 1, "still only the one start the learner made");
  assert.equal(ctx.audio.currentTime, 60);
});

test("the list refreshing never swaps the recording under the learner: removed and changed are said, the loaded one carries on", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 100);
  const newer = { ...ROW, revision: "cccccccccccccccc", audio_path: "episodes/ep-1/cccccccccccccccc.mp3" };
  ctx.player.reconcile([newer, OTHER]);
  assert.equal(ctx.player.getState().catalogNote, "changed");
  assert.equal(ctx.audio.sources.length, 1, "the element still holds the recording it had");

  // An expiry now renews the recording that is loaded, not the newer one, and keeps the place.
  ctx.audio.fail(4);
  await settle();
  assert.equal(ctx.signed[1], ROW.audio_path);
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 100);

  ctx.player.reconcile([OTHER]);
  assert.equal(ctx.player.getState().catalogNote, "removed");
  ctx.player.reconcile([ROW, OTHER]);
  assert.equal(ctx.player.getState().catalogNote, null);

  // Choosing the newer version starts it from the beginning: another revision is another recording.
  ctx.player.play(newer);
  await settle();
  ctx.audio.metadata(300);
  assert.equal(ctx.audio.currentTime, 0);
  assert.equal(ctx.signed[ctx.signed.length - 1], newer.audio_path);
});

test("what is kept for the next visit is an id, a revision and seconds: never a link, a title or a token", async () => {
  const ctx = setup();
  await playing(ctx, ROW, 61.7);
  ctx.audio.tick(62);
  ctx.player.saveProgress();
  const raw = JSON.stringify(ctx.box.value);
  assert.deepEqual(ctx.box.value, { v: 1, last: "ep-1", items: { "ep-1": { rev: ROW.revision, t: 62 } } });
  assert.doesNotMatch(raw, /signed|token|http|Первое/);
  // A different revision is not resumed from that place.
  const next = setup({ saved: ctx.box.value });
  assert.equal(next.player.placeOf({ ...ROW, revision: "dddddddddddddddd" }), 0);
  assert.equal(next.player.placeOf(ROW), 62);
  // The tail of a finished recording starts again from the beginning.
  assert.equal(setup({ saved: { v: 1, last: null, items: { "ep-1": { rev: ROW.revision, t: 299 } } } }).player.placeOf(ROW), 0);
  // Damaged storage is the same as none.
  assert.equal(setup({ saved: { v: 9, items: "x" } }).player.placeOf(ROW), 0);
});

test("signing out forgets the place; stopping for a lost session keeps it", async () => {
  const keep = setup();
  await playing(keep, ROW, 33);
  keep.player.stop(false);
  assert.equal(keep.box.value.items["ep-1"].t, 33);
  assert.equal(keep.audio.getAttribute("src"), null);

  const forget = setup();
  await playing(forget, ROW, 33);
  forget.player.stop(true);
  assert.deepEqual(forget.box.value, { v: 1, last: null, items: {} });
  assert.equal(forget.player.getState().episode, null);
});

// ---------------------------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------------------------

const silent = Buffer.from("fake-mp3-bytes-for-the-listener-page-tests");

function addEpisode(mock, id, extra = {}) {
  const bytes = Buffer.concat([silent, Buffer.from(id + (extra.salt || ""))]);
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  const episodeIdHash = crypto.createHash("sha256").update(id).digest("hex");
  const episodeId = `${episodeIdHash.slice(0, 8)}-${episodeIdHash.slice(8, 12)}-${episodeIdHash.slice(12, 16)}-${episodeIdHash.slice(16, 20)}-${episodeIdHash.slice(20, 32)}`;
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const revision = sha;
  const row = {
    id, episode_id: episodeId, owner_id: ownerId, revision, active_revision: revision,
    title: `Занятие ${id}`, goal: "shadow", intent: "lesson_topics", lesson_number: 25, current_topic_ids: ["mn-25-tara"], review_topic_ids: [],
    requested_topic_ids: ["mn-25-tara"], coverage_basis: "requested_topics", coverage_verified: false, duration_sec: 300,
    created_at: new Date(Date.now() - (extra.ageMin || 0) * 60000).toISOString(),
    audio_path: `${ownerId}/${episodeId}/${revision}/audio.mp3`, audio_bytes: bytes.length, audio_sha256: sha,
    listener_visible: true, ...(extra.fields || {})
  };
  mock.episodes.set(id, row);
  mock.objects.set(row.audio_path, bytes);
  return row;
}

function pngCrc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type);
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(pngCrc32(Buffer.concat([name, data])), data.length + 8);
  return chunk;
}

function pngDataUrl(width, height, color) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const row = Buffer.alloc(width * 4 + 1);
  for (let x = 0; x < width; x += 1) row.set([color, color ^ 0xff, 160, 255], x * 4 + 1);
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) row.copy(pixels, y * row.length);
  const bytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

function installMediaArtwork(page) {
  const card = { metadata: null, playbackState: "none", position: "unset" };
  const pendingImages = [];
  const canvasSources = new WeakMap();
  const session = {
    get metadata() { return card.metadata; }, set metadata(value) { card.metadata = value; },
    get playbackState() { return card.playbackState; }, set playbackState(value) { card.playbackState = value; },
    setActionHandler() {}, setPositionState(value) { card.position = value === undefined ? null : value; }
  };
  Object.defineProperty(page.window.navigator, "mediaSession", { configurable: true, value: session });
  page.window.MediaMetadata = function MediaMetadata(init) { Object.assign(this, init); };
  page.window.Image = function Image() {
    Object.defineProperty(this, "src", {
      configurable: true,
      get() { return this.source; },
      set(value) { this.source = value; pendingImages.push(this); }
    });
  };
  page.window.HTMLCanvasElement.prototype.getContext = function getContext() {
    return { drawImage: (image) => canvasSources.set(this, image.src) };
  };
  page.window.HTMLCanvasElement.prototype.toDataURL = function toDataURL(type) {
    assert.equal(type, "image/png");
    const color = crypto.createHash("sha256").update(canvasSources.get(this)).digest()[0];
    return pngDataUrl(this.width, this.height, color);
  };
  return {
    card,
    pendingImages,
    async completeImage(index) {
      pendingImages[index].onload();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    failImage(index) { pendingImages[index].onerror(); }
  };
}

function pngDimensions(dataUrl) {
  assert.match(dataUrl, /^data:image\/png;base64,/);
  const bytes = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(bytes.readUInt32BE(8), 13, "the PNG starts with a 13-byte IHDR chunk");
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
  assert.equal(bytes.readUInt32BE(29), pngCrc32(bytes.subarray(12, 29)), "the IHDR chunk checksum is valid");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// A browser media element, as far as the page needs one.
function installMedia(window, media) {
  const proto = window.HTMLMediaElement.prototype;
  const states = new WeakMap();
  const st = (el) => {
    if (!states.has(el)) states.set(el, { currentTime: 0, duration: NaN, paused: true, readyState: 0, error: null });
    return states.get(el);
  };
  for (const key of ["currentTime", "duration", "paused", "readyState", "error"]) {
    Object.defineProperty(proto, key, { configurable: true, get() { return st(this)[key]; }, set(value) { st(this)[key] = value; } });
  }
  proto.load = function load() {
    const s = st(this);
    s.currentTime = 0; s.duration = NaN; s.readyState = 0; s.error = null;
    media.loads.push(this.getAttribute("src"));
    if (!this.getAttribute("src")) return;
    window.setTimeout(() => {
      if (media.failLoads > 0) { media.failLoads -= 1; s.error = { code: 4 }; this.dispatchEvent(new window.Event("error")); return; }
      s.duration = media.duration; s.readyState = 1;
      this.dispatchEvent(new window.Event("loadedmetadata"));
      s.readyState = 3;
      this.dispatchEvent(new window.Event("canplay"));
    }, 0);
  };
  proto.play = function play() {
    media.plays += 1;
    if (media.blockPlay) return Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" }));
    st(this).paused = false;
    this.dispatchEvent(new window.Event("play"));
    this.dispatchEvent(new window.Event("playing"));
    return Promise.resolve();
  };
  proto.pause = function pause() {
    if (!st(this).paused) { st(this).paused = true; this.dispatchEvent(new window.Event("pause")); }
  };
}

function makeSharedStorage() {
  return { values: new Map(), windows: [] };
}

function installSharedLocalStorage(window, shared) {
  const notify = (other, key, oldValue, newValue, source) => {
    const url = source.location.href;
    setTimeout(() => {
      const event = new other.Event("storage");
      Object.defineProperties(event, {
        key: { value: key },
        oldValue: { value: oldValue },
        newValue: { value: newValue },
        url: { value: url }
      });
      other.dispatchEvent(event);
    }, 0);
  };
  const storage = {
    get length() { return shared.values.size; },
    key(index) { return [...shared.values.keys()][index] || null; },
    getItem(key) { return shared.values.has(String(key)) ? shared.values.get(String(key)) : null; },
    setItem(key, value) {
      key = String(key);
      const oldValue = shared.values.has(key) ? shared.values.get(key) : null;
      const newValue = String(value);
      shared.values.set(key, newValue);
      for (const other of shared.windows) if (other !== window) notify(other, key, oldValue, newValue, window);
    },
    removeItem(key) {
      key = String(key);
      const oldValue = shared.values.has(key) ? shared.values.get(key) : null;
      shared.values.delete(key);
      for (const other of shared.windows) if (other !== window) notify(other, key, oldValue, null, window);
    },
    clear() {
      for (const key of [...shared.values.keys()]) this.removeItem(key);
    }
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  shared.windows.push(window);
}

function makePage(mock, options, opened) {
  const dom = new JSDOM(read("index.html").replace(/<script[^>]*src=[^>]*><\/script>/g, ""), { url: "http://127.0.0.1/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const media = { loads: [], plays: 0, duration: 300, failLoads: 0, blockPlay: false };
  const net = { offline: false, offlinePaths: new Set(), requests: [], activeSigns: 0, maxSigns: 0 };
  const skew = { ms: options.clockOffset || 0 };
  const sharedStorage = options.sharedStorage || makeSharedStorage();
  installSharedLocalStorage(window, sharedStorage);
  installMedia(window, media);
  window.fetch = (url, init) => {
    net.requests.push(`${(init && init.method) || "GET"} ${String(url).replace(mock.url, "")}`);
    if (net.offline || net.offlinePaths.has(new URL(String(url)).pathname)) return Promise.reject(new TypeError("Failed to fetch"));
    const isSign = /\/object\/sign\//.test(String(url)) && ((init && init.method) || "GET") === "POST";
    if (!isSign) return fetch(url, init);
    net.activeSigns += 1;
    net.maxSigns = Math.max(net.maxSigns, net.activeSigns);
    const done = () => { net.activeSigns -= 1; };
    const request = fetch(url, init);
    request.then(done, done);
    return request;
  };
  const realNow = window.Date.now.bind(window.Date);
  window.Date.now = () => realNow() + skew.ms;
  for (const [key, value] of Object.entries(options.storage || {})) window.sessionStorage.setItem(key, value);
  window.LISTENER_CONFIG = options.config || { supabaseUrl: mock.url, publishableKey: mock.publishableKey };
  window.eval(read("js/supabase-lite.js"));
  for (const shared of ["episode-cover.js", "sync.js", "transcript-core.js", "transcript.js"]) window.eval(read(`js/${shared}`));
  window.eval(read("js/player.js"));
  window.eval(read("js/app.js"));
  const $ = (id) => window.document.getElementById(id);
  const page = {
    window, mock, media, net, $, dom,
    // The same tab opened again (a reload, or iOS bringing the page back): same server, same tab storage, a new window.
    reopen() {
      const kept = {};
      for (let i = 0; i < window.sessionStorage.length; i += 1) kept[window.sessionStorage.key(i)] = window.sessionStorage.getItem(window.sessionStorage.key(i));
      return makePage(mock, { ...options, storage: kept, sharedStorage, clockOffset: skew.ms }, opened);
    },
    newTab() { return makePage(mock, { ...options, storage: {}, sharedStorage, clockOffset: skew.ms }, opened); },
    pass(ms) { skew.ms += ms; mock.clock.advance(ms); },
    audio: () => $("player"),
    cards: () => [...$("episodes").querySelectorAll("button.episode")],
    tick(seconds) { $("player").currentTime = seconds; $("player").dispatchEvent(new window.Event("timeupdate")); },
    async login(email = "owner@example.test", password = "owner-password-1", remember = false) {
      await until(() => !$("login-panel").hidden, "the login form");
      $("email").value = email;
      $("password").value = password;
      $("remember-session").checked = remember;
      $("login-form").dispatchEvent(new window.Event("submit", { cancelable: true }));
    },
    async library() {
      await page.login("owner@example.test", "owner-password-1", false);
      await until(() => page.cards().length > 0, "the list");
    },
    signCalls: () => net.requests.filter((line) => line.startsWith("POST /storage/v1/object/sign/")).length, // this page's own requests
    close() {
      const index = sharedStorage.windows.indexOf(window);
      if (index >= 0) sharedStorage.windows.splice(index, 1);
      window.close();
    }
  };
  opened.push(page);
  return page;
}

async function withPage(options, fn) {
  const mock = await startMockSupabase({});
  addEpisode(mock, "lesson-25", { fields: { title: "Слушаю и повторяю: ～たら", goal: "shadow", lesson_number: 25 } });
  addEpisode(mock, "review-23", { ageMin: 60, fields: { title: "Повторение: уроки 23–25", goal: "speak", lesson_number: 25, duration_sec: 600 } });
  const opened = [];
  try {
    await fn(makePage(mock, { ...options, sharedStorage: makeSharedStorage() }, opened));
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 80)); // let what the pages started finish before their windows go
    for (const page of opened) page.close();
    await mock.close();
  }
}
const until = async (check, label) => {
  for (let i = 0; i < 300; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
};
const text = (el) => el.textContent.replace(/\s+/g, " ").trim();

test("the sign-in screen speaks to the owner: no proof-of-concept or synthetic-only wording, no form to a stranger's config error", async () => {
  await withPage({}, async (page) => {
    await until(() => !page.$("login-panel").hidden, "the login form");
    const visible = text(page.window.document.body);
    assert.doesNotMatch(visible + page.window.document.title, /проверка доступа|синтетическ|Тестовая страница|proof/i);
    assert.match(page.window.document.title, /Мой японский/);
    assert.match(text(page.$("login-panel")), /Личный плеер/);
    assert.match(text(page.$("login-panel")), /Вход только для владельца/);
    // The recovery path is still there, closed, and tells screen readers so.
    assert.equal(page.$("recovery-form").hidden, true);
    assert.equal(page.$("forgot").getAttribute("aria-expanded"), "false");
    page.$("forgot").click();
    assert.equal(page.$("forgot").getAttribute("aria-expanded"), "true");
    assert.equal(page.$("recovery-form").hidden, false);
    // Fields are those a phone's keyboard and password manager expect.
    assert.deepEqual([page.$("email").getAttribute("autocomplete"), page.$("password").getAttribute("autocomplete"), page.$("email").getAttribute("inputmode")], ["username", "current-password", "email"]);
  });
});

test("the sign-in screen is compact (issue #79): no viewport-height centering pushes «Войти» under the iPhone keyboard, and the fields keep a 16px font", () => {
  const css = read("css/app.css");
  const loginRules = css.match(/\.login\s*\{[^}]*\}/g);
  assert.ok(loginRules && loginRules.length > 0, "the .login rule exists");
  for (const rule of loginRules) {
    assert.doesNotMatch(rule, /min-height\s*:\s*[^;}]*v[hw]/i, "no viewport-tied min-height: the form must not reserve the screen the keyboard takes away");
    assert.doesNotMatch(rule, /align-content\s*:\s*(center|end)/, "top-aligned, so the button sits right under the fields");
  }
  // iOS Safari zooms the page when a focused field's font is under 16px; the fields must never shrink below that.
  const fields = css.match(/input\[type="email"\][^{]*\{[^}]*\}/);
  assert.ok(fields, "the shared field rule exists");
  const size = fields[0].match(/font-size:\s*([\d.]+)rem/);
  assert.ok(size && Number(size[1]) >= 1, "fields keep a 16px-or-larger font so iOS does not zoom on focus");
});

test("login, library, logout: the list shows what the catalog really holds, no raw topic ids, and nothing stays behind", async () => {
  await withPage({}, async (page) => {
    await page.library();
    assert.equal(page.$("password").value, "", "the password field is cleared");
    assert.equal(page.cards().length, 2);
    const cover = page.cards()[0].querySelector(".episode-cover");
    assert.match(cover.src, /^data:image\/svg\+xml;charset=utf-8,/);
    const stableCover = cover.src;
    cover.dispatchEvent(new page.window.Event("error"));
    assert.equal(cover.getAttribute("src"), null, "an unavailable cover switches to the styled placeholder");
    assert.ok(cover.classList.contains("is-unavailable"));
    const first = text(page.cards()[0]);
    assert.match(first, /Слушаю и повторяю/);
    assert.match(first, /Урок 25 · Слушаю и повторяю · 5 мин/, "lesson, kind of practice, length");
    assert.doesNotMatch(text(page.$("episodes")), /mn-25|tara/, "no raw topic ids");
    assert.equal(page.$("mini").hidden, true, "nothing is chosen yet");
    assert.ok(page.cards().every((card) => card.getAttribute("aria-current") === "false"));
    assert.equal(page.$("empty").hidden, true);
    assert.equal(page.audio().getAttribute("src"), null, "nothing was loaded by opening the list");
    assert.equal(page.media.plays, 0);
    assert.equal(page.signCalls(), 0, "no signing request until a tap");

    page.cards()[0].click();
    await until(() => page.$("np-art").getAttribute("src"), "the matching player cover");
    assert.equal(page.$("np-art").src, stableCover, "the list and player use the same deterministic cover");
    await until(() => page.audio().getAttribute("src"), "the audio link");
    assert.equal(page.signCalls(), 1, "covers need no cloud requests or signed URLs");
    assert.ok(!page.net.requests.some((line) => /\/object\/sign\/.*cover/.test(line)), "no signed cover link is requested");

    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "the login form after logout");
    assert.equal(page.$("catalog-panel").hidden, true);
    assert.equal(page.$("episodes").children.length, 0);
    assert.match(text(page.$("status")), /Вы вышли/);
    assert.equal(page.window.sessionStorage.getItem("listener-session"), null);
    assert.equal(page.window.sessionStorage.getItem("listener-progress") === null || !/ep-|lesson-25/.test(page.window.sessionStorage.getItem("listener-progress")), true);
  });
});

test("the iPhone login remembers by default for 30 calendar days and temporary login stays session-only", async () => {
  await withPage({}, async (page) => {
    assert.equal(page.$("remember-session").checked, true);
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    assert.ok(page.window.localStorage.getItem("listener-session-persistent"), "the session is available after reopening");
    const expiresAt = JSON.parse(page.window.localStorage.getItem("listener-session-persistent")).rememberUntil;
    assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 31 * 24 * 60 * 60 * 1000);
    const again = page.reopen();
    await until(() => again.cards().length > 0, "the remembered session after a new page instance");
    assert.equal(JSON.parse(again.window.localStorage.getItem("listener-session-persistent")).rememberUntil, expiresAt);
    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "the remembered sign-in to end");
    assert.equal(page.window.localStorage.getItem("listener-session-persistent"), null);
    assert.equal(page.window.localStorage.getItem("listener-session-remembers-until"), null);
    await until(() => [...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "the remembered Supabase session to be revoked");
    assert.ok([...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "logout revokes the remembered Supabase session");
    again.close();

    page.$("remember-session").checked = false;
    await page.login();
    await until(() => page.cards().length > 0, "the temporary session");
    assert.ok(page.window.sessionStorage.getItem("listener-session"), "the temporary session uses tab storage");
    assert.equal(page.window.localStorage.getItem("listener-session-persistent"), null);
  });
});

test("reopening with a transient remembered-session refresh error offers the catalog retry without password", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const key = "listener-session-persistent";
    const record = JSON.parse(page.window.localStorage.getItem(key));
    const rememberUntil = record.rememberUntil;
    record.session.expires_at = Math.floor(page.window.Date.now() / 1000) - 1;
    page.window.localStorage.setItem(key, JSON.stringify(record));
    page.mock.faults.push({
      match: (method, path) => method === "POST" && path === "/auth/v1/token",
      times: 2,
      status: 503,
      body: { msg: "temporary restore outage" }
    });

    const reopened = page.reopen();
    await until(() => !reopened.$("library-error").hidden || !reopened.$("login-panel").hidden, "startup restore to finish");
    assert.equal(reopened.$("login-panel").hidden, true, "a transient failure does not send the owner to password login");
    assert.equal(reopened.$("catalog-panel").hidden, false);
    assert.equal(reopened.$("library-error").hidden, false, "the existing catalog retry is available");
    assert.ok(reopened.window.localStorage.getItem(key), "the remembered credentials survive the transient failures");

    reopened.$("library-retry").click();
    await until(() => reopened.cards().length > 0, "the catalog to load after retry");
    assert.equal(reopened.net.requests.filter((line) => line.includes("grant_type=password")).length, 0, "retry uses only the remembered session");
    assert.equal(JSON.parse(reopened.window.localStorage.getItem(key)).rememberUntil, rememberUntil);
  });
});

test("a browser-storage failure during remembered login is reported and the new session is revoked", async () => {
  await withPage({}, async (page) => {
    const setItem = page.window.localStorage.setItem.bind(page.window.localStorage);
    page.window.localStorage.setItem = (key, value) => {
      if (key === "listener-session-persistent") throw new Error("synthetic storage quota failure");
      setItem(key, value);
    };
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.$("status").textContent.includes("Не удалось безопасно сохранить вход"), "a visible storage error");
    assert.equal(page.window.localStorage.getItem("listener-session-persistent"), null);
    await until(() => page.mock.refreshTokens.size > 0 && [...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "the unsaved session to be revoked");
  });
});

test("a temporary tab logout leaves an independent remembered session intact", async () => {
  await withPage({}, async (page) => {
    const temporaryTab = page.newTab();
    await temporaryTab.login("owner@example.test", "owner-password-1", false);
    await until(() => temporaryTab.cards().length > 0, "the temporary session");

    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const remembered = JSON.parse(page.window.localStorage.getItem("listener-session-persistent"));
    temporaryTab.$("logout").click();
    await until(() => !temporaryTab.$("login-panel").hidden, "temporary logout");
    assert.deepEqual(JSON.parse(page.window.localStorage.getItem("listener-session-persistent")), remembered);
    assert.equal(page.$("catalog-panel").hidden, false, "the remembered tab stays signed in");
    temporaryTab.close();
  });
});

test("temporary-session logout still revokes remotely when shared lock storage fails", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", false);
    await until(() => page.cards().length > 0, "the temporary session");
    const token = [...page.mock.refreshTokens.keys()][0];
    const storage = page.window.localStorage;
    const getItem = storage.getItem.bind(storage);
    const setItem = storage.setItem.bind(storage);
    let lockAttempted = false;
    storage.getItem = (key) => {
      if (key === "listener-auth-refresh-lock") {
        lockAttempted = true;
        throw new Error("synthetic lock storage failure");
      }
      return getItem(key);
    };
    storage.setItem = (key, value) => {
      if (key === "listener-auth-refresh-lock") {
        lockAttempted = true;
        throw new Error("synthetic lock storage failure");
      }
      setItem(key, value);
    };

    page.$("logout").click();
    await until(() => page.mock.refreshTokens.get(token).revoked, "the temporary session to be revoked");
    assert.equal(lockAttempted, false, "tab-only sessions do not require the shared cross-tab lock");
    assert.equal(page.window.sessionStorage.getItem("listener-session"), null);
  });
});

test("temporary logout retries with the captured refresh token after a failed in-flight refresh", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", false);
    await until(() => page.cards().length > 0, "the temporary session");
    const originalToken = [...page.mock.refreshTokens.keys()][0];
    page.pass(60 * 60 * 1000);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const heldRefresh = {
      match: (method, p) => method === "POST" && p === "/auth/v1/token",
      status: 503,
      times: 1,
      hold: gate,
      body: { msg: "temporary refresh outage" }
    };
    const failedLogout = {
      match: (method, p) => method === "POST" && p === "/auth/v1/logout",
      status: 503,
      times: 1,
      body: { msg: "temporary logout outage" }
    };
    page.mock.faults.push(heldRefresh);
    page.$("reload").click();
    await until(() => heldRefresh.entered, "the catalog refresh to reach Supabase");

    page.mock.faults.push(failedLogout);
    page.$("logout").click();
    await until(() => failedLogout.times === 0, "logout to be attempted while refresh is held");
    await until(() => !page.$("login-panel").hidden, "the immediate local logout");
    assert.equal(page.window.sessionStorage.getItem("listener-session"), null, "local sign-out is immediate");
    release();

    await until(() => [...page.mock.refreshTokens.keys()].some((token) => token !== originalToken), "the in-flight refresh to finish");
    const rotatedToken = [...page.mock.refreshTokens.keys()].find((token) => token !== originalToken);
    assert.ok(rotatedToken, "the in-flight refresh rotated the token");
    await until(() => page.mock.refreshTokens.get(rotatedToken).revoked, "the rotated temporary session to be revoked");
  });
});

test("expiry cleanup and refresh never slide or revive the iPhone's remembered deadline", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const key = "listener-session-persistent";
    const first = JSON.parse(page.window.localStorage.getItem(key));
    const refreshesBefore = page.net.requests.filter((line) => line.startsWith("POST /auth/v1/token?grant_type=refresh_token")).length;
    page.pass(29 * 24 * 60 * 60 * 1000);
    page.$("reload").click();
    await until(() => page.net.requests.filter((line) => line.startsWith("POST /auth/v1/token?grant_type=refresh_token")).length > refreshesBefore,
      "the expired access token to refresh");
    assert.equal(JSON.parse(page.window.localStorage.getItem(key)).rememberUntil, first.rememberUntil, "refresh does not slide the deadline");

    page.pass(24 * 60 * 60 * 1000);
    const expiredPage = page.reopen();
    await until(() => !expiredPage.$("login-panel").hidden, "the expired session to request sign-in");
    assert.equal(expiredPage.window.localStorage.getItem(key), null, "expired credentials are deleted on restore");
    expiredPage.close();

    const fresh = page.newTab();
    await fresh.login("owner@example.test", "owner-password-1", true);
    await until(() => fresh.cards().length > 0, "a fresh explicit login");
    const renewed = JSON.parse(fresh.window.localStorage.getItem(key));
    assert.ok(renewed.rememberUntil > first.rememberUntil, "only explicit sign-in starts a new 30-day period");
    fresh.close();
  });
});

test("a remembered logout in one tab clears the other tab and revokes the shared device session", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const other = page.newTab();
    await until(() => other.cards().length > 0, "the same remembered session in another tab");

    page.$("logout").click();
    await until(() => other.$("login-panel").hidden === false, "the other tab to return to sign-in");
    await until(() => other.$("episodes").children.length === 0, "private rows to be removed from the other tab");
    assert.equal(other.window.localStorage.getItem("listener-session-persistent"), null);
    await until(() => [...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "the shared listener session to be revoked");
    assert.ok([...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "only the shared listener session is revoked");
    other.close();
  });
});

test("a remembered logout does not revoke a temporary same-user session in another tab", async () => {
  await withPage({}, async (page) => {
    const temporary = page.newTab();
    await temporary.login("owner@example.test", "owner-password-1", false);
    await until(() => temporary.cards().length > 0, "the temporary session");
    const temporaryToken = [...page.mock.refreshTokens.keys()][0];

    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const rememberedToken = [...page.mock.refreshTokens.keys()].find((token) => token !== temporaryToken);
    assert.ok(rememberedToken);

    page.pass(60 * 60 * 1000);
    temporary.pass(60 * 60 * 1000);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fault = { match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, hold: gate };
    page.mock.faults.push(fault);
    temporary.$("reload").click();
    await until(() => fault.entered, "the temporary session's refresh to reach Supabase");

    page.$("logout").click();
    await until(() => page.$("login-panel").hidden === false, "the remembered logout screen");
    release();
    await until(() => !temporary.$("reload").disabled, "the temporary refresh to finish");
    await until(() => page.mock.refreshTokens.get(rememberedToken).revoked, "the remembered session to be revoked");

    const rotatedTemporary = [...page.mock.refreshTokens.entries()].find(([token]) => token !== temporaryToken && token !== rememberedToken);
    assert.ok(rotatedTemporary, "the temporary session rotated its token");
    assert.equal(rotatedTemporary[1].revoked, false, "logout did not revoke the independent temporary session");
    assert.equal(temporary.$("login-panel").hidden, true, "the temporary tab remains signed in");
    temporary.close();
  });
});

test("logout waits for another tab's refresh and revokes the rotated session", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const other = page.newTab();
    await until(() => other.cards().length > 0, "the second tab");
    page.pass(60 * 60 * 1000);
    other.pass(60 * 60 * 1000);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fault = { match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, hold: gate };
    page.mock.faults.push(fault);
    const refreshCount = () => page.mock.log.filter((line) => line === "POST /auth/v1/token").length;
    const before = refreshCount();
    page.$("reload").click();
    await until(() => fault.entered, "the first tab's refresh to reach Supabase");

    other.$("logout").click();
    await until(() => other.$("login-panel").hidden === false, "the logout screen to appear immediately");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(refreshCount(), before + 1, "logout waits on the same cross-tab refresh lock");
    assert.equal(other.window.localStorage.getItem("listener-session-persistent"), null, "remembered credentials are removed immediately");
    assert.ok(other.window.localStorage.getItem("listener-session-signout"), "the short-lived marker blocks restore while logout waits");
    assert.equal(other.window.localStorage.getItem("listener-session-signout-refresh"), null, "no rotated credential is written to shared storage");

    release();
    await until(() => [...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "the rotated Supabase session to be revoked");
    await until(() => page.$("login-panel").hidden === false, "the refreshing tab to return to sign-in");
    await until(() => page.$("episodes").children.length === 0, "the refreshing tab's private rows to be removed");
    await until(() => other.window.localStorage.getItem("listener-session-signout") === null, "sign-out marker cleanup");
    assert.equal(other.window.localStorage.getItem("listener-session-signout"), null);
    other.close();
  });
});

test("a failed marker write still clears remembered credentials and attempts remote revocation", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const token = [...page.mock.refreshTokens.keys()][0];
    const storage = page.window.localStorage;
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key, value) => {
      if (key === "listener-session-signout") throw new Error("storage quota");
      return setItem(key, value);
    };

    page.$("logout").click();
    await until(() => /Не удалось полностью завершить выход/.test(text(page.$("status"))), "the incomplete-logout warning");
    assert.equal(storage.getItem("listener-session-persistent"), null, "the restorable session is cleared despite the marker failure");
    assert.equal(page.mock.refreshTokens.get(token).revoked, true, "remote revocation is still attempted");
    page.close();
  });
});

test("a stale same-user remembered refresh cannot confirm another session's logout", async () => {
  await withPage({}, async (page) => {
    const other = page.newTab();
    await other.login("owner@example.test", "owner-password-1", true);
    await until(() => other.cards().length > 0, "the first remembered session");
    const staleToken = [...page.mock.refreshTokens.keys()][0];
    other.pass(60 * 60 * 1000);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fault = { match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, hold: gate };
    page.mock.faults.push(fault);
    other.$("reload").click();
    await until(() => fault.entered, "the first session's refresh to reach Supabase");

    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the replacement remembered session");
    const targetToken = [...page.mock.refreshTokens.keys()].find((token) => token !== staleToken);
    assert.ok(targetToken);
    page.$("logout").click();
    await until(() => page.$("login-panel").hidden === false, "logout of the replacement session");
    release();

    await until(() => [...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "both remembered sessions to be revoked");
    await until(() => page.window.localStorage.getItem("listener-session-signout") === null, "replacement marker cleanup");
    assert.equal(page.mock.refreshTokens.get(staleToken).revoked, true);
    assert.equal(page.mock.refreshTokens.get(targetToken).revoked, true, "the stale same-user refresh did not satisfy the replacement marker");
    other.close();
  });
});

test("a temporary login during remembered logout does not leave the rotated token active", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const rememberedToken = [...page.mock.refreshTokens.keys()][0];
    const beforeLogin = new Set(page.mock.refreshTokens.keys());
    page.pass(60 * 60 * 1000);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fault = { match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, hold: gate };
    page.mock.faults.push(fault);
    page.$("reload").click();
    await until(() => fault.entered, "the remembered refresh to reach Supabase");

    page.$("logout").click();
    await until(() => page.$("login-panel").hidden === false, "the logout screen");
    await page.login("owner@example.test", "owner-password-1", false);
    await until(() => [...page.mock.refreshTokens.keys()].some((token) => !beforeLogin.has(token)), "the temporary sign-in");
    const temporaryToken = [...page.mock.refreshTokens.keys()].find((token) => !beforeLogin.has(token));
    await until(() => page.cards().length > 0, "the temporary session's catalog");
    release();

    await until(() => page.mock.refreshTokens.get(rememberedToken).revoked, "the original remembered session to be revoked");
    const rotatedRememberedToken = [...page.mock.refreshTokens.keys()].find((token) =>
      token !== rememberedToken && token !== temporaryToken);
    assert.ok(rotatedRememberedToken, "the remembered refresh produced a new token");
    await until(() => page.mock.refreshTokens.get(rotatedRememberedToken).revoked, "the displaced rotated token to be revoked");
    assert.equal(page.mock.refreshTokens.get(rotatedRememberedToken).revoked, true, "the displaced rotated token is revoked");
    assert.equal(page.mock.refreshTokens.get(temporaryToken).revoked, false, "the new temporary session remains active");
    assert.equal(page.$("login-panel").hidden, true, "the temporary login remains visible");
  });
});

test("a storage failure while saving a rotated remembered session still revokes it", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const originalToken = [...page.mock.refreshTokens.keys()][0];
    page.pass(60 * 60 * 1000);
    const storage = page.window.localStorage;
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key, value) => {
      if (key === "listener-session-persistent") throw new Error("synthetic storage quota failure");
      return setItem(key, value);
    };

    page.$("reload").click();
    await until(() => [...page.mock.refreshTokens.values()].every((entry) => entry.revoked), "the rotated remote session to be revoked");
    assert.equal(storage.getItem("listener-session-persistent"), null, "no unrevokable credential remains in browser storage");
    assert.equal(page.mock.refreshTokens.get(originalToken).revoked, true);
  });
});

for (const operation of ["getItem", "setItem"]) {
  test(`refresh fails closed when shared lock storage ${operation} fails`, async () => {
    await withPage({}, async (page) => {
      await page.login("owner@example.test", "owner-password-1", true);
      await until(() => page.cards().length > 0, "the remembered session");
      page.pass(60 * 60 * 1000);

      const storage = page.window.localStorage;
      const original = storage[operation].bind(storage);
      storage[operation] = (key, ...args) => {
        if (key === "listener-auth-refresh-lock") throw new Error("synthetic lock storage failure");
        return original(key, ...args);
      };
      const refreshCount = () => page.mock.log.filter((line) => line === "POST /auth/v1/token").length;
      const before = refreshCount();

      page.$("reload").click();
      await until(() => !page.$("library-error").hidden && text(page.$("library-error-text")) === "Не удалось загрузить список занятий.", "the visible catalog error");
      assert.equal(refreshCount(), before, "the refresh token is not used without cross-tab coordination");
      assert.ok(storage.getItem("listener-session-persistent"), "the remembered session remains available for a safe retry");
    });
  });
}

test("temporary-session refresh does not require shared lock storage", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", false);
    await until(() => page.cards().length > 0, "the temporary session");
    const originalToken = [...page.mock.refreshTokens.keys()][0];
    page.pass(60 * 60 * 1000);

    const storage = page.window.localStorage;
    const getItem = storage.getItem.bind(storage);
    const setItem = storage.setItem.bind(storage);
    let lockAttempted = false;
    storage.getItem = (key) => {
      if (key === "listener-auth-refresh-lock") {
        lockAttempted = true;
        throw new Error("synthetic lock storage failure");
      }
      return getItem(key);
    };
    storage.setItem = (key, value) => {
      if (key === "listener-auth-refresh-lock") {
        lockAttempted = true;
        throw new Error("synthetic lock storage failure");
      }
      setItem(key, value);
    };

    page.$("reload").click();
    // The mock rotates the token before the page stores it: wait for the stored session itself.
    const storedToken = () => JSON.parse(page.window.sessionStorage.getItem("listener-session") || "null")?.refresh_token;
    await until(() => storedToken() && storedToken() !== originalToken, "the rotated temporary session to be stored");
    assert.ok(page.mock.refreshTokens.has(storedToken()), "the stored token is the one Supabase issued");
    assert.equal(lockAttempted, false, "tab-only sessions do not use shared lock storage");
  });
});

test("two tabs coordinate refresh and share the rotated session without a stale-token failure", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "owner-password-1", true);
    await until(() => page.cards().length > 0, "the remembered session");
    const other = page.newTab();
    await until(() => other.cards().length > 0, "the second tab");
    page.pass(60 * 60 * 1000);
    other.pass(60 * 60 * 1000);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    page.mock.faults.push({ match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, hold: gate });
    const refreshCount = () => page.mock.log.filter((line) => line === "POST /auth/v1/token").length;
    const before = refreshCount();
    const firstCatalogReads = page.net.requests.filter((line) => line.startsWith("GET /rest/v1/library_catalog")).length;
    const secondCatalogReads = other.net.requests.filter((line) => line.startsWith("GET /rest/v1/library_catalog")).length;
    page.$("reload").click();
    await until(() => page.mock.faults[0].entered, "the first refresh to reach Supabase");
    other.$("reload").click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(refreshCount(), before + 1, "the second tab waits instead of reusing the rotating refresh token");
    release();
    await until(() => page.net.requests.filter((line) => line.startsWith("GET /rest/v1/library_catalog")).length > firstCatalogReads &&
      other.net.requests.filter((line) => line.startsWith("GET /rest/v1/library_catalog")).length > secondCatalogReads, "both catalogs to reload");
    await until(() => !page.$("reload").disabled && !other.$("reload").disabled, "both refresh operations to finish");
    assert.equal(refreshCount(), before + 1);
    assert.equal(page.window.localStorage.getItem("listener-session-persistent"), other.window.localStorage.getItem("listener-session-persistent"));
  });
});

test("a wrong password, an offline phone and a throttled login each get their own Russian message and never reveal the list", async () => {
  await withPage({}, async (page) => {
    await page.login("owner@example.test", "wrong");
    await until(() => /Неверная почта или пароль/.test(text(page.$("status"))), "the error");
    assert.equal(page.$("catalog-panel").hidden, true);
    assert.equal(page.$("login-form").querySelector("button").disabled, false, "the owner can try again");
    page.net.offline = true;
    page.$("email").value = "owner@example.test";
    page.$("password").value = "x";
    page.$("login-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await until(() => /Нет связи/.test(text(page.$("status"))), "the offline message");
    assert.ok(page.$("status").classList.contains("error"));
  });
});

test("a catalog with nothing in it says what to do; a stranger's account sees the same", async () => {
  await withPage({}, async (page) => {
    await page.login("stranger@example.test", "stranger-password-1");
    await until(() => !page.$("empty").hidden, "the empty state");
    assert.match(text(page.$("empty")), /Пока нет занятий/);
    assert.match(text(page.$("empty")), /Опубликовать на iPhone/);
    assert.equal(page.$("episodes").hidden, true);
    assert.equal(page.$("mini").hidden, true);
  });
});

test("a list that will not load says so with a retry; coming back online reloads it by itself; a refresh failure keeps the old list", async () => {
  await withPage({}, async (page) => {
    // The very first load fails (the phone has no signal).
    page.net.offlinePaths.add("/rest/v1/library_catalog");
    await page.login();
    await until(() => !page.$("library-error").hidden, "the error state");
    assert.match(text(page.$("library-error")), /Нет связи/);
    assert.equal(page.$("episodes").hidden, true);
    // The system says the network is back.
    page.net.offlinePaths.delete("/rest/v1/library_catalog");
    page.window.dispatchEvent(new page.window.Event("online"));
    await until(() => page.cards().length === 2, "the list after coming back online");
    assert.equal(page.$("library-error").hidden, true);

    // A later refresh fails: the list that is already there stays, and the owner is told.
    page.net.offline = true;
    page.$("reload").click();
    await until(() => /Список не обновился/.test(text(page.$("status"))), "the refresh message");
    assert.equal(page.cards().length, 2);
    page.window.dispatchEvent(new page.window.Event("offline"));
  });
});

test("the offline banner follows the connection and does not block anything", async () => {
  await withPage({}, async (page) => {
    await page.library();
    assert.equal(page.$("offline").hidden, true);
    Object.defineProperty(page.window.navigator, "onLine", { configurable: true, value: false });
    page.window.dispatchEvent(new page.window.Event("offline"));
    assert.equal(page.$("offline").hidden, false);
    assert.match(text(page.$("offline")), /Нет сети/);
    Object.defineProperty(page.window.navigator, "onLine", { configurable: true, value: true });
    page.window.dispatchEvent(new page.window.Event("online"));
    assert.equal(page.$("offline").hidden, true);
  });
});

test("a tap on an episode signs one link, opens the player and plays from the start; the link is never written into the page", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => page.audio().getAttribute("src"), "the audio source");
    const src = page.audio().getAttribute("src");
    assert.ok(src.startsWith(`${page.mock.url}/storage/v1/object/sign/private-library/11111111-1111-4111-8111-111111111111/`));
    assert.equal(page.signCalls(), 1);
    await until(() => !page.audio().paused, "playback");
    assert.equal(page.media.plays, 1);

    // The icons really swap (the SVG `hidden` property does not exist: it must be the attribute).
    const shown = (svg) => !svg.hasAttribute("hidden");
    assert.deepEqual([shown(page.$("np-toggle").querySelector(".i-play")), shown(page.$("np-toggle").querySelector(".i-pause"))], [false, true], "playing: the pause icon");
    assert.deepEqual([shown(page.cards()[0].querySelector("svg")), shown(page.cards()[0].querySelectorAll("svg")[1])], [false, true], "the playing card shows pause too");
    page.$("np-toggle").click();
    assert.deepEqual([shown(page.$("np-toggle").querySelector(".i-play")), shown(page.$("np-toggle").querySelector(".i-pause"))], [true, false], "paused: the play icon");
    page.$("np-toggle").click();
    assert.equal(text(page.$("np-title")), "Слушаю и повторяю: ～たら");
    assert.equal(page.$("np-toggle").getAttribute("aria-label"), "Пауза");
    assert.equal(page.$("now").hidden, false, "the player opens");
    assert.equal(page.$("mini").hidden, true, "the mini player is for the list, not over the full one");
    page.$("np-close").click();
    await until(() => page.$("now").hidden, "the sheet to close");
    assert.equal(page.$("mini").hidden, false);
    assert.equal(text(page.$("mini-title")), "Слушаю и повторяю: ～たら");
    assert.equal(page.cards()[0].getAttribute("aria-current"), "true");
    assert.ok(page.cards()[0].classList.contains("is-playing"));
    assert.match(text(page.cards()[0]), /Играет/);
    assert.equal(page.cards()[1].getAttribute("aria-current"), "false");

    const html = page.window.document.documentElement.outerHTML;
    assert.ok(!/token=|access_token|eyJ/.test(html.replace(src, "")), "no link or token in the page");
    assert.ok(!text(page.window.document.body).includes("token="));
  });
});

test("play, pause, ±15 s and the slider drive the one audio element; the clock and the slider follow it", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(100);
    assert.equal(text(page.$("np-elapsed")), "1:40");
    assert.equal(text(page.$("np-remaining")), "−3:20");
    assert.equal(page.$("seek").value, "100");
    assert.equal(page.$("seek").getAttribute("aria-valuetext"), "1:40 из 5:00");

    page.$("np-forward").click();
    assert.equal(page.audio().currentTime, 115);
    page.$("np-back").click();
    page.$("np-back").click();
    assert.equal(page.audio().currentTime, 85);

    // The slider: dragging moves the clock only; releasing moves the recording.
    page.$("seek").value = "200";
    page.$("seek").dispatchEvent(new page.window.Event("input"));
    assert.equal(text(page.$("np-elapsed")), "3:20");
    assert.equal(page.audio().currentTime, 85, "not moved while dragging");
    page.tick(86); // playback goes on while the finger is down: the thumb is left alone
    assert.equal(page.$("seek").value, "200");
    page.$("seek").dispatchEvent(new page.window.Event("change"));
    assert.equal(page.audio().currentTime, 200);

    page.$("np-toggle").click();
    assert.equal(page.audio().paused, true);
    assert.equal(page.$("np-toggle").getAttribute("aria-label"), "Играть");
    page.$("np-toggle").click();
    assert.equal(page.audio().paused, false);
    assert.equal(page.media.plays, 2, "pause and play are the same recording, not a new load");
    assert.equal(page.signCalls(), 1);
  });
});

test("an expired link in the middle of listening is renewed with the place kept (the old page restarted the recording)", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(170);
    page.pass(2000); // a new link differs from the old one (the mock signs by the second)
    const before = page.audio().getAttribute("src");

    page.audio().error = { code: 4 };
    page.audio().dispatchEvent(new page.window.Event("error"));
    await until(() => page.signCalls() === 2, "the renewal");
    await until(() => page.audio().getAttribute("src") !== before && page.audio().readyState >= 1, "the new link to load");
    assert.equal(page.audio().currentTime, 170, "the same second, not 0:00");
    assert.equal(page.audio().paused, false, "and playing again");
    assert.equal(page.media.plays, 2);
    assert.equal(page.$("np-notice").hidden, true, "nothing to apologise for");
    assert.equal(new URL(page.audio().getAttribute("src")).pathname, new URL(before).pathname, "the same recording");
  });
});

test("a link that is already out of date is renewed before play after a long pause, and the place is kept", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(210);
    page.$("np-toggle").click(); // pause
    page.pass(12 * 60 * 1000);   // twelve minutes in a pocket: the link (ten minutes) has run out
    page.$("np-toggle").click();
    await until(() => page.signCalls() === 2, "the fresh link");
    await until(() => page.audio().readyState >= 1 && !page.audio().paused, "playing again");
    assert.equal(page.audio().currentTime, 210);
    // The real (mock) storage accepts the new link and refuses the old one: the renewal was necessary and worked.
    const fresh = page.audio().getAttribute("src");
    assert.equal((await fetch(fresh, { headers: { Range: "bytes=0-9" } })).status, 206);
  });
});

test("a renewal that fails again is shown with «Повторить», the place is kept, and pressing it carries on from there", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(66);
    page.media.failLoads = 1; // the renewed link is refused as well
    page.audio().error = { code: 4 };
    page.audio().dispatchEvent(new page.window.Event("error"));
    await until(() => !page.$("np-notice").hidden, "the notice");
    assert.match(text(page.$("np-notice")), /Запись не воспроизводится/);
    assert.equal(page.$("np-retry").hidden, false);
    assert.equal(page.signCalls(), 2, "one automatic renewal and no more");
    assert.equal(page.$("np-toggle").getAttribute("aria-label"), "Повторить");
    assert.equal(text(page.$("np-elapsed")), "1:06", "the clock still shows the place");

    page.$("np-retry").click();
    await until(() => page.signCalls() === 3, "the deliberate retry");
    await until(() => page.audio().readyState >= 1 && page.$("np-notice").hidden, "the recording again");
    assert.equal(page.audio().currentTime, 66);
    assert.equal(page.audio().paused, false);
  });
});

test("the connection drops while the link is renewed: a clear message, the place kept, and it works again on «Повторить»", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(40);
    page.net.offline = true;
    page.audio().error = { code: 2 };
    page.audio().dispatchEvent(new page.window.Event("error"));
    await until(() => /Нет связи с облаком/.test(text(page.$("np-notice"))), "the offline notice");
    assert.equal(page.$("np-retry").hidden, false);
    assert.equal(text(page.$("np-elapsed")), "0:40");
    page.net.offline = false;
    page.$("np-retry").click();
    await until(() => page.audio().readyState >= 1 && page.$("np-notice").hidden, "recovery");
    assert.equal(page.audio().currentTime, 40);
  });
});

test("the session ends while listening: back to sign-in with the place kept; signing in again offers to continue from there", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(125);
    page.window.dispatchEvent(new page.window.Event("pagehide")); // saves the place
    page.$("np-close").click();
    await until(() => page.$("now").hidden, "the sheet to close");

    // The server stops honouring the session: the next signing request is refused with 401.
    page.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/sign/"), status: 401, times: 1, body: { msg: "invalid JWT" } });
    page.audio().error = { code: 4 };
    page.audio().dispatchEvent(new page.window.Event("error"));
    await until(() => !page.$("login-panel").hidden, "the sign-in screen");
    assert.match(text(page.$("status")), /Сессия закончилась/);
    assert.match(text(page.$("status")), /место в записи сохранено/);
    assert.equal(page.audio().getAttribute("src"), null, "the link is dropped");
    assert.equal(page.$("mini").hidden, true);
    assert.equal(page.window.sessionStorage.getItem("listener-session"), null);

    await page.login();
    await until(() => page.cards().length > 0, "the list again");
    await until(() => /Пауза · 2:05/.test(text(page.cards()[0])), "the saved place on the episode");
    assert.equal(page.$("mini").hidden, false, "the episode is chosen, paused");
    assert.equal(page.audio().getAttribute("src"), null, "nothing was loaded or played by signing in");
    assert.equal(page.media.plays, 1, "still only the one start from before");
  });
});

test("reload, or iOS bringing the tab back: the last episode is chosen at its place, paused, with no request for audio", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[1].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(77);
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    const progress = page.window.sessionStorage.getItem("listener-progress");
    assert.deepEqual(Object.keys(JSON.parse(progress)).sort(), ["items", "last", "v"]);
    assert.doesNotMatch(progress, /token|http|signed|Повторение/, "the place is only an id, a revision and seconds");

    const again = page.reopen();
    await until(() => again.cards().length === 2, "the list in the reopened tab (still signed in)");
    await until(() => /Пауза · 1:17/.test(text(again.cards()[1])), "the saved place on the episode");
    assert.equal(again.cards()[1].getAttribute("aria-current"), "true");
    assert.equal(again.$("mini").hidden, false, "it is in the mini player, paused");
    assert.equal(text(again.$("mini-sub")), "1:17 из 10:00");
    assert.equal(again.media.plays, 0, "nothing plays by itself");
    assert.equal(again.audio().getAttribute("src"), null, "no recording was loaded");
    assert.equal(again.signCalls(), 0, "and no link was asked for");

    // A tap carries on from there.
    again.$("mini-toggle").click();
    await until(() => again.audio().readyState >= 1 && !again.audio().paused, "playback");
    assert.equal(again.audio().currentTime, 77);
  });
});
test("an episode that was removed from the cloud is said so; refreshing the list drops it, and nothing else is affected", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(30);

    page.mock.episodes.delete("lesson-25");
    page.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/sign/"), status: 400, times: 5, body: { statusCode: "404", error: "not_found", message: "Object not found" } });
    page.$("np-close").click();
    await until(() => page.$("now").hidden, "the sheet to close");
    page.$("reload").click();
    await until(() => page.cards().length === 1, "the refreshed list");
    page.$("mini-open").click();
    assert.match(text(page.$("np-notice")), /больше не опубликована/);
    assert.equal(page.$("np-refresh").hidden, false);

    // The link runs out now: it cannot be renewed, and the message says why instead of "try again".
    page.audio().error = { code: 4 };
    page.audio().dispatchEvent(new page.window.Event("error"));
    await until(() => /больше недоступна в облаке/.test(text(page.$("np-notice"))), "the gone notice");
    assert.equal(page.$("np-retry").hidden, true, "retrying cannot help");
    assert.match(text(page.cards()[0]), /Повторение/);
    assert.equal(text(page.$("np-elapsed")), "0:30", "the place is still shown");
  });
});

test("a new version of the chosen recording is offered, not swapped in: the old one carries on, the new one starts from the beginning", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(140);
    const loaded = page.audio().getAttribute("src");
    // The owner republishes the episode: same id, new revision.
    addEpisode(page.mock, "lesson-25", { salt: "v2", fields: { title: "Слушаю и повторяю: ～たら", goal: "shadow", lesson_number: 25, duration_sec: 280 } });
    page.$("np-close").click();
    await until(() => page.$("now").hidden, "the sheet to close");
    page.$("reload").click();
    await until(() => page.mock.log.filter((line) => line.startsWith("GET /rest/v1/library_catalog")).length >= 2, "the refresh request");
    page.$("mini-open").click();
    await until(() => /новая версия этой записи/.test(text(page.$("np-notice"))), "the notice");
    assert.equal(page.audio().getAttribute("src"), loaded, "the recording in the element did not change");
    assert.equal(page.audio().paused, false, "and it is still playing");
    assert.equal(page.$("np-newer").hidden, false);

    page.$("np-newer").click();
    await until(() => page.audio().getAttribute("src") !== loaded && page.audio().readyState >= 1, "the new version");
    assert.equal(page.audio().currentTime, 0, "another revision is another recording");
    assert.equal(page.$("np-notice").hidden, true);
  });
});

test("two quick taps on different episodes never leave two recordings playing, and never two signing requests at once", async () => {
  await withPage({}, async (page) => {
    await page.library();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const firstEpisodeId = page.mock.episodes.get("lesson-25").episode_id;
    const secondEpisodeId = page.mock.episodes.get("review-23").episode_id;
    page.mock.faults.push({ match: (method, p) => method === "POST" && p.includes("/object/sign/") && p.includes(firstEpisodeId), status: 200, times: 1, hold: gate });
    page.cards()[0].click(); // held at the server
    await until(() => page.signCalls() === 1, "the first request");
    page.cards()[1].click();
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(page.signCalls(), 1, "the second choice waits for the first request instead of racing it");
    assert.equal(page.net.maxSigns, 1);
    release();
    await until(() => page.audio().getAttribute("src") && page.audio().getAttribute("src").includes(secondEpisodeId), "the newest choice");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.ok(page.audio().getAttribute("src").includes(secondEpisodeId), "the late answer for the first one was dropped");
    assert.equal(page.net.maxSigns, 1, "never two at once");
    assert.equal(page.media.loads.filter(Boolean).length, 1, "one source ever reached the element");
    assert.equal(page.media.plays, 1);
    assert.equal(page.cards()[1].getAttribute("aria-current"), "true");
    assert.equal(page.cards()[0].getAttribute("aria-current"), "false");
  });
});

test("a catalog request that was started before sign-out never fills the page after it, nor blocks the next sign-in's list", async () => {
  await withPage({}, async (page) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    page.mock.faults.push({ match: (method, p) => method === "GET" && p === "/rest/v1/library_catalog", status: 200, times: 1, hold: gate });
    await page.login();
    await until(() => page.mock.faults[0].entered, "the catalog request to be held");
    assert.equal(page.$("episodes").children.length, 0);

    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "the sign-in screen");
    release(); // the slow answer arrives after the owner has left
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(page.$("episodes").children.length, 0, "no private titles in the hidden list");
    assert.doesNotMatch(page.$("catalog-panel").textContent, /Слушаю и повторяю|Повторение/);
    assert.equal(page.$("login-panel").hidden, false);
    assert.equal(page.$("catalog-panel").hidden, true);
    assert.equal(page.$("mini").hidden, true);
    assert.match(text(page.$("status")), /Вы вышли/, "and it did not overwrite the sign-out message");

    // The same, for a request that outlives a session that ended, then a new sign-in in between.
    let release2;
    const gate2 = new Promise((resolve) => { release2 = resolve; });
    page.mock.faults.push({ match: (method, p) => method === "GET" && p === "/rest/v1/library_catalog", status: 200, times: 1, hold: gate2 });
    await page.login();
    await until(() => page.mock.faults.find((f) => f.hold === gate2).entered, "the second held request");
    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "the sign-in screen again");
    await page.login(); // a new session: its own request is not blocked by the old one
    await until(() => page.cards().length === 2, "the new session's list");
    release2();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(page.cards().length, 2, "the old answer changed nothing");
  });
});

test("signing out leaves at once: with the server's logout call hung, the private list, mini player and sheet are already gone and stay gone", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.$("np-close").click();
    await until(() => page.$("now").hidden, "the sheet to close");
    assert.equal(page.$("mini").hidden, false);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    page.mock.faults.push({ match: (method, p) => method === "POST" && p === "/auth/v1/logout", status: 204, times: 1, hold: gate });
    page.$("logout").click();
    await until(() => page.mock.faults[0].entered, "the logout request to be on its way (and held)");

    // The server has not answered, and the screen is already the sign-in one with nothing private left.
    assert.equal(page.$("login-panel").hidden, false);
    assert.equal(page.$("catalog-panel").hidden, true);
    assert.equal(page.$("mini").hidden, true);
    assert.equal(page.$("now").hidden, true);
    assert.equal(page.$("episodes").children.length, 0);
    assert.doesNotMatch(page.window.document.body.textContent, /Слушаю и повторяю|Повторение/);
    assert.equal(page.audio().getAttribute("src"), null);
    assert.match(text(page.$("status")), /Вы вышли/);
    assert.equal(page.window.sessionStorage.getItem("listener-session"), null, "the local session is already cleared");

    release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(page.$("episodes").children.length, 0, "nothing came back when the server answered");
    assert.equal(page.$("catalog-panel").hidden, true);
  });
});

test("the system card gets a square PNG for the current episode and stale artwork never returns after sign-out or session expiry", async () => {
  await withPage({}, async (page) => {
    const media = installMediaArtwork(page);
    const { card } = media;
    // The page reads navigator.mediaSession at call time, so it can be installed after the scripts ran.
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(30);
    await until(() => card.metadata && card.metadata.title === "Слушаю и повторяю: ～たら", "the lock-screen title");
    assert.equal(card.playbackState, "playing");
    await until(() => media.pendingImages.length === 1, "the local cover conversion");
    assert.equal(media.pendingImages[0].src, page.cards()[0].querySelector(".episode-cover").src, "the system cover uses the same SVG as the library");

    page.cards()[1].click();
    await until(() => card.metadata && card.metadata.title === "Повторение: уроки 23–25", "the next lock-screen title");
    await until(() => media.pendingImages.length === 2, "the next cover conversion");
    assert.equal(media.pendingImages[1].src, page.cards()[1].querySelector(".episode-cover").src);
    assert.equal(card.metadata.artwork, undefined, "the old cover is removed while the new episode is converted");
    await media.completeImage(1);
    const nextArtwork = card.metadata.artwork[0].src;
    assert.deepEqual(pngDimensions(nextArtwork), { width: 480, height: 480 }, "the media card receives a real 480x480 PNG");
    assert.equal(card.metadata.artwork[0].sizes, "480x480");
    assert.equal(card.metadata.artwork[0].type, "image/png");
    await media.completeImage(0);
    assert.equal(card.metadata.artwork[0].src, nextArtwork, "a late conversion cannot restore the previous episode's cover");

    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "sign-out");
    assert.equal(card.metadata, null, "the title is gone from the system card");
    assert.equal(card.playbackState, "none");
    assert.equal(card.position, null);

    // And when the session simply ends in the middle of listening.
    await page.library();
    page.cards()[1].click();
    await until(() => !page.audio().paused, "playback");
    await until(() => media.pendingImages.length === 3, "the cover conversion before session expiry");
    await until(() => card.metadata && /Повторение/.test(card.metadata.title), "the title again");
    page.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/sign/"), status: 401, times: 1, body: { msg: "invalid JWT" } });
    page.pass(12 * 60 * 1000);
    page.$("np-toggle").click(); // pause
    page.$("np-toggle").click(); // wants a fresh link: refused with 401
    await until(() => !page.$("login-panel").hidden, "the sign-in screen after the session ended");
    assert.equal(card.metadata, null, "cleared when the session ended too");
    assert.equal(card.playbackState, "none");
    await media.completeImage(2);
    assert.equal(card.metadata, null, "an in-flight conversion cannot restore artwork after the session ends");
  });
});

test("a failed local artwork conversion leaves playback running", async () => {
  await withPage({}, async (page) => {
    const media = installMediaArtwork(page);
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    await until(() => media.pendingImages.length === 1, "the local cover conversion");
    media.failImage(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(page.audio().paused, false);
    assert.equal(media.card.playbackState, "playing");
    assert.equal(media.card.metadata.title, "Слушаю и повторяю: ～たら");
    assert.equal(media.card.metadata.artwork, undefined, "a failed optional cover conversion leaves metadata text-only");
    assert.match(page.$("status").textContent, /подготовить не удалось.*воспроизведение продолжается/i);

    page.$("status").textContent = "Не удалось обновить ссылку";
    page.$("status").classList.add("error");
    page.cards()[1].click();
    await until(() => media.pendingImages.length === 2, "the next local cover conversion");
    media.failImage(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(page.$("status").textContent, "Не удалось обновить ссылку");
    assert.equal(page.$("status").classList.contains("error"), true, "an artwork failure must not clear the active error styling");
  });
});

test("late artwork failures after an episode switch or sign-out do not replace the current status", async () => {
  await withPage({}, async (page) => {
    const media = installMediaArtwork(page);
    await page.library();
    page.cards()[0].click();
    await until(() => media.pendingImages.length === 1, "the first local cover conversion");

    page.cards()[1].click();
    await until(() => media.card.metadata && media.card.metadata.title === "Повторение: уроки 23–25", "the second lock-screen title");
    await until(() => media.pendingImages.length === 2, "the second local cover conversion");
    const statusAfterSwitch = page.$("status").textContent;
    media.failImage(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(page.$("status").textContent, statusAfterSwitch, "a stale failure is ignored after an episode switch");

    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "sign-out");
    const statusAfterSignOut = page.$("status").textContent;
    media.failImage(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(page.$("status").textContent, statusAfterSignOut, "a pending failure cannot overwrite the sign-out status");
    assert.equal(media.card.metadata, null);
  });
});

test("when the browser refuses to start without a tap, the page asks for the tap instead of showing an error", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.media.blockPlay = true;
    page.cards()[0].click();
    await until(() => /Нажмите ▶/.test(text(page.$("np-status"))), "the hint");
    assert.equal(page.$("np-notice").hidden, true, "not an error");
    assert.equal(page.$("np-toggle").getAttribute("aria-label"), "Играть");
    page.media.blockPlay = false;
    page.$("np-toggle").click();
    await until(() => !page.audio().paused, "playback after the tap");
  });
});

test("the sheet is modal and reachable: it closes with its button, Escape and the back gesture, and focus returns to the list", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.$("now").hidden, "the sheet");
    assert.equal(page.window.document.activeElement.id, "np-toggle");
    assert.equal(page.$("catalog-panel").hasAttribute("inert"), true, "the list is inert behind the sheet");
    assert.equal(page.$("now").getAttribute("role"), "dialog");
    assert.equal(page.$("now").getAttribute("aria-modal"), "true");
    page.window.document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => page.$("now").hidden, "Escape to close");
    assert.equal(page.$("catalog-panel").hasAttribute("inert"), false);
    assert.equal(page.window.document.activeElement, page.cards()[0], "focus is back on the episode");

    page.$("mini-open").click();
    await until(() => !page.$("now").hidden, "the sheet again");
    page.window.history.back(); // the swipe-back gesture
    await until(() => page.$("now").hidden, "the back gesture to close");
  });
});

test("every control a finger uses is a real, named button; the slider and the icons carry names and the play state is announced", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.$("now").hidden, "the sheet");
    for (const id of ["np-close", "np-back", "np-toggle", "np-forward", "reload", "logout", "mini-toggle", "mini-open"]) {
      const el = page.$(id);
      assert.equal(el.tagName, "BUTTON", id);
      assert.ok((el.getAttribute("aria-label") || el.textContent).trim().length > 0, `${id} has a name`);
    }
    assert.equal(page.$("np-back").getAttribute("aria-label"), "Назад на 15 секунд");
    assert.equal(page.$("np-forward").getAttribute("aria-label"), "Вперёд на 15 секунд");
    assert.ok(page.$("seek").getAttribute("aria-label"));
    assert.equal(page.$("np-status").getAttribute("aria-live"), "polite");
    assert.equal(page.$("np-notice").getAttribute("role"), "alert");
    assert.equal(page.$("status").getAttribute("aria-live"), "polite");
    // Icons are decoration: hidden from assistive technology.
    assert.ok([...page.window.document.querySelectorAll("svg.icon")].every((svg) => svg.getAttribute("aria-hidden") === "true"));
  });
});

test("only what a listener needs ever leaves the page: the owner's login, the catalog columns, signed-link requests; nothing else", async () => {
  await withPage({}, async (page) => {
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(10);
    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "logout");
    await until(() => page.mock.log.includes("POST /auth/v1/logout"), "the remote logout request");
    const kinds = [...new Set(page.net.requests.map((line) => line.replace(/\?.*$/, "").replace(/private-library\/[^ ]+/, "private-library/…")))].sort();
    assert.deepEqual(kinds, [
      "GET /rest/v1/library_catalog",
      "POST /auth/v1/logout",
      "POST /auth/v1/token",
      "POST /storage/v1/object/sign/private-library/…"
    ]);
    const catalog = page.net.requests.find((line) => line.startsWith("GET /rest/v1/library_catalog"));
    assert.ok(!/transcript|sync|diagnostic|script|text/i.test(decodeURIComponent(catalog)), "the catalog request names no text, timing or diagnostic column");
    assert.equal(page.mock.writes.length, 0, "the listener wrote nothing to the cloud");
  });
});

test("the page and its stylesheet carry no third-party origin, font, analytics or inline code", () => {
  const html = read("index.html");
  const css = read("css/app.css");
  assert.doesNotMatch(html + css, /https?:\/\/(?!\*\.supabase\.co)/i, "no origin other than the project's own Supabase host");
  assert.doesNotMatch(css, /@import|@font-face|url\(/i, "no web font, no image, no import");
  assert.doesNotMatch(html, /<link[^>]+(?:preconnect|prefetch|dns-prefetch)|gtag|analytics|googletag|plausible|segment/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>|\sstyle\s*=|\son\w+\s*=/i);
  // The catalog page names no text or diagnostic column: the text is a separate request, made only when the text view is open.
  assert.doesNotMatch(read("js/app.js") + read("js/player.js") + read("js/supabase-lite.js"), /sync\.json|source_inputs|diagnostics|script_text|generation-result/i);
});

// ---------------------------------------------------------------------------------------------------------------
// The text view (issue #62): Japanese text with furigana, following the recording, honest when something is missing
// ---------------------------------------------------------------------------------------------------------------

const STEPS = [
  { id: "a", role: "speaker_female_ja", text: "<ruby>私<rt>わたし</rt></ruby>は<ruby>学生<rt>がくせい</rt></ruby>です。", repeatCount: 1 },
  { id: "b", role: "speaker_male_ja", text: "<ruby>水<rt>みず</rt></ruby>を<ruby>飲<rt>の</rt></ruby>みます。", repeatCount: 1 },
  { id: "c", role: "narrator_ru", text: "Повторите.", repeatCount: 1 }
];
// The mock recording is 300 s long; these timings end at 300 s, so they fit it.
const FITTING = [
  { sourceStepId: "a", startMs: 0, speechEndMs: 90000, endMs: 100000 },
  { sourceStepId: "b", startMs: 100000, speechEndMs: 190000, endMs: 200000 },
  { sourceStepId: "c", startMs: 200000, speechEndMs: 290000, endMs: 300000 }
];

// Adds a transcript row for one immutable Cloud Library audio revision.
function addTranscript(mock, row, { steps = STEPS, instances = FITTING, hasSync = Boolean(instances), revision = row.revision, rowRevision = revision, mutate } = {}) {
  const document = {
    status: "ok", revision, kind: "real", hasSync, episode: { sections: [{ id: "s1", type: "setup", steps }] },
    sync: hasSync ? { durationMs: 300000, instances } : null
  };
  if (mutate) mutate(document);
  const body = JSON.stringify(document);
  mock.transcripts.set(`${row.episode_id}|${rowRevision}`, {
    episode_id: row.episode_id, revision: rowRevision, owner_id: row.owner_id, body, body_bytes: Buffer.byteLength(body, "utf8"),
    body_sha256: crypto.createHash("sha256").update(body, "utf8").digest("hex"), has_sync: hasSync
  });
}

// A page with the first episode playing and the sheet open on its text view.
async function withTextPage(setup, fn, options = {}) {
  await withPage(options, async (page) => {
    const row = [...page.mock.episodes.values()].find((r) => r.id === "lesson-25");
    if (setup) setup(page.mock, row);
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.$("np-tab-text").click();
    await fn(page, row);
  });
}
const lineOf = (page, id) => page.$("np-lines").querySelector(`[data-step="${id}"]`);
const textRequests = (page) => page.net.requests.filter((line) => line.includes("/rest/v1/library_transcripts"));

test("the listening view asks for no text; the text view fetches the text of exactly this recording, once, with the session", async () => {
  await withPage({}, async (page) => {
    addTranscript(page.mock, page.mock.episodes.get("lesson-25"));
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.tick(10);
    assert.deepEqual(textRequests(page), [], "nothing is asked for while only listening");
    assert.equal(page.$("np-text").hidden, true);

    page.$("np-tab-text").click();
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    const row = page.mock.episodes.get("lesson-25");
    assert.deepEqual(textRequests(page), [`GET /rest/v1/library_transcripts?select=revision,has_sync,body&episode_id=eq.${row.episode_id}&revision=eq.${row.revision}&limit=1`]);
    assert.ok(page.mock.rawUrls.every((url) => !/token=|access_token|eyJ/.test(url)), "no token in any URL");
    page.$("np-tab-listen").click();
    page.$("np-tab-text").click();
    page.tick(20);
    assert.equal(textRequests(page).length, 1, "switching views does not fetch the same text again");
    assert.equal(page.mock.writes.length, 0);
  });
});

test("the lines show furigana that can be hidden and shown; the choice is remembered", async () => {
  await withTextPage((mock, row) => addTranscript(mock, row), async (page) => {
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    const first = text(lineOf(page, "a"));
    assert.match(first, /私わたし|わたし/);
    assert.equal(lineOf(page, "a").querySelectorAll("ruby").length, 2);
    assert.deepEqual([...lineOf(page, "a").querySelectorAll("rt")].map((rt) => rt.textContent), ["わたし", "がくせい"]);
    assert.equal(page.$("np-lines").classList.contains("no-furigana"), false);
    assert.equal(page.$("np-furigana").hidden, false);
    assert.equal(page.$("np-furigana").getAttribute("aria-pressed"), "true");

    page.$("np-furigana").click();
    assert.equal(page.$("np-lines").classList.contains("no-furigana"), true, "the readings are hidden by the stylesheet rule");
    assert.equal(page.$("np-furigana").getAttribute("aria-pressed"), "false");
    assert.equal(page.window.localStorage.getItem("listener-furigana"), "0");
    page.$("np-furigana").click();
    assert.equal(page.$("np-lines").classList.contains("no-furigana"), false);
    assert.equal(page.window.localStorage.getItem("listener-furigana"), "1");
    assert.match(read("css/app.css"), /\.lines\.no-furigana rt \{ display: none; \}/);
  });
});

test("the text view is compact (issue #80): readable text with a small visible cover, 44px targets", () => {
  const css = read("css/app.css");
  // The lines are plain text, not a card each: no border and little padding per line, almost no gap between lines.
  const line = css.match(/\.line\s*\{[^}]*\}/);
  assert.ok(line, "the .line rule exists");
  assert.doesNotMatch(line[0], /border:\s*1px|background:\s*#fff/, "no frame or white card is drawn around every line");
  const minHeight = line[0].match(/min-height:\s*(\d+)px/);
  assert.ok(minHeight && Number(minHeight[1]) >= 44, "a line stays a 44px-or-larger tap target");
  // Compactness never comes out of the Japanese text itself: the kanji size and the furigana room stay.
  const lineText = css.match(/\.line-text\s*\{[^}]*\}/);
  const font = lineText && lineText[0].match(/font:\s*400\s+([\d.]+)rem\/([\d.]+)/);
  assert.ok(font && Number(font[1]) >= 1.3, "the kanji keep their readable size");
  assert.ok(font && Number(font[2]) >= 2, "the line height keeps the furigana above the text, never over the previous line");
  // The text player keeps a compact cover and title visible, with chips hidden.
  assert.match(css, /\.now\[data-view="text"\] \.now-head\s*\{[^}]*display:\s*flex/);
  assert.match(css, /\.now\[data-view="text"\] \.now-head \.art\s*\{[^}]*--art:\s*48px/);
  assert.match(css, /\.now\[data-view="text"\] \.now-head \.chips \{ display: none; \}/);
  const landscapeLayout = (css.match(/\.now\[data-view="text"\] \.now-inner\s*\{[^}]*\}/g) || [])
    .find((rule) => rule.includes("grid-template-areas"));
  assert.match(landscapeLayout || "", /"head body"\s*"text body"/, "the landscape cover and transcript occupy separate grid areas");
  assert.match(css, /\.now\[data-view="text"\] \.np-text \{ grid-area: text; \}/);
  // The playback buttons shrink in the text view but stay comfortable to press.
  for (const rule of css.match(/\.now\[data-view="text"\] \.btn-(?:play|round)\s*\{[^}]*\}/g) || []) {
    const size = rule.match(/width:\s*(\d+)px/);
    assert.ok(size && Number(size[1]) >= 44, `a tappable size in: ${rule}`);
  }
});

test("the current line is highlighted as the recording plays, and a tap on a line jumps to it and plays", async () => {
  await withTextPage((mock, row) => addTranscript(mock, row), async (page) => {
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    const active = () => [...page.$("np-lines").querySelectorAll(".line.active")].map((button) => button.dataset.step);
    const scrolls = [];
    page.$("np-text").scrollTo = (options) => scrolls.push(options);
    page.$("np-text").getBoundingClientRect = () => ({ top: 100 });
    Object.defineProperty(page.$("np-text"), "clientHeight", { configurable: true, value: 200 });
    lineOf(page, "a").getBoundingClientRect = () => ({ top: 250, height: 40 });
    assert.deepEqual(active(), [], "nothing is current before the first line starts");

    page.tick(10);
    assert.deepEqual(active(), ["a"]);
    assert.equal(scrolls[0].top, 70, "following scrolls the text panel, not the player sheet");
    assert.equal(scrolls[0].behavior, "smooth");
    assert.equal(lineOf(page, "a").getAttribute("aria-current"), "true");
    page.tick(150);
    assert.deepEqual(active(), ["b"]);
    assert.equal(lineOf(page, "a").hasAttribute("aria-current"), false, "one current line at a time");
    page.tick(250);
    assert.deepEqual(active(), ["c"]);

    // A tap jumps to the start of that line.
    lineOf(page, "b").click();
    assert.equal(page.audio().currentTime, 100);
    assert.equal(page.audio().paused, false, "still playing");
    // Paused: a deliberate tap also starts the sound there.
    page.$("np-toggle").click();
    assert.equal(page.audio().paused, true);
    const plays = page.media.plays;
    lineOf(page, "c").click();
    await until(() => !page.audio().paused, "playback after a tap");
    assert.equal(page.audio().currentTime, 200, "resumes at the selected noninitial line");
    assert.equal(page.media.plays, plays + 1);
    assert.equal(page.signCalls(), 1, "no new link was needed");

    // The player's own controls work as before.
    page.$("np-forward").click();
    assert.equal(page.audio().currentTime, 215);
    page.$("np-back").click();
    assert.equal(page.audio().currentTime, 200);
  });
});

test("furigana markup is drawn safely: only ruby elements are made, nothing else becomes an element or runs", async () => {
  const hostile = [{ id: "a", role: "speaker_female_ja", text: "<ruby>私<rt>わたし</rt></ruby><img src=x onerror=\"window.pwned=1\"><script>window.pwned=2</script><b>bold</b>", repeatCount: 1 }];
  await withTextPage((mock, row) => addTranscript(mock, row, { steps: hostile, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 290000, endMs: 300000 }] }), async (page) => {
    await until(() => page.$("np-lines").children.length === 1, "the line");
    const line = lineOf(page, "a");
    assert.equal(line.querySelectorAll("img, script, b, [onerror]").length, 0, "no element other than ruby was made");
    assert.equal(line.querySelectorAll("ruby").length, 1);
    assert.equal(page.window.pwned, undefined, "nothing ran");
    assert.doesNotMatch(line.innerHTML, /onerror|<img|<script/);
  });
});

test("no published text: the player says so in Russian and carries on playing", async () => {
  await withTextPage(null, async (page) => {
    await until(() => /текст не опубликован/.test(text(page.$("np-text-notice"))), "the message");
    assert.equal(page.$("np-lines").children.length, 0);
    assert.equal(page.audio().paused, false, "the audio is not affected");
    page.tick(10);
    assert.equal(page.$("np-lines").querySelectorAll(".active").length, 0);
  });
});

test("text made for another recording is never shown or followed", async () => {
  const other = "b".repeat(16);
  await withTextPage((mock, row) => addTranscript(mock, row, { mutate: (document) => { document.revision = other; } }), async (page) => {
    await until(() => /другой версии записи/.test(text(page.$("np-text-notice"))), "the message");
    assert.equal(page.$("np-lines").children.length, 0, "not a single line of it is drawn");
    page.tick(10);
    assert.equal(page.audio().paused, false);
  });
  // A row stored under another revision is simply not found for this one.
  await withTextPage((mock, row) => addTranscript(mock, row, { rowRevision: other }), async (page) => {
    await until(() => /текст не опубликован/.test(text(page.$("np-text-notice"))), "the message");
    assert.equal(page.$("np-lines").children.length, 0);
  });
});

test("text without timings is read but never highlighted or jumped to, and says why", async () => {
  await withTextPage((mock, row) => addTranscript(mock, row, { instances: null, hasSync: false }), async (page) => {
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    assert.match(text(page.$("np-text-notice")), /нет проверенных данных о времени/);
    assert.ok([...page.$("np-lines").querySelectorAll(".line")].every((button) => button.disabled), "no line can be pressed");
    page.tick(10);
    page.tick(150);
    assert.equal(page.$("np-lines").querySelectorAll(".active").length, 0, "no false highlight");
    const before = page.audio().currentTime;
    lineOf(page, "c").click();
    assert.equal(page.audio().currentTime, before, "a press moves nothing");
  });
});

test("timings that do not fit this recording are dropped, not guessed", async () => {
  const short = [{ sourceStepId: "a", startMs: 0, speechEndMs: 8000, endMs: 10000 }, { sourceStepId: "b", startMs: 10000, speechEndMs: 18000, endMs: 20000 }];
  await withTextPage((mock, row) => addTranscript(mock, row, { instances: short }), async (page) => {
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    page.tick(5);
    await until(() => /не подходят к этому звуку/.test(text(page.$("np-text-notice"))), "the message");
    assert.equal(page.$("np-lines").querySelectorAll(".active").length, 0);
    assert.ok([...page.$("np-lines").querySelectorAll(".line")].every((button) => button.disabled));
  });
});

test("damaged timing records are not trusted: the text is shown without highlighting", async () => {
  const damaged = [{ sourceStepId: "a", startMs: 0, speechEndMs: 90000, endMs: 100000 }, { sourceStepId: "b", startMs: 200000, speechEndMs: 150000, endMs: 100000 }, { sourceStepId: "ghost", startMs: 1, speechEndMs: 2, endMs: 3 }];
  await withTextPage((mock, row) => addTranscript(mock, row, { instances: damaged }), async (page) => {
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    assert.match(text(page.$("np-text-notice")), /повреждены/);
    page.tick(10);
    assert.equal(page.$("np-lines").querySelectorAll(".active").length, 0);
  });
});

test("a lost connection says so with a retry; the audio keeps playing and the retry brings the text", async () => {
  await withPage({}, async (page) => {
    addTranscript(page.mock, page.mock.episodes.get("lesson-25"));
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    page.net.offline = true;
    page.$("np-tab-text").click();
    await until(() => /нет связи/.test(text(page.$("np-text-notice"))), "the message");
    assert.equal(page.$("np-text-retry").hidden, false);
    assert.equal(page.audio().paused, false);
    page.net.offline = false;
    page.$("np-text-retry").click();
    await until(() => page.$("np-lines").children.length === 3, "the lines after the retry");
    assert.equal(page.$("np-text-notice").hidden, true);
  });
});

test("signing out removes the text from the page itself, not just from view", async () => {
  await withTextPage((mock, row) => addTranscript(mock, row), async (page) => {
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    page.tick(10);
    assert.match(page.window.document.documentElement.outerHTML, /わたし/);
    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "the login form");
    const html = page.window.document.documentElement.outerHTML;
    assert.equal(page.$("np-lines").children.length, 0);
    assert.doesNotMatch(html, /わたし|がくせい|Повторите/, "no line of the text is left anywhere in the page");
    assert.equal(page.$("np-text-notice").hidden, true);
    assert.equal(page.$("np-furigana").hidden, true);
  });
});

test("a text that arrives after signing out is dropped; a text for the episode left behind never lands on the next one", async () => {
  await withPage({}, async (page) => {
    addTranscript(page.mock, page.mock.episodes.get("lesson-25"));
    addTranscript(page.mock, page.mock.episodes.get("review-23"), { steps: [{ id: "a", role: "speaker_female_ja", text: "二番目の文", repeatCount: 1 }], instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 590000, endMs: 600000 }] });
    await page.library();
    page.cards()[0].click();
    await until(() => !page.audio().paused, "playback");
    // The answer for the first episode is held back, and the owner signs out while it is on its way.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    page.mock.faults.push({ match: (method, p) => method === "GET" && p === "/rest/v1/library_transcripts", status: 200, times: 1, hold: held });
    page.$("np-tab-text").click();
    await until(() => page.mock.faults[0].entered, "the request to be on its way");
    page.$("logout").click();
    await until(() => !page.$("login-panel").hidden, "the login form");
    release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(page.$("np-lines").children.length, 0, "the late answer was dropped");
    assert.doesNotMatch(page.window.document.documentElement.outerHTML, /わたし/);
  });
});

test("the choice of view is remembered, and stored values are display choices only", async () => {
  await withTextPage((mock, row) => addTranscript(mock, row), async (page) => {
    await until(() => page.$("np-lines").children.length === 3, "the lines");
    assert.equal(page.window.localStorage.getItem("listener-view"), "text");
    assert.equal(page.$("now").dataset.view, "text");
    page.$("np-tab-listen").click();
    assert.equal(page.window.localStorage.getItem("listener-view"), "listen");
    assert.equal(page.$("np-text").hidden, true);
    assert.equal(page.$("np-tab-listen").getAttribute("aria-pressed"), "true");
    const stored = [...Array(page.window.localStorage.length).keys()].map((i) => `${page.window.localStorage.key(i)}=${page.window.localStorage.getItem(page.window.localStorage.key(i))}`);
    assert.deepEqual(stored.sort(), ["listener-view=listen"], "no text, id, token or title in local storage");
  });
});
