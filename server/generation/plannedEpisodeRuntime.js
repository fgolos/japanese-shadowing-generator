"use strict";

// Runtime planner composition (Phase 4).
//
// This module decides WHICH planner backs the planned episode generation
// runtime and wires the planner, executor, and orchestrator together. It is the
// single composition seam between configuration (an environment object) and the
// already-finalized planner/orchestrator/executor modules.
//
// HARD RULES:
// - It chooses ONLY between the mock planner and the AI planner, based solely on
//   EPISODE_PLANNER_MODE. It never infers the planner mode from GENERATION_MODE.
// - It NEVER chooses, infers, or reselects a practice format. Only the selected
//   planner may choose a format for an "auto" request.
// - It performs no keyword matching, regex selection, source-category inference,
//   script detection, line/image counting, or any fallback format selection.
// - It never reads, parses, or interprets learner input (text or images).
// - An invalid planner mode fails deterministically. It never silently falls
//   back to the mock planner.

const { createMockEpisodePlanner } = require("./mockEpisodePlanner");
const { createAiEpisodePlanner } = require("./aiEpisodePlanner");
const { createPlannedGenerationExecutor } = require("./plannedGenerationExecutor");
const { createProviderAdapter } = require("./providerAdapter");
const {
  createPlannedEpisodeGenerationOrchestrator
} = require("./plannedEpisodeGenerationOrchestrator");

const EPISODE_PLANNER_MODES = Object.freeze({
  MOCK: "mock",
  AI: "ai"
});

const DEFAULT_EPISODE_PLANNER_MODE = EPISODE_PLANNER_MODES.MOCK;

const PLANNED_EPISODE_RUNTIME_ERROR_CODES = Object.freeze({
  EPISODE_PLANNER_MODE_INVALID: "EPISODE_PLANNER_MODE_INVALID",
  PLANNED_EPISODE_RUNTIME_GENERATION_SERVICE_REQUIRED:
    "PLANNED_EPISODE_RUNTIME_GENERATION_SERVICE_REQUIRED"
});

// Resolve the planner mode from an environment object. Returns a structured
// result so callers can either fail deterministically or report a safe
// diagnostic value. This NEVER consults GENERATION_MODE and NEVER selects a
// practice format.
function resolveEpisodePlannerMode(env) {
  const source = env && typeof env === "object" ? env : {};
  const raw = source.EPISODE_PLANNER_MODE;

  if (typeof raw === "undefined" || raw === null || String(raw).trim() === "") {
    return { ok: true, plannerMode: DEFAULT_EPISODE_PLANNER_MODE };
  }

  const normalized = String(raw).trim().toLowerCase();
  if (normalized === EPISODE_PLANNER_MODES.MOCK || normalized === EPISODE_PLANNER_MODES.AI) {
    return { ok: true, plannerMode: normalized };
  }

  return {
    ok: false,
    errorCodes: [PLANNED_EPISODE_RUNTIME_ERROR_CODES.EPISODE_PLANNER_MODE_INVALID],
    userMessage: "Episode planner mode is invalid."
  };
}

// Compose a configured planned episode runtime.
//
// options:
//   - env:                 environment object (read only for EPISODE_PLANNER_MODE)
//   - generationService:   finalized generation service (required unless a
//                          complete orchestrator is injected)
//   - planner:             optional injected planner (used unchanged)
//   - executor:            optional injected executor (used unchanged)
//   - orchestrator:        optional injected orchestrator (used unchanged)
//   - mockPlannerOptions:  optional config forwarded to createMockEpisodePlanner
//
// Returns: { plannerMode, planner, executor, orchestrator }
function createConfiguredPlannedEpisodeRuntime(options) {
  const cfg = options && typeof options === "object" ? options : {};
  const env = cfg.env && typeof cfg.env === "object" ? cfg.env : {};

  const modeResult = resolveEpisodePlannerMode(env);
  if (!modeResult.ok) {
    const error = new Error("Episode planner mode is invalid.");
    error.code = PLANNED_EPISODE_RUNTIME_ERROR_CODES.EPISODE_PLANNER_MODE_INVALID;
    throw error;
  }
  const plannerMode = modeResult.plannerMode;

  const injectedOrchestrator = cfg.orchestrator || null;
  const injectedPlanner = cfg.planner || null;
  const injectedExecutor = cfg.executor || null;
  const generationService = cfg.generationService || null;

  // The default executor is only built when neither an executor nor a complete
  // orchestrator is injected. That is the only path that needs a generation
  // service, so the requirement is enforced exactly there.
  const mustBuildDefaultExecutor = !injectedOrchestrator && !injectedExecutor;
  if (mustBuildDefaultExecutor && !generationService) {
    const error = new Error("A generation service is required to build the planned episode runtime.");
    error.code =
      PLANNED_EPISODE_RUNTIME_ERROR_CODES.PLANNED_EPISODE_RUNTIME_GENERATION_SERVICE_REQUIRED;
    throw error;
  }

  // Planner selection depends ONLY on the planner mode, never on input.
  let planner = injectedPlanner;
  if (!planner) {
    if (plannerMode === EPISODE_PLANNER_MODES.AI) {
      planner = createAiEpisodePlanner(env);
    } else {
      planner = createMockEpisodePlanner(cfg.mockPlannerOptions);
    }
  }

  let executor = injectedExecutor;
  if (!executor) {
    executor = createPlannedGenerationExecutor({ generationService });
  }

  let orchestrator = injectedOrchestrator;
  if (!orchestrator) {
    orchestrator = createPlannedEpisodeGenerationOrchestrator({
      planner,
      executor,
      ownTextMeaningAdapter: cfg.ownTextMeaningAdapter || createProviderAdapter(env)
    });
  }

  return {
    plannerMode,
    planner,
    executor,
    orchestrator
  };
}

module.exports = {
  EPISODE_PLANNER_MODES,
  DEFAULT_EPISODE_PLANNER_MODE,
  PLANNED_EPISODE_RUNTIME_ERROR_CODES,
  resolveEpisodePlannerMode,
  createConfiguredPlannedEpisodeRuntime
};
