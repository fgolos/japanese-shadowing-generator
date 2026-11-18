"use strict";

// grammar_profile_v1 contract.
//
// A grammar profile is a structured SEMANTIC analysis of the grammar a learner
// asked to practise. It is intentionally generic: it never encodes a particular
// construction, a particular number of targets, or a particular Japanese form.
// Runtime code may read ids, counts, and the bounded focusKind routing hint, but
// it must never branch on the semantic meaning of a target id or on a literal
// Japanese pattern.
//
// The profile is NOT an audio script. It contains no pauses, voices, sections,
// repeated passes, or step ordering.

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");

const GRAMMAR_PROFILE_SCHEMA_VERSION = "grammar_profile_v1";

// Bounded routing hints. Code may use these to choose between generic
// strategies; it must never map them onto a specific grammar topic.
const GRAMMAR_FOCUS_KINDS = Object.freeze([
  "single_pattern",
  "contrast_set",
  "transformation_system",
  "contextual_choice",
  "mixed"
]);

// The single canonical relationship vocabulary. The JSON Schema enum, the
// analyzer prompt, the validator and the documentation are all derived from
// this list so they can never drift apart.
const GRAMMAR_RELATIONSHIP_KINDS = Object.freeze([
  "contrast",
  "variation",
  "transformation",
  "prerequisite",
  "equivalence",
  "related"
]);

// The complete allow-list of generic exercise primitives. Every drill in a
// guided grammar lesson must declare exactly one of these.
const EXERCISE_PRIMITIVES = Object.freeze([
  "model",
  "recognize",
  "produce",
  "transform",
  "compare",
  "classify"
]);

const EXERCISE_PRIMITIVE_SET = new Set(EXERCISE_PRIMITIVES);

// Documented pedagogical bound. One lesson can meaningfully introduce, drill,
// contrast, and quiz at most this many targets while remaining hands-free and
// within a normal episode duration. A broader request must be narrowed by the
// analyzer and the narrowing must be reported as a warning; it is never
// silently truncated by the runtime.
const MAX_PROFILE_TARGETS = 6;

const GRAMMAR_PROFILE_ERROR_CODES = Object.freeze({
  GRAMMAR_PROFILE_INVALID: "GRAMMAR_PROFILE_INVALID"
});

const schemaPath = path.join(__dirname, "schema", "grammar-profile-v1.schema.json");
const grammarProfileSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateSchema = ajv.compile(grammarProfileSchema);

const CYRILLIC_RE = /[\u0400-\u04FF]/;
const LATIN_RE = /[A-Za-z]/;
const JAPANESE_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/;

function containsCyrillic(text) {
  return CYRILLIC_RE.test(String(text || ""));
}

function containsLatinLetters(text) {
  return LATIN_RE.test(String(text || ""));
}

function containsJapaneseCharacters(text) {
  return JAPANESE_RE.test(String(text || ""));
}

// Russian analytic text must actually be Russian: it must carry Cyrillic.
// Non-spoken analytic fields may still cite a textbook or romanization. The
// smaller set of fields routed to narrator_ru is checked more strictly below.
function checkRussianField(value, pointer, diagnostics) {
  const text = String(value || "");
  if (!containsCyrillic(text)) {
    diagnostics.push(`${pointer} must contain Russian text`);
  }
}

// These profile fields are spoken by narrator_ru. Keep them Russian-only so a
// textbook name, an option label, or a Japanese pattern is never routed to the
// wrong voice. Japanese forms belong in patternJa/variationsJa and are spoken
// by a Japanese role in lesson-content segments.
function checkSpokenRussianField(value, pointer, diagnostics) {
  checkRussianField(value, pointer, diagnostics);
  const text = String(value || "");
  if (containsLatinLetters(text)) {
    diagnostics.push(`${pointer} is spoken and must not contain Latin or English text`);
  }
  if (containsJapaneseCharacters(text)) {
    diagnostics.push(`${pointer} is spoken and must not contain Japanese text`);
  }
}

function validateGrammarProfile(profile) {
  const ok = validateSchema(profile);
  if (!ok) {
    return {
      valid: false,
      errorCodes: [GRAMMAR_PROFILE_ERROR_CODES.GRAMMAR_PROFILE_INVALID],
      diagnostics: (validateSchema.errors || []).map((err) => `${err.instancePath || "/"} ${err.message}`)
    };
  }

  const diagnostics = [];
  const targets = Array.isArray(profile.targets) ? profile.targets : [];

  if (targets.length > MAX_PROFILE_TARGETS) {
    diagnostics.push(`/targets must not exceed ${MAX_PROFILE_TARGETS} targets for one lesson`);
  }

  checkRussianField(profile.titleRu, "/titleRu", diagnostics);
  if (containsLatinLetters(profile.titleRu)) {
    diagnostics.push("/titleRu must not contain Latin or English text");
  }
  checkSpokenRussianField(profile.scopeRu, "/scopeRu", diagnostics);

  const seenIds = new Set();
  targets.forEach((target, index) => {
    const id = String((target && target.id) || "");
    if (seenIds.has(id)) {
      diagnostics.push(`/targets/${index}/id must be unique`);
    }
    seenIds.add(id);
    checkSpokenRussianField(target.labelRu, `/targets/${index}/labelRu`, diagnostics);
    checkSpokenRussianField(target.meaningRu, `/targets/${index}/meaningRu`, diagnostics);
    if (typeof target.usageRu === "string") {
      checkSpokenRussianField(target.usageRu, `/targets/${index}/usageRu`, diagnostics);
    }
    if (typeof target.formationRu === "string") {
      checkRussianField(target.formationRu, `/targets/${index}/formationRu`, diagnostics);
    }
    if (!containsJapaneseCharacters(target.patternJa)) {
      diagnostics.push(`/targets/${index}/patternJa must contain Japanese characters`);
    }
  });

  const relationships = Array.isArray(profile.relationships) ? profile.relationships : [];
  relationships.forEach((relationship, index) => {
    checkRussianField(relationship.explanationRu, `/relationships/${index}/explanationRu`, diagnostics);
    const ids = Array.isArray(relationship.targetIds) ? relationship.targetIds : [];
    ids.forEach((id, idIndex) => {
      if (!seenIds.has(String(id))) {
        diagnostics.push(`/relationships/${index}/targetIds/${idIndex} must reference a declared target id (received ${ids[idIndex]})`);
      }
    });
  });

  const commonErrors = Array.isArray(profile.commonErrors) ? profile.commonErrors : [];
  commonErrors.forEach((entry, index) => {
    checkRussianField(entry.descriptionRu, `/commonErrors/${index}/descriptionRu`, diagnostics);
    if (typeof entry.correctionRu === "string") {
      checkRussianField(entry.correctionRu, `/commonErrors/${index}/correctionRu`, diagnostics);
    }
  });

  if (diagnostics.length > 0) {
    return {
      valid: false,
      errorCodes: [GRAMMAR_PROFILE_ERROR_CODES.GRAMMAR_PROFILE_INVALID],
      diagnostics
    };
  }

  return { valid: true, errorCodes: [], diagnostics: [] };
}

// Ordered target ids. This is the only ordering runtime code may rely on; it is
// positional, never semantic.
function listTargetIds(profile) {
  const targets = Array.isArray(profile && profile.targets) ? profile.targets : [];
  return targets.map((target) => String((target && target.id) || "")).filter(Boolean);
}

function getTargetById(profile, targetId) {
  const targets = Array.isArray(profile && profile.targets) ? profile.targets : [];
  return targets.find((target) => target && target.id === targetId) || null;
}

module.exports = {
  GRAMMAR_PROFILE_SCHEMA_VERSION,
  GRAMMAR_FOCUS_KINDS,
  GRAMMAR_RELATIONSHIP_KINDS,
  EXERCISE_PRIMITIVES,
  EXERCISE_PRIMITIVE_SET,
  MAX_PROFILE_TARGETS,
  GRAMMAR_PROFILE_ERROR_CODES,
  grammarProfileSchema,
  validateGrammarProfile,
  listTargetIds,
  getTargetById,
  containsCyrillic,
  containsLatinLetters,
  containsJapaneseCharacters
};
