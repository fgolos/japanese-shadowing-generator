"use strict";

// The evaluator's view of the production practice-format and grounding
// definitions. Nothing here is a copy: each list is read from the module that
// production generation itself uses, so a format enabled in the app can be put
// in a corpus and evaluated without touching the evaluator.

const {
  AUTO_PRACTICE_FORMAT,
  listEnabledPracticeFormats,
  listLearnerPracticeFormats,
  isRetiredPracticeFormat
} = require("../../server/generation/episodePracticeFormatRegistry");
const { GROUNDING_MODES } = require("../../server/generation/episodePlanContract");
const { FORMAT_TO_CANONICAL_EPISODE_TYPE } = require("../../server/generation/plannedGenerationInputContract");

// Formats a planner may select. Disabled registry entries are excluded.
const SELECTABLE_PRACTICE_FORMATS = Object.freeze(
  listEnabledPracticeFormats().map((entry) => entry.id)
);

// Formats a corpus case may request: Auto, or any selectable format.
const REQUESTABLE_PRACTICE_FORMATS = Object.freeze(
  [AUTO_PRACTICE_FORMAT].concat(SELECTABLE_PRACTICE_FORMATS)
);

// Retired formats (issue #36) keep their generators but are refused by the application, so an
// enabled corpus case may not request one. Disabled cases may: they are historical records.
const RETIRED_PRACTICE_FORMATS = Object.freeze(
  SELECTABLE_PRACTICE_FORMATS.filter((id) => isRetiredPracticeFormat(id))
);

// Formats an ENABLED corpus case may request now: Auto and the formats the learner is offered.
const EVALUATED_PRACTICE_FORMATS = Object.freeze(
  [AUTO_PRACTICE_FORMAT].concat(listLearnerPracticeFormats().map((entry) => entry.id))
);

const CANONICAL_GROUNDING_MODES = Object.freeze(Object.values(GROUNDING_MODES));

module.exports = {
  AUTO_PRACTICE_FORMAT,
  SELECTABLE_PRACTICE_FORMATS,
  REQUESTABLE_PRACTICE_FORMATS,
  RETIRED_PRACTICE_FORMATS,
  EVALUATED_PRACTICE_FORMATS,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  CANONICAL_GROUNDING_MODES
};
