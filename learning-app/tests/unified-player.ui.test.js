"use strict";

// Issues #57 and #101: the Learning App's player («Слушать» / «Слушать с текстом») owns the audio, position,
// speed, queue and synchronized Japanese text.
//
// Real server (disposable library, mock mode), real pages, jsdom with a fake media element (see support/shellHarness.js).
// jsdom has no media engine or layout, so real playback, scrolling and widths are checked in a real browser separately.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { waitFor, withServer, DURATION } = require("./support/shellHarness");
const { buildLearningPlayerUrl } = require("../scripts/app.js");

const STORE = "learningApp.v1";
const MODE = "learningApp.playerMode";
const FOLLOW = "jsg.playback.followTranscript";
const AUTOPLAY = "jsg.playback.autoplayOnOpen";
const LOADING = "Загружаю текст…";

const transcriptUrl = (id, revision) => `/api/library/lessons/${id}/transcript?rev=${revision}`;
const isTranscript = (entry) => /\/transcript(\?|$)/.test(entry.url);

const savedState = (ids, extra) => JSON.stringify({
  version: 1, positions: { [ids.drill]: 9 }, completed: {}, queue: [ids.drill, ids.second], resumeId: ids.drill, speed: 1, ...(extra || {})
});

// Opens the Learning App on its player screen, paused at 0:09 of the first episode (the resume place).
async function openPlayer(open, ids, options = {}) {
  const page = await open("/app/#/player", {
    ...options,
    storage: { [STORE]: savedState(ids, options.state), ...(options.storage || {}) }
  });
  await waitFor(() => page.$(".page-player .now") && page.$("#audio").duration > 0, "the player with its audio");
  assert.ok(page.$(".page-player .now .art").src.startsWith("data:image/svg+xml;charset=utf-8,"), "the player uses the episode's local cover");
  await new Promise((resolve) => setTimeout(resolve, 60));
  return page;
}

const audioOf = (page) => page.$("#audio");
const textLines = (page) => [...page.document.querySelectorAll("#transcript .segment-button")];
const lineIds = (page) => textLines(page).map((button) => button.dataset.segmentId);
const active = (page) => [...page.document.querySelectorAll("#transcript .segment-button.active")].map((button) => button.dataset.segmentId);
const calls = (page) => [...page.document.querySelectorAll("#transcript .segment-button.active-call")].map((button) => button.dataset.segmentId);
const dotsOf = (page, id) => [...page.document.querySelectorAll(`#transcript .segment-repeat-dots[data-segment-id="${id}"] .segment-repeat-dot`)]
  .map((dot) => ["is-pending", "is-active", "is-active-pause", "is-done"].find((name) => dot.classList.contains(name)));
const transcriptFetches = (page) => page.fetches.filter(isTranscript);
const notice = (page) => (page.$("#transcript .transcript-notice, #transcript .notice") || { textContent: "" }).textContent.trim();
const stored = (page) => JSON.parse(page.dom.window.localStorage.getItem(STORE));
const snapshot = (page) => {
  const out = {};
  const storage = page.dom.window.localStorage;
  for (let i = 0; i < storage.length; i += 1) {
    out[storage.key(i)] = storage.getItem(storage.key(i));
  }
  return out;
};
const text = (page) => page.$("#main").textContent.replace(/\s+/g, " ");

// The browser reports a new playback position.
function tick(page, seconds) {
  const audio = audioOf(page);
  audio.currentTime = seconds;
  audio.dispatchEvent(new page.dom.window.Event("timeupdate"));
}

// The browser finishes the file.
function finish(page) {
  const audio = audioOf(page);
  audio.currentTime = audio.duration;
  audio.ended = true;
  audio.paused = true;
  audio.dispatchEvent(new page.dom.window.Event("pause"));
  audio.dispatchEvent(new page.dom.window.Event("ended"));
}

const respond = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

const goodPayload = (overrides) => ({
  status: "ok", lessonId: "x", revision: "initial", title: "T", kind: "real", hasSync: true,
  episode: { sections: [{ id: "s", type: "progressive_sentences", steps: [
    { id: "a", role: "speaker_female_ja", interaction: "repeat", text: "<ruby>水<rt>みず</rt></ruby>", repeatCount: 1, pauseAfterMs: 5000 },
    { id: "b", role: "narrator_ru", interaction: "listen", text: "Вода", repeatCount: 1, pauseAfterMs: 0 }
  ] }] },
  sync: { durationMs: 26000, instances: [
    { sourceStepId: "a", startMs: 0, speechEndMs: 2000, endMs: 20000 },
    { sourceStepId: "b", startMs: 20000, speechEndMs: 22000, endMs: 26000 }
  ] },
  ...(overrides || {})
});

// ---------------------------------------------------------------------------------------------------------------
// One player, two modes
// ---------------------------------------------------------------------------------------------------------------

test("«Слушать» and «Слушать с текстом» are one player: same audio element, place, playback, speed and queue; no restart, no second sound", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { state: { speed: 1.25 } });
    const audio = audioOf(page);

    // Audio only is where it starts: no text, and nothing was asked for.
    assert.deepEqual([...page.document.querySelectorAll(".mode-switch button")].map((button) => [button.textContent, button.getAttribute("aria-pressed")]),
      [["Слушать", "true"], ["Слушать с текстом", "false"]]);
    assert.equal(page.$("#transcript"), null);
    assert.equal(transcriptFetches(page).length, 0, "the text is not fetched until it is asked for");
    assert.equal(audio.playbackRate, 1.25);

    page.$("#playBtn").click();
    await waitFor(() => !audio.paused, "playback");
    tick(page, 11);
    const before = { src: audio.getAttribute("src"), time: audio.currentTime, rate: audio.playbackRate, plays: page.media.plays, queue: stored(page).queue };
    assert.equal(before.plays, 1);

    page.$("#modeText").click();
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.equal(page.$("#audio"), audio, "the very same element");
    assert.deepEqual([audio.getAttribute("src"), audio.currentTime, audio.playbackRate, audio.paused, page.media.plays], [before.src, 11, 1.25, false, 1], "nothing restarted, paused or started again");
    assert.deepEqual(stored(page).queue, before.queue);
    assert.equal(transcriptFetches(page).length, 1);
    assert.deepEqual(page.fetches.filter((entry) => entry.method !== "GET"), [], "no writes at all");
    assert.deepEqual([...page.document.querySelectorAll(".mode-switch button")].map((button) => button.getAttribute("aria-pressed")), ["false", "true"]);
    assert.equal(page.dom.window.localStorage.getItem(MODE), "text");

    // The text is at the playing place: second repetition of the first sentence, with its dots.
    assert.deepEqual(active(page), ["repeat-0"]);
    assert.deepEqual(dotsOf(page, "repeat-0"), ["is-done", "is-active"]);
    assert.equal(page.$("#playBtn").getAttribute("aria-label"), "Пауза");

    // And back.
    page.$("#modeAudio").click();
    assert.equal(page.$("#transcript"), null);
    assert.equal(page.$("#audio"), audio);
    assert.deepEqual([audio.currentTime, audio.paused, page.media.plays, audio.playbackRate], [11, false, 1, 1.25]);
    assert.equal(page.dom.window.localStorage.getItem(MODE), "audio");
    assert.equal(transcriptFetches(page).length, 1, "going back asks for nothing");

    // Again: the text is read afresh, from where the audio is now.
    tick(page, 16);
    page.$("#modeText").click();
    await waitFor(() => lineIds(page).length > 0, "the text again");
    assert.deepEqual(active(page), ["repeat-1"]);
    assert.equal(transcriptFetches(page).length, 2);
    assert.equal(page.media.plays, 1, "still one start in all");
  });
});

test("the selected episode cover stays visible in both modes and follows the queue", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids);
    const list = await open("/app/#/lessons");
    const listCover = (id) => list.$(`[data-episode="${id}"] .episode-cover`);
    await waitFor(() => listCover(ids.drill) && listCover(ids.second), "both episode covers in the list");
    const art = () => page.$(".page-player .now .art");
    const display = () => page.dom.window.getComputedStyle(art()).display;
    assert.equal(display(), "block", "the standard player shows its cover");
    assert.equal(art().getAttribute("src"), listCover(ids.drill).getAttribute("src"), "the cover matches the list");

    page.$("#modeText").click();
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.equal(display(), "block", "the compact text-mode player also shows its cover");
    assert.equal(page.dom.window.getComputedStyle(art()).width, "48px", "the cover is compact beside the title");

    page.$('.controls [data-action="next"]').click();
    await waitFor(() => lineIds(page).includes("b-1"), "the next episode");
    assert.equal(art().getAttribute("src"), listCover(ids.second).getAttribute("src"), "the next cover matches the list");
    assert.equal(display(), "block", "the next episode's cover remains visible");
    art().dispatchEvent(new page.dom.window.Event("error"));
    assert.equal(art().getAttribute("src"), null, "an unavailable cover uses the placeholder");
    assert.ok(art().classList.contains("is-unavailable"));
  });
});

test("the text is drawn as in the local page: sections, furigana, who speaks, a dot per repetition", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.deepEqual([...page.document.querySelectorAll("#transcript .section-heading")].map((heading) => heading.textContent), ["Вступление", "Узнаём форму", "Предложения по нарастанию", "Завершение"]);
    assert.deepEqual(lineIds(page), ["intro-1", "listen-ru", "listen-ja", "repeat-0", "repeat-1", "outro-1"]);
    assert.deepEqual([...page.document.querySelectorAll("#transcript .segment-role-icon")].map((icon) => icon.textContent), ["RU", "RU", "F", "F", "M", "日"]);
    assert.deepEqual([...page.$('#transcript [data-segment-id="listen-ja"] .segment-text').querySelectorAll("ruby")].map((ruby) => ruby.querySelector("rt").textContent), ["あめ", "ふ", "で"]);
    assert.deepEqual(dotsOf(page, "repeat-0"), ["is-pending", "is-pending"].map((state, index) => (index === 0 ? "is-active-pause" : state)), "at 0:09 the first sentence waits for the learner");
    assert.deepEqual(dotsOf(page, "listen-ja"), []);
    assert.equal(page.$("#transcript").getAttribute("aria-label"), "Текст занятия");
    assert.deepEqual(calls(page), ["repeat-0"], "the learner's turn has its own state");
  });
});

test("reload keeps the mode, the place and the queue, and never starts the sound by itself", async () => {
  await withServer(async ({ open, ids }) => {
    const first = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(first).length > 0, "the text");
    first.$("#playBtn").click();
    tick(first, 14);
    first.$("#playBtn").click();                       // pause: the place is saved
    assert.equal(audioOf(first).paused, true);
    const kept = snapshot(first);
    assert.equal(JSON.parse(kept[STORE]).positions[ids.drill], 14);

    const second = await openPlayer(open, ids, { storage: kept, state: JSON.parse(kept[STORE]) });
    await waitFor(() => lineIds(second).length > 0, "the text after a reload");
    assert.deepEqual([audioOf(second).currentTime, audioOf(second).paused, second.media.plays], [14, true, 0], "paused at the saved place, nothing played");
    assert.deepEqual([active(second), calls(second)], [["repeat-0"], ["repeat-0"]]);
    assert.deepEqual(dotsOf(second, "repeat-0"), ["is-done", "is-active-pause"]);
    assert.deepEqual(stored(second).queue, [ids.drill, ids.second]);
    assert.equal(stored(second).resumeId, ids.drill);
    assert.equal(second.$("#modeText").getAttribute("aria-pressed"), "true");
  });
});

test("the saved autoplay preference applies only when an episode is explicitly handed to the player", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await open(`/app/?play=${ids.drill}&t=9&mode=text#/player`, { storage: { [AUTOPLAY]: "1" } });
    await waitFor(() => !audioOf(page).paused && lineIds(page).length > 0, "the handed-off episode playing with text");
    assert.equal(audioOf(page).currentTime, 9);
    assert.equal(page.media.plays, 1);
    assert.equal(page.$("#autoplayOnOpen").checked, true);
    assert.equal(page.dom.window.location.search, "", "the one-time handoff is removed from the address");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Synchronization
// ---------------------------------------------------------------------------------------------------------------

test("the highlight, the learner's pause and the dots follow real playback, seeks, skips and speed changes", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    const state = () => ({ active: active(page), call: calls(page), current: page.document.querySelectorAll('#transcript [aria-current="true"]').length });
    const audio = audioOf(page);

    page.$("#playBtn").click();
    tick(page, 0.5);
    assert.deepEqual(state(), { active: ["intro-1"], call: [], current: 1 });
    tick(page, 4.5);
    assert.deepEqual(state(), { active: ["listen-ja"], call: [], current: 1 });
    tick(page, 7);
    assert.deepEqual(state(), { active: ["repeat-0"], call: [], current: 1 });
    assert.deepEqual(dotsOf(page, "repeat-0"), ["is-active", "is-pending"]);
    tick(page, 9);
    assert.deepEqual(state(), { active: ["repeat-0"], call: ["repeat-0"], current: 1 });
    assert.deepEqual(dotsOf(page, "repeat-0"), ["is-active-pause", "is-pending"]);
    tick(page, 11);
    assert.deepEqual(dotsOf(page, "repeat-0"), ["is-done", "is-active"]);
    tick(page, 14);
    assert.deepEqual([calls(page), dotsOf(page, "repeat-0")], [["repeat-0"], ["is-done", "is-active-pause"]]);
    tick(page, 16);
    assert.deepEqual([active(page), dotsOf(page, "repeat-0"), dotsOf(page, "repeat-1")], [["repeat-1"], ["is-done", "is-done"], ["is-active", "is-pending"]]);
    tick(page, 25.9);
    assert.deepEqual(state(), { active: ["outro-1"], call: [], current: 1 });

    // Seek with the slider: back to the start of the text.
    page.$("#seek").value = "4";
    page.$("#seek").dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
    assert.equal(audio.currentTime, 4);
    assert.deepEqual(state().active, ["listen-ja"]);
    assert.deepEqual(dotsOf(page, "repeat-0"), ["is-pending", "is-pending"]);

    // Skips: five seconds while reading along, and the label says so.
    const skipBack = page.$('[data-action="skip"][data-value="-5"]');
    const skipForward = page.$('[data-action="skip"][data-value="5"]');
    assert.deepEqual([skipBack.getAttribute("aria-label"), skipForward.getAttribute("aria-label")], ["Назад на 5 секунд", "Вперёд на 5 секунд"]);
    skipForward.click();
    assert.equal(audio.currentTime, 9);
    assert.deepEqual(state().call, ["repeat-0"]);
    skipBack.click();
    skipBack.click();
    assert.equal(audio.currentTime, 0, "never before the start");
    assert.deepEqual(state().active, ["intro-1"]);

    // Speed is the player's: the text follows the position, whatever the speed.
    page.$("#speedBtn").click();
    assert.equal(audio.playbackRate, 1.25);
    tick(page, 9);
    assert.deepEqual(state().call, ["repeat-0"]);

    // Audio only skips by fifteen, as before.
    page.$("#modeAudio").click();
    assert.deepEqual([page.$('[data-action="skip"][data-value="15"]').getAttribute("aria-label"), page.$('[data-action="skip"][data-value="-15"]') !== null], ["Вперёд на 15 секунд", true]);
  });
});

test("a press on a line seeks to it and plays; while playing it only moves the place", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    const audio = audioOf(page);
    assert.equal(audio.paused, true);
    assert.ok(textLines(page).every((button) => !button.disabled));

    page.$('#transcript [data-segment-id="repeat-1"]').click();
    await waitFor(() => !audio.paused, "playback after the press");
    assert.ok(Math.abs(audio.currentTime - 15.001) < 0.0005, `at ${audio.currentTime}`);
    assert.deepEqual(active(page), ["repeat-1"]);
    assert.equal(page.media.plays, 1);
    assert.equal(stored(page).positions[ids.drill], 15, "the place is the player's, so it is saved there");

    page.$('#transcript [data-segment-id="listen-ja"]').click();
    assert.ok(Math.abs(audio.currentTime - 4.001) < 0.0005);
    assert.deepEqual(active(page), ["listen-ja"]);
    assert.equal(page.media.plays, 1, "playing already: no second start");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Following the text
// ---------------------------------------------------------------------------------------------------------------

test("«Следить за текстом»: off by default; on, it follows; scrolling by hand suspends it; «К текущей фразе» resumes; the choice is remembered", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    const toggle = page.$("[data-transcript-follow]");
    const back = page.$("[data-transcript-return]");

    assert.equal(toggle.checked, false);
    assert.equal(back.hidden, true);
    tick(page, 4.5);
    tick(page, 7);
    assert.deepEqual(page.scrolled, [], "off: the highlight moves, the page does not");

    toggle.click();
    assert.equal(page.dom.window.localStorage.getItem(FOLLOW), "1", "the same choice as the local page");
    assert.deepEqual(page.scrolled, ["repeat-0"], "turned on: the current line comes into view at once");
    tick(page, 16);
    assert.deepEqual(page.scrolled.slice(1), ["repeat-1"]);
    tick(page, 16.5);
    assert.deepEqual(page.scrolled.slice(1), ["repeat-1"], "the same line, still being spoken: no scrolling again");

    page.dom.window.dispatchEvent(new page.dom.window.Event("wheel"));
    assert.equal(back.hidden, false);
    assert.equal(back.textContent, "К текущей фразе");
    const parked = page.scrolled.length;
    tick(page, 25);
    assert.deepEqual(active(page), ["outro-1"], "the highlight still follows");
    assert.equal(page.scrolled.length, parked, "the page stays where the learner put it");

    back.click();
    assert.equal(back.hidden, true);
    assert.deepEqual(page.scrolled.slice(parked), ["outro-1"]);
    tick(page, 4.5);
    assert.deepEqual(page.scrolled.slice(parked + 1), ["listen-ja"], "following again");

    page.key("PageDown");
    assert.equal(back.hidden, false, "the paging keys count as scrolling by hand");
    const beforePress = page.scrolled.length;
    page.$('#transcript [data-segment-id="repeat-0"]').click();
    assert.equal(back.hidden, true, "choosing a line resumes following");
    assert.equal(page.scrolled.length >= beforePress, true);

    toggle.click();
    assert.equal(page.dom.window.localStorage.getItem(FOLLOW), "0");
    const off = page.scrolled.length;
    page.dom.window.dispatchEvent(new page.dom.window.Event("wheel"));
    tick(page, 25);
    assert.equal(page.scrolled.length, off);
    assert.equal(back.hidden, true, "nothing to come back to when not following");

    const again = await openPlayer(open, ids, { storage: { [MODE]: "text", [FOLLOW]: "1" } });
    await waitFor(() => lineIds(again).length > 0, "the text again");
    assert.equal(again.$("[data-transcript-follow]").checked, true);
    assert.deepEqual(again.scrolled, ["repeat-0"], "remembered: it follows from the start");
  });
});

test("when the system asks for less motion, following does not animate", async () => {
  await withServer(async ({ open, ids }) => {
    const calm = await openPlayer(open, ids, { storage: { [MODE]: "text", [FOLLOW]: "1" }, reducedMotion: true });
    await waitFor(() => lineIds(calm).length > 0, "the text");
    assert.deepEqual(calm.scrollOptions.map((entry) => entry.behavior), ["auto"]);

    const usual = await openPlayer(open, ids, { storage: { [MODE]: "text", [FOLLOW]: "1" } });
    await waitFor(() => lineIds(usual).length > 0, "the text");
    assert.deepEqual(usual.scrollOptions.map((entry) => entry.behavior), ["smooth"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Queue, pause and resume, the mini player
// ---------------------------------------------------------------------------------------------------------------

test("when an episode ends the queue goes on in the same mode: the next text is read, the finished one is marked, the sound continues", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    page.$("#playBtn").click();
    const audio = audioOf(page);
    const element = audio;

    finish(page);
    await waitFor(() => lineIds(page).join() === "b-1,b-2", "the second episode's text");
    assert.equal(page.$("#audio"), element, "the same element carries on");
    assert.ok(audio.getAttribute("src").includes(ids.second));
    assert.equal(audio.paused, false, "the queue goes on playing");
    assert.equal(page.media.plays, 2);
    assert.equal(stored(page).completed[ids.drill], true);
    assert.equal(page.$("#modeText").getAttribute("aria-pressed"), "true");
    await waitFor(() => audio.duration > 0, "the new audio");
    tick(page, 3);
    assert.deepEqual([active(page), calls(page)], [["b-1"], ["b-1"]]);
    assert.deepEqual(transcriptFetches(page).map((entry) => entry.url), [transcriptUrl(ids.drill, ids.revisions.drill), transcriptUrl(ids.second, ids.revisions.second)], "one request per episode, in order");
    assert.equal(page.$("#now-h").textContent.includes("Второе"), true);

    // The ◀ button goes back to the first episode in the same way.
    tick(page, 1);
    page.$('[data-action="prev"]').click();
    await waitFor(() => lineIds(page).includes("repeat-0"), "the first episode's text again");
  });
});

test("an answer that arrives for an episode the player has already left is ignored", async () => {
  await withServer(async ({ open, ids, origin }) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const page = await openPlayer(open, ids, {
      storage: { [MODE]: "text" },
      intercept: (url) => (url === transcriptUrl(ids.second, ids.revisions.second) ? gate.then(() => fetch(origin + url)) : undefined)
    });
    await waitFor(() => lineIds(page).length > 0, "the first text");

    page.$('[data-action="next"]').click();
    await waitFor(() => text(page).includes(LOADING), "the loading message for the second episode");
    assert.equal(lineIds(page).length, 0);

    // Back to the first before the second has answered.
    page.$('[data-action="prev"]').click();
    await waitFor(() => lineIds(page).includes("repeat-0"), "the first text again");
    release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(lineIds(page), ["intro-1", "listen-ru", "listen-ja", "repeat-0", "repeat-1", "outro-1"], "the late answer did not replace the text on screen");
    assert.equal(text(page).includes(LOADING), false);
  });
});

test("pausing, hiding the mini player and coming back keeps the place, the queue and the text; playing again brings the mini player back", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    page.$("#playBtn").click();
    tick(page, 14);
    assert.equal(page.$("#mini").hidden, true, "the player screen has no mini player");

    page.dom.window.location.hash = "#/home";
    await waitFor(() => !page.$("#mini").hidden, "the mini player on Home");
    assert.equal(page.$("#transcript"), null, "the text is only on the player screen");
    page.$("#miniClose").click();
    assert.equal(audioOf(page).paused, true, "hiding pauses");
    assert.equal(page.$("#mini").hidden, true);
    const hidden = stored(page);
    assert.deepEqual([hidden.miniDismissed, hidden.positions[ids.drill], hidden.queue, hidden.resumeId], [true, 14, [ids.drill, ids.second], ids.drill]);

    page.dom.window.location.hash = "#/player";
    await waitFor(() => lineIds(page).length > 0, "the text again");
    assert.deepEqual([active(page), calls(page)], [["repeat-0"], ["repeat-0"]], "at the place where it stopped");
    assert.equal(page.$("#playBtn").getAttribute("aria-label"), "Играть");
    assert.equal(audioOf(page).paused, true, "coming back starts nothing");

    page.$("#playBtn").click();
    assert.equal(stored(page).miniDismissed, false, "starting playback brings the mini player back");
    assert.equal(page.media.plays, 2);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Missing, damaged and hostile text
// ---------------------------------------------------------------------------------------------------------------

test("an episode that is gone, or a network that fails, says so and leaves the sound alone; «Повторить» tries again", async () => {
  await withServer(async ({ open, ids, origin }) => {
    // Gone (404).
    const gone = await openPlayer(open, ids, {
      storage: { [MODE]: "text" },
      intercept: (url) => (url === transcriptUrl(ids.drill, ids.revisions.drill) ? respond({ status: "error", errorCodes: ["LIBRARY_LESSON_NOT_FOUND"] }, 404) : undefined)
    });
    await waitFor(() => text(gone).includes("Текста этого занятия нет"), "the message");
    assert.equal(gone.$("[data-transcript-retry]"), null, "nothing to retry");
    gone.$("#playBtn").click();
    assert.equal(audioOf(gone).paused, false, "the sound is not affected");

    // The network fails, then works.
    let fail = true;
    const flaky = await openPlayer(open, ids, {
      storage: { [MODE]: "text" },
      intercept: (url) => (fail && url === transcriptUrl(ids.drill, ids.revisions.drill) ? Promise.reject(new TypeError("Failed to fetch")) : undefined)
    });
    await waitFor(() => text(flaky).includes("Не удалось загрузить текст занятия. Звук продолжает играть."), "the failure message");
    assert.equal(flaky.$("#transcript .notice-error").getAttribute("role"), "alert");
    fail = false;
    flaky.$("[data-transcript-retry]").click();
    await waitFor(() => lineIds(flaky).length > 0, "the text after a retry");
    assert.deepEqual(active(flaky), ["repeat-0"]);
    assert.equal(transcriptFetches(flaky).length, 2);
    assert.equal(origin.length > 0, true);
  });
});

test("an answer that is not a transcript is refused; text with nothing to show is said so", async () => {
  await withServer(async ({ open, ids }) => {
    const cases = [
      [respond({ status: "ok", episode: "nonsense" }), "повреждён"],
      [respond({ status: "ok" }), "повреждён"],
      [Promise.resolve(new Response("<html>not json</html>", { status: 200, headers: { "content-type": "text/html" } })), "Не удалось загрузить текст"],
      [respond({ status: "ok", episode: { sections: [{ id: "s", type: "t", steps: [{ id: "", text: "no id" }, { id: "x", text: 5 }] }] } }), "нет текста для показа"]
    ];
    for (const [answer, expected] of cases) {
      const page = await openPlayer(open, ids, { storage: { [MODE]: "text" }, intercept: (url) => (isTranscript({ url }) ? answer : undefined) });
      await waitFor(() => text(page).includes(expected), `“${expected}”`);
      assert.equal(lineIds(page).length, 0);
      page.$("#playBtn").click();
      assert.equal(audioOf(page).paused, false, "the sound still works");
    }
  });
});

test("hostile text and identifiers from the server are drawn as plain text and never run", async () => {
  await withServer(async ({ open, ids }) => {
    const payload = goodPayload({ revision: ids.revisions.drill,
      episode: { sections: [{ id: "s\"><img src=x onerror=\"window.pwned=1\">", type: "evil type\"", steps: [
        { id: "a", role: "speaker_female_ja\" onmouseover=\"window.pwned=2", interaction: "repeat\" onclick=\"window.pwned=3", repeatCount: 1, pauseAfterMs: 5000,
          text: "<img src=x onerror=\"window.pwned=4\"><script>window.pwned=5</script><a href=\"javascript:window.pwned=6\">link</a><ruby onclick=\"window.pwned=7\">漢<rt style=\"color:red\">かん</rt></ruby><iframe src=\"//evil.example\"></iframe>" },
        { id: "b", role: "narrator_ru", interaction: "listen", text: "Вода" }
      ] }] }
    });
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" }, intercept: (url) => (isTranscript({ url }) ? respond(payload) : undefined) });
    await waitFor(() => lineIds(page).length > 0, "the text");
    const root = page.$("#transcript");
    assert.equal(root.querySelectorAll("img, script, iframe, a, [onclick], [onmouseover], [onerror], [style]").length, 0);
    assert.equal(page.dom.window.pwned, undefined, "nothing ran");
    assert.equal(root.querySelectorAll("ruby").length, 1, "the furigana survives");
    assert.equal(root.querySelector("ruby").attributes.length, 0);
    const icon = root.querySelector(".segment-role-icon");
    assert.equal(icon.className, "segment-role-icon segment-role-unknown", "an odd role becomes a neutral one, with no class of its own");
    assert.ok(root.textContent.includes("window.pwned=5"), "what was inside a refused element is shown as text");
  });
});

test("an episode without timings shows its text without highlight, and its lines do nothing", async () => {
  await withServer(async ({ open, ids, origin }) => {
    const page = await openPlayer(open, ids, {
      storage: { [MODE]: "text" },
      intercept: (url) => isTranscript({ url }) ? fetch(origin + url).then(response => response.json())
        .then(payload => respond({ ...payload, hasSync: false, sync: null })) : undefined
    });
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.match(notice(page), /нет данных о времени/);
    assert.ok(textLines(page).every((button) => button.disabled));
    assert.equal(lineIds(page).length, 6);
    tick(page, 9);
    assert.deepEqual(active(page), []);
    textLines(page)[3].click();
    assert.equal(audioOf(page).currentTime, 9, "nothing moved");
    assert.equal(page.media.plays, 0);
  });
});

test("damaged timings: the lines that can be trusted still work, and the owner is told", async () => {
  await withServer(async ({ open, ids }) => {
    const payload = goodPayload({ revision: ids.revisions.drill, sync: { durationMs: 26000, instances: [
      { sourceStepId: "a", startMs: 0, speechEndMs: 2000, endMs: 20000 },
      { sourceStepId: "ghost", startMs: 20000, speechEndMs: 21000, endMs: 22000 },
      { sourceStepId: "b", startMs: "later", endMs: 26000 },
      { sourceStepId: "b", startMs: 20000, speechEndMs: 22000, endMs: 26000 }
    ] } });
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" }, intercept: (url) => (isTranscript({ url }) ? respond(payload) : undefined) });
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.match(notice(page), /Часть данных о времени повреждена/);
    tick(page, 1);
    assert.deepEqual(active(page), ["a"]);
    tick(page, 21);
    assert.deepEqual(active(page), ["b"]);
    assert.ok(textLines(page).every((button) => !button.disabled));
  });
});

test("timings that belong to another recording are not trusted: no highlight, lines inert, and the reason is given", async () => {
  await withServer(async ({ open, ids }) => {
    // The audio is 26 s long; these timings end at 6 s: the episode was made again.
    const payload = goodPayload({ revision: ids.revisions.drill, sync: { durationMs: 6000, instances: [
      { sourceStepId: "a", startMs: 0, speechEndMs: 2000, endMs: 4000 },
      { sourceStepId: "b", startMs: 4000, speechEndMs: 5000, endMs: 6000 }
    ] } });
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" }, intercept: (url) => (isTranscript({ url }) ? respond(payload) : undefined) });
    await waitFor(() => lineIds(page).length > 0, "the text");
    await waitFor(() => /не подходят к этому звуку/.test(notice(page)), "the stale-timings notice");
    assert.ok(textLines(page).every((button) => button.disabled));
    tick(page, 1);
    assert.deepEqual(active(page), []);
    textLines(page)[0].click();
    assert.equal(audioOf(page).currentTime, 1, "a press does not seek by wrong timings");
    assert.equal(DURATION, 26);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------------------------------------------

test("keys on the player screen: Space plays and pauses, the arrows jump by the screen's step; typing and buttons are left alone", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    const audio = audioOf(page);

    assert.equal(page.key("Space").defaultPrevented, true);
    assert.equal(audio.paused, false);
    page.key("Space");
    assert.equal(audio.paused, true);

    page.key("ArrowRight");
    assert.equal(audio.currentTime, 14, "reading along: five seconds");
    page.key("ArrowLeft");
    page.key("ArrowLeft");
    assert.equal(audio.currentTime, 4);

    page.$("#modeAudio").click();
    page.key("ArrowRight");
    assert.equal(audio.currentTime, 19, "listening: fifteen seconds");

    // Not while a control that uses the key has the focus.
    const before = audio.currentTime;
    assert.equal(page.key("ArrowRight", page.$("#seek")).defaultPrevented, false);
    assert.equal(audio.currentTime, before);
    assert.equal(page.key("Space", page.$("#playBtn")).defaultPrevented, false, "a focused button keeps its own Space");
    assert.equal(audio.paused, true);

    // The lines are real buttons: focusable, named, reachable with Tab, pressed with Enter or Space.
    page.$("#modeText").click();
    await waitFor(() => lineIds(page).length > 0, "the text");
    const line = textLines(page)[3];
    line.focus();
    assert.equal(page.document.activeElement, line);
    assert.equal(line.tagName, "BUTTON");
    assert.ok(line.getAttribute("aria-label").startsWith("Фраза: "));
    assert.equal(line.tabIndex, 0);
    assert.equal(page.$("#modeText").getAttribute("aria-pressed"), "true");

    // Other screens: no player keys.
    page.dom.window.location.hash = "#/home";
    await waitFor(() => page.$("#main").getAttribute("data-view") === "home", "Home");
    const home = audio.currentTime;
    page.key("ArrowRight");
    assert.equal(audio.currentTime, home);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Handoffs into the unified player
// ---------------------------------------------------------------------------------------------------------------

test("from a generator handoff: the episode opens paused at the handed-over place in text mode; the address is cleaned", async () => {
  await withServer(async ({ open, ids }) => {
    const url = (id, query) => `/?play=${id}${query}#/player`;
    const page = await open(url(ids.drill, "&t=16&mode=text"), { storage: { [STORE]: savedState(ids, { positions: {}, resumeId: null }) } });
    await waitFor(() => page.$(".page-player .now") && audioOf(page).duration > 0, "the player");
    await waitFor(() => lineIds(page).length > 0, "the text");
    assert.deepEqual([audioOf(page).currentTime, audioOf(page).paused, page.media.plays], [16, true, 0], "paused, never an automatic start");
    assert.deepEqual([active(page), calls(page)], [["repeat-1"], []], "at 0:16 the second sentence is being spoken");
    assert.equal(page.dom.window.location.search, "", "a reload is an ordinary one");
    assert.equal(page.dom.window.location.hash, "#/player");
    assert.equal(stored(page).positions[ids.drill], 16);
    assert.equal(stored(page).resumeId, ids.drill);
    assert.equal(page.$("#modeText").getAttribute("aria-pressed"), "true");
    assert.deepEqual(stored(page).queue, [ids.drill, ids.second], "the queue is untouched");

    // A place past the end is clamped by the player, nonsense is ignored.
    const late = await open(url(ids.drill, "&t=999&mode=text"));
    await waitFor(() => audioOf(late).duration > 0 && late.$(".page-player .now"), "the player");
    assert.equal(audioOf(late).currentTime, DURATION);
    const bad = await open(url(ids.second, "&t=abc"));
    await waitFor(() => bad.$(".page-player .now") && audioOf(bad).duration > 0, "the player");
    assert.equal(audioOf(bad).currentTime, 0);
    assert.equal(bad.$("#modeAudio").getAttribute("aria-pressed"), "true", "no mode named: the remembered one");

    // Unknown ids and made-up ids open nothing, and still clean the address.
    for (const id of ["99999999-9999-4999-8999-999999999999", "../../etc/passwd", "<script>"]) {
      const none = await open(url(encodeURIComponent(id), "&t=5&mode=text"), { storage: { [STORE]: savedState(ids) } });
      await waitFor(() => none.$("#main").getAttribute("data-view"), "the app");
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(none.dom.window.location.search, "", id);
      assert.equal(stored(none).positions[ids.drill], 9, "the saved place is untouched");
      assert.equal(none.media.plays, 0);
    }
  });
});

test("successful scaffold generation opens its text in the unified app without audio controls", async () => {
  const generatedTitle = "Сгенерировано без звука";
  const orchestrator = {
    async generate() {
      return {
        ok: true,
        generationResult: {
          status: "ok",
          requestId: "scaffold-ui-test",
          generationResult: {
            kind: "episode_v1_scaffolding",
            formatVersion: "episode_v1",
            episode: {
              formatVersion: "episode_v1",
              format: "podcast_drill",
              episode_type: "progressive_grammar_drill",
              title: generatedTitle,
              topic: "practice",
              language: "ja",
              sections: [{
                id: "text",
                type: "setup",
                steps: [{ id: "line", role: "narrator_ru", interaction: "listen", text: "Текстовый результат", repeatCount: 1, pauseAfterMs: 0 }]
              }]
            }
          },
          validationMeta: { settings: { targetDurationSec: 300 }, errorCodes: [] }
        }
      };
    }
  };

  await withServer(async ({ open, origin, ids }) => {
    const response = await fetch(`${origin}/api/generate-episode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: { text: "practice", images: [] }, practiceFormat: "auto", targetDurationSec: 300 })
    });
    const generated = await response.json();
    assert.equal(response.status, 200);
    assert.equal(generated.status, "ok");
    const page = await open(`/?play=${generated.lessonId}&mode=text#/player`, { storage: { [STORE]: savedState(ids) } });
    await waitFor(() => page.$("#textOnlyNotice") && lineIds(page).length > 0, "the generated text-only episode");

    assert.match(text(page), new RegExp(generatedTitle));
    assert.match(text(page), /Текстовый результат/);
    assert.match(page.$("#textOnlyNotice").textContent, /Только текст, звука нет/);
    assert.match(page.$("#now-h").textContent, new RegExp(generatedTitle), "the saved resume episode is not shown instead");
    assert.equal(page.$("#playBtn"), null);
    assert.equal(page.$("#seek"), null);
    assert.equal(page.$("#modeAudio"), null);
    assert.equal(page.$("#modeText"), null);
    assert.equal(page.media.plays, 0);
    assert.equal(page.dom.window.LearningApp.player.getState().currentId, null, "no other episode remains loaded");
    assert.equal(audioOf(page).getAttribute("src"), null);
    assert.equal(stored(page).resumeId, ids.drill, "the previous study resume is preserved");
    page.key("Space");
    assert.equal(page.media.plays, 0, "keyboard playback shortcuts cannot start another episode");
    const generatedMenu = page.$(".episode-actions-menu");
    assert.ok(generatedMenu, "management actions remain available");
    assert.ok(generatedMenu.querySelector('[data-action="lesson-rename"]'));
    assert.ok(generatedMenu.querySelector('[data-action="lesson-delete"]'));
    const location = new URL(page.dom.window.location.href);
    assert.equal(location.search, "", "the one-time handoff is cleaned");
    assert.equal(location.hash, `#/player/text-only/${generated.lessonId}`);

    const reloaded = await open(location.pathname + location.search + location.hash, { storage: { [STORE]: savedState(ids) } });
    await waitFor(() => reloaded.$("#textOnlyNotice") && lineIds(reloaded).length > 0, "the text-only episode after reload");
    assert.match(reloaded.$("#now-h").textContent, new RegExp(generatedTitle));
    assert.equal(reloaded.$("#playBtn"), null);
    assert.equal(reloaded.media.plays, 0);
    assert.equal(reloaded.dom.window.LearningApp.player.getState().currentId, null);
  }, { plannedEpisodeOrchestrator: orchestrator });
});

test("a saved text-only episode opens from My lessons without starting another episode", async () => {
  await withServer(async ({ open, ids }) => {
    const library = await open("/app/#/lessons");
    const showTest = await waitFor(() => library.$("#showTest"), "the test-record filter");
    showTest.click();
    const link = await waitFor(() => library.$(`a[href="#/player/text-only/${ids.textOnly}"]`), "the text-only lesson link");
    const page = await open(link.getAttribute("href"), { storage: { [STORE]: savedState(ids) } });
    await waitFor(() => page.$("#textOnlyNotice") && lineIds(page).length > 0, "the saved text-only episode");

    assert.equal(page.$("#now-h").textContent, "Только текст", "the saved resume episode is not shown instead");
    assert.match(page.$("#textOnlyNotice").textContent, /Только текст, звука нет/);
    assert.equal(page.$("#playBtn"), null);
    assert.equal(page.media.plays, 0);
    assert.equal(page.dom.window.LearningApp.player.getState().currentId, null);
    const savedMenu = page.$(".episode-actions-menu");
    assert.ok(savedMenu, "management actions remain available");
    assert.ok(savedMenu.querySelector('[data-action="lesson-rename"]'));
    assert.ok(savedMenu.querySelector('[data-action="lesson-delete"]'));
  });
});

test("direct navigation to a text-only route stops the currently playing episode", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids);
    page.$("#playBtn").click();
    assert.equal(page.media.plays, 1);
    assert.equal(audioOf(page).paused, false);

    page.dom.window.location.hash = `#/player/text-only/${encodeURIComponent(ids.textOnly)}`;
    await waitFor(() => page.$("#textOnlyNotice") && lineIds(page).length > 0, "the directly opened text-only episode");

    assert.equal(page.dom.window.LearningApp.player.getState().currentId, null);
    assert.equal(audioOf(page).paused, true);
    assert.equal(audioOf(page).getAttribute("src"), null);
    assert.equal(page.media.plays, 1, "keyboard shortcuts cannot restart hidden audio");
    page.key("Space");
    assert.equal(page.media.plays, 1);
  });
});

test("the canonical player has no link to a second player; generator handoffs use the app route", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids);
    assert.equal(page.$("a[data-legacy-page]"), null);
  });

  assert.equal(buildLearningPlayerUrl("abc", 95.7), "/?play=abc&t=95&mode=text#/player");
  assert.equal(buildLearningPlayerUrl("abc", 0), "/?play=abc&mode=text#/player");
  assert.equal(buildLearningPlayerUrl("a b&c=d", NaN), "/?play=a+b%26c%3Dd&mode=text#/player", "the id cannot add parameters");
});

// ---------------------------------------------------------------------------------------------------------------
// Where the text may come from, and where it may not go
// ---------------------------------------------------------------------------------------------------------------

test("using the text player talks only to this computer: GET requests for the list, the audio and one transcript; nothing else, nothing written", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { storage: { [MODE]: "text" } });
    await waitFor(() => lineIds(page).length > 0, "the text");
    page.$("#playBtn").click();
    tick(page, 14);
    page.$('#transcript [data-segment-id="repeat-1"]').click();
    page.$("#modeAudio").click();
    page.$("#modeText").click();
    await waitFor(() => lineIds(page).length > 0, "the text again");
    page.dom.window.location.hash = "#/home";
    await new Promise((resolve) => setTimeout(resolve, 100));

    const urls = [...new Set(page.fetches.map((entry) => entry.url.replace(ids.drill, ":id").replace(ids.second, ":id")))].sort();
    assert.deepEqual(urls, [
      "/api/library/episodes",
      `/api/library/lessons/:id/transcript?rev=${ids.revisions.drill}`,
      "/api/minna-catalog",
      "/api/runtime-modes",
      "/api/study-context"
    ]);
    assert.ok(page.fetches.every((entry) => entry.method === "GET" && entry.url.startsWith("/")), "same-origin reads only");
    assert.equal(page.fetches.some((entry) => /supabase|azure|https?:|publish|unpublish|generate/i.test(entry.url)), false);

    // The code that fetches the text names no other service, and the text is never stored in the browser.
    for (const file of ["app/transcript-player.js", "scripts/transcript-core.js", "scripts/playback-lock.js"]) {
      const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\/\/.*$/gm, "");
      assert.equal(/supabase|azure|XMLHttpRequest|sendBeacon|WebSocket|https?:\/\//i.test(source), false, file);
    }
    const keys = Object.keys(snapshot(page)).sort();
    assert.deepEqual(keys, ["jsg.playback.lock", MODE, STORE], "only the settings and the one-voice lock: no transcript, no timings");
    assert.deepEqual(Object.keys(JSON.parse(snapshot(page)["jsg.playback.lock"])).sort(), ["at", "id"], "the lock says only which page started and when");
    assert.equal(Object.values(snapshot(page)).some((value) => value.includes("repeat-0") || value.includes("あめ")), false);
  });
});

test("a phone-sized window has no text mode, no link to desktop pages, and asks for no transcript", async () => {
  await withServer(async ({ open, ids }) => {
    const page = await openPlayer(open, ids, { width: 400, storage: { [MODE]: "text" } });
    assert.equal(page.$(".mode-switch"), null);
    assert.equal(page.$("a[data-legacy-page]"), null);
    assert.equal(page.$("#transcript"), null);
    assert.equal(page.$(".page-player").getAttribute("data-mode"), "audio");
    assert.ok(page.$('[data-action="skip"][data-value="15"]'), "fifteen seconds, as before");
    assert.equal(transcriptFetches(page).length, 0);
    page.key("ArrowRight");
    assert.equal(audioOf(page).currentTime, 24, "the keys use the listening step here too");
  });
});

test("an empty player says nothing is chosen and offers no text mode to nothing", async () => {
  await withServer(async ({ open }) => {
    const page = await open("/app/#/player");
    await waitFor(() => /Ничего не выбрано/.test(page.$("#main").textContent), "the empty player");
    assert.equal(page.$(".mode-switch"), null);
    assert.equal(page.fetches.some(isTranscript), false);
  });
});
