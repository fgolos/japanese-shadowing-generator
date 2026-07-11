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

function composeEpisodeScaffolding(input, options, budgetOptions) {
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
  // canonical episode, before any budgeting mutates them. This pre-budget source
  // is later used by post-synthesis measured recalibration so it can re-run the
  // shared budgeting policy from the same starting point using measured speech
  // durations, without a second synthesis provider call.
  const durationBudgetSourcePlaybackSteps = playbackStepResult.playbackSteps.map((step) => ({ ...step }));

  // Stage 4: deterministic playback-duration budgeting. Applied AFTER the
  // canonical episode is built and validated and AFTER playback steps are derived,
  // but BEFORE instance expansion and synthesis. It budgets the PLAYBACK STEPS
  // (how existing content is practised); it never changes the canonical episode or
  // its unique content. When no target is supplied the steps are left untouched.
  let durationBudget = null;
  let budgetedPlaybackSteps = playbackStepResult.playbackSteps;
  const targetDurationSec = budgetOptions && budgetOptions.targetDurationSec;
  if (Number.isFinite(Number(targetDurationSec)) && Number(targetDurationSec) > 0) {
    try {
      const budgetResult = budgetPlaybackSteps(playbackStepResult.playbackSteps, { targetDurationSec });
      budgetedPlaybackSteps = budgetResult.playbackSteps;
      durationBudget = budgetResult.diagnostics;
    } catch (error) {
      throw createError("episode_duration_budget", error.message, error.code);
    }
  }

  let playbackInstances;
  try {
    playbackInstances = expandEpisodePlaybackInstances(budgetedPlaybackSteps);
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
    playbackSteps: budgetedPlaybackSteps,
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
