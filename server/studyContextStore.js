"use strict";

// Study Context v1: the learner's own report of where they are in the course.
//
// This is a small, local, editable preference, NOT textbook content. It records
// which Minna no Nihongo lesson is being studied, how far earlier lessons have been
// ENCOUNTERED, and the grammar focus the learner typed. It never records mastery,
// completion or progress, and it contains no grammar catalogue: a lesson number
// alone never implies a grammar point.
//
// Rules this module enforces:
// - Strict schema and bounded inputs; unknown keys are rejected.
// - encounteredThrough is always below currentLesson and is never advanced by the
//   store when the lesson changes.
// - The grammar focus belongs to the lesson it was entered for. Changing the
//   lesson while sending the previous focus back unchanged is rejected, so an old
//   focus is never carried to a new lesson as if it had been verified.
// - Atomic save (temp file + rename). A corrupt file is reported, never silently
//   replaced or "repaired".
// - Local only: runtime/study-context.json is git-ignored. No secrets, no sync.

const fsp = require("node:fs/promises");
const path = require("node:path");

const STUDY_CONTEXT_SCHEMA_VERSION = 1;
const COURSE_ID = "minna_no_nihongo_2nd";
const COURSE_NAME = "Minna no Nihongo, 2nd edition";
const MIN_LESSON = 1;
const MAX_LESSON = 50;
const LESSON_STATUSES = Object.freeze(["studying"]);
const CUE_LANGUAGES = Object.freeze(["ru"]);
const MAX_FOCUS_ITEMS = 8;
const MAX_FOCUS_CHARS = 60;
const MAX_FILE_BYTES = 16 * 1024;

const STUDY_CONTEXT_ERROR_CODES = Object.freeze({
  STUDY_CONTEXT_INVALID: "STUDY_CONTEXT_INVALID",
  STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON: "STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON",
  STUDY_CONTEXT_CORRUPT: "STUDY_CONTEXT_CORRUPT",
  STUDY_CONTEXT_WRITE_FAILED: "STUDY_CONTEXT_WRITE_FAILED"
});

const ALLOWED_KEYS = new Set([
  "schemaVersion",
  "course",
  "currentLesson",
  "currentLessonStatus",
  "encounteredThrough",
  "currentGrammarFocus",
  "languageForCues",
  "updatedAt"
]);

// The initial, editable default described by the product owner. It is returned
// until the first save and is flagged isSeed so the UI never presents it as a
// confirmed choice.
const SEED_STUDY_CONTEXT = Object.freeze({
  schemaVersion: STUDY_CONTEXT_SCHEMA_VERSION,
  course: COURSE_ID,
  currentLesson: 25,
  currentLessonStatus: "studying",
  encounteredThrough: 24,
  currentGrammarFocus: Object.freeze(["\uFF5E\u305F\u3089", "\uFF5E\u3066\u3082"]),
  languageForCues: "ru"
});

function createError(code, message, field) {
  const error = new Error(message);
  error.code = code;
  if (field) {
    error.field = field;
  }
  return error;
}

function invalid(field, message) {
  return { ok: false, errorCode: STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_INVALID, field, message };
}

function isInteger(value) {
  return typeof value === "number" && Number.isInteger(value);
}

// Collapse whitespace and drop control characters. Returns "" when nothing is left.
function normalizeFocusItem(value) {
  return String(value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Validate a study context supplied by a client or read from disk. Returns
// { ok: true, value } with a normalized plain object (no updatedAt), or
// { ok: false, errorCode, field, message }.
function validateStudyContext(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return invalid(null, "Study context must be a JSON object.");
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) {
      return invalid(key, `Unknown study context field: ${key}.`);
    }
  }

  if (input.schemaVersion !== undefined && input.schemaVersion !== STUDY_CONTEXT_SCHEMA_VERSION) {
    return invalid("schemaVersion", `schemaVersion must be ${STUDY_CONTEXT_SCHEMA_VERSION}.`);
  }
  if (input.course !== undefined && input.course !== COURSE_ID) {
    return invalid("course", `course must be ${COURSE_ID}.`);
  }
  if (input.currentLessonStatus !== undefined && !LESSON_STATUSES.includes(input.currentLessonStatus)) {
    return invalid("currentLessonStatus", `currentLessonStatus must be one of: ${LESSON_STATUSES.join(", ")}.`);
  }
  if (input.languageForCues !== undefined && !CUE_LANGUAGES.includes(input.languageForCues)) {
    return invalid("languageForCues", `languageForCues must be one of: ${CUE_LANGUAGES.join(", ")}.`);
  }

  if (!isInteger(input.currentLesson) || input.currentLesson < MIN_LESSON || input.currentLesson > MAX_LESSON) {
    return invalid("currentLesson", `currentLesson must be a whole number from ${MIN_LESSON} to ${MAX_LESSON}.`);
  }
  if (!isInteger(input.encounteredThrough)
    || input.encounteredThrough < 0
    || input.encounteredThrough >= input.currentLesson) {
    return invalid(
      "encounteredThrough",
      `encounteredThrough must be a whole number from 0 to ${input.currentLesson - 1} (earlier than the current lesson).`
    );
  }

  if (!Array.isArray(input.currentGrammarFocus)) {
    return invalid("currentGrammarFocus", "currentGrammarFocus must be a list (it may be empty).");
  }
  if (input.currentGrammarFocus.length > MAX_FOCUS_ITEMS) {
    return invalid("currentGrammarFocus", `currentGrammarFocus may have at most ${MAX_FOCUS_ITEMS} items.`);
  }
  const focus = [];
  for (const entry of input.currentGrammarFocus) {
    if (typeof entry !== "string") {
      return invalid("currentGrammarFocus", "Every grammar focus item must be text.");
    }
    const item = normalizeFocusItem(entry);
    if (!item) {
      return invalid("currentGrammarFocus", "Grammar focus items must not be empty.");
    }
    if (item.length > MAX_FOCUS_CHARS) {
      return invalid("currentGrammarFocus", `Each grammar focus item may have at most ${MAX_FOCUS_CHARS} characters.`);
    }
    if (!focus.includes(item)) {
      focus.push(item);
    }
  }

  return {
    ok: true,
    value: {
      schemaVersion: STUDY_CONTEXT_SCHEMA_VERSION,
      course: COURSE_ID,
      currentLesson: input.currentLesson,
      currentLessonStatus: "studying",
      encounteredThrough: input.encounteredThrough,
      currentGrammarFocus: focus,
      languageForCues: "ru"
    }
  };
}

function sameFocus(left, right) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function resolveDefaultFilePath(options) {
  const settings = options && typeof options === "object" ? options : {};
  if (settings.filePath) {
    return path.resolve(settings.filePath);
  }
  const env = settings.env && typeof settings.env === "object" ? settings.env : process.env;
  if (typeof env.STUDY_CONTEXT_PATH === "string" && env.STUDY_CONTEXT_PATH.trim()) {
    return path.resolve(env.STUDY_CONTEXT_PATH.trim());
  }
  const repoRoot = settings.repoRoot || path.join(__dirname, "..");
  return path.join(repoRoot, "runtime", "study-context.json");
}

// options: filePath | repoRoot | env (STUDY_CONTEXT_PATH), now (clock override)
function createStudyContextStore(options) {
  const settings = options && typeof options === "object" ? options : {};
  const filePath = resolveDefaultFilePath(settings);
  const now = typeof settings.now === "function" ? settings.now : () => new Date();

  function present(value, updatedAt, isSeed) {
    return {
      studyContext: {
        ...value,
        currentGrammarFocus: value.currentGrammarFocus.slice()
      },
      isSeed,
      updatedAt
    };
  }

  function seed() {
    const result = validateStudyContext(SEED_STUDY_CONTEXT);
    return present(result.value, null, true);
  }

  // The saved context, or the editable seed when nothing has been saved yet.
  // Throws STUDY_CONTEXT_CORRUPT for an unreadable or invalid file.
  async function read() {
    let raw;
    try {
      const stat = await fsp.stat(filePath);
      if (stat.size > MAX_FILE_BYTES) {
        throw createError(STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT, "The saved study context file is too large to be valid.");
      }
      raw = await fsp.readFile(filePath, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return seed();
      }
      if (error && error.code === STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT) {
        throw error;
      }
      throw createError(STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT, "The saved study context file could not be read.");
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (_error) {
      throw createError(STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT, "The saved study context file is not valid JSON.");
    }
    const validation = validateStudyContext(parsed);
    if (!validation.ok) {
      throw createError(
        STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT,
        `The saved study context file is invalid (${validation.field || "root"}).`
      );
    }
    const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : null;
    return present(validation.value, updatedAt, false);
  }

  // Saves are serialized: the guard check reads the current file and the write uses
  // one temp path, so two overlapping saves must not interleave.
  let queue = Promise.resolve();
  function save(input) {
    const run = queue.then(() => saveNow(input));
    queue = run.catch(() => null);
    return run;
  }

  // Validate and save. A corrupt existing file does not block saving: the corrupt
  // copy is kept next to it (study-context.corrupt.json) before being replaced.
  async function saveNow(input) {
    const validation = validateStudyContext(input);
    if (!validation.ok) {
      throw createError(validation.errorCode, validation.message, validation.field);
    }
    const next = validation.value;

    let previous = null;
    let corrupt = false;
    try {
      previous = (await read()).studyContext;
    } catch (error) {
      if (error && error.code === STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT) {
        corrupt = true;
      } else {
        throw error;
      }
    }

    if (previous
      && previous.currentLesson !== next.currentLesson
      && next.currentGrammarFocus.length > 0
      && sameFocus(previous.currentGrammarFocus, next.currentGrammarFocus)) {
      throw createError(
        STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON,
        "The lesson changed but the grammar focus is the previous lesson's. Enter this lesson's focus, or leave it empty.",
        "currentGrammarFocus"
      );
    }

    const updatedAt = now().toISOString();
    const body = `${JSON.stringify({ ...next, updatedAt }, null, 2)}\n`;
    const tmpPath = `${filePath}.tmp`;
    try {
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      if (corrupt) {
        await fsp.copyFile(filePath, path.join(path.dirname(filePath), "study-context.corrupt.json"));
      }
      await fsp.writeFile(tmpPath, body, "utf8");
      await fsp.rename(tmpPath, filePath);
    } catch (_error) {
      await fsp.rm(tmpPath, { force: true }).catch(() => null);
      throw createError(STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_WRITE_FAILED, "The study context could not be saved.");
    }
    return present(next, updatedAt, false);
  }

  return { filePath, read, save };
}

module.exports = {
  STUDY_CONTEXT_SCHEMA_VERSION,
  COURSE_ID,
  COURSE_NAME,
  MIN_LESSON,
  MAX_LESSON,
  MAX_FOCUS_ITEMS,
  MAX_FOCUS_CHARS,
  STUDY_CONTEXT_ERROR_CODES,
  SEED_STUDY_CONTEXT,
  validateStudyContext,
  createStudyContextStore
};
