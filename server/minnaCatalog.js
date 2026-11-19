"use strict";

// Minna no Nihongo (2nd edition) grammar catalog: a READ-ONLY, versioned list of
// the grammar topics the textbook introduces in each lesson (1-50).
//
// The single source of truth is server/data/minna-catalog.json, served to the UI by
// GET /api/minna-catalog. The learner's own choices (current lesson, ticked topics)
// live separately in the local Study Context and only reference topic ids.
//
// The catalog says what the book LISTS for a lesson. It is not mastery, a level
// estimate, or a guarantee about vocabulary. See docs/MINNA_CATALOG.md for how the
// data was transcribed and what "verified" means here.

const fs = require("node:fs");
const path = require("node:path");

const CATALOG_SCHEMA_VERSION = 1;
const CATALOG_COURSE_ID = "minna_no_nihongo_2nd";
const MIN_LESSON = 1;
const MAX_LESSON = 50;
const TOPIC_KINDS = Object.freeze(["target", "supporting", "usage_rule"]);
const LESSON_STATUSES = Object.freeze(["verified", "pending"]);
const VERIFICATION_LEVELS = Object.freeze(["contents_listing", "grammar_page"]);
const MAX_LABEL_CHARS = 200;
const MAX_HINT_CHARS = 300;
const MAX_TOPICS_PER_LESSON = 12;
const DEFAULT_CATALOG_PATH = path.join(__dirname, "data", "minna-catalog.json");

const JAPANESE_CHARS = /[\u3040-\u30FF\u4E00-\u9FFF]/;
const TOPIC_ID_PATTERN = /^mn-(\d{1,2})-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CATALOG_KEYS = new Set(["schemaVersion", "course", "catalogVersion", "description", "transcription", "sources", "lessons"]);
const LESSON_KEYS = new Set(["lessonNumber", "status", "source", "topics"]);
const SOURCE_REF_KEYS = new Set(["sourceId", "contentsPdfPage", "lessonStartPrintedPage"]);
const TOPIC_KEYS = new Set([
  "id", "ja", "ru", "kind", "tocItems", "verification", "grammarPdfPage", "hint", "relatedTopicIds", "aliases"
]);

function isPositiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isBoundedText(value, max) {
  return typeof value === "string" && value.trim() !== "" && value.length <= max;
}

function unknownKey(object, allowed) {
  return Object.keys(object).find((key) => !allowed.has(key)) || null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Returns an array of human-readable problems; empty means the catalog is valid.
function validateMinnaCatalog(catalog) {
  const problems = [];
  const fail = (message) => problems.push(message);

  if (!isPlainObject(catalog)) {
    return ["Catalog must be a JSON object."];
  }
  const extraKey = unknownKey(catalog, CATALOG_KEYS);
  if (extraKey) {
    fail(`Unknown catalog field: ${extraKey}.`);
  }
  if (catalog.schemaVersion !== CATALOG_SCHEMA_VERSION) {
    fail(`schemaVersion must be ${CATALOG_SCHEMA_VERSION}.`);
  }
  if (catalog.course !== CATALOG_COURSE_ID) {
    fail(`course must be ${CATALOG_COURSE_ID}.`);
  }
  if (!isBoundedText(catalog.catalogVersion, 40)) {
    fail("catalogVersion is required.");
  }

  const sources = new Map();
  if (!Array.isArray(catalog.sources) || catalog.sources.length === 0) {
    fail("sources must be a non-empty list.");
  } else {
    for (const source of catalog.sources) {
      const range = isPlainObject(source) ? source.lessonRange : null;
      if (!isPlainObject(source)
        || !isBoundedText(source.id, 60)
        || !isBoundedText(source.title, MAX_LABEL_CHARS)
        || !Array.isArray(range)
        || range.length !== 2
        || !isPositiveInteger(range[0])
        || !isPositiveInteger(range[1])
        || range[0] > range[1]) {
        fail("Every source needs id, title and lessonRange [first, last].");
        continue;
      }
      if (sources.has(source.id)) {
        fail(`Duplicate source id: ${source.id}.`);
      }
      sources.set(source.id, source);
    }
  }

  if (!Array.isArray(catalog.lessons) || catalog.lessons.length !== MAX_LESSON) {
    fail(`lessons must list every lesson from ${MIN_LESSON} to ${MAX_LESSON} exactly once.`);
    return problems;
  }

  const topicIds = new Set();
  const lastStartPage = new Map();
  catalog.lessons.forEach((lesson, index) => {
    const label = `Lesson ${index + MIN_LESSON}`;
    if (!isPlainObject(lesson)) {
      fail(`${label} must be an object.`);
      return;
    }
    const lessonKey = unknownKey(lesson, LESSON_KEYS);
    if (lessonKey) {
      fail(`${label}: unknown field ${lessonKey}.`);
    }
    if (lesson.lessonNumber !== index + MIN_LESSON) {
      fail(`${label}: lessons must be in order, found lessonNumber ${lesson.lessonNumber}.`);
    }
    if (!LESSON_STATUSES.includes(lesson.status)) {
      fail(`${label}: status must be one of ${LESSON_STATUSES.join(", ")}.`);
    }
    const topics = Array.isArray(lesson.topics) ? lesson.topics : null;
    if (!topics) {
      fail(`${label}: topics must be a list.`);
      return;
    }

    if (lesson.status === "pending") {
      if (topics.length > 0 || lesson.source !== undefined) {
        fail(`${label}: a pending lesson must have no topics and no source.`);
      }
      return;
    }

    const source = lesson.source;
    if (!isPlainObject(source)) {
      fail(`${label}: a verified lesson needs a source reference.`);
    } else {
      const sourceKey = unknownKey(source, SOURCE_REF_KEYS);
      if (sourceKey) {
        fail(`${label}: unknown source field ${sourceKey}.`);
      }
      const registered = sources.get(source.sourceId);
      if (!registered) {
        fail(`${label}: unknown sourceId ${source.sourceId}.`);
      } else if (lesson.lessonNumber < registered.lessonRange[0] || lesson.lessonNumber > registered.lessonRange[1]) {
        fail(`${label}: source ${source.sourceId} does not cover this lesson.`);
      }
      if (!isPositiveInteger(source.contentsPdfPage) || !isPositiveInteger(source.lessonStartPrintedPage)) {
        fail(`${label}: source pages must be positive whole numbers.`);
      } else if (registered) {
        const previous = lastStartPage.get(source.sourceId);
        if (previous !== undefined && source.lessonStartPrintedPage <= previous) {
          fail(`${label}: lesson start pages must increase within a source.`);
        }
        lastStartPage.set(source.sourceId, source.lessonStartPrintedPage);
      }
    }
    if (topics.length === 0 || topics.length > MAX_TOPICS_PER_LESSON) {
      fail(`${label}: a verified lesson needs 1 to ${MAX_TOPICS_PER_LESSON} topics.`);
    }

    const usedItems = new Set();
    const lessonTopicIds = new Set(topics.map((topic) => (isPlainObject(topic) ? topic.id : null)));
    for (const topic of topics) {
      if (!isPlainObject(topic)) {
        fail(`${label}: every topic must be an object.`);
        continue;
      }
      const where = `${label} topic ${topic.id}`;
      const topicKey = unknownKey(topic, TOPIC_KEYS);
      if (topicKey) {
        fail(`${where}: unknown field ${topicKey}.`);
      }
      const idMatch = typeof topic.id === "string" ? TOPIC_ID_PATTERN.exec(topic.id) : null;
      if (!idMatch || Number(idMatch[1]) !== lesson.lessonNumber) {
        fail(`${where}: id must look like mn-${lesson.lessonNumber}-<slug>.`);
      } else if (topicIds.has(topic.id)) {
        fail(`${where}: duplicate topic id.`);
      } else {
        topicIds.add(topic.id);
      }
      if (topic.ja !== undefined && (!isBoundedText(topic.ja, MAX_LABEL_CHARS) || !JAPANESE_CHARS.test(topic.ja))) {
        fail(`${where}: ja must be a short label containing Japanese text (omit it for Russian-only headings).`);
      }
      if (!isBoundedText(topic.ru, MAX_LABEL_CHARS)) {
        fail(`${where}: ru label is required and must be short.`);
      }
      if (!TOPIC_KINDS.includes(topic.kind)) {
        fail(`${where}: kind must be one of ${TOPIC_KINDS.join(", ")}.`);
      }
      if (!Array.isArray(topic.tocItems) || topic.tocItems.length === 0 || !topic.tocItems.every(isPositiveInteger)) {
        fail(`${where}: tocItems must list the book's item numbers.`);
      } else {
        for (const item of topic.tocItems) {
          if (usedItems.has(item)) {
            fail(`${where}: book item ${item} is claimed by more than one topic.`);
          }
          usedItems.add(item);
        }
      }
      if (!VERIFICATION_LEVELS.includes(topic.verification)) {
        fail(`${where}: verification must be one of ${VERIFICATION_LEVELS.join(", ")}.`);
      } else if ((topic.verification === "grammar_page") !== (topic.grammarPdfPage !== undefined)) {
        fail(`${where}: grammarPdfPage is required for, and only for, grammar_page verification.`);
      }
      if (topic.grammarPdfPage !== undefined && !isPositiveInteger(topic.grammarPdfPage)) {
        fail(`${where}: grammarPdfPage must be a positive whole number.`);
      }
      if (topic.hint !== undefined && !isBoundedText(topic.hint, MAX_HINT_CHARS)) {
        fail(`${where}: hint must be short text.`);
      }
      if (topic.aliases !== undefined
        && (!Array.isArray(topic.aliases) || !topic.aliases.every((alias) => isBoundedText(alias, MAX_LABEL_CHARS)))) {
        fail(`${where}: aliases must be a list of short labels.`);
      }
      if (topic.relatedTopicIds !== undefined
        && (!Array.isArray(topic.relatedTopicIds)
          || !topic.relatedTopicIds.every((id) => id !== topic.id && lessonTopicIds.has(id)))) {
        fail(`${where}: relatedTopicIds must name other topics of the same lesson.`);
      }
    }
    // A verified lesson accounts for the whole numbered list: no skipped heading.
    for (let item = 1; item <= usedItems.size; item += 1) {
      if (!usedItems.has(item)) {
        fail(`${label}: book items must be numbered 1..${usedItems.size} without gaps (missing ${item}).`);
        break;
      }
    }
  });

  return problems;
}

// Decorated, immutable lookups built once from a validated catalog.
function indexCatalog(catalog) {
  const topicsById = new Map();
  for (const lesson of catalog.lessons) {
    for (const topic of lesson.topics) {
      topicsById.set(topic.id, { ...topic, lessonNumber: lesson.lessonNumber, order: topicsById.size });
    }
  }
  return {
    catalog,
    topicsById,
    getTopic: (id) => topicsById.get(id) || null,
    getLesson: (number) => catalog.lessons[number - MIN_LESSON] || null
  };
}

// Reads and validates a catalog file. Throws with every problem listed, so a bad
// edit to the JSON fails loudly instead of serving a partial curriculum.
function loadMinnaCatalog(filePath) {
  const target = filePath || DEFAULT_CATALOG_PATH;
  const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
  const problems = validateMinnaCatalog(parsed);
  if (problems.length > 0) {
    throw new Error(`Invalid Minna catalog (${target}):\n- ${problems.join("\n- ")}`);
  }
  return indexCatalog(parsed);
}

let cached = null;
function getMinnaCatalog() {
  if (!cached) {
    cached = loadMinnaCatalog();
  }
  return cached;
}

module.exports = {
  CATALOG_SCHEMA_VERSION,
  CATALOG_COURSE_ID,
  MIN_LESSON,
  MAX_LESSON,
  TOPIC_KINDS,
  DEFAULT_CATALOG_PATH,
  validateMinnaCatalog,
  indexCatalog,
  loadMinnaCatalog,
  getMinnaCatalog
};
