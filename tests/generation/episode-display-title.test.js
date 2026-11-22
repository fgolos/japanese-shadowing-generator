const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  DISPLAY_TITLE_MAX_CHARS,
  normalizeDisplayTitle,
  resolveEpisodeDisplayTitle
} = require("../../server/generation/episodeDisplayTitle");
const { PRACTICE_FORMAT_IDS } = require("../../server/generation/episodePracticeFormatRegistry");
const { startMockEpisodeServer, requestJson } = require("./support/mockEpisodeServer");

// Short Russian names of generated episodes: the rules for an acceptable name, the fallback, and the whole
// path from the planner's proposal to the library, the player and the publication record. Offline, mock
// modes only, temp folders only.

const LONG_ENGLISH_TITLE = "Two acquaintances in Vilnius arrange a weekend meeting, discuss availability, choose a cafe, "
  + "reconsider plans because of possible rain, and finally agree on a specific time and place.";
const SHORT_RUSSIAN_TITLE = "Встретимся в выходные?";

test("a short Russian title is accepted and tidied", () => {
  assert.equal(normalizeDisplayTitle(SHORT_RUSSIAN_TITLE), SHORT_RUSSIAN_TITLE);
  assert.equal(normalizeDisplayTitle("  Заказ   в кафе \n"), "Заказ в кафе");
  // Japanese phrases and names written in Latin letters are learning content and stay.
  assert.equal(normalizeDisplayTitle("Форма ます в Wi-Fi кафе"), "Форма ます в Wi-Fi кафе");
});

test("English, empty, non-text and over-long titles are not accepted", () => {
  assert.equal(normalizeDisplayTitle(LONG_ENGLISH_TITLE), null);
  assert.equal(normalizeDisplayTitle("Dialogue Practice: weekend plans"), null);
  assert.equal(normalizeDisplayTitle("Да, I'll come tomorrow"), null);
  assert.equal(normalizeDisplayTitle("   "), null);
  assert.equal(normalizeDisplayTitle(null), null);
  assert.equal(normalizeDisplayTitle(42), null);
  assert.equal(normalizeDisplayTitle("Встреча ".repeat(Math.ceil(DISPLAY_TITLE_MAX_CHARS / 4))), null);
});

test("an unusable proposal is replaced by a Russian label from the format and the lesson", () => {
  const request = { studySelection: { lessonNumber: 25, topicIds: [] } };
  assert.equal(
    resolveEpisodeDisplayTitle({ proposedTitle: LONG_ENGLISH_TITLE, selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, request }),
    "Диалог по уроку 25"
  );
  assert.equal(
    resolveEpisodeDisplayTitle({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE, request: {} }),
    "Диалог"
  );
  assert.equal(
    resolveEpisodeDisplayTitle({ selectedPracticeFormat: PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL, request }),
    "Практика урока 25"
  );
  assert.equal(
    resolveEpisodeDisplayTitle({
      selectedPracticeFormat: PRACTICE_FORMAT_IDS.ACTIVE_PRODUCTION_DRILL,
      request: { mixedReview: { currentTopicIds: [], reviewTopicIds: [] } }
    }),
    "Повторение"
  );
  assert.equal(resolveEpisodeDisplayTitle({ selectedPracticeFormat: "unknown_format", request: {} }), "Занятие");
  for (const format of Object.values(PRACTICE_FORMAT_IDS)) {
    const title = resolveEpisodeDisplayTitle({ selectedPracticeFormat: format, request });
    assert.equal(normalizeDisplayTitle(title), title, `${format}: the fallback must itself be an acceptable title`);
  }
});

let baseDir;
let server;

test.before(async () => {
  baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), "episode-display-title-"));
  server = await startMockEpisodeServer(baseDir);
});

test.after(async () => {
  await server.close();
  await fsp.rm(baseDir, { recursive: true, force: true });
});

const DIALOGUE_REQUEST = {
  input: { text: "Две знакомые договариваются о встрече в Вильнюсе" },
  practiceFormat: PRACTICE_FORMAT_IDS.DIALOGUE_PRACTICE
};

async function generate(titleRu) {
  server.planner.titleRu = titleRu;
  const response = await requestJson(server.baseUrl, "POST", "/api/generate-episode", DIALOGUE_REQUEST);
  assert.equal(response.status, 200, response.text);
  return response.payload;
}

async function listedRecord(lessonId) {
  const response = await requestJson(server.baseUrl, "GET", "/api/library/episodes");
  assert.equal(response.status, 200, response.text);
  return response.payload.episodes.find((episode) => episode.id === lessonId);
}

test("the planner's short Russian title names the episode everywhere", async () => {
  const payload = await generate(SHORT_RUSSIAN_TITLE);

  assert.equal(payload.generationResult.episode.title, SHORT_RUSSIAN_TITLE);
  const lessonId = payload.lessonId;

  const listing = await requestJson(server.baseUrl, "GET", "/api/library/lessons");
  assert.equal(listing.payload.lessons.find((lesson) => lesson.lessonId === lessonId).displayName, SHORT_RUSSIAN_TITLE);
  assert.equal((await listedRecord(lessonId)).title, SHORT_RUSSIAN_TITLE);

  const saved = await requestJson(server.baseUrl, "GET", `/api/library/lessons/${lessonId}`);
  assert.equal(saved.payload.generationResult.episode.title, SHORT_RUSSIAN_TITLE);
  const transcript = await requestJson(server.baseUrl, "GET", `/api/library/lessons/${lessonId}/transcript`);
  assert.equal(transcript.payload.title, SHORT_RUSSIAN_TITLE);

  // The name is stored, not re-derived: it survives a restart of the library.
  await server.close();
  server = await startMockEpisodeServer(baseDir);
  assert.equal((await listedRecord(lessonId)).title, SHORT_RUSSIAN_TITLE);
});

test("an English or over-long proposal never reaches the library", async () => {
  for (const proposal of [LONG_ENGLISH_TITLE, "Встретимся в выходные ".repeat(5), undefined]) {
    const payload = await generate(proposal);
    assert.equal(payload.generationResult.episode.title, "Диалог", `proposal: ${String(proposal).slice(0, 30)}`);
    assert.equal((await listedRecord(payload.lessonId)).title, "Диалог");
  }
});

test("a name the owner typed beats generated names, also after the episode is regenerated", async () => {
  const payload = await generate(SHORT_RUSSIAN_TITLE);
  const lessonId = payload.lessonId;
  const renamed = await requestJson(server.baseUrl, "PATCH", `/api/library/lessons/${lessonId}`, { displayName: "Моё название" });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal((await listedRecord(lessonId)).title, "Моё название");

  server.planner.titleRu = "Другое название";
  const regenerated = await requestJson(
    server.baseUrl,
    "POST",
    `/api/library/lessons/${lessonId}/regenerate`,
    DIALOGUE_REQUEST
  );
  assert.equal(regenerated.status, 200, regenerated.text);
  assert.equal(regenerated.payload.customDisplayName, "Моё название");
  assert.equal((await listedRecord(lessonId)).title, "Моё название");

  const transcript = await requestJson(server.baseUrl, "GET", `/api/library/lessons/${lessonId}/transcript`);
  assert.equal(transcript.payload.title, "Моё название");

  // Restoring the previous version brings back its content, not a generated name over the owner's.
  const restored = await requestJson(server.baseUrl, "POST", `/api/library/lessons/${lessonId}/restore-previous`);
  assert.equal(restored.status, 200, restored.text);
  assert.equal((await listedRecord(lessonId)).title, "Моё название");
});

test("an episode that was not renamed gets the new generated name when it is regenerated", async () => {
  const payload = await generate(SHORT_RUSSIAN_TITLE);
  server.planner.titleRu = "Планы на субботу";
  const regenerated = await requestJson(
    server.baseUrl,
    "POST",
    `/api/library/lessons/${payload.lessonId}/regenerate`,
    DIALOGUE_REQUEST
  );
  assert.equal(regenerated.status, 200, regenerated.text);
  assert.equal((await listedRecord(payload.lessonId)).title, "Планы на субботу");
});
