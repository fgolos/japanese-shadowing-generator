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
  warmup: Object.freeze(["model", "compare"]),
  recognition: Object.freeze(["recognize", "classify", "choose", "compare", "complete"]),
  production: Object.freeze(["produce", "transform", "complete", "correct"]),
  contrastOrVariation: Object.freeze(["compare", "choose", "transform", "correct", "complete", "classify"]),
  quiz: Object.freeze(["recognize", "classify", "choose", "complete", "correct", "produce", "transform"])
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
  transform: Object.freeze({ prompt: "ja", answer: "ja" }),
  complete: Object.freeze({ prompt: "ja", answer: "ja" }),
  correct: Object.freeze({ prompt: "ja", answer: "ja" }),
  choose: Object.freeze({ prompt: null, answer: "ja" })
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
const COVERED_PHASES = Object.freeze(["recognition", "production", "quiz"]);

// Primitives whose prompt the learner answers out loud by producing Japanese.
// The builder uses this to choose the longer production response window.
const PRODUCTION_PRIMITIVES = Object.freeze(["produce", "transform", "complete", "correct"]);

const GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES = Object.freeze({
  GUIDED_GRAMMAR_LESSON_CONTENT_INVALID: "GUIDED_GRAMMAR_LESSON_CONTENT_INVALID"
});

const schemaPath = path.join(__dirname, "schema", "guided-grammar-lesson-content-v1.schema.json");
const guidedGrammarLessonContentSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(grammarProfileSchema);
const validateSchema = ajv.compile(guidedGrammarLessonContentSchema);

function checkSegments(segments, pointer, diagnostics) {
  const list = Array.isArray(segments) ? segments : [];
  list.forEach((segment, index) => {
    const text = String((segment && segment.text) || "");
    const segmentPointer = `${pointer}/${index}`;
    if (segment.language === "ja") {
      if (!containsJapaneseCharacters(text)) {
        diagnostics.push(`${segmentPointer}/text ja segments must contain Japanese characters`);
      }
      return;
    }
    if (!containsCyrillic(text)) {
      diagnostics.push(`${segmentPointer}/text ru segments must contain Russian text`);
    }
  });
}

function hasLanguage(segments, language) {
  const list = Array.isArray(segments) ? segments : [];
  return list.some((segment) => segment && segment.language === language);
}

// Enforce the deterministic language direction of one drill. Required
// languages are a minimum: a drill may always carry additional segments, for
// example a Russian gloss next to the Japanese answer.
function checkLanguageDirection(drill, phase, pointer, diagnostics) {
  const primitive = PRIMITIVE_LANGUAGE_DIRECTION[drill && drill.type] || null;
  const phaseRule = PHASE_LANGUAGE_DIRECTION[phase] || null;

  const requiredPrompt = new Set();
  const requiredAnswer = new Set();
  for (const rule of [primitive, phaseRule]) {
    if (!rule) {
      continue;
    }
    if (rule.prompt) {
      requiredPrompt.add(rule.prompt);
    }
    if (rule.answer) {
      requiredAnswer.add(rule.answer);
    }
  }

  for (const language of requiredPrompt) {
    if (!hasLanguage(drill.promptSegments, language)) {
      diagnostics.push(`${pointer}/promptSegments must include a ${language} segment for a ${drill.type} drill in phase ${phase}`);
    }
  }
  for (const language of requiredAnswer) {
    if (!hasLanguage(drill.answerSegments, language)) {
      diagnostics.push(`${pointer}/answerSegments must include a ${language} segment for a ${drill.type} drill in phase ${phase}`);
    }
  }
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
      drill.targetIds.forEach((targetId, targetIndex) => {
        if (!targetIdSet.has(targetId)) {
          diagnostics.push(`${pointer}/targetIds/${targetIndex} must reference a declared target id`);
        }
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

  const lines = content.dialogue.lines;
  lines.forEach((line, index) => {
    const pointer = `/dialogue/lines/${index}`;
    if (!containsJapaneseCharacters(line.ja)) {
      diagnostics.push(`${pointer}/ja must contain Japanese characters`);
    }
    if (!containsCyrillic(line.ru)) {
      diagnostics.push(`${pointer}/ru must contain Russian text`);
    }
    const ids = Array.isArray(line.targetIds) ? line.targetIds : [];
    ids.forEach((targetId, targetIndex) => {
      if (!targetIdSet.has(targetId)) {
        diagnostics.push(`${pointer}/targetIds/${targetIndex} must reference a declared target id`);
      }
    });
  });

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
  PHASE_LANGUAGE_DIRECTION,
  COVERED_PHASES,
  PRODUCTION_PRIMITIVES,
  EXERCISE_PRIMITIVES,
  GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES,
  guidedGrammarLessonContentSchema,
  validateGuidedGrammarLessonContent
};
