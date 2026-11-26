"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createLibraryStore, LIBRARY_ERROR_CODES } = require("../../server/generation/libraryStore");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");
const { toLibraryRecord, searchLibrary, parseLibrarySearchQuery } = require("../../server/generation/libraryEpisodeView");

// Real library metadata: the explicit study selection saved with each episode version,
// the lean listing records, and exact/partial topic matching over what was REQUESTED.

const catalog = getMinnaCatalog();
const TARA = "mn-25-tara";
const TEMO = "mn-25-temo";
const MOSHI = "mn-25-moshi";
const TOKI = "mn-23-toki-tense";
const TO = "mn-23-to-conditional";
const KUREMASU = "mn-24-kuremasu";

const roots = [];
function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-study-"));
  roots.push(root);
  return root;
}
test.after(() => {
  for (const root of roots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

let clock = Date.parse("2026-11-19T08:00:00.000Z");
function makeStore(root) {
  return createLibraryStore({ libraryRoot: root, now: () => (clock += 60_000) });
}

function episode(episodeType, title) {
  return {
    format: "podcast_drill",
    episode_type: episodeType,
    title,
    topic: title,
    language: "ja",
    sections: [{ id: "s1", type: "setup", steps: [{ id: "st1", role: "narrator_en", text: "Hi.", repeatCount: 1, pauseAfterMs: 0 }] }]
  };
}

function pkg(kind, { type = "active_production_drill", title = "Episode", study, sourceInputs, requestId } = {}) {
  const real = kind === "real";
  return {
    storageKind: real ? "episode_real_package" : "episode_scaffold_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1", formatVersion: "episode_v1", episode: episode(type, title) },
    settings: {},
    diagnostics: { generationMode: "mock", speechMode: real ? "real" : "mock" },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: 200 },
    requestId: requestId || `req-${title}`,
    ...(real
      ? {
        sync: { sampleRate: 24000, durationMs: 1000, instances: [{ sourceStepId: "st1", startMs: 0, speechEndMs: 900, endMs: 180000 }] },
        scriptText: "narrator_en: Hi.",
        audioBuffer: Buffer.from([1, 2, 3])
      }
      : {}),
    ...(study !== undefined ? { study } : {}),
    ...(sourceInputs ? { sourceInputs } : {})
  };
}

const lesson = (ids) => buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ids } }, catalog);
const mixed = (current, review) => buildStudyMetadata({ mixedReview: { currentTopicIds: current, reviewTopicIds: review } }, catalog);
const ids = (matches) => matches.map((match) => match.episode.title);

async function seedLibrary() {
  const store = makeStore(makeRoot());
  const save = async (kind, options) => (await store.saveLessonPackage(pkg(kind, options))).lessonId;
  await save("preview", { title: "Scaffold", study: lesson([TARA, TEMO]) });
  await save("real", { title: "Both", study: lesson([TARA, TEMO]) });
  await save("real", { title: "OnlyTara", study: lesson([TARA]) });
  await save("real", { title: "Review", study: mixed([TARA, TEMO], [TOKI, TO]) });
  await save("real", { title: "Untagged", study: undefined });
  await save("real", { title: "Meeting", type: "dialogue_practice" });
  await save("real", { title: "Guided", type: "guided_grammar_lesson", study: lesson([TEMO]) });
  return store;
}

test("an episode saved with a study selection keeps it in the index and in its own version package", async () => {
  const root = makeRoot();
  const store = makeStore(root);
  const study = lesson([TARA, TEMO]);
  const saved = await store.saveLessonPackage(pkg("real", { study }));

  const [entry] = await store.listLessons();
  assert.deepEqual(entry.study, study);
  const onDisk = JSON.parse(await fsp.readFile(path.join(root, saved.lessonId, "study.json"), "utf8"));
  assert.deepEqual(onDisk, study);

  // An episode without an explicit selection has no study at all, and no study file.
  const plain = await store.saveLessonPackage(pkg("real", { title: "Plain" }));
  const entries = await store.listLessons();
  assert.equal(entries.find((item) => item.lessonId === plain.lessonId).study, undefined);
  assert.equal(fs.existsSync(path.join(root, plain.lessonId, "study.json")), false);
});

test("a malformed study is refused before anything is written", async () => {
  const root = makeRoot();
  const store = makeStore(root);
  const bad = { ...lesson([TARA]), coverage: { basis: "requested", verified: true } };
  await assert.rejects(
    () => store.saveLessonPackage(pkg("real", { study: bad })),
    (error) => error.code === LIBRARY_ERROR_CODES.INVALID_INPUT
  );
  assert.deepEqual(await store.listLessons(), []);
  assert.deepEqual((await fsp.readdir(root)).filter((name) => name !== "index.json"), []);
});

test("the saved source inputs keep the study selection so Reuse inputs can restore it", async () => {
  const store = makeStore(makeRoot());
  const sourceInputs = {
    input: { text: "Practice lesson 25.", images: [] },
    practiceFormat: "active_production_drill",
    practiceLength: "normal",
    studySelection: { lessonNumber: 25, topicIds: [TARA, TEMO] }
  };
  const saved = await store.saveLessonPackage(pkg("real", { study: lesson([TARA, TEMO]), sourceInputs }));
  const restored = await store.readLessonSourceInputs(saved.lessonId);
  assert.deepEqual(restored.studySelection, sourceInputs.studySelection);

  await assert.rejects(
    () => store.saveLessonPackage(pkg("real", { sourceInputs: { ...sourceInputs, studySelection: { lessonNumber: "25", topicIds: [] } } })),
    (error) => error.code === LIBRARY_ERROR_CODES.INVALID_INPUT
  );
});

test("regenerating replaces the tags with the new version's, keeps identity and favourite, and restore brings the old tags back", async () => {
  const store = makeStore(makeRoot());
  const saved = await store.saveLessonPackage(pkg("real", { title: "First", study: lesson([TARA, TEMO]) }));
  await store.updateLesson(saved.lessonId, { isFavorite: true });

  await store.replaceLessonPackage(saved.lessonId, pkg("real", { title: "Second", study: lesson([TARA]) }));
  let [entry] = await store.listLessons();
  assert.equal(entry.lessonId, saved.lessonId);
  assert.equal(entry.isFavorite, true);
  assert.deepEqual(entry.study.currentTopicIds, [TARA]);

  // A new version without any selection must not keep the previous version's tags.
  await store.replaceLessonPackage(saved.lessonId, pkg("real", { title: "Third", study: undefined }));
  [entry] = await store.listLessons();
  assert.equal(entry.study, undefined);

  await store.restorePreviousLessonVersion(saved.lessonId);
  [entry] = await store.listLessons();
  assert.deepEqual(entry.study.currentTopicIds, [TARA], "the restored version brings its own tags");
  assert.equal(toLibraryRecord(entry).intent, "current_lesson");
  assert.equal(entry.isFavorite, true);
});

test("a lean record needs no audio or script, and only a real audio package is playable", async () => {
  const store = await seedLibrary();
  const records = (await store.listLessons()).map(toLibraryRecord);
  const byTitle = Object.fromEntries(records.map((record) => [record.title, record]));

  assert.equal(byTitle.Both.playable, true);
  assert.equal(byTitle.Both.storage, "audio");
  assert.equal(byTitle.Both.durationSec, 180);
  assert.equal(byTitle.Scaffold.playable, false);
  assert.equal(byTitle.Scaffold.storage, "text_only");

  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), [
      "audioKind", "coverage", "createdAt", "currentTopicIds", "durationSec", "format", "generationMode", "goal", "id",
      "intent", "isFavorite", "lessonNumber", "playCount", "playable", "requestedTopicIds", "reviewTopicIds", "savedAt",
      "speechMode", "storage", "studyReady", "title", "transcriptSizeBytes"
    ]);
  }
});

test("goal and intent come from the real format and the structured request, never from a title", async () => {
  const store = makeStore(makeRoot());
  // A title that talks about dialogues, generated as an Active Production Drill without tags.
  await store.saveLessonPackage(pkg("real", { title: "Dialogue practice: ordering", type: "active_production_drill" }));
  await store.saveLessonPackage(pkg("real", { title: "Anything", type: "dialogue_practice" }));
  await store.saveLessonPackage(pkg("real", { title: "Lesson 25 tara", type: "guided_grammar_lesson" }));
  await store.saveLessonPackage(pkg("real", { title: "Odd", type: "vocabulary_drill" }));
  const byTitle = Object.fromEntries((await store.listLessons()).map(toLibraryRecord).map((record) => [record.title, record]));

  assert.deepEqual([byTitle["Dialogue practice: ordering"].goal, byTitle["Dialogue practice: ordering"].intent], ["speak", "custom"]);
  assert.deepEqual([byTitle.Anything.goal, byTitle.Anything.intent], ["dialogue", "dialogue"]);
  assert.deepEqual([byTitle["Lesson 25 tara"].goal, byTitle["Lesson 25 tara"].intent], ["grammar", "custom"]);
  assert.deepEqual([byTitle.Odd.goal, byTitle.Odd.intent], [null, "custom"]);
  for (const record of Object.values(byTitle)) {
    assert.equal(record.lessonNumber, null);
    assert.deepEqual(record.requestedTopicIds, []);
    assert.deepEqual(record.coverage, { basis: "none", verified: false });
  }
});

test("a damaged study in the index is ignored: the episode is listed but never matched by invented tags", async () => {
  const root = makeRoot();
  const store = makeStore(root);
  await store.saveLessonPackage(pkg("real", { title: "Both", study: lesson([TARA, TEMO]) }));
  const indexPath = path.join(root, "index.json");
  const index = JSON.parse(await fsp.readFile(indexPath, "utf8"));
  index.lessons[0].study = { ...index.lessons[0].study, intent: "something-else" };
  await fsp.writeFile(indexPath, JSON.stringify(index), "utf8");

  const entries = await store.listLessons();
  const result = searchLibrary(entries, { topicIds: [TARA] }, catalog);
  assert.deepEqual([result.exact.length, result.partial.length], [0, 0]);
  assert.equal(searchLibrary(entries, {}, catalog).episodes.length, 1, "still listed and searchable by title");

  // A broken index file is reported, not papered over.
  await fsp.writeFile(indexPath, "{ not json", "utf8");
  await assert.rejects(() => store.listLessons(), (error) => error.code === LIBRARY_ERROR_CODES.INDEX_READ_FAILED);
});

test("ordinary matching: exact needs every chosen target, the tightest fit comes first, partial is separate", async () => {
  const entries = await (await seedLibrary()).listLessons();

  const both = searchLibrary(entries, { topicIds: [TARA, TEMO] }, catalog);
  // Order is by fit (0 extras, 0 extras, then the Mixed Review with 2 extra review targets);
  // equal fits are ordered newest first, so Both precedes the older Scaffold.
  assert.deepEqual(ids(both.exact), ["Both", "Scaffold", "Review"]);
  assert.deepEqual(ids(both.partial), ["Guided", "OnlyTara"]);
  assert.deepEqual(both.partial.map((match) => match.missingTopicIds), [[TARA], [TEMO]]);
  assert.deepEqual(both.selectedTargetIds, [TARA, TEMO]);

  // One topic chosen: every episode that covers it is exact, with its extras reported.
  const tara = searchLibrary(entries, { topicIds: [TARA] }, catalog);
  assert.deepEqual(ids(tara.exact), ["OnlyTara", "Both", "Scaffold", "Review"]);
  assert.deepEqual(tara.exact.find((match) => match.episode.title === "Both").extraTargetIds, [TEMO]);
  assert.deepEqual(tara.partial, []);
});

test("only a real Mixed Review search puts Mixed Review episodes first", async () => {
  const entries = await (await seedLibrary()).listLessons();

  const ordinary = searchLibrary(entries, { topicIds: [TARA, TEMO] }, catalog);
  assert.equal(ordinary.exact[0].episode.title, "Both");

  const review = searchLibrary(entries, { mixedReview: { currentTopicIds: [TARA, TEMO], reviewTopicIds: [TOKI, TO] } }, catalog);
  assert.deepEqual(ids(review.exact), ["Review"], "only the Mixed Review covers all four targets");
  const lenient = searchLibrary(entries, { mixedReview: { currentTopicIds: [TARA], reviewTopicIds: [TOKI] } }, catalog);
  assert.equal(lenient.exact[0].episode.title, "Review");
  assert.ok(lenient.partial.length > 0);
});

test("supporting words and usage rules never match by themselves; untagged and dialogue episodes never match a grammar search", async () => {
  const entries = await (await seedLibrary()).listLessons();

  const supporting = searchLibrary(entries, { topicIds: [MOSHI] }, catalog);
  assert.equal(supporting.needs, "target");
  assert.deepEqual([supporting.exact, supporting.partial], [[], []]);

  const withSupporting = searchLibrary(entries, { topicIds: [TEMO, MOSHI] }, catalog);
  assert.deepEqual(ids(withSupporting.exact), ids(searchLibrary(entries, { topicIds: [TEMO] }, catalog).exact));

  const everyone = [...searchLibrary(entries, { topicIds: [TARA, TEMO, TOKI, KUREMASU] }, catalog).exact, ...searchLibrary(entries, { topicIds: [TARA] }, catalog).exact];
  for (const match of everyone) {
    assert.ok(!["Untagged", "Meeting"].includes(match.episode.title));
  }
});

test("untagged episodes stay findable by title and format, goal and playable filters narrow the list", async () => {
  const entries = await (await seedLibrary()).listLessons();
  const titles = (params) => searchLibrary(entries, params, catalog).episodes.map((record) => record.title);

  assert.deepEqual(titles({ query: "untagged" }), ["Untagged"]);
  assert.deepEqual(titles({ query: "dialogue_practice" }), ["Meeting"]);
  assert.deepEqual(titles({ goal: "dialogue" }), ["Meeting"]);
  assert.deepEqual(titles({ goal: "grammar" }), ["Guided"]);
  assert.ok(!titles({ playableOnly: true }).includes("Scaffold"));
  assert.ok(titles({}).includes("Scaffold"), "a text-only episode is listed, just flagged");
  assert.equal(titles({}).length, 7);
  // The grammar search can be narrowed to one goal and to playable episodes.
  assert.deepEqual(ids(searchLibrary(entries, { topicIds: [TEMO], goal: "grammar" }, catalog).exact), ["Guided"]);
  assert.ok(!ids(searchLibrary(entries, { topicIds: [TARA, TEMO], playableOnly: true }, catalog).exact).includes("Scaffold"));
});

test("search queries are validated: unknown, repeated or contradictory input is rejected", () => {
  const parse = (query) => parseLibrarySearchQuery(new URLSearchParams(query), catalog);

  assert.deepEqual(parse("topics=mn-25-tara,mn-25-temo&goal=speak&q=hello&playable=true").params, {
    query: "hello",
    goal: "speak",
    playableOnly: true,
    studyReadyOnly: false,
    topicIds: [TARA, TEMO]
  });
  assert.deepEqual(parse("current=mn-25-temo,mn-25-tara&review=mn-23-to-conditional").params.mixedReview, {
    currentTopicIds: [TARA, TEMO],
    reviewTopicIds: [TO]
  });
  for (const bad of [
    "topics=mn-25-nope",
    "topics=mn-25-tara,mn-25-tara",
    "goal=poetry",
    "topics=mn-25-tara&current=mn-25-tara&review=mn-23-to-conditional",
    "current=mn-25-tara&review=mn-26-x",
    "current=mn-25-tara&review=mn-25-temo",
    "current=mn-25-tara",
    "current=mn-25-moshi&review=mn-23-to-conditional"
  ]) {
    assert.equal(parse(bad).ok, false, bad);
  }
});

test("the server and the UX preview share one matching implementation, and the server never loads the demo module", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const Shared = require("../../learning-app/scripts/topic-matching.js");
  const Preview = require("../../learning-app/ux-preview/logic.js");
  assert.equal(Preview.matchByTopics, Shared.matchByTopics);
  assert.equal(Preview.matchMixedReview, Shared.matchMixedReview);
  assert.equal(Preview.normalizeQuery, Shared.normalizeQuery);

  const root = path.join(__dirname, "..", "..");
  for (const file of ["server/index.js", "server/generation/libraryEpisodeView.js"]) {
    assert.ok(!/ux-preview/.test(fs.readFileSync(path.join(root, file), "utf8").replace(/\/\/.*$/gm, "")), `${file} must not import the demo`);
  }
  // The preview itself holds no second copy of the rules.
  assert.ok(!/function matchByTopics|function matchMixedReview/.test(fs.readFileSync(path.join(root, "learning-app/ux-preview/logic.js"), "utf8")));
  // The shared module is environment-neutral.
  assert.ok(!/localStorage|document\.|window\.|require\(/.test(fs.readFileSync(path.join(root, "learning-app/scripts/topic-matching.js"), "utf8").replace(/\/\/.*$/gm, "").replace(/module\.exports/g, "")));
});