const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createCloudFixture, ownerHeaders, studyHeaders, commitPending } = require("./support/cloudFixture");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { deriveEpisodeSectionLabel } = require("../../learning-app/scripts/lesson-view-model");
const { listLearnerPracticeFormats } = require("../../server/generation/episodePracticeFormatRegistry");

// Spoken language audit (issue #36). Every accepted format must speak only Russian (narrator_ru) and
// Japanese (the two Japanese speakers): no English narrator and no Latin-letter words in what is spoken.
// This runs the real server pipeline in mock mode, so it proves the application-controlled structure
// (roles, narration, cues). It cannot prove what a live AI model writes inside a Japanese or Russian
// line; that stays a listening check (docs/RUSSIAN_CREATION_UX.md).

const SPOKEN_ROLES = new Set(["narrator_ru", "speaker_female_ja", "speaker_male_ja"]);
const FORMATS = listLearnerPracticeFormats().map((entry) => entry.id).sort();

async function withServer(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "spoken-audit-"));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const cloud = await createCloudFixture(base, libraryStore);
  const server = createAppServer({
    ...cloud,
    env: { APP_MODE: "mock" },
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    libraryStore,
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test("the four accepted formats are exactly the audited set", () => {
  assert.deepEqual(FORMATS, [
    "active_production_drill", "dialogue_practice", "guided_grammar_lesson", "progressive_sentence_drill"
  ]);
});

test("every accepted format speaks only Russian and Japanese, with no English narrator and no Latin words", async () => {
  await withServer(async (origin) => {
    for (const format of FORMATS) {
      const response = await fetch(`${origin}/api/generate-episode`, {
        method: "POST",
        headers: await ownerHeaders(Number(new URL(origin).port)),
        body: JSON.stringify({
          input: { text: "Практика ～たら: если пойдёт дождь, я останусь дома.", images: [] },
          practiceFormat: format
        })
      });
      const body = await response.json();
      assert.equal(body.status, "ok", `${format}: ${JSON.stringify(body.errorCodes)}`);

      const episode = body.generationResult.episode;
      const roles = new Set();
      const latin = [];
      let spokenSteps = 0;
      for (const section of episode.sections) {
        for (const step of section.steps) {
          roles.add(step.role);
          spokenSteps += 1;
          if (/[A-Za-z]{2,}/.test(String(step.text || ""))) {
            latin.push(`${step.role}: ${step.text}`);
          }
        }
      }
      assert.ok(spokenSteps > 0, `${format} speaks something`);
      for (const section of episode.sections) {
        assert.match(deriveEpisodeSectionLabel(section.type), /^[\p{Script=Cyrillic} :,\u2013-]+$/u, `${format}: section "${section.type}" has a Russian heading`);
      }
      assert.deepEqual([...roles].filter((role) => !SPOKEN_ROLES.has(role)), [], `${format}: only Russian and Japanese voices`);
      assert.equal(roles.has("narrator_en"), false, `${format}: no English narrator`);
      assert.deepEqual(latin, [], `${format}: no Latin-letter words are spoken`);
      assert.ok(!(episode.speakerMap || {}).narrator_en, `${format}: no English voice is configured`);
    }
  });
});
