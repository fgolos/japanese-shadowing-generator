const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  GRAMMAR_PROFILE_SCHEMA_VERSION,
  GRAMMAR_FOCUS_KINDS,
  EXERCISE_PRIMITIVES,
  MAX_PROFILE_TARGETS,
  validateGrammarProfile,
  listTargetIds,
  getTargetById
} = require("../../server/generation/guidedGrammarProfileContract");
const {
  GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION,
  LESSON_PHASES,
  PHASE_ALLOWED_PRIMITIVES,
  validateGuidedGrammarLessonContent
} = require("../../server/generation/guidedGrammarLessonContentContract");
const {
  GUIDED_GRAMMAR_LESSON_FIXTURES,
  getGuidedGrammarLessonFixture,
  cloneFixtureContent
} = require("./fixtures/guidedGrammarLessonFixtures");

test("grammar profile contract exposes bounded routing vocabulary", () => {
  assert.equal(GRAMMAR_PROFILE_SCHEMA_VERSION, "grammar_profile_v1");
  assert.deepEqual(GRAMMAR_FOCUS_KINDS, [
    "single_pattern",
    "contrast_set",
    "transformation_system",
    "contextual_choice",
    "mixed"
  ]);
  assert.deepEqual(EXERCISE_PRIMITIVES, [
    "model",
    "recognize",
    "produce",
    "transform",
    "choose",
    "compare",
    "complete",
    "correct",
    "classify"
  ]);
  assert.ok(MAX_PROFILE_TARGETS >= 1);
});

test("all four golden fixtures pass profile and lesson content validation", () => {
  assert.equal(GUIDED_GRAMMAR_LESSON_FIXTURES.length, 4);
  const focusKinds = new Set();

  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const profileResult = validateGrammarProfile(fixture.content.grammarProfile);
    assert.equal(profileResult.valid, true, `${fixture.id}: ${profileResult.diagnostics.join("; ")}`);

    const contentResult = validateGuidedGrammarLessonContent(fixture.content);
    assert.equal(contentResult.valid, true, `${fixture.id}: ${contentResult.diagnostics.join("; ")}`);

    assert.equal(fixture.content.schemaVersion, GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION);
    focusKinds.add(fixture.content.grammarProfile.focusKind);
  }

  // The fixtures must cover the structurally different topic shapes.
  assert.ok(focusKinds.has("contrast_set"));
  assert.ok(focusKinds.has("single_pattern"));
  assert.ok(focusKinds.has("contextual_choice"));
  assert.ok(focusKinds.has("transformation_system"));
});

test("target ids and target counts are dynamic", () => {
  const counts = GUIDED_GRAMMAR_LESSON_FIXTURES.map((fixture) => fixture.content.grammarProfile.targets.length);
  assert.ok(Math.min(...counts) === 1, "at least one fixture must use a single target");
  assert.ok(Math.max(...counts) > 1, "at least one fixture must use several targets");

  const profile = getGuidedGrammarLessonFixture("contextual_choice").content.grammarProfile;
  assert.deepEqual(listTargetIds(profile), profile.targets.map((target) => target.id));
  assert.equal(getTargetById(profile, profile.targets[0].id).id, profile.targets[0].id);
  assert.equal(getTargetById(profile, "missing_target"), null);
});

test("profile validation rejects unknown focus kinds, duplicate ids and dangling references", () => {
  const base = getGuidedGrammarLessonFixture("contextual_choice").content.grammarProfile;

  const unknownFocus = JSON.parse(JSON.stringify(base));
  unknownFocus.focusKind = "modal_matrix";
  assert.equal(validateGrammarProfile(unknownFocus).valid, false);

  const duplicateIds = JSON.parse(JSON.stringify(base));
  duplicateIds.targets[1].id = duplicateIds.targets[0].id;
  const duplicateResult = validateGrammarProfile(duplicateIds);
  assert.equal(duplicateResult.valid, false);
  assert.ok(duplicateResult.diagnostics.some((entry) => entry.includes("unique")));

  const dangling = JSON.parse(JSON.stringify(base));
  dangling.relationships[0].targetIds = ["target_missing"];
  const danglingResult = validateGrammarProfile(dangling);
  assert.equal(danglingResult.valid, false);
  assert.ok(danglingResult.diagnostics.some((entry) => entry.includes("target_missing")));
});

test("lesson content validation enforces the per-phase primitive allow-list", () => {
  const content = cloneFixtureContent("single_pattern");
  content.phases.warmup.drills[0].type = "correct";
  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((entry) => entry.includes("warmup")));

  for (const phase of LESSON_PHASES) {
    assert.ok(Array.isArray(PHASE_ALLOWED_PRIMITIVES[phase]));
    assert.ok(PHASE_ALLOWED_PRIMITIVES[phase].length > 0);
    for (const primitive of PHASE_ALLOWED_PRIMITIVES[phase]) {
      assert.ok(EXERCISE_PRIMITIVES.includes(primitive));
    }
  }
});

test("lesson content validation enforces coverage and rejects duplicate prompts", () => {
  const uncovered = cloneFixtureContent("contextual_choice");
  const droppedTargetId = uncovered.grammarProfile.targets[1].id;
  uncovered.phases.warmup.drills = uncovered.phases.warmup.drills.filter(
    (drill) => !drill.targetIds.includes(droppedTargetId)
  );
  const uncoveredResult = validateGuidedGrammarLessonContent(uncovered);
  assert.equal(uncoveredResult.valid, false);
  assert.ok(uncoveredResult.diagnostics.some((entry) => entry.includes(droppedTargetId)));

  const duplicated = cloneFixtureContent("contextual_choice");
  duplicated.phases.recognition.drills[1].promptSegments = JSON.parse(
    JSON.stringify(duplicated.phases.recognition.drills[0].promptSegments)
  );
  const duplicatedResult = validateGuidedGrammarLessonContent(duplicated);
  assert.equal(duplicatedResult.valid, false);
  assert.ok(duplicatedResult.diagnostics.some((entry) => entry.includes("duplicate")));
});

test("lesson content validation rejects audio topology fields from the generator", () => {
  const content = cloneFixtureContent("single_pattern");
  content.phases.recognition.drills[0].pauseAfterMs = 3000;
  assert.equal(validateGuidedGrammarLessonContent(content).valid, false);

  const voiced = cloneFixtureContent("single_pattern");
  voiced.dialogue.lines[0].role = "speaker_female_ja";
  assert.equal(validateGuidedGrammarLessonContent(voiced).valid, false);
});

test("runtime contracts contain no fixture-specific grammar knowledge", () => {
  const generationDir = path.join(__dirname, "..", "..", "server", "generation");
  const runtimeFiles = [
    "guidedGrammarProfileContract.js",
    "guidedGrammarLessonContentContract.js",
    "guidedGrammarLessonPolicy.js",
    "guidedGrammarLessonEpisodeBuilder.js",
    "schema/grammar-profile-v1.schema.json",
    "schema/guided-grammar-lesson-content-v1.schema.json"
  ];

  // No production module may branch on a fixture grammar, a Japanese literal,
  // or a semantic target id.
  const forbiddenPatterns = [
    /\u306f\u3068\u304c/,
    /\u305f\u3053\u3068\u304c\u3042\u308b/,
    /\u306a\u3051\u308c\u3070\u306a\u3089\u306a\u3044/,
    /\u3066\u3082\u3044\u3044/,
    /["']must["']/i,
    /["']permission["']/i,
    /i-adjective/i,
    /na-adjective/i,
    /i_negative/,
    /na_past/
  ];

  for (const relativePath of runtimeFiles) {
    const source = fs.readFileSync(path.join(generationDir, relativePath), "utf8");
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(source),
        false,
        `${relativePath} must not reference ${pattern} from a specific grammar fixture`
      );
    }
  }
});
