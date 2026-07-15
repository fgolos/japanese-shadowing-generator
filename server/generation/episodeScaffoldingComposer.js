"use strict";

const {
  buildEpisodeV1,
  validateEpisodeV1
} = require("./episodeV1Contract");
const { buildPlaybackStepsFromEpisode } = require("./episodePlaybackStepAdapter");
const { expandEpisodePlaybackInstances } = require("./episodePlaybackInstanceExpander");
const { buildEpisodeSynthesisPlan } = require("./episodeSynthesisPlanner");
const { budgetPlaybackSteps } = require("./episodeDurationBudgeter");

const EPISODE_SCAFFOLDING_COMPOSITION_ERROR_CODE = "EPISODE_SCAFFOLDING_COMPOSITION_INVALID";

function createError(stage, message, causeCode) {
  const error = new Error(`${stage} failed: ${message}`);
  error.code = EPISODE_SCAFFOLDING_COMPOSITION_ERROR_CODE;
  error.stage = stage;
  if (causeCode) {
    error.causeCode = causeCode;
  }
  return error;
}

function composeEpisodeScaffolding(input, options) {
  const episode = buildEpisodeV1(input);

  const contractValidation = validateEpisodeV1(episode);
  if (!contractValidation.valid) {
    throw createError(
      "episode_contract",
      [contractValidation.errorCodes.join(", "), ...contractValidation.diagnostics].join(" | "),
      contractValidation.errorCodes[0]
    );
  }

  // The canonical episode is now final and immutable. Everything below operates
  // on the derived playback artefacts only.
  let playbackStepResult;
  try {
    playbackStepResult = buildPlaybackStepsFromEpisode(episode);
  } catch (error) {
    throw createError("playback_step_adapter", error.message, error.code);
  }

  // Capture a deep copy of the playback steps EXACTLY as derived from the
  // canonical episode. This source is later reused by post-synthesis measured
  // duration observation so it can re-estimate durations from measured speech
  // without a second synthesis provider call. It is identical to the playback
  // steps used below because no replay/budgeting mutation ever occurs.
  const durationBudgetSourcePlaybackSteps = playbackStepResult.playbackSteps.map((step) => ({ ...step }));

  // Observational duration estimate. The whole-practice replay-pass product model
  // has been removed: playback steps are NEVER duplicated into additional passes,
  // repeat cycles, or stretched pauses to hit an exact runtime. Runtime is a
  // best-effort observation of the unique generated content as-is.
  let durationBudget = null;
  const playbackSteps = playbackStepResult.playbackSteps;
  try {
    const observation = budgetPlaybackSteps(playbackSteps);
    durationBudget = observation.diagnostics;
  } catch (error) {
    throw createError("episode_duration_budget", error.message, error.code);
  }

  let playbackInstances;
  try {
    playbackInstances = expandEpisodePlaybackInstances(playbackSteps);
  } catch (error) {
    throw createError("playback_instance_expander", error.message, error.code);
  }

  let synthesisPlan;
  try {
    synthesisPlan = buildEpisodeSynthesisPlan(playbackInstances, options);
  } catch (error) {
    throw createError("episode_synthesis_planner", error.message, error.code);
  }

  return {
    episode,
    durationBudget,
    playbackSteps,
    durationBudgetSourcePlaybackSteps,
    repeatExpansionDeferred: playbackStepResult.repeatExpansionDeferred,
    playbackInstances,
    synthesisPlan
  };
}

module.exports = {
  composeEpisodeScaffolding,
  EPISODE_SCAFFOLDING_COMPOSITION_ERROR_CODE
};
