"use strict";

// guided_grammar_lesson_content_v1 contract.
//
// The lesson content is the semantic layer between the LLM and the
// deterministic episode builder. It carries prompts, expected answers, target
// references, and one dialogue. It carries NO pauses, voices, speeds, repeated
// passes, section ids, or step ordering: those are owned by code.
//
// Nothing in this module knows any specific Japanese grammar. Targets are
// opaque ids declared by the validated grammar profile.

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");

const {
  EXERCISE_PRIMITIVES,
  grammarProfileSchema,
  validateGrammarProfile,
  listTargetIds,
  containsCyrillic,
  containsLatinLetters,
  containsJapaneseCharacters
} = require("./guidedGrammarProfileContract");

const GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION = "guided_grammar_lesson_content_v1";

// Fixed semantic phase order. The episode topology is derived from it by the
// builder; the generator never chooses phases or their order.
const LESSON_PHASES = Object.freeze([
  "warmup",
  "recognition",
  "production",
  "contrastOrVariation",
  "quiz"
]);

// Which generic primitives may realize which phase. The phase purpose is fixed;
// the primitive that realizes it adapts to the grammar profile.
const PHASE_ALLOWED_PRIMITIVES = Object.freeze({
  warmup: Object.freeze(["model"]),
  recognition: Object.freeze(["recognize", "classify", "compare"]),
  production: Object.freeze(["produce"]),
  contrastOrVariation: Object.freeze(["compare", "transform", "classify"]),
  quiz: Object.freeze(["recognize", "classify", "compare"])
});

// Deterministic language direction per exercise primitive.
//
// `prompt` is the language the learner must hear before answering and `answer`
// is the language the reveal must contain. This is what makes a drill coherent:
// a learner who is asked to speak Japanese must always receive a Japanese
// target answer, and a learner who is asked to interpret Japanese must always
// receive the Russian meaning. `null` means the primitive does not constrain
// that side on its own.
const PRIMITIVE_LANGUAGE_DIRECTION = Object.freeze({
  model: Object.freeze({ prompt: "ja", answer: "ru" }),
  recognize: Object.freeze({ prompt: "ja", answer: "ru" }),
  classify: Object.freeze({ prompt: "ja", answer: "ru" }),
  compare: Object.freeze({ prompt: "ja", answer: "ru" }),
  produce: Object.freeze({ prompt: "ru", answer: "ja" }),
  transform: Object.freeze({ prompt: "ru+ja", answer: "ja" })
});

// Exact audible shapes. Unlike the old minimum-language rules, these do not
// let the model add a Japanese reveal to recognition, prepend Japanese to a
// Russian production cue, or build a screen-dependent multiple-choice item.
const PRIMITIVE_SEGMENT_SHAPES = Object.freeze({
  model: Object.freeze({ prompt: Object.freeze(["ja"]), answer: Object.freeze(["ru"]) }),
  recognize: Object.freeze({ prompt: Object.freeze(["ja"]), answer: Object.freeze(["ru"]) }),
  classify: Object.freeze({ prompt: Object.freeze(["ja"]), answer: Object.freeze(["ru"]) }),
  produce: Object.freeze({ prompt: Object.freeze(["ru"]), answer: Object.freeze(["ja"]) }),
  transform: Object.freeze({ prompt: Object.freeze(["ru", "ja"]), answer: Object.freeze(["ja"]) })
});

// Phase-level direction, applied on top of the primitive table.
//
// The recognition phase always exposes Japanese and reveals the Russian
// meaning. The production phase always prompts from a Russian meaning, context
// or cue and reveals the Japanese the learner was meant to say. The quiz phase
// carries no extra rule: each quiz item must simply match the declared learner
// action of its own primitive.
const PHASE_LANGUAGE_DIRECTION = Object.freeze({
  recognition: Object.freeze({ prompt: "ja", answer: "ru" }),
  production: Object.freeze({ prompt: "ru", answer: "ja" })
});

// The phases whose coverage of every selected target is individually required.
const COVERED_PHASES = Object.freeze(["recognition", "production", "contrastOrVariation", "quiz"]);

// Primitives whose prompt the learner answers out loud by producing Japanese.
// The builder uses this to choose the longer production response window.
const PRODUCTION_PRIMITIVES = Object.freeze(["produce", "transform"]);

const GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES = Object.freeze({
  GUIDED_GRAMMAR_LESSON_CONTENT_INVALID: "GUIDED_GRAMMAR_LESSON_CONTENT_INVALID"
});

const schemaPath = path.join(__dirname, "schema", "guided-grammar-lesson-content-v1.schema.json");
const guidedGrammarLessonContentSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(grammarProfileSchema);
const validateSchema = ajv.compile(guidedGrammarLessonContentSchema);

const SCREEN_ONLY_MARKUP_RE = /_{2,}|＿+|→|⇒|\/|／|(?:^|[\s(（])(?:A|B|C|D|Ａ|Ｂ|Ｃ|Ｄ)\s*[:：.)）]/i;

function checkSpokenText(text, pointer, diagnostics) {
  if (SCREEN_ONLY_MARKUP_RE.test(text)) {
    diagnostics.push(`${pointer} must not contain screen-only blanks, arrows, slashes or option labels`);
  }
  if (/\r|\n/.test(text)) {
    diagnostics.push(`${pointer} must be one compact spoken utterance`);
  }
}

function checkSegments(segments, pointer, diagnostics) {
  const list = Array.isArray(segments) ? segments : [];
  list.forEach((segment, index) => {
    const text = String((segment && segment.text) || "");
    const segmentPointer = `${pointer}/${index}`;
    checkSpokenText(text, `${segmentPointer}/text`, diagnostics);
    if (segment.language === "ja") {
      if (!containsJapaneseCharacters(text)) {
        diagnostics.push(`${segmentPointer}/text ja segments must contain Japanese characters`);
      }
      if (containsCyrillic(text)) {
        diagnostics.push(`${segmentPointer}/text ja segments must not contain Cyrillic text`);
      }
      if (containsLatinLetters(text)) {
        diagnostics.push(`${segmentPointer}/text ja segments must not contain Latin option labels or English text`);
      }
      return;
    }
    if (!containsCyrillic(text)) {
      diagnostics.push(`${segmentPointer}/text ru segments must contain Russian text`);
    }
    if (containsJapaneseCharacters(text)) {
      diagnostics.push(`${segmentPointer}/text ru segments must not contain Japanese text; use a separate ja segment`);
    }
    if (containsLatinLetters(text)) {
      diagnostics.push(`${segmentPointer}/text ru segments must not contain Latin option labels or English text`);
    }
  });
}

function segmentLanguages(segments) {
  return (Array.isArray(segments) ? segments : []).map((segment) => segment && segment.language);
}

function checkExactLanguages(actual, expected, pointer, diagnostics) {
  if (actual.length !== expected.length || actual.some((language, index) => language !== expected[index])) {
    diagnostics.push(`${pointer} must contain exactly ${expected.join(" then ")}`);
  }
}

// Enforce an exact audible interaction shape. `compare` is the only variable
// shape: it speaks two or more Japanese alternatives before one Russian reveal.
function checkLanguageDirection(drill, phase, pointer, diagnostics) {
  if (!drill || drill.type === "compare") {
    const promptLanguages = segmentLanguages(drill && drill.promptSegments);
    const answerLanguages = segmentLanguages(drill && drill.answerSegments);
    if (promptLanguages.length < 2 || promptLanguages.some((language) => language !== "ja")) {
      diagnostics.push(`${pointer}/promptSegments must contain at least two ja segments for a compare drill in phase ${phase}`);
    }
    checkExactLanguages(answerLanguages, ["ru"], `${pointer}/answerSegments`, diagnostics);
    return;
  }

  const shape = PRIMITIVE_SEGMENT_SHAPES[drill.type];
  if (!shape) {
    return;
  }
  checkExactLanguages(segmentLanguages(drill.promptSegments), shape.prompt, `${pointer}/promptSegments`, diagnostics);
  checkExactLanguages(segmentLanguages(drill.answerSegments), shape.answer, `${pointer}/answerSegments`, diagnostics);
}

function checkSharedAnchor(phase, pointer, diagnostics) {
  const anchor = phase && phase.sharedAnchor;
  if (!anchor || typeof anchor !== "object") {
    diagnostics.push(`${pointer}/sharedAnchor is required for a contrast set`);
    return;
  }
  checkSegments(
    [{ language: "ja", text: anchor.ja }, { language: "ru", text: anchor.ru }],
    `${pointer}/sharedAnchor`,
    diagnostics
  );
}

function drillPromptKey(drill) {
  const segments = Array.isArray(drill && drill.promptSegments) ? drill.promptSegments : [];
  return segments
    .map((segment) => `${segment.language}:${String(segment.text || "").replace(/\s+/g, " ").trim()}`)
    .join("|");
}

// Validate a guided_grammar_lesson_content_v1 object.
//
// Returns { valid, errorCodes, diagnostics }.
function validateGuidedGrammarLessonContent(content) {
  const ok = validateSchema(content);
  if (!ok) {
    return {
      valid: false,
      errorCodes: [GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES.GUIDED_GRAMMAR_LESSON_CONTENT_INVALID],
      diagnostics: (validateSchema.errors || []).map((err) => `${err.instancePath || "/"} ${err.message}`)
    };
  }

  const profileValidation = validateGrammarProfile(content.grammarProfile);
  if (!profileValidation.valid) {
    return {
      valid: false,
      errorCodes: [GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES.GUIDED_GRAMMAR_LESSON_CONTENT_INVALID],
      diagnostics: profileValidation.diagnostics.map((entry) => `/grammarProfile${entry}`)
    };
  }

  const diagnostics = [];
  const targetIds = listTargetIds(content.grammarProfile);
  const targetIdSet = new Set(targetIds);
  // Coverage is tracked per phase, not over their union: a target that is
  // introduced in the warmup must still be recognized, produced, and quizzed.
  const coverageByPhase = new Map(COVERED_PHASES.map((phase) => [phase, new Set()]));

  for (const phase of LESSON_PHASES) {
    const drills = content.phases[phase].drills;
    const allowed = PHASE_ALLOWED_PRIMITIVES[phase];
    const seenPromptKeys = new Set();

    drills.forEach((drill, index) => {
      const pointer = `/phases/${phase}/drills/${index}`;
      if (!allowed.includes(drill.type)) {
        diagnostics.push(`${pointer}/type ${drill.type} is not an allowed primitive for phase ${phase}`);
      }
      const seenDrillTargetIds = new Set();
      drill.targetIds.forEach((targetId, targetIndex) => {
        if (!targetIdSet.has(targetId)) {
          diagnostics.push(`${pointer}/targetIds/${targetIndex} must reference a declared target id`);
        }
        if (seenDrillTargetIds.has(targetId)) {
          diagnostics.push(`${pointer}/targetIds/${targetIndex} must not duplicate a target id`);
        }
        seenDrillTargetIds.add(targetId);
      });
      checkSegments(drill.promptSegments, `${pointer}/promptSegments`, diagnostics);
      checkSegments(drill.answerSegments, `${pointer}/answerSegments`, diagnostics);
      checkLanguageDirection(drill, phase, pointer, diagnostics);

      const promptKey = drillPromptKey(drill);
      if (seenPromptKeys.has(promptKey)) {
        diagnostics.push(`${pointer}/promptSegments must not duplicate another prompt in the same phase`);
      }
      seenPromptKeys.add(promptKey);

      if (coverageByPhase.has(phase)) {
        drill.targetIds.forEach((targetId) => coverageByPhase.get(phase).add(targetId));
      }
    });
  }

  // The warmup is a deterministic matrix: one short model row per target,
  // without extra repetitions invented by the model.
  const warmupDrills = content.phases.warmup.drills;
  if (warmupDrills.length !== targetIds.length) {
    diagnostics.push(`/phases/warmup/drills must contain exactly one model drill per target (${targetIds.length})`);
  }

  // Every selected target must be modelled in the warmup. This is the minimum
  // coverage invariant and it holds for one target, a contrast set, or a
  // transformation family alike.
  const warmupModelledTargets = new Set();
  for (const drill of content.phases.warmup.drills) {
    if (drill.type !== "model") {
      continue;
    }
    for (const targetId of drill.targetIds) {
      warmupModelledTargets.add(targetId);
    }
  }
  for (const targetId of targetIds) {
    if (!warmupModelledTargets.has(targetId)) {
      diagnostics.push(`/phases/warmup/drills must model target ${targetId}`);
    }
    for (const phase of COVERED_PHASES) {
      if (!coverageByPhase.get(phase).has(targetId)) {
        diagnostics.push(`/phases/${phase}/drills must practise target ${targetId}`);
      }
    }
  }


  // A contrast set must really behave like one: both the opening matrix and
  // the dedicated contrast phase declare one shared lexical/context anchor,
  // and the latter uses comparison drills rather than unrelated exercise UX.
  if (content.grammarProfile.focusKind === "contrast_set") {
    checkSharedAnchor(content.phases.warmup, "/phases/warmup", diagnostics);
    checkSharedAnchor(content.phases.contrastOrVariation, "/phases/contrastOrVariation", diagnostics);
    content.phases.contrastOrVariation.drills.forEach((drill, index) => {
      if (drill.type !== "compare") {
        diagnostics.push(`/phases/contrastOrVariation/drills/${index}/type must be compare for a contrast_set profile`);
      }
    });
  }

  const lines = content.dialogue.lines;
  const dialogueCoverage = new Set();
  lines.forEach((line, index) => {
    const pointer = `/dialogue/lines/${index}`;
    if (!containsJapaneseCharacters(line.ja)) {
      diagnostics.push(`${pointer}/ja must contain Japanese characters`);
    }
    if (containsCyrillic(line.ja) || containsLatinLetters(line.ja)) {
      diagnostics.push(`${pointer}/ja must contain Japanese only`);
    }
    checkSpokenText(String(line.ja || ""), `${pointer}/ja`, diagnostics);
    if (!containsCyrillic(line.ru)) {
      diagnostics.push(`${pointer}/ru must contain Russian text`);
    }
    if (containsJapaneseCharacters(line.ru) || containsLatinLetters(line.ru)) {
      diagnostics.push(`${pointer}/ru must contain Russian only`);
    }
    checkSpokenText(String(line.ru || ""), `${pointer}/ru`, diagnostics);
    const ids = Array.isArray(line.targetIds) ? line.targetIds : [];
    ids.forEach((targetId, targetIndex) => {
      if (!targetIdSet.has(targetId)) {
        diagnostics.push(`${pointer}/targetIds/${targetIndex} must reference a declared target id`);
      }
      dialogueCoverage.add(targetId);
    });
  });

  for (const targetId of targetIds) {
    if (!dialogueCoverage.has(targetId)) {
      diagnostics.push(`/dialogue/lines must practise target ${targetId}`);
    }
  }

  if (!containsCyrillic(content.dialogue.titleRu)) {
    diagnostics.push("/dialogue/titleRu must contain Russian text");
  }

  if (diagnostics.length > 0) {
    return {
      valid: false,
      errorCodes: [GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES.GUIDED_GRAMMAR_LESSON_CONTENT_INVALID],
      diagnostics
    };
  }

  return { valid: true, errorCodes: [], diagnostics: [] };
}

module.exports = {
  GUIDED_GRAMMAR_LESSON_CONTENT_SCHEMA_VERSION,
  LESSON_PHASES,
  PHASE_ALLOWED_PRIMITIVES,
  PRIMITIVE_LANGUAGE_DIRECTION,
  PRIMITIVE_SEGMENT_SHAPES,
  PHASE_LANGUAGE_DIRECTION,
  COVERED_PHASES,
  PRODUCTION_PRIMITIVES,
  EXERCISE_PRIMITIVES,
  GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES,
  guidedGrammarLessonContentSchema,
  validateGuidedGrammarLessonContent
};
