"use strict";

const crypto = require("node:crypto");
const { ERROR_CODES, SYNTHESIS_SPEED_BOUNDS } = require("./constants");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("./speechSynthesisDefaults");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isValidSynthesisSpeed(value) {
  return Number.isFinite(value)
    && value >= SYNTHESIS_SPEED_BOUNDS.MIN
    && value <= SYNTHESIS_SPEED_BOUNDS.MAX;
}

function resolveIdentity(instance, options) {
  const config = {
    ...SPEECH_SYNTHESIS_DEFAULTS,
    ...(options || {})
  };

  return {
    text: String(instance.text || "").trim(),
    synthesisSpeed: instance.synthesisSpeed,
    voice: String(instance.voice || config.voice),
    locale: String(instance.locale || config.locale),
    outputFormat: String(instance.outputFormat || config.outputFormat),
    synthesisSettingsVersion: String(
      typeof instance.synthesisSettingsVersion !== "undefined"
        ? instance.synthesisSettingsVersion
        : config.synthesisSettingsVersion
    )
  };
}

function buildIdentityString(identity) {
  return JSON.stringify({
    text: identity.text,
    synthesisSpeed: identity.synthesisSpeed,
    voice: identity.voice,
    locale: identity.locale,
    outputFormat: identity.outputFormat,
    synthesisSettingsVersion: identity.synthesisSettingsVersion
  });
}

function buildSynthesisKey(identity) {
  return `syn_${crypto.createHash("sha1").update(buildIdentityString(identity)).digest("hex")}`;
}

function buildSynthesisPlan(playbackInstances, options) {
  if (!Array.isArray(playbackInstances)) {
    throw createError(
      ERROR_CODES.INVALID_PLAYBACK_INSTANCES,
      "Playback instances must be an array."
    );
  }

  const synthesisRequests = [];
  const requestByKey = new Map();
  const instanceToSynthesis = [];
  const seenInstanceIds = new Set();

  for (const instance of playbackInstances) {
    const instanceId = String((instance && instance.instanceId) || "").trim();
    if (!instanceId) {
      throw createError(
        ERROR_CODES.MISSING_PLAYBACK_INSTANCE_ID,
        "Playback instance id is required."
      );
    }
    if (seenInstanceIds.has(instanceId)) {
      throw createError(
        ERROR_CODES.DUPLICATE_PLAYBACK_INSTANCE_ID,
        `Duplicate playback instance id found: ${instanceId}`
      );
    }
    seenInstanceIds.add(instanceId);

    const identity = resolveIdentity(instance || {}, options);
    if (!identity.text) {
      throw createError(ERROR_CODES.EMPTY_SEGMENT_TEXT, `Playback instance ${instanceId} has empty text.`);
    }
    if (!isValidSynthesisSpeed(identity.synthesisSpeed)) {
      throw createError(
        ERROR_CODES.INVALID_SYNTHESIS_SPEED,
        `Playback instance ${instanceId} has invalid synthesisSpeed: ${instance.synthesisSpeed}`
      );
    }

    const synthesisKey = buildSynthesisKey(identity);
    let request = requestByKey.get(synthesisKey);
    if (!request) {
      request = {
        synthesisKey,
        text: identity.text,
        synthesisSpeed: identity.synthesisSpeed,
        voice: identity.voice,
        locale: identity.locale,
        outputFormat: identity.outputFormat,
        synthesisSettingsVersion: identity.synthesisSettingsVersion,
        playbackInstanceIds: []
      };
      requestByKey.set(synthesisKey, request);
      synthesisRequests.push(request);
    }

    request.playbackInstanceIds.push(instanceId);
    instanceToSynthesis.push({
      instanceId,
      synthesisKey
    });
  }

  return {
    synthesisRequests,
    instanceToSynthesis
  };
}

module.exports = {
  buildSynthesisPlan,
  buildSynthesisKey,
  buildIdentityString
};