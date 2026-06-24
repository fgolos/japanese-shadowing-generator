"use strict";

const {
  buildEpisodeV1,
  validateEpisodeV1
} = require("./episodeV1Contract");
const { buildPlaybackStepsFromEpisode } = require("./episodePlaybackStepAdapter");
const { expandEpisodePlaybackInstances } = require("./episodePlaybackInstanceExpander");
const { buildEpisodeSynthesisPlan } = require("./episodeSynthesisPlanner");
const { budgetEpisodeDuration } = require("./episodeDurationBudgeter");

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

  // Stage 4: deterministic playback-duration budgeting. Applied AFTER the
  // canonical episode is built and validated and BEFORE playback expansion and
  // synthesis. It scales how existing content is practised; it never changes the
  // unique content. When no target is supplied the episode is left untouched.
  let durationBudget = null;
  let budgetedEpisode = episode;
  const targetDurationSec = budgetOptions && budgetOptions.targetDurationSec;
  if (Number.isFinite(Number(targetDurationSec)) && Number(targetDurationSec) > 0) {
    try {
      const budgetResult = budgetEpisodeDuration(episode, { targetDurationSec });
      budgetedEpisode = budgetResult.episode;
      durationBudget = budgetResult.diagnostics;
    } catch (error) {
      throw createError("episode_duration_budget", error.message, error.code);
    }
  }

  let playbackStepResult;
  try {
    playbackStepResult = buildPlaybackStepsFromEpisode(budgetedEpisode);
  } catch (error) {
    throw createError("playback_step_adapter", error.message, error.code);
  }

  let playbackInstances;
  try {
    playbackInstances = expandEpisodePlaybackInstances(playbackStepResult.playbackSteps);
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
    episode: budgetedEpisode,
    durationBudget,
    playbackSteps: playbackStepResult.playbackSteps,
    repeatExpansionDeferred: playbackStepResult.repeatExpansionDeferred,
    playbackInstances,
    synthesisPlan
  };
}

module.exports = {
  composeEpisodeScaffolding,
  EPISODE_SCAFFOLDING_COMPOSITION_ERROR_CODE
};
