"use strict";

// Centralized grounding capability / policy module.
//
// PURPOSE
// Grounding mode is chosen by the episode planner and validated at the plan and
// planned-generation-input contracts. This module is the single authority that
// decides, per enabled practice format, WHICH grounding modes are supported and
// WHAT must be true before generation may proceed under a given mode. The
// generation pipeline consults this module as a fail-closed gate BEFORE any
// provider call.
//
// HARD DESIGN CONSTRAINTS:
// - This module describes capabilities and enforces structural grounding
//   invariants only. It NEVER inspects user topic text, language, keywords,
//   prefixes, or any lexical signal to infer or reselect a grounding mode.
// - The planner-selected, contract-validated mode is authoritative. This module
//   never downgrades, upgrades, or rewrites the mode. It either permits the
//   supplied mode or fails closed with a stable incompatibility code.
// - It returns only safe, bounded diagnostics: the effective mode string and
//   integer provenance counts. It never echoes supplied source text, examples,
//   dialogue turns, grammar examples, image data, or planner prose.

const {
  GROUNDING_MODES,
  MATERIAL_KEYS,
  VOCABULARY_ITEM_ORIGINS,
  VOCABULARY_ITEM_ORIGIN_SET
} = require("./episodePlanContract");

const GROUNDING_MODE_SET = new Set(Object.values(GROUNDING_MODES));

// Stable, sanitized error codes. These are the only grounding-enforcement codes
// the pipeline surfaces; none contains supplied content.
const GROUNDING_POLICY_ERROR_CODES = Object.freeze({
  GROUNDING_MODE_MISSING: "GROUNDING_MODE_MISSING",
  GROUNDING_MODE_INVALID: "GROUNDING_MODE_INVALID",
  GROUNDING_CAPABILITY_UNKNOWN_FORMAT: "GROUNDING_CAPABILITY_UNKNOWN_FORMAT",
  GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT: "GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT",
  GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY: "GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY",
  GROUNDING_SOURCE_BOUND_MISSING_SOURCE_ITEMS: "GROUNDING_SOURCE_BOUND_MISSING_SOURCE_ITEMS",
  // Vocabulary provenance origin failures. The origin is an explicit enum on the
  // planned generator input; the gate fails closed on an unknown origin or an
  // origin that is incompatible with the selected grounding mode BEFORE any
  // vocabulary provider or reviewer runs.
  GROUNDING_VOCABULARY_ORIGIN_INVALID: "GROUNDING_VOCABULARY_ORIGIN_INVALID",
  GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH: "GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH"
});

// Per-format grounding capability descriptors. Keyed by a stable capability key.
// Each descriptor declares:
// - supportedModes:                grounding modes the format may run under.
// - sourceBoundRequiresSourceItems: whether source_bound demands authoritative
//                                   supplied source items to exist.
// - generatedContentPermitted:     per-mode whether generated supporting
//                                   material may accompany the request.
// - exactSourcePreservationRequired: whether the format must preserve supplied
//                                   source items exactly under source_bound.
// - sourceItemSignal:              which caller-provided signal proves that
//                                   authoritative source items are present. Only
//                                   declared for formats that actually support
//                                   source_bound; topic_inspired-only formats
//                                   never consult a source-item signal.
//
// TRUTHFULNESS RULE (Stage B1):
// A mode is listed in supportedModes ONLY when the downstream generation
// contract can actually enforce that mode's provenance guarantees today.
// source_plus_generated is NOT listed for any format because no format yet
// emits a complete per-output supplied/generated provenance contract. Progressive
// and dialogue list ONLY topic_inspired because no structured authoritative
// supplied-sentence / supplied-dialogue contract exists yet. Declaring an
// unsupported mode here would let the gate pass a request the generators cannot
// honor, so the matrix stays conservative until the contracts exist.
const GROUNDING_CAPABILITIES = Object.freeze({
  transformation_drill: Object.freeze({
    supportedModes: Object.freeze([
      GROUNDING_MODES.SOURCE_BOUND,
      GROUNDING_MODES.TOPIC_INSPIRED
    ]),
    sourceBoundRequiresSourceItems: true,
    exactSourcePreservationRequired: true,
    generatedContentPermitted: Object.freeze({
      [GROUNDING_MODES.SOURCE_BOUND]: false,
      [GROUNDING_MODES.TOPIC_INSPIRED]: true
    }),
    sourceItemSignal: "hasSourceImage"
  }),
  vocabulary_drill: Object.freeze({
    supportedModes: Object.freeze([
      GROUNDING_MODES.SOURCE_BOUND,
      GROUNDING_MODES.TOPIC_INSPIRED
    ]),
    sourceBoundRequiresSourceItems: true,
    exactSourcePreservationRequired: true,
    generatedContentPermitted: Object.freeze({
      [GROUNDING_MODES.SOURCE_BOUND]: false,
      [GROUNDING_MODES.TOPIC_INSPIRED]: true
    }),
    sourceItemSignal: "suppliedVocabularyItemCount"
  }),
  progressive_grammar_drill: Object.freeze({
    // topic_inspired only: no structured authoritative supplied-sentence
    // contract exists, so source_bound and source_plus_generated cannot be
    // honored by the generator and must not be advertised as supported. Because
    // source_bound is unsupported, no source-item signal is ever consulted.
    supportedModes: Object.freeze([GROUNDING_MODES.TOPIC_INSPIRED]),
    sourceBoundRequiresSourceItems: true,
    exactSourcePreservationRequired: false,
    generatedContentPermitted: Object.freeze({
      [GROUNDING_MODES.TOPIC_INSPIRED]: true
    })
  }),
  guided_grammar_lesson: Object.freeze({
    // topic_inspired only: supplied source material is summarized into the
    // grammar profile by the analyzer, never preserved verbatim, so source_bound
    // cannot be honored and must not be advertised as supported.
    supportedModes: Object.freeze([GROUNDING_MODES.TOPIC_INSPIRED]),
    sourceBoundRequiresSourceItems: true,
    exactSourcePreservationRequired: false,
    generatedContentPermitted: Object.freeze({
      [GROUNDING_MODES.TOPIC_INSPIRED]: true
    })
  }),
  active_production_drill: Object.freeze({
    // topic_inspired only: the drill writes its own cue/model pairs. Supplied
    // sentences, images or textbook items are not preserved verbatim, so
    // source_bound cannot be honored and must not be advertised as supported.
    supportedModes: Object.freeze([GROUNDING_MODES.TOPIC_INSPIRED]),
    sourceBoundRequiresSourceItems: true,
    exactSourcePreservationRequired: false,
    generatedContentPermitted: Object.freeze({
      [GROUNDING_MODES.TOPIC_INSPIRED]: true
    })
  }),
  dialogue_practice: Object.freeze({
    // topic_inspired only: no structured authoritative supplied-dialogue
    // contract exists yet. Because source_bound is unsupported, no source-item
    // signal is ever consulted.
    supportedModes: Object.freeze([GROUNDING_MODES.TOPIC_INSPIRED]),
    sourceBoundRequiresSourceItems: true,
    exactSourcePreservationRequired: false,
    generatedContentPermitted: Object.freeze({
      [GROUNDING_MODES.TOPIC_INSPIRED]: true
    })
  }),
  own_text_memorization: Object.freeze({
    supportedModes: Object.freeze([GROUNDING_MODES.SOURCE_BOUND]),
    sourceBoundRequiresSourceItems: true,
    exactSourcePreservationRequired: true,
    generatedContentPermitted: Object.freeze({
      [GROUNDING_MODES.SOURCE_BOUND]: false
    }),
    sourceItemSignal: "hasOwnTextSource"
  })
});

// Both transformation canonical types share one capability descriptor.
const CANONICAL_TYPE_TO_CAPABILITY_KEY = Object.freeze({
  transformation_drill: "transformation_drill",
  textbook_exercise_drill: "transformation_drill",
  progressive_grammar_drill: "progressive_grammar_drill",
  dialogue_practice: "dialogue_practice",
  vocabulary_drill: "vocabulary_drill",
  guided_grammar_lesson: "guided_grammar_lesson",
  active_production_drill: "active_production_drill",
  own_text_memorization: "own_text_memorization"
});

function resolveCapabilityKey(canonicalEpisodeType) {
  if (typeof canonicalEpisodeType !== "string") {
    return null;
  }
  return CANONICAL_TYPE_TO_CAPABILITY_KEY[canonicalEpisodeType.trim()] || null;
}

function getGroundingCapability(canonicalEpisodeType) {
  const key = resolveCapabilityKey(canonicalEpisodeType);
  return key ? GROUNDING_CAPABILITIES[key] : null;
}

// Return the ordered list of grounding modes actually supported for a canonical
// episode type. Empty array for unknown types. This is the single authority the
// planner prompt reads so it never advertises an unsupported combination.
function getSupportedGroundingModes(canonicalEpisodeType) {
  const capability = getGroundingCapability(canonicalEpisodeType);
  return capability ? capability.supportedModes.slice() : [];
}

// Count non-empty string entries across the standard material containers. The
// count is the ONLY thing derived from the container; no content is read out.
function countMaterialItems(container) {
  if (!container || typeof container !== "object") {
    return 0;
  }
  let total = 0;
  for (const key of MATERIAL_KEYS) {
    const list = container[key];
    if (Array.isArray(list)) {
      for (const entry of list) {
        if (typeof entry === "string" && entry.trim().length > 0) {
          total += 1;
        }
      }
    }
  }
  return total;
}

// Decide whether authoritative supplied source items exist for a format, using
// ONLY the caller-provided execution signals. Never inspects content. Only the
// formats that actually support source_bound (transformation, vocabulary) can
// reach this check; progressive and dialogue are topic_inspired-only, so their
// generic observedMaterial.examples strings are never consulted and are never
// treated as authoritative supplied sentence pairs or dialogue turns.
function hasAuthoritativeSourceItems(capabilityKey, signals) {
  const safeSignals = signals && typeof signals === "object" ? signals : {};
  switch (capabilityKey) {
    case "transformation_drill":
      return safeSignals.hasSourceImage === true;
    case "vocabulary_drill":
      return Number(safeSignals.suppliedVocabularyItemCount) > 0;
    case "own_text_memorization":
      return safeSignals.hasOwnTextSource === true;
    default:
      return false;
  }
}

function buildDiagnostics(mode, suppliedSourceItemCount, generatedItemCount) {
  return [
    `grounding_mode=${mode}`,
    `grounding_supplied_source_items=${suppliedSourceItemCount}`,
    `grounding_generated_items=${generatedItemCount}`,
    "grounding_enforced=true"
  ];
}

// Fail-closed grounding enforcement gate. Called BEFORE any provider call.
//
// params:
//   canonicalEpisodeType: canonical episode type the service will run.
//   grounding:            { mode, observedMaterial, generatedSupportingMaterial }
//                         (the planner-selected, contract-validated block).
//   signals:              per-format execution signals proving whether
//                         authoritative supplied source items are present:
//                         { hasSourceImage, suppliedVocabularyItemCount,
//                           vocabularyItemCount, vocabularyItemOrigin }.
//                         vocabularyItemOrigin is the explicit vocabulary
//                         provenance enum used to validate mode/origin
//                         compatibility. vocabularyItemCount is the aligned count
//                         of vocabulary items the generator consumes; the gate
//                         derives BOTH vocabulary provenance counts from the
//                         origin and this count, never from generic generated
//                         material arrays, so unrelated grammar points, examples,
//                         and instructions are never folded into the count.
//
// returns on success: { ok:true, effectiveMode, provenanceCounts, diagnostics }
// returns on failure: { ok:false, errorCode, effectiveMode, diagnostics }
function enforceGrounding(params) {
  const input = params && typeof params === "object" ? params : {};
  const grounding = input.grounding && typeof input.grounding === "object" ? input.grounding : {};
  const mode = typeof grounding.mode === "string" ? grounding.mode.trim() : "";
  const observedMaterial = grounding.observedMaterial;
  const generatedSupportingMaterial = grounding.generatedSupportingMaterial;

  const failDiagnostics = ["grounding_enforced=true"];

  if (!mode) {
    return {
      ok: false,
      errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_MISSING,
      effectiveMode: null,
      diagnostics: failDiagnostics
    };
  }
  if (!GROUNDING_MODE_SET.has(mode)) {
    return {
      ok: false,
      errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_INVALID,
      effectiveMode: null,
      diagnostics: failDiagnostics
    };
  }

  const capabilityKey = resolveCapabilityKey(input.canonicalEpisodeType);
  const capability = capabilityKey ? GROUNDING_CAPABILITIES[capabilityKey] : null;
  if (!capability) {
    return {
      ok: false,
      errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_CAPABILITY_UNKNOWN_FORMAT,
      effectiveMode: mode,
      diagnostics: failDiagnostics
    };
  }

  if (!capability.supportedModes.includes(mode)) {
    return {
      ok: false,
      errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_MODE_UNSUPPORTED_FOR_FORMAT,
      effectiveMode: mode,
      diagnostics: failDiagnostics
    };
  }

  // Vocabulary provenance origin / mode compatibility. When the vocabulary
  // planned input carries an explicit origin (always true on the real planned
  // path), the gate fails closed on an unknown origin or an impossible
  // mode/origin combination BEFORE any vocabulary provider or reviewer runs:
  //   source_bound   requires supplied_source;
  //   topic_inspired requires generated_supporting or free_topic.
  // Lower-level direct callers that omit the origin keep the count-based
  // behavior unchanged.
  if (capabilityKey === "vocabulary_drill") {
    const origin = input.signals && typeof input.signals === "object"
      ? input.signals.vocabularyItemOrigin
      : undefined;
    if (origin !== undefined && origin !== null) {
      if (!VOCABULARY_ITEM_ORIGIN_SET.has(origin)) {
        return {
          ok: false,
          errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_INVALID,
          effectiveMode: mode,
          diagnostics: failDiagnostics
        };
      }
      const originCompatible = mode === GROUNDING_MODES.SOURCE_BOUND
        ? origin === VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE
        : (origin === VOCABULARY_ITEM_ORIGINS.GENERATED_SUPPORTING
          || origin === VOCABULARY_ITEM_ORIGINS.FREE_TOPIC);
      if (!originCompatible) {
        return {
          ok: false,
          errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_VOCABULARY_ORIGIN_MODE_MISMATCH,
          effectiveMode: mode,
          diagnostics: failDiagnostics
        };
      }
    }
  }

  // Provenance counts. For non-vocabulary formats the counts are derived from the
  // generic material containers. For vocabulary the counts are derived SOLELY from
  // the explicit origin and the aligned vocabulary item count the vocabulary
  // generator actually consumes — NEVER from countMaterialItems, which would fold
  // unrelated generated grammar points, examples, and instructions into the
  // vocabulary provenance count (over-counting the true item count).
  let suppliedSourceItemTotal;
  let generatedItemTotal;
  if (capabilityKey === "vocabulary_drill") {
    const signals = input.signals && typeof input.signals === "object" ? input.signals : {};
    const origin = signals.vocabularyItemOrigin;
    const vocabularyItemCount = Math.max(0, Number(signals.vocabularyItemCount) || 0);
    const suppliedVocabularyItemCount = Math.max(
      0,
      Number(signals.suppliedVocabularyItemCount) || 0
    );
    if (origin === VOCABULARY_ITEM_ORIGINS.SUPPLIED_SOURCE) {
      // Manual supplied list: every item is an authoritative supplied source
      // item; nothing is generated. The supplied total is the count of authoritative
      // supplied items, NEVER a count of generic material arrays.
      suppliedSourceItemTotal = suppliedVocabularyItemCount;
      generatedItemTotal = 0;
    } else if (origin === VOCABULARY_ITEM_ORIGINS.GENERATED_SUPPORTING) {
      // Planner-generated supporting vocabulary: every item is generated; none is
      // an authoritative supplied source item. The generated total is the aligned
      // vocabulary item count the generator consumes, NOT countMaterialItems, which
      // would fold unrelated generated grammar points, examples, and instructions
      // into the vocabulary provenance count (over-counting the true item count).
      suppliedSourceItemTotal = 0;
      generatedItemTotal = vocabularyItemCount;
    } else if (origin === VOCABULARY_ITEM_ORIGINS.FREE_TOPIC) {
      // free_topic: the generator invents vocabulary from the topic alone,
      // consuming neither supplied nor pre-generated vocabulary items.
      suppliedSourceItemTotal = 0;
      generatedItemTotal = 0;
    } else {
      // Origin omitted (legacy / lower-level callers that predate the explicit
      // vocabulary origin signal): preserve the legacy count-based gate derived
      // from the generic material containers so existing flows stay compatible.
      suppliedSourceItemTotal = countMaterialItems(observedMaterial);
      generatedItemTotal = countMaterialItems(generatedSupportingMaterial);
    }
  } else {
    suppliedSourceItemTotal = countMaterialItems(observedMaterial);
    generatedItemTotal = countMaterialItems(generatedSupportingMaterial);
  }

  // The source_bound "no generated supporting material" invariant is INDEPENDENT
  // of the vocabulary provenance count. The provenance count is origin-specific
  // and is deliberately zero for supplied_source vocabulary, so it must NOT be
  // reused to decide whether generated supporting material is present. Derive
  // presence directly from the raw generated material container so any generated
  // vocabulary, grammar point, example, or instruction is detected regardless of
  // format or origin.
  const hasGeneratedSupportingMaterial = countMaterialItems(generatedSupportingMaterial) > 0;

  if (mode === GROUNDING_MODES.SOURCE_BOUND) {
    // Defense-in-depth: source_bound must never carry generated supporting
    // material. The plan and planned-input contracts already enforce this; the
    // gate refuses to proceed if anything slipped through. Presence is measured
    // from the raw material container, not from the origin-specific provenance
    // count, so supplied_source vocabulary carrying stray generated material is
    // still rejected.
    if (capability.generatedContentPermitted[mode] === false && hasGeneratedSupportingMaterial) {
      return {
        ok: false,
        errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_GENERATED_NOT_EMPTY,
        effectiveMode: mode,
        diagnostics: failDiagnostics
      };
    }

    if (capability.sourceBoundRequiresSourceItems
      && !hasAuthoritativeSourceItems(capabilityKey, input.signals)) {
      return {
        ok: false,
        errorCode: GROUNDING_POLICY_ERROR_CODES.GROUNDING_SOURCE_BOUND_MISSING_SOURCE_ITEMS,
        effectiveMode: mode,
        diagnostics: failDiagnostics
      };
    }
  }

  const provenanceCounts = {
    suppliedSourceItemCount: suppliedSourceItemTotal,
    generatedItemCount: generatedItemTotal
  };
  // For vocabulary, surface the safe origin enum alongside the integer counts so
  // downstream diagnostics can report provenance without ever reading item text.
  if (capabilityKey === "vocabulary_drill") {
    const origin = input.signals && typeof input.signals === "object"
      ? input.signals.vocabularyItemOrigin
      : undefined;
    provenanceCounts.vocabularyItemOrigin = VOCABULARY_ITEM_ORIGIN_SET.has(origin) ? origin : null;
  }

  return {
    ok: true,
    effectiveMode: mode,
    provenanceCounts,
    diagnostics: buildDiagnostics(mode, suppliedSourceItemTotal, generatedItemTotal)
  };
}

module.exports = {
  GROUNDING_MODES,
  GROUNDING_MODE_SET,
  GROUNDING_POLICY_ERROR_CODES,
  GROUNDING_CAPABILITIES,
  getGroundingCapability,
  getSupportedGroundingModes,
  enforceGrounding
};
