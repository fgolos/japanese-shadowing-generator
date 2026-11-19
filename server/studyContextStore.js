"use strict";

// Study Context v2: the learner's own report of where they are in the course.
//
// This is a small, local, editable preference, NOT textbook content. It records
// which Minna no Nihongo lesson is being studied and which catalog topics the
// learner ticked (the current lesson's focus, and earlier topics to review later).
// It never records mastery, completion or progress. Prior exposure is DERIVED as
// lessons 1..currentLesson-1 and is not stored. The topics themselves live in the
// read-only catalog (server/minnaCatalog.js); this file only references their ids.
//
// Rules this module enforces:
// - Strict schema and bounded inputs; unknown keys are rejected.
// - Every topic id must exist in the catalog. Focus topics must belong to the
//   current lesson; review topics must belong to an earlier lesson. A later lesson's
//   grammar can therefore never be selected.
// - Free text (legacyFocusText) is only what an old v1 file or the learner typed. It
//   belongs to the lesson it was entered for: changing the lesson while sending it
//   back unchanged is rejected, so an old focus is never carried to a new lesson.
// - A saved v1 file is migrated in memory on read (current lesson, timestamp and
//   free-text focus kept; exact catalog matches become topic ids) and is backed up
//   before the first v2 save replaces it.
// - Atomic save (temp file + rename). A corrupt file is reported, never silently
//   replaced or "repaired".
// - Local only: runtime/study-context.json is git-ignored. No secrets, no sync.

const fsp = require("node:fs/promises");
const path = require("node:path");
const { getMinnaCatalog } = require("./minnaCatalog");

const STUDY_CONTEXT_SCHEMA_VERSION = 2;
const LEGACY_SCHEMA_VERSION = 1;
const COURSE_ID = "minna_no_nihongo_2nd";
const COURSE_NAME = "Minna no Nihongo, 2nd edition";
const MIN_LESSON = 1;
const MAX_LESSON = 50;
const LESSON_STATUSES = Object.freeze(["studying"]);
const CUE_LANGUAGES = Object.freeze(["ru"]);
const MAX_FOCUS_TOPICS = 12;
const MAX_REVIEW_TOPICS = 60;
const MAX_FOCUS_ITEMS = 8;
const MAX_FOCUS_CHARS = 60;
const MAX_FILE_BYTES = 16 * 1024;
const V1_BACKUP_FILE_NAME = "study-context.v1.backup.json";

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
  "currentFocusTopicIds",
  "reviewTopicIds",
  "legacyFocusText",
  "languageForCues",
  "updatedAt"
]);

const LEGACY_ALLOWED_KEYS = new Set([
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
  currentFocusTopicIds: Object.freeze(["mn-25-tara", "mn-25-temo"]),
  reviewTopicIds: Object.freeze([]),
  legacyFocusText: Object.freeze([]),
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

// Validate a list of free-text items (v1 focus, or v2 legacyFocusText).
function validateFreeText(list, field) {
  if (!Array.isArray(list)) {
    return invalid(field, `${field} must be a list (it may be empty).`);
  }
  if (list.length > MAX_FOCUS_ITEMS) {
    return invalid(field, `${field} may have at most ${MAX_FOCUS_ITEMS} items.`);
  }
  const items = [];
  for (const entry of list) {
    if (typeof entry !== "string") {
      return invalid(field, "Every free-text focus item must be text.");
    }
    const item = normalizeFocusItem(entry);
    if (!item) {
      return invalid(field, "Free-text focus items must not be empty.");
    }
    if (item.length > MAX_FOCUS_CHARS) {
      return invalid(field, `Each free-text focus item may have at most ${MAX_FOCUS_CHARS} characters.`);
    }
    if (!items.includes(item)) {
      items.push(item);
    }
  }
  return { ok: true, items };
}

// Validate a list of catalog topic ids against the lessons they may come from.
// Returns the ids de-duplicated and in catalog order.
function validateTopicIds(list, field, maxItems, catalogIndex, allowsLesson, lessonRule) {
  if (!Array.isArray(list)) {
    return invalid(field, `${field} must be a list (it may be empty).`);
  }
  if (list.length > maxItems) {
    return invalid(field, `${field} may have at most ${maxItems} topics.`);
  }
  const topics = new Map();
  for (const id of list) {
    if (typeof id !== "string") {
      return invalid(field, `Every ${field} entry must be a topic id.`);
    }
    const topic = catalogIndex.getTopic(id);
    if (!topic) {
      return invalid(field, `Unknown catalog topic: ${id.slice(0, 60)}.`);
    }
    if (!allowsLesson(topic.lessonNumber)) {
      return invalid(field, `Topic ${id} belongs to lesson ${topic.lessonNumber}, but ${lessonRule}.`);
    }
    topics.set(id, topic);
  }
  return { ok: true, ids: [...topics.values()].sort((a, b) => a.order - b.order).map((topic) => topic.id) };
}

// Validate a study context supplied by a client or read from disk. Returns
// { ok: true, value } with a normalized plain object (no updatedAt), or
// { ok: false, errorCode, field, message }. `catalogIndex` defaults to the shipped
// catalog; tests may pass another one.
function validateStudyContext(input, catalogIndex) {
  const catalog = catalogIndex || getMinnaCatalog();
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
  const lesson = input.currentLesson;

  const focus = validateTopicIds(
    input.currentFocusTopicIds,
    "currentFocusTopicIds",
    MAX_FOCUS_TOPICS,
    catalog,
    (topicLesson) => topicLesson === lesson,
    `the current lesson is ${lesson}`
  );
  if (!focus.ok) {
    return focus;
  }
  const review = validateTopicIds(
    input.reviewTopicIds,
    "reviewTopicIds",
    MAX_REVIEW_TOPICS,
    catalog,
    (topicLesson) => topicLesson < lesson,
    `review topics must come from lessons before lesson ${lesson}`
  );
  if (!review.ok) {
    return review;
  }
  const legacy = validateFreeText(input.legacyFocusText === undefined ? [] : input.legacyFocusText, "legacyFocusText");
  if (!legacy.ok) {
    return legacy;
  }

  return {
    ok: true,
    value: {
      schemaVersion: STUDY_CONTEXT_SCHEMA_VERSION,
      course: COURSE_ID,
      currentLesson: lesson,
      currentLessonStatus: "studying",
      currentFocusTopicIds: focus.ids,
      reviewTopicIds: review.ids,
      legacyFocusText: legacy.items,
      languageForCues: "ru"
    }
  };
}

// Tilde variants and width differences must not hide an otherwise exact match.
function matchKey(text) {
  return String(text).normalize("NFKC").replace(/[\u301C~]/g, "~").replace(/\s+/g, "");
}

// Turn a saved v1 file into v2. Keeps the current lesson and the free-text focus.
// A focus entry becomes a topic id only when it exactly equals the label or an alias
// of exactly one topic of the SAME lesson; everything else stays as editable text.
// "Lessons encountered" is dropped: exposure is derived from the lesson number.
// Returns { ok: true, value } like validateStudyContext, or { ok: false, ... }.
function migrateV1StudyContext(input, catalogIndex) {
  const catalog = catalogIndex || getMinnaCatalog();
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return invalid(null, "Study context must be a JSON object.");
  }
  for (const key of Object.keys(input)) {
    if (!LEGACY_ALLOWED_KEYS.has(key)) {
      return invalid(key, `Unknown study context field: ${key}.`);
    }
  }
  if (!isInteger(input.currentLesson) || input.currentLesson < MIN_LESSON || input.currentLesson > MAX_LESSON) {
    return invalid("currentLesson", `currentLesson must be a whole number from ${MIN_LESSON} to ${MAX_LESSON}.`);
  }
  const typed = validateFreeText(input.currentGrammarFocus, "currentGrammarFocus");
  if (!typed.ok) {
    return typed;
  }

  const lessonTopics = (catalog.getLesson(input.currentLesson) || { topics: [] }).topics;
  const focusIds = [];
  const legacy = [];
  for (const entry of typed.items) {
    const key = matchKey(entry);
    const matches = lessonTopics.filter((topic) => [topic.ja, ...(topic.aliases || [])]
      .filter(Boolean)
      .some((label) => matchKey(label) === key));
    if (matches.length === 1) {
      focusIds.push(matches[0].id);
    } else {
      legacy.push(entry);
    }
  }

  return validateStudyContext({
    schemaVersion: STUDY_CONTEXT_SCHEMA_VERSION,
    course: COURSE_ID,
    currentLesson: input.currentLesson,
    currentLessonStatus: "studying",
    currentFocusTopicIds: focusIds,
    reviewTopicIds: [],
    legacyFocusText: legacy,
    languageForCues: "ru"
  }, catalog);
}

function sameList(left, right) {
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

// options: filePath | repoRoot | env (STUDY_CONTEXT_PATH), now (clock override),
//          catalog (an indexed catalog from minnaCatalog.js; defaults to the shipped one)
function createStudyContextStore(options) {
  const settings = options && typeof options === "object" ? options : {};
  const filePath = resolveDefaultFilePath(settings);
  const now = typeof settings.now === "function" ? settings.now : () => new Date();
  const catalog = settings.catalog || getMinnaCatalog();

  function present(value, updatedAt, isSeed, migratedFromV1) {
    return {
      studyContext: {
        ...value,
        currentFocusTopicIds: value.currentFocusTopicIds.slice(),
        reviewTopicIds: value.reviewTopicIds.slice(),
        legacyFocusText: value.legacyFocusText.slice()
      },
      isSeed,
      migratedFromV1: Boolean(migratedFromV1),
      updatedAt
    };
  }

  function seed() {
    const result = validateStudyContext(SEED_STUDY_CONTEXT, catalog);
    return present(result.value, null, true, false);
  }

  // The saved context, or the editable seed when nothing has been saved yet. A saved
  // v1 file is migrated in memory (the file is untouched until the next save).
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
    const isV1 = Boolean(parsed) && typeof parsed === "object" && parsed.schemaVersion === LEGACY_SCHEMA_VERSION;
    const validation = isV1 ? migrateV1StudyContext(parsed, catalog) : validateStudyContext(parsed, catalog);
    if (!validation.ok) {
      throw createError(
        STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT,
        `The saved study context file is invalid (${validation.field || "root"}).`
      );
    }
    const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : null;
    return present(validation.value, updatedAt, false, isV1);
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
  // copy is kept next to it (study-context.corrupt.json) before being replaced. A v1
  // file is likewise kept once as study-context.v1.backup.json.
  async function saveNow(input) {
    const validation = validateStudyContext(input, catalog);
    if (!validation.ok) {
      throw createError(validation.errorCode, validation.message, validation.field);
    }
    const next = validation.value;

    let previous = null;
    let corrupt = false;
    let migrating = false;
    try {
      const current = await read();
      previous = current.studyContext;
      migrating = current.migratedFromV1;
    } catch (error) {
      if (error && error.code === STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_CORRUPT) {
        corrupt = true;
      } else {
        throw error;
      }
    }

    if (previous
      && previous.currentLesson !== next.currentLesson
      && next.legacyFocusText.length > 0
      && sameList(previous.legacyFocusText, next.legacyFocusText)) {
      throw createError(
        STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_FOCUS_UNCHANGED_FOR_NEW_LESSON,
        "The lesson changed but the typed focus is the previous lesson's. Pick this lesson's topics, or clear the typed focus.",
        "legacyFocusText"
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
      if (migrating) {
        await fsp.copyFile(filePath, path.join(path.dirname(filePath), V1_BACKUP_FILE_NAME), fsp.constants.COPYFILE_EXCL)
          .catch((error) => {
            if (!error || error.code !== "EEXIST") {
              throw error;
            }
          });
      }
      await fsp.writeFile(tmpPath, body, "utf8");
      await fsp.rename(tmpPath, filePath);
    } catch (_error) {
      await fsp.rm(tmpPath, { force: true }).catch(() => null);
      throw createError(STUDY_CONTEXT_ERROR_CODES.STUDY_CONTEXT_WRITE_FAILED, "The study context could not be saved.");
    }
    return present(next, updatedAt, false, false);
  }

  return { filePath, read, save };
}

module.exports = {
  STUDY_CONTEXT_SCHEMA_VERSION,
  COURSE_ID,
  COURSE_NAME,
  MIN_LESSON,
  MAX_LESSON,
  MAX_FOCUS_TOPICS,
  MAX_REVIEW_TOPICS,
  MAX_FOCUS_ITEMS,
  MAX_FOCUS_CHARS,
  V1_BACKUP_FILE_NAME,
  STUDY_CONTEXT_ERROR_CODES,
  SEED_STUDY_CONTEXT,
  validateStudyContext,
  migrateV1StudyContext,
  createStudyContextStore
};
