"use strict";

// Stage 4 shared drill core profiles.
//
// These constants define the STABLE unique-content sizes for each canonical
// drill format. They are intentionally independent of targetDurationSec:
// playback duration is scaled downstream by the deterministic budgeter (passes,
// repeats, pauses), never by inventing more unique content. Every prompt
// builder, generator, validator, and episode builder must import these shared
// values rather than redefining local literals.

// Progressive grammar drill: number of unique sentence pairs generated.
const PROGRESSIVE_CORE_PAIR_COUNT = 8;

// Free-topic vocabulary drill: number of unique vocabulary items generated.
const VOCABULARY_CORE_ITEM_COUNT = 7;

// Instruction-only (legacy creative) transformation drill: number of unique
// transformation items generated. Source-bound worksheets always preserve every
// analyzed item and do not use this count.
const TRANSFORMATION_CORE_ITEM_COUNT = 8;

// Dialogue practice: inclusive range of unique dialogue lines accepted/requested.
const DIALOGUE_PRACTICE_LINE_RANGE = Object.freeze({ min: 6, max: 12 });

// Dialogue practice: the fixed core line count requested/emitted by default
// generation (e.g. mock mode).
const DIALOGUE_PRACTICE_CORE_LINE_COUNT = 8;

module.exports = {
  PROGRESSIVE_CORE_PAIR_COUNT,
  VOCABULARY_CORE_ITEM_COUNT,
  TRANSFORMATION_CORE_ITEM_COUNT,
  DIALOGUE_PRACTICE_LINE_RANGE,
  DIALOGUE_PRACTICE_CORE_LINE_COUNT
};
