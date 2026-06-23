"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const Ajv = require("ajv");

const CORPUS_SCHEMA_VERSION = "phase6_evaluation_corpus_v1";
const ALLOWED_PRACTICE_FORMATS = Object.freeze([
  "auto",
  "dialogue_practice",
  "progressive_sentence_drill",
  "vocabulary_drill",
  "transformation_drill"
]);
const ALLOWED_DURATIONS = Object.freeze([180, 300, 420]);
const MIME_BY_EXT = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif"
});

function loadSchema() {
  const schemaPath = path.join(__dirname, "..", "corpus", "phase6-baseline.schema.json");
  return JSON.parse(fs.readFileSync(schemaPath, "utf8"));
}

// Resolve a corpus-relative image path. Paths are resolved relative to the
// corpus file directory; the canonical private-assets folder is also supported
// because the baseline corpus references it via a relative `../private-assets`
// prefix. Returns an absolute path.
function resolveImagePath(corpusDir, relativePath) {
  return path.resolve(corpusDir, relativePath);
}

function mimeTypeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

function sha256OfBuffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// Build image metadata + a canonical data URL from an on-disk image. The raw
// bytes / base64 are returned separately so callers can decide what to persist:
// the metadata (name, mimeType, byteLength, sha256) is request-summary safe,
// while the dataUrl is only used to build the live request and is never written
// into request-summary.json.
function buildImageDescriptor(absolutePath) {
  const buffer = fs.readFileSync(absolutePath);
  const mimeType = mimeTypeForPath(absolutePath);
  const base64 = buffer.toString("base64");
  return {
    name: path.basename(absolutePath),
    absolutePath,
    mimeType,
    byteLength: buffer.length,
    sha256: sha256OfBuffer(buffer),
    dataUrl: `data:${mimeType};base64,${base64}`
  };
}

function validateSemantics(corpus, corpusDir) {
  const errors = [];
  const seenIds = new Set();

  const cases = Array.isArray(corpus.cases) ? corpus.cases : [];
  for (const testCase of cases) {
    const id = testCase && testCase.id;
    if (typeof id === "string") {
      if (seenIds.has(id)) {
        errors.push(`Duplicate case id: ${id}`);
      }
      seenIds.add(id);
    }

    const enabled = testCase.enabled !== false;
    const practiceFormat = testCase.practiceFormat;
    if (!ALLOWED_PRACTICE_FORMATS.includes(practiceFormat)) {
      errors.push(`Case ${id}: invalid practiceFormat "${practiceFormat}".`);
    }

    const targetDurationSec = typeof testCase.targetDurationSec === "number"
      ? testCase.targetDurationSec
      : (corpus.defaults && corpus.defaults.targetDurationSec) || 300;
    if (!ALLOWED_DURATIONS.includes(targetDurationSec)) {
      errors.push(`Case ${id}: targetDurationSec must be one of 180, 300, 420.`);
    }

    const repetitions = typeof testCase.repetitions === "number"
      ? testCase.repetitions
      : (corpus.defaults && corpus.defaults.repetitions) || 1;
    if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 5) {
      errors.push(`Case ${id}: repetitions must be an integer from 1 to 5.`);
    }

    const input = (testCase.input && typeof testCase.input === "object") ? testCase.input : {};
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const imagePaths = Array.isArray(input.imagePaths) ? input.imagePaths : [];
    if (!text && imagePaths.length === 0) {
      errors.push(`Case ${id}: input must provide text and/or imagePaths.`);
    }

    // Missing images in an ENABLED case are corpus validation errors. Disabled
    // image cases may reference absent private assets (reported as disabled,
    // not failed) and are not validated for file existence here.
    if (enabled) {
      for (const relativePath of imagePaths) {
        const absolutePath = resolveImagePath(corpusDir, relativePath);
        if (!fs.existsSync(absolutePath)) {
          errors.push(`Case ${id}: enabled case references a missing image "${relativePath}".`);
        }
      }
    }

    // The finalized Transformation Drill generator requires EXACTLY ONE source
    // image. An explicit, enabled `transformation_drill` case must therefore
    // supply exactly one image: text-only and multiple-image cases are rejected
    // during dry-run validation. (Multiple-image coverage must use Auto or a
    // planner-only case, never an explicit Transformation Drill case.)
    if (enabled && practiceFormat === "transformation_drill") {
      if (imagePaths.length === 0) {
        errors.push(
          `Case ${id}: explicit transformation_drill requires exactly one image; ` +
          `text-only transformation cases are not supported by the finalized generator.`
        );
      } else if (imagePaths.length > 1) {
        errors.push(
          `Case ${id}: explicit transformation_drill requires exactly one image, ` +
          `but ${imagePaths.length} were provided. Use Auto or a planner-only case for multi-image coverage.`
        );
      }
    }
  }

  return errors;
}

// Load and validate a corpus file. Returns:
//   { ok, corpus, corpusDir, cases, errors }
// where `cases` is the normalized list (defaults applied) for ENABLED cases.
function loadCorpus(corpusPath) {
  const absoluteCorpusPath = path.resolve(corpusPath);
  if (!fs.existsSync(absoluteCorpusPath)) {
    return { ok: false, errors: [`Corpus file not found: ${corpusPath}`] };
  }

  const corpusDir = path.dirname(absoluteCorpusPath);
  let corpus;
  try {
    corpus = JSON.parse(fs.readFileSync(absoluteCorpusPath, "utf8"));
  } catch (error) {
    return { ok: false, errors: [`Corpus file is not valid JSON: ${error.message}`] };
  }

  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(loadSchema());
  if (!validate(corpus)) {
    const errors = (validate.errors || []).map(
      (err) => `${err.instancePath || "(root)"} ${err.message}`
    );
    return { ok: false, errors };
  }

  const semanticErrors = validateSemantics(corpus, corpusDir);
  if (semanticErrors.length > 0) {
    return { ok: false, errors: semanticErrors };
  }

  return {
    ok: true,
    corpus,
    corpusDir,
    corpusPath: absoluteCorpusPath,
    errors: []
  };
}

// Normalize a single case with defaults applied. Does NOT read image bytes.
function normalizeCase(corpus, testCase) {
  const defaults = (corpus.defaults && typeof corpus.defaults === "object") ? corpus.defaults : {};
  const input = (testCase.input && typeof testCase.input === "object") ? testCase.input : {};
  return {
    id: testCase.id,
    title: testCase.title,
    enabled: testCase.enabled !== false,
    disabledReason: typeof testCase.disabledReason === "string" ? testCase.disabledReason : null,
    tags: Array.isArray(testCase.tags) ? testCase.tags.slice() : [],
    text: typeof input.text === "string" ? input.text : "",
    imagePaths: Array.isArray(input.imagePaths) ? input.imagePaths.slice() : [],
    practiceFormat: testCase.practiceFormat,
    targetDurationSec: typeof testCase.targetDurationSec === "number"
      ? testCase.targetDurationSec
      : (typeof defaults.targetDurationSec === "number" ? defaults.targetDurationSec : 300),
    repetitions: typeof testCase.repetitions === "number"
      ? testCase.repetitions
      : (typeof defaults.repetitions === "number" ? defaults.repetitions : 1),
    expectations: (testCase.expectations && typeof testCase.expectations === "object")
      ? testCase.expectations
      : {}
  };
}

module.exports = {
  CORPUS_SCHEMA_VERSION,
  ALLOWED_PRACTICE_FORMATS,
  ALLOWED_DURATIONS,
  loadCorpus,
  normalizeCase,
  resolveImagePath,
  buildImageDescriptor,
  mimeTypeForPath,
  sha256OfBuffer
};
