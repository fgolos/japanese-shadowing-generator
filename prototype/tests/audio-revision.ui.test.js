"use strict";

// Issue #57, review of PR #58: the text and timings must belong to the recording the player has really loaded.
//
// Two stored versions of one episode can have the same length of audio, so a duration check cannot tell them apart.
// The player therefore asks for its audio by revision (/audio?rev=...), reads the revision back from the URL it gave
// the audio element, and asks for the transcript of that very revision. Without proof, no cue is shown.
//
// Real server (disposable library, mock mode), real pages, jsdom with a fake media element (support/shellHarness.js);
// plus the transcript view alone with a fake player, for the races that cannot be timed through a whole page.

const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const { waitFor, withServer, episodePackage, SECTIONS_B, SYNC_B, DURATION } = require("./support/shellHarness");
const { createPlayer } = require("../app/learning-player.js");
const Api = require("../app/learning-api.js");
const TranscriptPlayer = require("../app/transcript-player.js");
const core = require("../scripts/transcript-core.js");
const lessonModel = require("../scripts/lesson-view-model.js");

const STORE = "learningApp.v1";
const MODE = "learningApp.playerMode";
const A_LINES = ["intro-1", "listen-ru", "listen-ja", "repeat-0", "repeat-1", "outro-1"];
const B_LINES = ["b-1", "b-2"];
const REVISION_GONE = "уже заменена другой версией";

const respond = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const isTranscript = (entry) => /\/transcript(\?|$)/.test(entry.url);

async function openPlayer(open, ids, options = {}) {
  const page = await open("/app/#/player", {
    ...options,
    storage: {
      [STORE]: JSON.stringify({ version: 1, positions: { [ids.drill]: 9 }, completed: {}, queue: [ids.drill, ids.second], resumeId: ids.drill, speed: 1 }),
      ...(options.storage || {})
    }
  });
  await waitFor(() => page.$(".page-player .now") && page.$("#audio").duration > 0, "the player with its audio");
  await new Promise((resolve) => setTimeout(resolve, 60));
  return page;
}

const audioOf = (page) => page.$("#audio");
const lineIds = (page) => [...page.document.querySelectorAll("#transcript .segment-button")].map((button) => button.dataset.segmentId);
const active = (page) => [...page.document.querySelectorAll("#transcript .segment-button.active")].map((button) => button.dataset.segmentId);
const text = (page) => page.$("#main").textContent.replace(/\s+/g, " ");
const revisionOfSrc = (page) => (/[?&]rev=([^&#]+)/.exec(audioOf(page).getAttribute("src")) || [])[1] || null;
const transcriptFetches = (page) => page.fetches.filter(isTranscript).map((entry) => entry.url);

// The browser reports a new playback position.
function tick(page, seconds) {
  const audio = audioOf(page);
  audio.currentTime = seconds;
  audio.dispatchEvent(new page.dom.window.Event("timeupdate"));
}

// Version B of the same episode: other sentences, other timings, the same 26 s of audio.
const versionB = (title = "Слушаю и повторяю: ～たら") => episodePackage({ title, sections: SECTIONS_B, sync: SYNC_B });

async function activeRevision(origin, id) {
  const body = await (await fetch(`${origin}/api/library/lessons/${id}/transcript`)).json();
  return body.revision;
}

// ---------------------------------------------------------------------------------------------------------------
// The player and the address of the audio
// ---------------------------------------------------------------------------------------------------------------

test("the audio address names the revision, the player reads it back from that address, and without one it claims none", () => {
  assert.equal(Api.audioUrl("abc"), "/api/library/lessons/abc/audio");
  assert.equal(Api.audioUrl("abc", "initial"), "/api/library/lessons/abc/audio?rev=initial");
  assert.equal(Api.audioUrl("abc", "1111-2222"), "/api/library/lessons/abc/audio?rev=1111-2222");
  assert.equal(Api.audioUrl("a b", "x&y=1"), "/api/library/lessons/a%20b/audio?rev=x%26y%3D1", "nothing from a revision can add a parameter");

  const listeners = {};
  const audio = { src: "", load() {}, play: () => Promise.resolve(), pause() {}, addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }, playbackRate: 1, currentTime: 0, duration: NaN, paused: true };
  const records = {
    a: { id: "a", title: "A", durationSec: 10, playable: true, studyReady: true, audioRevision: "rev-1" },
    b: { id: "b", title: "B", durationSec: 10, playable: true, studyReady: true }
  };
  const memory = new Map();
  const player = createPlayer({
    audio, storage: { getItem: (key) => (memory.has(key) ? memory.get(key) : null), setItem: (key, value) => memory.set(key, String(value)) },
    audioUrl: Api.audioUrl, getEpisode: (id) => records[id] || null
  });
  player.playEpisode("a");
  assert.equal(audio.src, "/api/library/lessons/a/audio?rev=rev-1");
  assert.equal(player.getState().audioRevision, "rev-1");

  // The catalog changes afterwards: what was loaded is still what the player reports.
  records.a = { ...records.a, audioRevision: "rev-2" };
  assert.equal(player.getState().audioRevision, "rev-1", "a newer catalog does not rewrite what the audio element holds");

  player.playEpisode("b");
  assert.equal(player.getState().audioRevision, null, "an episode with no revision claims none");
  player.playEpisode("a");
  assert.equal(player.getState().audioRevision, "rev-2", "loading it again takes the catalog's revision of that moment");
});

// ---------------------------------------------------------------------------------------------------------------
// Two versions of one episode, one page
// ---------------------------------------------------------------------------------------------------------------

test("version B becomes active while version A plays: B's text and timings can neither show nor control A's audio", async () => {
  await withServer(async ({ open, ids, store, origin }) => {
    const page = await openPlayer(open, ids);
    assert.equal(revisionOfSrc(page), "initial", "the audio was started for revision A, named in its address");

    page.$("#playBtn").click();
    await waitFor(() => !audioOf(page).paused, "playback of A");
    tick(page, 3);

    // In another tab the episode is made again: B is active now, with the same length of audio.
    await store.replaceLessonPackage(ids.drill, versionB());
    const revB = await activeRevision(origin, ids.drill);
    assert.notEqual(revB, "initial");

    page.$("#modeText").click();
    await waitFor(() => lineIds(page).length > 0, "the text");

    assert.deepEqual(transcriptFetches(page), [`/api/library/lessons/${ids.drill}/transcript?rev=initial`], "asked for the revision that is playing, not for the active one");
    assert.deepEqual(lineIds(page), A_LINES, "A's text, although B is active");
    assert.equal(revisionOfSrc(page), "initial", "the audio was not swapped");

    // B's timeline has a line at 0-12 s: if it were used, 3 s would be «b-1». A's timeline says «listen-ru».
    assert.deepEqual(active(page), ["listen-ru"]);
    tick(page, 13);
    assert.deepEqual(active(page), ["repeat-0"], "B's «b-2» (12-14 s) does not light up on A's recording");
    assert.equal(page.document.querySelector('#transcript [data-segment-id="b-2"]'), null);

    // A press seeks by A's timings.
    page.$('#transcript [data-segment-id="repeat-1"]').click();
    assert.equal(audioOf(page).currentTime, 15.001);
    assert.ok(page.document.querySelector('#transcript [data-segment-id="repeat-1"]:not([disabled])'));
    assert.equal(page.media.plays, 1, "one start, nothing doubled");
  });
});

test("after a normal reload the active version B's audio and text are in step, and B's timings drive it", async () => {
  await withServer(async ({ open, ids, store, origin }) => {
    await store.replaceLessonPackage(ids.drill, versionB());
    const revB = await activeRevision(origin, ids.drill);

    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.equal(revisionOfSrc(page), revB, "the catalog named the active revision and the audio was asked for it");
    assert.deepEqual(transcriptFetches(page), [`/api/library/lessons/${ids.drill}/transcript?rev=${revB}`]);
    assert.deepEqual(lineIds(page), B_LINES);
    assert.equal(page.$("#transcript .transcript-notice"), null, "nothing to warn about");

    tick(page, 1);
    assert.deepEqual(active(page), ["b-1"]);
    tick(page, 13);
    assert.deepEqual(active(page), ["b-2"]);
    page.$('#transcript [data-segment-id="b-2"]').click();
    assert.equal(audioOf(page).currentTime, 12.001);
    assert.equal(DURATION, 26);
  });
});

test("restoring the older version: a tab on the other one keeps its own text while it is still stored, and is told when it is not", async () => {
  await withServer(async ({ open, ids, store, origin }) => {
    // Tab 1 plays A. In the meantime B becomes active and then A is restored: A is active again, B is the retained one.
    const tabA = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(tabA).length > 0, "the text of A");
    await store.replaceLessonPackage(ids.drill, versionB());
    const revB = await activeRevision(origin, ids.drill);
    await store.restorePreviousLessonVersion(ids.drill);
    assert.equal(await activeRevision(origin, ids.drill), "initial", "A is active again");

    tabA.$("#modeAudio").click();
    tabA.$("#modeText").click();
    await waitFor(() => lineIds(tabA).length > 0, "the text of A again");
    assert.deepEqual(lineIds(tabA), A_LINES);
    tick(tabA, 3);
    assert.deepEqual(active(tabA), ["listen-ru"]);

    // Tab 2 was opened while B was active: restore again so B is active, then A is the retained one, and so on.
    await store.restorePreviousLessonVersion(ids.drill);
    assert.equal(await activeRevision(origin, ids.drill), revB);
    const tabB = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(tabB).length > 0, "the text of B");
    assert.equal(revisionOfSrc(tabB), revB);
    assert.deepEqual(lineIds(tabB), B_LINES);

    // A is restored (B retained): tab B still has its own, correct, text and timings.
    await store.restorePreviousLessonVersion(ids.drill);
    tabB.$("#modeAudio").click();
    tabB.$("#modeText").click();
    await waitFor(() => lineIds(tabB).length > 0, "the text of B again");
    assert.deepEqual(lineIds(tabB), B_LINES);
    tick(tabB, 13);
    assert.deepEqual(active(tabB), ["b-2"]);

    // The episode is made yet again: B is no longer stored. The tab says so, shows no cue, and its sound is untouched.
    tabB.$("#playBtn").click();
    await waitFor(() => !audioOf(tabB).paused, "playback");
    await store.replaceLessonPackage(ids.drill, versionB("C"));
    tabB.$("#modeAudio").click();
    tabB.$("#modeText").click();
    await waitFor(() => text(tabB).includes(REVISION_GONE), "the explanation");
    assert.deepEqual(lineIds(tabB), [], "no text of another version stands in for it");
    assert.ok(tabB.$("[data-transcript-reload]"), "and a way to bring the page up to date");
    assert.deepEqual([audioOf(tabB).paused, tabB.media.plays, revisionOfSrc(tabB)], [false, 1, revB], "the sound goes on, unchanged");
    assert.equal((await fetch(`${origin}/api/library/lessons/${ids.drill}/audio?rev=${revB}`)).status, 410, "and the server will not serve it either");

    // Updating the page (a reload) lands on the active version, in step.
    const fresh = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(fresh).length > 0, "the text after updating");
    assert.equal(revisionOfSrc(fresh), await activeRevision(origin, ids.drill));
    assert.deepEqual(lineIds(fresh), B_LINES);
    tick(fresh, 1);
    assert.deepEqual(active(fresh), ["b-1"]);
  });
});

test("an episode, its catalog and its transcript always agree when nothing changes: A and B, queue and mode switches", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the first text");
    assert.deepEqual(lineIds(page), A_LINES);
    page.$('[data-action="next"]').click();
    await waitFor(() => lineIds(page).join() === "b-1,b-2", "the second episode's text");
    assert.equal(revisionOfSrc(page), "initial");
    assert.deepEqual(transcriptFetches(page).map((url) => url.replace(/lessons\/[^/]+/, "lessons/:id")), ["/api/library/lessons/:id/transcript?rev=initial", "/api/library/lessons/:id/transcript?rev=initial"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// When it cannot be proven
// ---------------------------------------------------------------------------------------------------------------

test("an audio without a revision is never trusted with timings: the text is shown, with the reason, and no line does anything", async () => {
  await withServer(async ({ open, ids, origin }) => {
    // A catalog that names no revisions (nothing is claimed about the audio).
    const page = await openPlayer(open, ids, {
      storage: { [MODE]: "text" },
      intercept: (url) => {
        if (url.startsWith("/api/library/episodes")) {
          return fetch(origin + url).then(async (response) => {
            const body = await response.json();
            body.episodes.forEach((episode) => { delete episode.audioRevision; });
            return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
          });
        }
        return undefined;
      }
    });
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.equal(revisionOfSrc(page), null);
    assert.deepEqual(transcriptFetches(page), [`/api/library/lessons/${ids.drill}/transcript`]);
    assert.match(text(page), /Не удалось убедиться, что текст и время относятся именно к этой записи/);
    assert.ok([...page.document.querySelectorAll("#transcript .segment-button")].every((button) => button.disabled));
    tick(page, 3);
    assert.deepEqual(active(page), []);
    page.document.querySelector("#transcript .segment-button").click();
    assert.equal(audioOf(page).currentTime, 3, "a press does not seek by timings that are not proven");
  });
});

test("an answer about another revision than the one asked for is refused, whatever it says", async () => {
  await withServer(async ({ open, ids }) => {
    const wrong = {
      status: "ok", lessonId: ids.drill, revision: "11111111-1111-4111-8111-111111111111", title: "T", kind: "real", hasSync: true,
      episode: { sections: [{ id: "s", type: "progressive_sentences", steps: [{ id: "a", role: "speaker_female_ja", interaction: "repeat", text: "水", repeatCount: 1, pauseAfterMs: 0 }] }] },
      sync: { durationMs: 26000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 2000, endMs: 26000 }] }
    };
    for (const body of [wrong, { ...wrong, revision: undefined }, { ...wrong, revision: 7 }]) {
      const page = await openPlayer(open, ids, { storage: { [MODE]: "text" }, intercept: (url) => (isTranscript({ url }) ? respond(body) : undefined) });
      await waitFor(() => text(page).includes(REVISION_GONE), "the explanation");
      assert.deepEqual(lineIds(page), []);
      tick(page, 1);
      assert.deepEqual(active(page), []);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Races, in the transcript view alone
// ---------------------------------------------------------------------------------------------------------------

function payloadFor(revision, stepId) {
  return {
    status: "ok", lessonId: "x", revision, title: "T", kind: "real", hasSync: true,
    episode: { sections: [{ id: "s", type: "progressive_sentences", steps: [
      { id: stepId, role: "speaker_female_ja", interaction: "repeat", text: "水", repeatCount: 1, pauseAfterMs: 5000 }
    ] }] },
    sync: { durationMs: 26000, instances: [{ sourceStepId: stepId, startMs: 0, speechEndMs: 2000, endMs: 26000 }] }
  };
}

function viewFixture() {
  const dom = new JSDOM("<!doctype html><body><div id=\"holder\"></div></body>");
  const { document } = dom.window;
  const requests = [];
  const state = { currentId: "ep", audioRevision: "rev-1", position: 1, playing: false, duration: 26 };
  const api = {
    getTranscript: (id, revision) => new Promise((resolve, reject) => { requests.push({ id, revision, resolve, reject }); })
  };
  const player = { getState: () => state, seek() {}, play() {} };
  const view = TranscriptPlayer.create({ doc: document, win: dom.window, core, lessonModel, api, player, audio: { duration: 26 }, storage: null });
  const holder = document.getElementById("holder");
  return { dom, document, holder, requests, state, view, ids: () => [...holder.querySelectorAll(".segment-button")].map((button) => button.dataset.segmentId) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a transcript still on its way for a recording that was replaced is dropped, and the loaded one is asked for", async () => {
  const fx = viewFixture();
  fx.view.mount(fx.holder, "ep");
  assert.deepEqual(fx.requests.map((request) => request.revision), ["rev-1"]);

  // The player now holds another recording of the same episode before the first answer arrives.
  fx.state.audioRevision = "rev-2";
  fx.view.update(fx.state);
  assert.deepEqual(fx.requests.map((request) => request.revision), ["rev-1", "rev-2"], "the new revision is asked for at once");

  fx.requests[1].resolve(payloadFor("rev-2", "two"));
  await settle();
  assert.deepEqual(fx.ids(), ["two"]);
  fx.requests[0].resolve(payloadFor("rev-1", "one"));
  await settle();
  assert.deepEqual(fx.ids(), ["two"], "the late answer for the replaced recording changed nothing");
  fx.view.update(fx.state);
  assert.equal(fx.holder.querySelector(".segment-button.active").dataset.segmentId, "two");
});

test("an answer that arrives after the recording changed, with no event in between, is not used either", async () => {
  const fx = viewFixture();
  fx.view.mount(fx.holder, "ep");
  fx.state.audioRevision = "rev-2";   // the audio element took another recording; the view has not heard yet
  fx.requests[0].resolve(payloadFor("rev-1", "one"));
  await settle();
  assert.deepEqual(fx.requests.map((request) => request.revision), ["rev-1", "rev-2"], "it asked again, for the loaded one");
  assert.deepEqual(fx.ids(), [], "the stale answer was not drawn");
  fx.requests[1].resolve(payloadFor("rev-2", "two"));
  await settle();
  assert.deepEqual(fx.ids(), ["two"]);
  assert.equal(fx.view.state().revision, "rev-2");
});

test("the transcript of the right revision is reused only for that revision; the same episode with another revision is read again", async () => {
  const fx = viewFixture();
  fx.view.mount(fx.holder, "ep");
  fx.requests[0].resolve(payloadFor("rev-1", "one"));
  await settle();
  fx.view.mount(fx.holder, "ep");
  assert.equal(fx.requests.length, 1, "same episode, same revision: nothing new is asked");
  fx.state.audioRevision = "rev-3";
  fx.view.mount(fx.holder, "ep");
  assert.deepEqual(fx.requests.map((request) => request.revision), ["rev-1", "rev-3"]);
});

test("a refusal for a revision that is gone is a message, not a guess: no lines, no cues", async () => {
  const fx = viewFixture();
  fx.view.mount(fx.holder, "ep");
  const gone = new Error("gone");
  gone.status = 410;
  fx.requests[0].reject(gone);
  await settle();
  assert.deepEqual(fx.ids(), []);
  assert.match(fx.holder.textContent, /уже заменена другой версией/);
  assert.deepEqual([fx.view.state().status, fx.view.state().error], ["error", "revisionGone"]);
});
