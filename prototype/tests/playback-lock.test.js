"use strict";

// One voice at a time (scripts/playback-lock.js, issue #57): the Learning App and the local episode page are
// separate documents; whichever starts playing last keeps the sound, the other is paused.

const test = require("node:test");
const assert = require("node:assert/strict");

const PlaybackLock = require("../scripts/playback-lock.js");

// An audio element with just what the lock uses.
function fakeAudio() {
  const listeners = {};
  return {
    paused: true,
    addEventListener(type, handler) { (listeners[type] = listeners[type] || []).push(handler); },
    removeEventListener(type, handler) { listeners[type] = (listeners[type] || []).filter((entry) => entry !== handler); },
    pause() { this.paused = true; },
    // The browser starts playing, then fires "play".
    start() { this.paused = false; (listeners.play || []).forEach((handler) => handler()); }
  };
}

// A BroadcastChannel stand-in: every channel of the hub hears the others, never itself.
function hub() {
  const channels = [];
  return () => {
    const handlers = [];
    const channel = {
      addEventListener(_type, handler) { handlers.push(handler); },
      postMessage(data) { channels.filter((other) => other !== channel).forEach((other) => other.deliver(data)); },
      deliver(data) { handlers.forEach((handler) => handler({ data })); },
      close() { channels.splice(channels.indexOf(channel), 1); }
    };
    channels.push(channel);
    return channel;
  };
}

function clock() {
  let now = 1000;
  return { now: () => (now += 10) };
}

test("starting one page's audio pauses the other's, and the newest start wins both ways", () => {
  const factory = hub();
  const time = clock();
  const appAudio = fakeAudio();
  const pageAudio = fakeAudio();
  const paused = [];
  PlaybackLock.create({ audio: appAudio, channelFactory: factory, now: time.now, onPaused: () => paused.push("app") });
  PlaybackLock.create({ audio: pageAudio, channelFactory: factory, now: time.now, onPaused: () => paused.push("page") });

  appAudio.start();
  assert.deepEqual([appAudio.paused, pageAudio.paused], [false, true], "the other page was not playing: nothing to stop");

  pageAudio.start();
  assert.deepEqual([appAudio.paused, pageAudio.paused], [true, false]);
  assert.deepEqual(paused, ["app"]);

  appAudio.start();
  assert.deepEqual([appAudio.paused, pageAudio.paused], [false, true]);
  assert.deepEqual(paused, ["app", "page"]);
});

test("a page does not pause itself, and an older announcement does not stop a page that started later", () => {
  const factory = hub();
  const time = clock();
  const first = fakeAudio();
  const second = fakeAudio();
  PlaybackLock.create({ audio: first, channelFactory: factory, now: time.now });
  const lateLock = PlaybackLock.create({ audio: second, channelFactory: factory, now: time.now });

  first.start();
  second.start();
  assert.deepEqual([first.paused, second.paused], [true, false]);

  // A delayed message from the first page, sent before the second page started, must not stop the second one.
  const channel = factory();
  channel.postMessage({ id: "someone-else", at: 1 });
  assert.equal(second.paused, false);
  assert.equal(typeof lateLock.id, "string");
});

test("announcements that are not ours are ignored", () => {
  const factory = hub();
  const audio = fakeAudio();
  PlaybackLock.create({ audio, channelFactory: factory, now: clock().now });
  audio.start();
  const stranger = factory();
  for (const message of [null, undefined, "stop", 5, {}, { id: 7, at: 1 }, { id: "x" }, { id: "x", at: "later" }, { id: "x", at: NaN }]) {
    stranger.postMessage(message);
  }
  assert.equal(audio.paused, false);
});

test("where there is no BroadcastChannel the storage event does the same, and only the lock's own key counts", () => {
  const storageWrites = [];
  const storage = { setItem: (key, value) => storageWrites.push([key, value]) };
  const handlers = [];
  const win = { addEventListener: (type, handler) => type === "storage" && handlers.push(handler), removeEventListener() {} };
  const audio = fakeAudio();
  const lock = PlaybackLock.create({ audio, win, storage, now: clock().now });

  audio.start();
  assert.equal(storageWrites.length, 1);
  assert.equal(storageWrites[0][0], PlaybackLock.STORAGE_KEY);
  const announced = JSON.parse(storageWrites[0][1]);
  assert.deepEqual(Object.keys(announced).sort(), ["at", "id"], "only a page id and a time: no episode, no position");
  assert.equal(announced.id, lock.id);

  handlers[0]({ key: "something.else", newValue: JSON.stringify({ id: "other", at: Date.now() + 1e6 }) });
  handlers[0]({ key: PlaybackLock.STORAGE_KEY, newValue: "{not json" });
  assert.equal(audio.paused, false);
  handlers[0]({ key: PlaybackLock.STORAGE_KEY, newValue: JSON.stringify({ id: "other", at: Date.now() + 1e6 }) });
  assert.equal(audio.paused, true);
});

test("destroy detaches it: a later start is not announced", () => {
  const factory = hub();
  const heard = [];
  const listener = factory();
  listener.addEventListener("message", (event) => heard.push(event.data));
  const audio = fakeAudio();
  const lock = PlaybackLock.create({ audio, channelFactory: factory, now: clock().now });
  audio.start();
  assert.equal(heard.length, 1);
  lock.destroy();
  audio.start();
  assert.equal(heard.length, 1);
});
