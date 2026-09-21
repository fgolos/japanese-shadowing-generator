const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  GRAMMAR_PROFILE_SCHEMA_VERSION,
  GRAMMAR_FOCUS_KINDS,
  EXERCISE_PRIMITIVES,
  MAX_PROFILE_TARGETS,
  GRAMMAR_RELATIONSHIP_KINDS,
  grammarProfileSchema,
  validateGrammarProfile,
  listTargetIds,
  getTargetById
} = require("../../server/generation/guidedGrammarProfileContract");
const {
  GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION,
  LESSON_PHASES,
  PHASE_ALLOWED_PRIMITIVES,
  COVERED_PHASES,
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

test("the relationship vocabulary is canonical across the constant and the schema", () => {
  const schemaEnum = grammarProfileSchema.$defs.relationship.properties.kind.enum;
  assert.deepEqual(schemaEnum.slice().sort(), GRAMMAR_RELATIONSHIP_KINDS.slice().sort());

  // Every advertised kind must actually validate.
  for (const kind of GRAMMAR_RELATIONSHIP_KINDS) {
    const profile = cloneFixtureContent("contrast_set_reference").grammarProfile;
    profile.relationships = [
      { kind, targetIds: ["target_1"], explanationRu: "\u041f\u0440\u043e\u0432\u0435\u0440\u043a\u0430 \u0441\u0432\u044f\u0437\u0438." }
    ];
    const result = validateGrammarProfile(profile);
    assert.equal(result.valid, true, `${kind}: ${result.diagnostics.join("; ")}`);
  }

  const unknown = cloneFixtureContent("contrast_set_reference").grammarProfile;
  unknown.relationships = [
    { kind: "unsupported_kind", targetIds: ["target_1"], explanationRu: "\u0421\u0432\u044f\u0437\u044c." }
  ];
  assert.equal(validateGrammarProfile(unknown).valid, false);
});

test("Russian fields require Cyrillic but may cite Latin names and levels", () => {
  const profile = cloneFixtureContent("contrast_set_reference").grammarProfile;
  profile.scopeRu = "\u0423\u0440\u043e\u0432\u0435\u043d\u044c Genki II, \u043f\u0440\u0438\u043c\u0435\u0440\u043d\u043e N5.";
  const accepted = validateGrammarProfile(profile);
  assert.equal(accepted.valid, true, accepted.diagnostics.join("; "));

  const englishOnly = cloneFixtureContent("contrast_set_reference").grammarProfile;
  englishOnly.scopeRu = "Basic modal constructions at lower intermediate level.";
  const rejected = validateGrammarProfile(englishOnly);
  assert.equal(rejected.valid, false);
  assert.ok(rejected.diagnostics.some((line) => line.includes("/scopeRu must contain Russian text")));
});

test("recognition drills must expose Japanese and reveal Russian", () => {
  const content = cloneFixtureContent("single_pattern");
  const drill = content.phases.recognition.drills[0];
  drill.promptSegments = [{ language: "ru", text: "\u0421\u043a\u0430\u0436\u0438 \u0447\u0442\u043e-\u043d\u0438\u0431\u0443\u0434\u044c." }];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/phases/recognition/drills/0/promptSegments must include a ja segment")));
});

test("a production drill that never reveals Japanese is rejected", () => {
  const content = cloneFixtureContent("single_pattern");
  const drill = content.phases.production.drills[0];
  drill.answerSegments = [{ language: "ru", text: "\u042d\u0442\u043e \u043e\u043f\u044b\u0442 \u0432 \u043f\u0440\u043e\u0448\u043b\u043e\u043c." }];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/phases/production/drills/0/answerSegments must include a ja segment")));
});

test("a quiz item must match the declared learner action of its primitive", () => {
  const content = cloneFixtureContent("contrast_set_reference");
  const produceIndex = content.phases.quiz.drills.findIndex((drill) => drill.type === "produce");
  assert.ok(produceIndex >= 0);
  content.phases.quiz.drills[produceIndex].answerSegments = [
    { language: "ru", text: "\u042d\u0442\u043e \u0437\u0430\u043f\u0440\u0435\u0442." }
  ];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes(`/phases/quiz/drills/${produceIndex}/answerSegments must include a ja segment`)));

  const classifyContent = cloneFixtureContent("contrast_set_reference");
  const classifyIndex = classifyContent.phases.quiz.drills.findIndex((drill) => drill.type === "classify");
  assert.ok(classifyIndex >= 0);
  classifyContent.phases.quiz.drills[classifyIndex].answerSegments = [
    { language: "ja", text: "\u3053\u308c\u306f\u7981\u6b62\u3067\u3059\u3002" }
  ];
  const classifyResult = validateGuidedGrammarLessonContent(classifyContent);
  assert.equal(classifyResult.valid, false);
  assert.ok(classifyResult.diagnostics.some((line) => line.includes(`/phases/quiz/drills/${classifyIndex}/answerSegments must include a ru segment`)));
});

test("every selected target is covered by each of recognition, production and quiz", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const targetIds = listTargetIds(fixture.content.grammarProfile);
    for (const phase of COVERED_PHASES) {
      const covered = new Set();
      for (const drill of fixture.content.phases[phase].drills) {
        for (const targetId of drill.targetIds) {
          covered.add(targetId);
        }
      }
      for (const targetId of targetIds) {
        assert.ok(covered.has(targetId), `${fixture.id}/${phase} must cover ${targetId}`);
      }
    }
  }
});

test("a target that disappears from one covered phase is rejected", () => {
  const content = cloneFixtureContent("contextual_choice");
  const droppedId = listTargetIds(content.grammarProfile)[0];
  content.phases.quiz.drills = content.phases.quiz.drills.filter(
    (drill) => !drill.targetIds.includes(droppedId)
  );

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes(`/phases/quiz/drills must practise target ${droppedId}`)));
});
