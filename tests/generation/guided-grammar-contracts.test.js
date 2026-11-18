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
    "compare",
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

test("spoken Russian profile fields reject Latin while analytic fields may cite it", () => {
  const profile = cloneFixtureContent("contrast_set_reference").grammarProfile;
  profile.targets[0].formationRu = "\u0424\u043e\u0440\u043c\u0430 \u0438\u0437 Genki II.";
  const accepted = validateGrammarProfile(profile);
  assert.equal(accepted.valid, true, accepted.diagnostics.join("; "));

  const mixedSpoken = cloneFixtureContent("contrast_set_reference").grammarProfile;
  mixedSpoken.scopeRu = "\u0423\u0440\u043e\u0432\u0435\u043d\u044c Genki II.";
  const mixedRejected = validateGrammarProfile(mixedSpoken);
  assert.equal(mixedRejected.valid, false);
  assert.ok(mixedRejected.diagnostics.some((line) => line.includes("/scopeRu is spoken")));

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
  assert.ok(result.diagnostics.some((line) => line.includes("/phases/recognition/drills/0/promptSegments must contain exactly ja")));
});

test("a production drill that never reveals Japanese is rejected", () => {
  const content = cloneFixtureContent("single_pattern");
  const drill = content.phases.production.drills[0];
  drill.answerSegments = [{ language: "ru", text: "\u042d\u0442\u043e \u043e\u043f\u044b\u0442 \u0432 \u043f\u0440\u043e\u0448\u043b\u043e\u043c." }];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/phases/production/drills/0/answerSegments must contain exactly ja")));
});

test("the final quiz is listening-only and rejects production primitives", () => {
  const content = cloneFixtureContent("contrast_set_reference");
  content.phases.quiz.drills[0] = {
    type: "produce",
    targetIds: content.phases.quiz.drills[0].targetIds,
    promptSegments: [{ language: "ru", text: "\u0421\u043a\u0430\u0436\u0438 \u043f\u043e-\u044f\u043f\u043e\u043d\u0441\u043a\u0438." }],
    answerSegments: [{ language: "ja", text: "\u660e\u65e5\u306f\u6765\u306a\u304f\u3066\u3082\u3044\u3044\u3067\u3059\u3002" }]
  };

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("produce is not an allowed primitive for phase quiz")));

  // The quiz is meaning-only: classify and compare would reveal labels, not translations.
  for (const type of ["classify", "compare"]) {
    const retyped = cloneFixtureContent("contrast_set_reference");
    retyped.phases.quiz.drills[0].type = type;
    const retypedResult = validateGuidedGrammarLessonContent(retyped);
    assert.equal(retypedResult.valid, false, type);
    assert.ok(retypedResult.diagnostics.some((line) => line.includes(`${type} is not an allowed primitive for phase quiz`)), type);
  }
});

test("every selected target is covered by every practice phase", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const targetIds = listTargetIds(fixture.content.grammarProfile);
    for (const phase of COVERED_PHASES) {
      const covered = new Set();
      for (const drill of fixture.content.phases[phase].drills || []) {
        for (const targetId of drill.targetIds) {
          covered.add(targetId);
        }
      }
      for (const matrix of fixture.content.phases[phase].matrices || []) {
        for (const row of matrix.rows) {
          covered.add(row.targetId);
        }
      }
      for (const targetId of targetIds) {
        assert.ok(covered.has(targetId), `${fixture.id}/${phase} must cover ${targetId}`);
      }
    }
  }
});

test("hands-free speech rejects mixed voices and screen-only notation", () => {
  const mixedVoice = cloneFixtureContent("contrast_set_reference");
  mixedVoice.phases.recognition.drills[0].promptSegments[0].text = "\u6765\u3066\u3082\u3044\u3044\u3002\u2192 \u043d\u0435 \u043e\u0431\u044f\u0437\u0430\u0442\u0435\u043b\u044c\u043d\u043e \u043f\u0440\u0438\u0445\u043e\u0434\u0438\u0442\u044c";
  const mixedResult = validateGuidedGrammarLessonContent(mixedVoice);
  assert.equal(mixedResult.valid, false);
  assert.ok(mixedResult.diagnostics.some((line) => line.includes("must not contain Cyrillic")));
  assert.ok(mixedResult.diagnostics.some((line) => line.includes("screen-only")));

  const blank = cloneFixtureContent("single_pattern");
  blank.phases.recognition.drills[0].promptSegments[0].text = "\u79c1\u306f\u7d0d\u8c46\u3092\u98df\u3079\u305f\u3053\u3068\u304c\uff3f\uff3f\u3002";
  const blankResult = validateGuidedGrammarLessonContent(blank);
  assert.equal(blankResult.valid, false);
  assert.ok(blankResult.diagnostics.some((line) => line.includes("screen-only")));

  const options = cloneFixtureContent("single_pattern");
  options.phases.quiz.drills[0].promptSegments[0].text = "\u3069\u308c\uff1f A: \u884c\u3063\u305f\u3053\u3068\u304c\u3042\u308b B: \u884c\u3063\u305f\u3053\u3068\u304c\u306a\u3044";
  const optionsResult = validateGuidedGrammarLessonContent(options);
  assert.equal(optionsResult.valid, false);
  assert.ok(optionsResult.diagnostics.some((line) => line.includes("Latin option labels")));
});

test("phase directions are exact rather than minimum language requirements", () => {
  const recognitionReveal = cloneFixtureContent("single_pattern");
  recognitionReveal.phases.recognition.drills[0].answerSegments.unshift({
    language: "ja",
    text: "\u884c\u3063\u305f\u3053\u3068\u304c\u3042\u308b\u3002"
  });
  const recognitionResult = validateGuidedGrammarLessonContent(recognitionReveal);
  assert.equal(recognitionResult.valid, false);
  assert.ok(recognitionResult.diagnostics.some((line) => line.includes("answerSegments must contain exactly ru")));

  const reversedProduction = cloneFixtureContent("single_pattern");
  reversedProduction.phases.production.drills[0].promptSegments = [
    { language: "ja", text: "\u65e5\u672c\u3078\u884c\u3063\u305f\u3002" },
    { language: "ru", text: "\u0421\u043a\u0430\u0436\u0438 \u043e\u0431 \u043e\u043f\u044b\u0442\u0435." }
  ];
  const productionResult = validateGuidedGrammarLessonContent(reversedProduction);
  assert.equal(productionResult.valid, false);
  assert.ok(productionResult.diagnostics.some((line) => line.includes("promptSegments must contain exactly ru")));
});

test("a contrast phase without matrices is rejected", () => {
  const missingMatrices = cloneFixtureContent("contrast_set_reference");
  delete missingMatrices.phases.contrastOrVariation.matrices;
  const result = validateGuidedGrammarLessonContent(missingMatrices);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("matrices")));
});

test("the reference fixtures' matrices each cover every target once", () => {
  for (const fixture of GUIDED_GRAMMAR_LESSON_FIXTURES) {
    const targetIds = listTargetIds(fixture.content.grammarProfile);
    const matrices = fixture.content.phases.contrastOrVariation.matrices;
    assert.ok(matrices.length >= 1, `${fixture.id} must declare at least one matrix`);
    for (const matrix of matrices) {
      const rowTargetIds = matrix.rows.map((row) => row.targetId);
      assert.deepEqual(
        rowTargetIds.slice().sort(),
        targetIds.slice().sort(),
        `${fixture.id} matrix must cover every target exactly once`
      );
      assert.equal(new Set(rowTargetIds).size, rowTargetIds.length);
      for (const row of matrix.rows) {
        assert.ok(row.ja.includes(matrix.lexicalCore.stemJa), `${fixture.id} row must keep the lexical core`);
      }
    }
  }
});

test("a context word with unrelated predicates is not a lexical core", () => {
  const content = cloneFixtureContent("contrast_set_reference");
  const [first, second, third] = content.grammarProfile.targets.map((target) => target.id);
  content.phases.contrastOrVariation.matrices = [{
    lexicalCore: { kind: "noun_predicate", ja: "\u56f3\u66f8\u9928", stemJa: "\u56f3\u66f8\u9928", ru: "\u0431\u0438\u0431\u043b\u0438\u043e\u0442\u0435\u043a\u0430" },
    rows: content.grammarProfile.targets.map((target, index) => ({
      targetId: target.id,
      ja: [
        "\u56f3\u66f8\u9928\u3067\u52c9\u5f37\u3057\u306a\u3051\u308c\u3070\u306a\u308a\u307e\u305b\u3093\u3002",
        "\u56f3\u66f8\u9928\u3067\u98df\u3079\u306a\u304f\u3066\u3082\u3044\u3044\u3067\u3059\u3002",
        "\u56f3\u66f8\u9928\u306b\u884c\u3063\u3066\u3082\u3044\u3044\u3067\u3059\u3002",
        "\u56f3\u66f8\u9928\u3067\u8a71\u3057\u3066\u306f\u3044\u3051\u307e\u305b\u3093\u3002",
        "\u56f3\u66f8\u9928\u3067\u4f11\u3093\u3060\u307b\u3046\u304c\u3044\u3044\u3067\u3059\u3002",
        "\u56f3\u66f8\u9928\u3067\u5bdd\u306a\u3044\u307b\u3046\u304c\u3044\u3044\u3067\u3059\u3002"
      ][index],
      ru: `\u0417\u043d\u0430\u0447\u0435\u043d\u0438\u0435 \u043d\u043e\u043c\u0435\u0440 ${index + 1} \u0432 \u0431\u0438\u0431\u043b\u0438\u043e\u0442\u0435\u043a\u0435.`
    }))
  }];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("same proposition") || line.includes("another predicate")));
  assert.ok([first, second, third].every((id) => typeof id === "string"));
});

test("a stem that is not part of the declared core gets an actionable diagnostic", () => {
  const content = cloneFixtureContent("contrast_set_reference");
  const core = content.phases.contrastOrVariation.matrices[0].lexicalCore;
  // An inflected stem: shared by some rows, but absent from the dictionary form.
  core.stemJa = `${core.stemJa}\u3063`;

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes(`must be copied from lexicalCore.ja "${core.ja}"`)));
});

test("a recognition reveal that only names the target category is rejected", () => {
  const content = cloneFixtureContent("contrast_set_reference");
  const drill = content.phases.recognition.drills[0];
  const target = content.grammarProfile.targets.find((entry) => entry.id === drill.targetIds[0]);
  drill.answerSegments = [{ language: "ru", text: `\u042d\u0442\u043e ${target.labelRu}.` }];

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("full Russian meaning")));
});

test("a recognition drill may not classify instead of translating", () => {
  const content = cloneFixtureContent("contrast_set_reference");
  content.phases.recognition.drills[0].type = "classify";
  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("is not an allowed primitive for phase recognition")));
});

test("a bare category label is no longer legal in the final quiz", () => {
  const content = cloneFixtureContent("contrast_set_reference");
  const drill = content.phases.quiz.drills[0];
  const target = content.grammarProfile.targets.find((entry) => entry.id === drill.targetIds[0]);
  drill.answerSegments = [{ language: "ru", text: `\u042d\u0442\u043e ${target.labelRu}.` }];
  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes("/phases/quiz/drills/0/answerSegments must reveal the full Russian meaning")));
});

test("a target that disappears from one covered phase is rejected", () => {
  const content = cloneFixtureContent("contextual_choice");
  const droppedId = listTargetIds(content.grammarProfile)[0];
  content.phases.quiz.drills = content.phases.quiz.drills.filter(
    (drill) => !drill.targetIds.includes(droppedId)
  );

  const result = validateGuidedGrammarLessonContent(content);
  assert.equal(result.valid, false);
  assert.ok(result.diagnostics.some((line) => line.includes(`/phases/quiz must practise target ${droppedId}`)));
});
