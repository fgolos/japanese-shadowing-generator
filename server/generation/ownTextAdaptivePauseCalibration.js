"use strict";

const { validateEpisodeV1 } = require("./episodeV1Contract");
const { compileOwnTextMemorization } = require("./ownTextMemorizationCompiler");
const { parsePcmWavBuffer } = require("./wavUtils");
const { trimTrailingSilencePcm } = require("./episodeAudioAssembler");
const { FIXED_WAV_PCM_FORMAT } = require("./audioFormat");
const { OWN_TEXT_ADAPTIVE_PAUSE_REVISION, SAMPLE_RATE } = require("./ownTextAdaptivePausePolicy");

const CALIBRATION_ERROR_CODE = "OWN_TEXT_ADAPTIVE_PAUSE_CALIBRATION_FAILED";

function createError(message) {
  const error = new Error(message);
  error.code = CALIBRATION_ERROR_CODE;
  return error;
}

function findSynthesizedResult(synthesizedByKey, key) {
  if (synthesizedByKey instanceof Map) return synthesizedByKey.get(key);
  if (synthesizedByKey && typeof synthesizedByKey === "object") return synthesizedByKey[key];
  return undefined;
}

function calibrateOwnTextAdaptivePauses(input) {
  const cfg = input && typeof input === "object" ? input : {};
  const episode = cfg.episode;
  const metadata = episode && episode.ownTextMemorization;
  const policy = metadata && metadata.pausePolicy;
  if (episode && episode.episode_type === "own_text_memorization" && !policy) return null;
  if (!policy || policy.version !== OWN_TEXT_ADAPTIVE_PAUSE_REVISION || policy.basis !== "estimated"
    || !Array.isArray(policy.entries) || policy.entries.length === 0) {
    throw createError("New own-text episodes require a valid estimated adaptive-pause policy.");
  }
  const validation = validateEpisodeV1(episode);
  if (!validation.valid) {
    throw createError("Own-text episode does not match its estimated adaptive-pause plan.");
  }

  const playbackSteps = Array.isArray(cfg.playbackSteps) ? cfg.playbackSteps : [];
  const playbackInstances = Array.isArray(cfg.playbackInstances) ? cfg.playbackInstances : [];
  const instanceToSynthesis = Array.isArray(cfg.instanceToSynthesis) ? cfg.instanceToSynthesis : [];
  const synthesisRequests = Array.isArray(cfg.synthesisRequests) ? cfg.synthesisRequests : [];
  const stepById = new Map(playbackSteps.map((step) => [step.stepId, step]));
  const instanceByStepId = new Map();
  for (const instance of playbackInstances) {
    if (!instance || instanceByStepId.has(instance.sourceStepId)) {
      throw createError("Own-text adaptive pause requires one playback instance per referenced source step.");
    }
    instanceByStepId.set(instance.sourceStepId, instance);
  }
  const synthesisKeyByInstance = new Map();
  for (const mapping of instanceToSynthesis) {
    if (!mapping || synthesisKeyByInstance.has(mapping.instanceId)) {
      throw createError("Own-text adaptive pause has a duplicate synthesis mapping.");
    }
    synthesisKeyByInstance.set(mapping.instanceId, mapping.synthesisKey);
  }
  const requestByKey = new Map(synthesisRequests.map((request) => [request.synthesisKey, request]));
  const usedPauseIds = new Set();
  const measuredEntries = [];
  for (const entry of policy.entries) {
    if (!entry || typeof entry.pauseStepId !== "string" || typeof entry.referenceStepId !== "string"
      || usedPauseIds.has(entry.pauseStepId)) {
      throw createError("Own-text adaptive pause contains an invalid or duplicate source-step reference.");
    }
    usedPauseIds.add(entry.pauseStepId);
    const pauseStep = stepById.get(entry.pauseStepId);
    const referenceStep = stepById.get(entry.referenceStepId);
    const pauseInstance = instanceByStepId.get(entry.pauseStepId);
    const referenceInstance = instanceByStepId.get(entry.referenceStepId);
    if (!pauseStep || !referenceStep || !pauseInstance || !referenceInstance
      || pauseStep.pauseAfterMs !== entry.pauseAfterMs
      || pauseStep.expectsLearnerResponse !== true || pauseInstance.expectsLearnerResponse !== true) {
      throw createError("Own-text adaptive pause references must match the generated learner-response steps.");
    }

    if (entry.formula === "slow_repeat" || entry.formula === "normal_repeat") {
      const expectedSpeed = entry.formula === "slow_repeat" ? 0.8 : 1;
      if (pauseStep.stepId !== referenceStep.stepId
        || pauseStep.sectionType !== "own_sentence_drill"
        || pauseStep.role !== "speaker_female_ja"
        || pauseStep.synthesisSpeed !== expectedSpeed) {
        throw createError("Sentence-repeat pauses must reference their exact Japanese utterance.");
      }
    } else if (entry.formula === "meaning_recall") {
      const pauseIndex = playbackSteps.findIndex((step) => step.stepId === pauseStep.stepId);
      if (pauseStep.sectionType !== "own_self_recall"
        || pauseStep.role !== "narrator_ru"
        || referenceStep.sectionType !== "own_self_recall"
        || referenceStep.role !== "speaker_female_ja"
        || referenceStep.synthesisSpeed !== 1
        || playbackSteps[pauseIndex + 1] !== referenceStep) {
        throw createError("Meaning-recall pauses must reference the immediately following JA 1.0 answer.");
      }
    } else {
      throw createError("Own-text adaptive pause uses an unsupported formula.");
    }

    const synthesisKey = synthesisKeyByInstance.get(referenceInstance.instanceId);
    const request = requestByKey.get(synthesisKey);
    const result = findSynthesizedResult(cfg.synthesizedByKey, synthesisKey);
    if (!request || !result || result.synthesisKey !== synthesisKey
      || request.text !== referenceInstance.speakableText
      || request.role !== referenceInstance.role
      || request.synthesisSpeed !== referenceInstance.synthesisSpeed
      || !request.playbackInstanceIds.includes(referenceInstance.instanceId)) {
      throw createError("Own-text adaptive pause could not resolve the exact synthesized Japanese reference.");
    }
    const wavBuffer = result.wavBuffer || result.pcmBuffer;
    if (!Buffer.isBuffer(wavBuffer)) {
      throw createError("Own-text adaptive pause reference is missing its synthesized PCM WAV.");
    }
    const parsed = parsePcmWavBuffer(wavBuffer);
    if (parsed.sampleRate !== SAMPLE_RATE
      || parsed.channels !== FIXED_WAV_PCM_FORMAT.channels
      || parsed.bitsPerSample !== FIXED_WAV_PCM_FORMAT.bitsPerSample) {
      throw createError("Own-text adaptive pause reference has an unsupported PCM format.");
    }
    const trimmed = trimTrailingSilencePcm(parsed.pcmBuffer, FIXED_WAV_PCM_FORMAT);
    if (!Number.isInteger(trimmed.sampleCount) || trimmed.sampleCount <= 0) {
      throw createError("Own-text adaptive pause reference has no measurable speech samples.");
    }
    measuredEntries.push({
      pauseStepId: entry.pauseStepId,
      referenceStepId: entry.referenceStepId,
      referenceSpeechSamples: trimmed.sampleCount,
      sampleRate: SAMPLE_RATE
    });
  }

  if (usedPauseIds.size !== policy.entries.length) {
    throw createError("Own-text adaptive pause policy contains incomplete source-step references.");
  }
  const confirmedMeanings = metadata.confirmedMeanings;
  const hints = Object.fromEntries(metadata.paragraphs.map((paragraph) => [paragraph.id, paragraph.hint]));
  const confirmation = {
    confirmed: true,
    titleMode: metadata.titleMode,
    title: metadata.title,
    meanings: confirmedMeanings,
    hints,
    sourceRevision: metadata.sourceRevision
  };
  const compiled = compileOwnTextMemorization({
    input: { text: metadata.source, images: [] },
    practiceFormat: "own_text_memorization",
    ownTextConfirmation: confirmation
  }, {
    pausePolicyData: {
      version: OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
      basis: "measured",
      entries: measuredEntries
    }
  });
  if (!compiled.ok) {
    throw createError("Measured own-text adaptive pauses could not reproduce a valid canonical episode.");
  }
  const measuredValidation = validateEpisodeV1(compiled.episode);
  if (!measuredValidation.valid) {
    throw createError("Measured own-text adaptive pauses produced an invalid canonical episode.");
  }

  const measuredPauseByStepId = new Map();
  for (const section of compiled.episode.sections) {
    for (const step of section.steps) measuredPauseByStepId.set(step.id, step.pauseAfterMs);
  }
  const measuredWindowsByStepId = new Map(
    compiled.episode.ownTextMemorization.pausePolicy.entries.map((entry) => [entry.pauseStepId, entry.responseWindowMs])
  );
  const updatedSteps = playbackSteps.map((step) => {
    const pauseAfterMs = measuredPauseByStepId.get(step.stepId);
    return typeof pauseAfterMs === "number" ? { ...step, pauseAfterMs } : { ...step };
  });
  const updatedInstances = playbackInstances.map((instance) => {
    const pauseAfterMs = measuredPauseByStepId.get(instance.sourceStepId);
    return typeof pauseAfterMs === "number" ? { ...instance, pauseAfterMs } : { ...instance };
  });
  const windowsByInstanceId = new Map();
  for (const [stepId, responseWindowMs] of measuredWindowsByStepId) {
    const instance = instanceByStepId.get(stepId);
    windowsByInstanceId.set(instance.instanceId, responseWindowMs);
  }

  return {
    episode: compiled.episode,
    playbackSteps: updatedSteps,
    playbackInstances: updatedInstances,
    responseWindowsByInstanceId: windowsByInstanceId
  };
}

module.exports = {
  calibrateOwnTextAdaptivePauses,
  CALIBRATION_ERROR_CODE
};
