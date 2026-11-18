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
  getTargetById,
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
  // Recognition is Japanese -> full Russian meaning. Sorting a sentence into a
  // category is a different learner action, so it does not belong here.
  recognition: Object.freeze(["recognize"]),
  production: Object.freeze(["produce"]),
  contrastOrVariation: Object.freeze(["compare", "transform", "classify"]),
  // The final quiz asks for the MEANING of what the learner hears, in the
  // spoken instruction (NARRATION.quizIntro) and therefore in every reveal. It
  // allows only `recognize`, so no item can switch to naming a grammatical
  // category or comparing two forms without the instruction saying so. The
  // earlier quiz allowed `classify` and `compare` and revealed bare labels such
  // as "even if" after an instruction that asked for the meaning. A
  // classification exercise would need its own spoken instruction and section.
  quiz: Object.freeze(["recognize"])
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
// The recognition phase and the final quiz always expose Japanese and reveal the
// Russian meaning. The production phase always prompts from a Russian meaning,
// context or cue and reveals the Japanese the learner was meant to say.
const PHASE_LANGUAGE_DIRECTION = Object.freeze({
  recognition: Object.freeze({ prompt: "ja", answer: "ru" }),
  production: Object.freeze({ prompt: "ru", answer: "ja" }),
  quiz: Object.freeze({ prompt: "ja", answer: "ru" })
});

// The phases whose spoken instruction asks for the meaning of a Japanese
// sentence. Every reveal in them must be that meaning, not a label.
const MEANING_REVEAL_PHASES = Object.freeze(["recognition", "quiz"]);

// The phases whose coverage of every selected target is individually required.
const COVERED_PHASES = Object.freeze(["recognition", "production", "contrastOrVariation", "quiz"]);

// A meaning reveal must be a contextual Russian meaning, not a bare
// grammatical label. Both rules below are generic: the second one reads the
// labels out of the supplied profile instead of knowing any Russian wording.
const MIN_RECOGNITION_MEANING_WORDS = 3;
// How many words a reveal may add to a profile label before it stops being a
// restatement of that label and becomes a real meaning.
const LABEL_RESTATEMENT_SLACK_WORDS = 2;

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

function normalizeRussian(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\u0451/g, "\u0435")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function countWords(normalized) {
  return normalized ? normalized.split(" ").length : 0;
}

// Reject a reveal (recognition or final quiz) that only names the grammar instead of saying
// what the Japanese sentence means. Nothing here knows a specific label: the
// comparison set is built from the validated profile at runtime.
function checkMeaningReveal(drill, profile, pointer, diagnostics) {
  const reveal = (Array.isArray(drill.answerSegments) ? drill.answerSegments : [])
    .filter((segment) => segment && segment.language === "ru")
    .map((segment) => segment.text)
    .join(" ");
  const normalized = normalizeRussian(reveal);
  const revealWords = countWords(normalized);
  if (revealWords < MIN_RECOGNITION_MEANING_WORDS) {
    diagnostics.push(`${pointer}/answerSegments must reveal the full Russian meaning of the sentence, not a short label`);
    return;
  }

  const labels = [];
  for (const target of (profile && profile.targets) || []) {
    labels.push(target.labelRu, target.meaningRu);
  }
  for (const label of labels) {
    const normalizedLabel = normalizeRussian(label);
    if (!normalizedLabel) {
      continue;
    }
    const labelWords = countWords(normalizedLabel);
    // A reveal that contains the label (plus little else) restates it, and so does one that is
    // only a fragment of it ("если или когда" for the label "если или когда сделать").
    const restatesLabel = normalized.includes(normalizedLabel) && revealWords <= labelWords + LABEL_RESTATEMENT_SLACK_WORDS;
    const isLabelFragment = normalizedLabel.includes(normalized);
    if (restatesLabel || isLabelFragment) {
      diagnostics.push(`${pointer}/answerSegments must reveal the full Russian meaning of the sentence, not restate the target label`);
      return;
    }
  }
}

// Kanji carry the lexical content of a Japanese sentence; kana carry the
// inflection and the particles that the practised grammar changes.
function kanjiSet(text) {
  return new Set(String(text || "").match(/\p{Script=Han}/gu) || []);
}

function sameSet(a, b) {
  if (a.size !== b.size) {
    return false;
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false;
    }
  }
  return true;
}

function describeSet(values) {
  return Array.from(values).sort().join("");
}

// Clause boundaries inside one spoken sentence.
const CLAUSE_BREAK_RE = /[、，。！？!?]/;

// The clause of a row that holds the lexical core: from the previous clause
// break up to the next one. Grammar that joins the core to another clause (a
// condition, a concession, a reason, a time frame) puts the continuation after
// a clause break, and that continuation is allowed to differ from row to row:
// a condition and a concession need different outcomes to make sense. Only the
// core clause is compared across rows.
function coreClauseOf(ja, stem) {
  const text = String(ja || "");
  const stemIndex = text.indexOf(stem);
  if (stemIndex < 0) {
    return { clause: text, tail: "" };
  }
  let start = 0;
  for (let index = stemIndex - 1; index >= 0; index -= 1) {
    if (CLAUSE_BREAK_RE.test(text[index])) {
      start = index + 1;
      break;
    }
  }
  let end = text.length;
  for (let index = stemIndex + stem.length; index < text.length; index += 1) {
    if (CLAUSE_BREAK_RE.test(text[index])) {
      end = index;
      break;
    }
  }
  return { clause: text.slice(start, end), tail: text.slice(stemIndex + stem.length, end) };
}

// A contrast matrix passes ONE lexical core through the targets that can be
// applied to it, so the learner hears the same core change grammatical shape.
// This is what separates a real contrast matrix from unrelated sentences that
// merely share a scene word.
//
// A matrix covers a compatible subset of the profile's targets, not
// necessarily all of them: targets that belong to different word classes cannot
// share one core, and forcing them to would demand ungrammatical Japanese. The
// matrices of a lesson together cover every target (checked by the caller).
function checkContrastMatrix(matrix, index, profile, diagnostics) {
  const pointer = `/phases/contrastOrVariation/matrices/${index}`;
  const core = matrix.lexicalCore;
  const stem = String(core.stemJa || "");

  checkSegments(
    [{ language: "ja", text: core.ja }, { language: "ru", text: core.ru }],
    `${pointer}/lexicalCore`,
    diagnostics
  );
  if (!String(core.ja || "").includes(stem)) {
    diagnostics.push(
      `${pointer}/lexicalCore/stemJa "${stem}" must be copied from lexicalCore.ja "${core.ja}": `
      + "use the piece of the core that every row contains unchanged"
    );
  }

  const rows = matrix.rows;
  const seenTargetIds = new Set();
  const coreClauseKanjiPerRow = [];

  rows.forEach((row, rowIndex) => {
    const rowPointer = `${pointer}/rows/${rowIndex}`;
    checkSegments(
      [{ language: "ja", text: row.ja }, { language: "ru", text: row.ru }],
      rowPointer,
      diagnostics
    );

    const target = getTargetById(profile, row.targetId);
    if (!target) {
      diagnostics.push(`${rowPointer}/targetId must reference a declared target id`);
      return;
    }
    if (seenTargetIds.has(row.targetId)) {
      diagnostics.push(`${rowPointer}/targetId must appear exactly once in a matrix`);
      return;
    }
    seenTargetIds.add(row.targetId);

    const ja = String(row.ja || "");
    if (!stem || !ja.includes(stem)) {
      diagnostics.push(
        `${rowPointer}/ja does not contain lexicalCore.stemJa "${stem}"; stemJa must be the text every row of `
        + `${core.ja} shares unchanged, without an ending that inflects`
      );
      return;
    }

    // Everything after the core inside its clause is the practised grammatical
    // ending. It may only contain kanji that the target pattern itself
    // contributes. A continuation after a clause break is not part of it.
    const { clause, tail } = coreClauseOf(ja, stem);
    const patternKanji = kanjiSet(target.patternJa);
    for (const character of kanjiSet(tail)) {
      if (!patternKanji.has(character)) {
        diagnostics.push(
          `${rowPointer}/ja must end the clause that holds ${core.ja} with the target pattern, not with another predicate; `
          + `"${character}" follows stemJa "${stem}" in that clause. If the grammar continues into a second clause, `
          + `separate the clauses with a comma (、) so only the first is compared; if "${character}" belongs to the `
          + "core predicate, stemJa must include it"
        );
        return;
      }
    }

    const rowContentKanji = new Set();
    for (const character of kanjiSet(clause)) {
      if (!patternKanji.has(character)) {
        rowContentKanji.add(character);
      }
    }
    coreClauseKanjiPerRow.push({ pointer: rowPointer, kanji: rowContentKanji });
  });

  // The core clause must hold the same lexical content in every row; only the
  // grammar may change there. A shared scene word plus unrelated predicates
  // fails. What follows a clause break is deliberately not compared.
  const [first, ...rest] = coreClauseKanjiPerRow;
  if (first) {
    for (const row of rest) {
      if (!sameSet(first.kanji, row.kanji)) {
        diagnostics.push(
          `${row.pointer}/ja must keep the same core clause as the other rows (${describeSet(first.kanji)} vs ${describeSet(row.kanji)}); `
          + "only the practised grammar may change before the first comma (、)"
        );
      }
    }
  }
}

function drillPromptKey(drill) {
  const segments = Array.isArray(drill && drill.promptSegments) ? drill.promptSegments : [];
  return segments
    .map((segment) => `${segment.language}:${String(segment.text || "").replace(/\s+/g, " ").trim()}`)
    .join("|");
}

// A lesson uses at most this many contrast matrices, whatever the length.
const MAX_CONTRAST_MATRICES = 3;
// The content schema allows at most six matrices, so every subset can be tried.
// A longer list (never produced by validated content) is searched over its first
// MAX_MATRIX_SEARCH entries only, which keeps the search bounded.
const MAX_MATRIX_SEARCH = 8;

// Choose which matrices a lesson uses.
//
// Coverage comes first: among all subsets of at most MAX_CONTRAST_MATRICES
// matrices, take the one that covers the most targets, preferring fewer
// matrices and then the earliest in authored order. First-fit would be wrong
// here: three narrow matrices followed by one that covers everything exhaust
// the ceiling before the covering one is reached. With at most six candidates
// the exhaustive search is both simpler and certain.
//
// The remaining slots, up to `limit` (the length budget), are then filled with
// the unchosen matrices in authored order. The result keeps authored order,
// never exceeds MAX_CONTRAST_MATRICES, and never exceeds `limit` unless
// coverage needs more. Whole matrices only: a partial matrix would stop being a
// complete contrast.
function selectContrastMatrices(matrices, limit, targetIds) {
  const list = Array.isArray(matrices) ? matrices : [];
  const wanted = Math.max(1, Math.min(MAX_CONTRAST_MATRICES, Number.isInteger(limit) ? limit : 1));
  const rowTargets = list.map((matrix) => (Array.isArray(matrix && matrix.rows) ? matrix.rows : [])
    .map((row) => row.targetId));
  const universe = new Set(Array.isArray(targetIds) ? targetIds : rowTargets.flat());
  const candidateCount = Math.min(list.length, MAX_MATRIX_SEARCH);

  const coverageOf = (indexes) => {
    const covered = new Set();
    for (const index of indexes) {
      for (const targetId of rowTargets[index]) {
        if (universe.has(targetId)) {
          covered.add(targetId);
        }
      }
    }
    return covered.size;
  };

  // Subsets in increasing size, each in lexicographic index order, so a later
  // subset replaces the best one only by covering strictly more.
  let best = [];
  let bestCoverage = 0;
  const search = (size, start, picked) => {
    if (picked.length === size) {
      const coverage = coverageOf(picked);
      if (coverage > bestCoverage) {
        best = picked.slice();
        bestCoverage = coverage;
      }
      return;
    }
    for (let index = start; index < candidateCount; index += 1) {
      picked.push(index);
      search(size, index + 1, picked);
      picked.pop();
      if (bestCoverage === universe.size) {
        return;
      }
    }
  };
  for (let size = 1; size <= Math.min(MAX_CONTRAST_MATRICES, candidateCount); size += 1) {
    search(size, 0, []);
    if (bestCoverage === universe.size) {
      break;
    }
  }

  const chosen = new Set(best);
  list.forEach((_matrix, index) => {
    if (chosen.size < wanted && !chosen.has(index)) {
      chosen.add(index);
    }
  });

  return list.filter((_matrix, index) => chosen.has(index));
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
    const drills = Array.isArray(content.phases[phase].drills) ? content.phases[phase].drills : [];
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
      if (MEANING_REVEAL_PHASES.includes(phase)) {
        checkMeaningReveal(drill, content.grammarProfile, pointer, diagnostics);
      }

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

  // The contrast phase is built from complete matrices. Each matrix passes one
  // lexical core through the targets that fit it; the matrices the lesson will
  // actually use must together cover every target.
  const matrices = Array.isArray(content.phases.contrastOrVariation.matrices)
    ? content.phases.contrastOrVariation.matrices
    : [];
  matrices.forEach((matrix, index) => {
    checkContrastMatrix(matrix, index, content.grammarProfile, diagnostics);
  });
  const usedMatrices = selectContrastMatrices(matrices, MAX_CONTRAST_MATRICES, targetIds);
  for (const matrix of usedMatrices) {
    for (const row of matrix.rows) {
      coverageByPhase.get("contrastOrVariation").add(row.targetId);
    }
  }
  if (matrices.length > MAX_CONTRAST_MATRICES && usedMatrices.length < matrices.length) {
    const unreached = targetIds.filter((targetId) => !coverageByPhase.get("contrastOrVariation").has(targetId));
    if (unreached.length > 0) {
      diagnostics.push(
        `/phases/contrastOrVariation must cover every target within ${MAX_CONTRAST_MATRICES} matrices: `
        + "group the targets that fit one lexical core together instead of adding matrices"
      );
    }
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
        diagnostics.push(`/phases/${phase} must practise target ${targetId}`);
      }
    }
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
  MIN_RECOGNITION_MEANING_WORDS,
  PRODUCTION_PRIMITIVES,
  EXERCISE_PRIMITIVES,
  MAX_CONTRAST_MATRICES,
  selectContrastMatrices,
  GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES,
  guidedGrammarLessonContentSchema,
  validateGuidedGrammarLessonContent
};
