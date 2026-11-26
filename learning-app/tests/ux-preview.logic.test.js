"use strict";

// UX preview (/ux-preview/): the pure logic behind topic matching, the library, the
// saved listening state and the simulated player. Everything here is offline and uses
// the fictional demo fixtures, never the real library or any provider.

const test = require("node:test");
const assert = require("node:assert/strict");

const Logic = require("../ux-preview/logic.js");
const Data = require("../ux-preview/data.js");
const catalog = require("../../server/data/minna-catalog.json");

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); }
  };
}

function freshPlayer(storage) {
  const store = Logic.createStore(storage || memoryStorage());
  Logic.seedDemoState(store, Data.SEED);
  return { store, player: Logic.createPlayer({ episodes: Data.EPISODES, store }) };
}

const ids = (entries) => entries.map((entry) => entry.episode.id);

test("every demo topic is a real catalog topic with the same lesson and kind", () => {
  const real = new Map();
  for (const lesson of catalog.lessons) {
    for (const topic of lesson.topics || []) {
      real.set(topic.id, { lesson: lesson.lessonNumber, kind: topic.kind });
    }
  }
  for (const topic of Data.TOPICS) {
    assert.ok(real.has(topic.id), `${topic.id} is not in the Minna catalog`);
    assert.equal(real.get(topic.id).lesson, topic.lesson, `${topic.id} lesson`);
    assert.equal(real.get(topic.id).kind, topic.kind, `${topic.id} kind`);
  }
  for (const episode of Data.EPISODES) {
    for (const id of episode.topicIds) {
      assert.ok(Data.topicsById[id], `${episode.id} points at unknown topic ${id}`);
    }
  }
  assert.deepEqual(
    [...Data.CURRENT.focusTopicIds, ...Data.CURRENT.reviewTopicIds].filter((id) => !Data.topicsById[id]),
    []
  );
});

test("demo fixtures include the cases the prototype must show", () => {
  assert.ok(Data.EPISODES.some((episode) => episode.mixed), "a Mixed Review episode");
  assert.ok(Data.EPISODES.some((episode) => episode.goal === "dialogue"), "a dialogue");
  assert.ok(Data.SCENARIOS.some((scenario) => Logic.matchDialogues(scenario.id, Data.EPISODES).length === 0),
    "a scenario without any saved dialogue (the empty state)");
  assert.equal(new Set(Data.EPISODES.map((episode) => episode.id)).size, Data.EPISODES.length, "unique ids");
  assert.equal(new Set(Data.EPISODES.map((episode) => episode.order)).size, Data.EPISODES.length, "unique recency order");
});

test("matching: exact needs every chosen target, partial needs at least one, none is not shown", () => {
  const result = Logic.matchByTopics(["mn-25-tara", "mn-25-temo"], Data.EPISODES, Data.topicsById);
  assert.equal(result.needs, null);
  assert.deepEqual(ids(result.exact), ["e-25-speak-1", "e-25-mixed-1"]);
  assert.deepEqual(ids(result.partial), ["e-25-grammar-tara", "e-25-grammar-temo", "e-25-shadow-tara"]);
  const partial = result.partial.find((entry) => entry.episode.id === "e-25-grammar-tara");
  assert.deepEqual(partial.covered, ["mn-25-tara"]);
  assert.deepEqual(partial.missing, ["mn-25-temo"]);
  const shown = new Set([...ids(result.exact), ...ids(result.partial)]);
  assert.ok(!shown.has("e-21-shadow"), "an episode covering none of the chosen targets is not shown");
});

test("ordinary lesson matching ranks the tightest fit first, even above a Mixed Review episode", () => {
  const result = Logic.matchByTopics(["mn-25-tara", "mn-25-temo"], Data.EPISODES, Data.topicsById);
  assert.deepEqual(ids(result.exact), ["e-25-speak-1", "e-25-mixed-1"]);
  assert.equal(result.exact[0].extras.length, 0);
  assert.equal(result.exact[1].extras.length, 3, "the Mixed Review episode carries unrelated extra targets");
  // Exact and partial stay separate: ranking never promotes a partial match.
  assert.ok(result.exact.every((entry) => entry.missing.length === 0));
  assert.ok(result.partial.every((entry) => entry.missing.length > 0));
});

test("the Mixed Review workflow prefers Mixed Review episodes among exact matches", () => {
  const current = ["mn-25-tara"];
  const review = ["mn-25-temo"];
  const ordinary = Logic.matchByTopics([...current, ...review], Data.EPISODES, Data.topicsById);
  const mixed = Logic.matchMixedReview(current, review, Data.EPISODES, Data.topicsById);
  assert.equal(ordinary.exact[0].episode.id, "e-25-speak-1");
  assert.equal(mixed.exact[0].episode.id, "e-25-mixed-1");
  assert.deepEqual(new Set(ids(mixed.exact)), new Set(ids(ordinary.exact)), "same matches, only the order differs");
  assert.deepEqual(ids(mixed.partial), ids(ordinary.partial));
});

test("matching counts grammar targets only: supporting words and usage rules never match on their own", () => {
  const supportingOnly = Logic.matchByTopics(["mn-25-moshi"], Data.EPISODES, Data.topicsById);
  assert.equal(supportingOnly.needs, "target");
  assert.deepEqual([supportingOnly.exact, supportingOnly.partial], [[], []]);

  const ruleOnly = Logic.matchByTopics(["mn-25-subordinate-subject"], Data.EPISODES, Data.topicsById);
  assert.equal(ruleOnly.needs, "target");

  // Choosing もし next to ～ても must not hide or change the ～ても matches.
  const withSupporting = Logic.matchByTopics(["mn-25-temo", "mn-25-moshi"], Data.EPISODES, Data.topicsById);
  const without = Logic.matchByTopics(["mn-25-temo"], Data.EPISODES, Data.topicsById);
  assert.deepEqual(ids(withSupporting.exact), ids(without.exact));
  assert.deepEqual(withSupporting.selectedTargets, ["mn-25-temo"]);

  assert.equal(Logic.matchByTopics([], Data.EPISODES, Data.topicsById).needs, "topics");
});

test("matching respects the learning goal and never matches dialogues by grammar", () => {
  const speak = Logic.matchByTopics(["mn-25-tara"], Data.EPISODES, Data.topicsById, { goal: "speak" });
  assert.ok([...speak.exact, ...speak.partial].every((entry) => entry.episode.goal === "speak"));
  const any = Logic.matchByTopics(["mn-25-tara"], Data.EPISODES, Data.topicsById);
  assert.ok([...any.exact, ...any.partial].every((entry) => entry.episode.goal !== "dialogue"));
});

test("Mixed Review matching needs a current target AND an earlier target", () => {
  const { focusTopicIds, reviewTopicIds } = Data.CURRENT;
  assert.equal(Logic.matchMixedReview([], reviewTopicIds, Data.EPISODES, Data.topicsById).needs, "current");
  assert.equal(Logic.matchMixedReview(focusTopicIds, [], Data.EPISODES, Data.topicsById).needs, "review");
  assert.equal(Logic.matchMixedReview([], [], Data.EPISODES, Data.topicsById).needs, "both");
  // A supporting word does not count as a current target.
  assert.equal(Logic.matchMixedReview(["mn-25-moshi"], reviewTopicIds, Data.EPISODES, Data.topicsById).needs, "current");

  const result = Logic.matchMixedReview(focusTopicIds, reviewTopicIds, Data.EPISODES, Data.topicsById);
  assert.equal(result.needs, null);
  assert.deepEqual(ids(result.exact), ["e-25-mixed-1"]);
  assert.ok(result.partial.length > 0);
});

test("dialogues are matched by situation only", () => {
  assert.deepEqual(Logic.matchDialogues("meeting", Data.EPISODES).map((e) => e.id), ["e-d-meeting-1", "e-d-meeting-2"]);
  assert.deepEqual(Logic.matchDialogues("phone", Data.EPISODES), []);
});

test("library: search is case and form insensitive and finds Japanese, Russian and lesson numbers", () => {
  const context = { topicsById: Data.topicsById, goalLabels: Data.goalLabels, scenarioTitles: Data.scenarioTitles };
  const find = (query, extra) => Logic.filterLibrary(Data.EPISODES, { query, ...extra }, context).map((e) => e.id);

  assert.deepEqual(find("кафе"), ["e-d-cafe"]);
  assert.deepEqual(find("КАФЕ"), ["e-d-cafe"]);
  assert.ok(find("たら").includes("e-25-grammar-tara"));
  assert.ok(find("урок 21").every((id) => Data.EPISODES.find((e) => e.id === id).lesson === 21));
  assert.deepEqual(find("такого-нет-нигде"), []);
  assert.equal(find("").length, Data.EPISODES.length);
});

test("library: goal, status and favourites filters combine", () => {
  const context = {
    topicsById: Data.topicsById,
    goalLabels: Data.goalLabels,
    scenarioTitles: Data.scenarioTitles,
    progress: { "e-25-grammar-tara": 192 },
    completed: { "e-24-speak": true },
    favorites: { "e-25-speak-1": true, "e-24-speak": true }
  };
  const run = (filters) => Logic.filterLibrary(Data.EPISODES, filters, context).map((e) => e.id);

  assert.deepEqual(run({ status: "inProgress" }), ["e-25-grammar-tara"]);
  assert.deepEqual(run({ status: "done" }), ["e-24-speak"]);
  assert.deepEqual(run({ favoritesOnly: true }), ["e-25-speak-1", "e-24-speak"]);
  assert.deepEqual(run({ favoritesOnly: true, status: "done" }), ["e-24-speak"]);
  assert.ok(run({ goal: "dialogue" }).every((id) => id.startsWith("e-d-")));
  assert.ok(!run({ status: "new" }).includes("e-24-speak"));
});

test("library grouping lists lessons newest first and dialogues last", () => {
  const titles = Logic.groupByLesson(Data.EPISODES).map((group) => group.title);
  assert.deepEqual(titles, ["Урок 25", "Урок 24", "Урок 23", "Урок 22", "Урок 21", "Диалоги"]);
});

test("a suggested queue prefers unfinished and new episodes and varies the goal", () => {
  const progress = { "e-25-grammar-tara": 192, "e-23-speak": 70 };
  const completed = { "e-24-speak": true, "e-21-shadow": true };
  const picked = Logic.suggestQueue(Data.EPISODES, progress, completed, 3);
  assert.equal(picked.length, 3);
  assert.equal(picked[0].id, "e-25-grammar-tara", "unfinished first");
  assert.ok(picked.every((episode) => !completed[episode.id]), "finished episodes are not suggested");
  assert.notEqual(picked[0].goal, picked[1].goal);
});

test("saved state survives a restart and a broken store behaves like an empty one", () => {
  const storage = memoryStorage();
  const first = freshPlayer(storage);
  first.player.playEpisode("e-25-speak-1");
  first.player.seek(77);
  first.player.pause();
  first.player.toggleFavorite("e-25-speak-1");
  first.player.enqueue("e-25-speak-1");

  const second = freshPlayer(storage);
  const state = second.player.getState();
  assert.equal(state.current.id, "e-25-speak-1");
  assert.equal(state.position, 77);
  assert.equal(state.playing, false, "reopening never starts playback by itself");
  assert.equal(second.store.load().favorites["e-25-speak-1"], true);
  assert.deepEqual(state.queue.map((e) => e.id), ["e-25-speak-1"]);

  const broken = memoryStorage();
  broken.setItem(Logic.STORE_KEY, "{not json");
  assert.deepEqual(Logic.createStore(broken).load().queue, []);
  const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); }, removeItem() {} };
  const store = Logic.createStore(throwing);
  store.update((state) => { state.queue = ["a"]; });
  assert.deepEqual(store.load().queue, ["a"], "falls back to memory when storage is unavailable");
});

test("the first visit seeds a resumable episode but starts silent", () => {
  const { player } = freshPlayer();
  const state = player.getState();
  assert.equal(state.current.id, Data.SEED.resumeId);
  assert.equal(state.position, Data.SEED.positions[Data.SEED.resumeId]);
  assert.equal(state.playing, false);
  assert.equal(player.tick(10).changed, false, "a paused player does not advance");
});

test("player: skip, seek and previous behave like a music player", () => {
  const { player } = freshPlayer();
  player.playEpisode("e-25-speak-1", { fromStart: true });
  player.skip(15);
  assert.equal(player.getState().position, 15);
  player.skip(-60);
  assert.equal(player.getState().position, 0, "never before the start");
  player.seek(10_000);
  assert.equal(player.getState().position, 195, "never past the end");

  player.setQueue(["e-25-speak-1", "e-25-grammar-tara"]);
  player.playEpisode("e-25-grammar-tara", { fromStart: true });
  player.seek(100);
  player.previous();
  assert.equal(player.getState().current.id, "e-25-grammar-tara", "first press restarts");
  assert.equal(player.getState().position, 0);
  player.previous();
  assert.equal(player.getState().current.id, "e-25-speak-1", "second press goes to the previous item");
});

test("player: speed scales the simulated clock and the demo time scale is not saved", () => {
  const { player, store } = freshPlayer();
  player.playEpisode("e-25-speak-1", { fromStart: true });
  player.setSpeed(1.5);
  player.tick(10);
  assert.equal(player.getState().position, 15);
  player.setSpeed(2);
  assert.equal(player.getState().speed, 1.5, "unsupported speeds are ignored");
  player.setTimeScale(30);
  player.tick(1);
  assert.equal(player.getState().position, 15 + 45);
  assert.equal(store.load().timeScale, undefined);
});

test("queue: add, no duplicates, reorder, remove and clear", () => {
  const { player } = freshPlayer();
  assert.equal(player.enqueue("e-25-speak-1").added, true);
  assert.equal(player.enqueue("e-25-speak-1").already, true);
  assert.equal(player.enqueue("no-such-episode").added, false);
  player.enqueue("e-25-grammar-tara");
  player.enqueue("e-24-speak");
  const order = () => player.getState().queue.map((e) => e.id);

  assert.deepEqual(order(), ["e-25-speak-1", "e-25-grammar-tara", "e-24-speak"]);
  assert.equal(player.move("e-25-speak-1", -1), false, "cannot move the first item up");
  assert.equal(player.move("e-24-speak", 1), false, "cannot move the last item down");
  player.move("e-24-speak", -1);
  assert.deepEqual(order(), ["e-25-speak-1", "e-24-speak", "e-25-grammar-tara"]);
  player.dequeue("e-24-speak");
  assert.deepEqual(order(), ["e-25-speak-1", "e-25-grammar-tara"]);
  player.clearQueue();
  assert.deepEqual(order(), []);
  assert.equal(player.startQueue(), false, "an empty queue does not start anything");
});

test("queue: finishing an episode marks it listened and plays the next one, then stops at the end", () => {
  const { player, store } = freshPlayer();
  player.setQueue(["e-25-speak-1", "e-24-speak"]);
  assert.equal(player.startQueue(), true);
  player.seek(194);

  const first = player.tick(5);
  assert.equal(first.advanced, true);
  assert.equal(player.getState().current.id, "e-24-speak");
  assert.equal(player.getState().playing, true);
  assert.equal(store.load().completed["e-25-speak-1"], true);
  assert.equal(store.load().positions["e-25-speak-1"], 0, "a finished episode restarts from the top next time");

  player.seek(209);
  const last = player.tick(5);
  assert.equal(last.finished, true);
  assert.equal(player.getState().playing, false);
  assert.equal(store.load().resumeId, null, "nothing to resume after the last episode ends");
});

test("pluralisation and time formatting read naturally in Russian", () => {
  const forms = ["занятие", "занятия", "занятий"];
  assert.equal(Logic.pluralRu(1, ...forms), "занятие");
  assert.equal(Logic.pluralRu(3, ...forms), "занятия");
  assert.equal(Logic.pluralRu(5, ...forms), "занятий");
  assert.equal(Logic.pluralRu(11, ...forms), "занятий");
  assert.equal(Logic.pluralRu(21, ...forms), "занятие");
  assert.equal(Logic.formatTime(192), "03:12");
  assert.equal(Logic.formatTime(-5), "00:00");
});

test("replaying after the last episode finished persists the new position straight away", () => {
  const { player, store } = freshPlayer();
  player.setQueue(["e-25-speak-1"]);
  player.startQueue();
  player.seek(194);
  assert.equal(player.tick(5).finished, true);

  player.play();
  player.tick(1);
  player.tick(1);
  player.tick(1);
  assert.equal(store.load().resumeId, "e-25-speak-1", "closing the tab now must not lose the place");
  assert.ok(store.load().positions["e-25-speak-1"] >= 2);
});