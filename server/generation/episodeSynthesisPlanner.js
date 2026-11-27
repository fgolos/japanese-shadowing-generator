"use strict";

const crypto = require("node:crypto");
const { SYNTHESIS_SPEED_BOUNDS } = require("./constants");
const { SPEECH_SYNTHESIS_DEFAULTS } = require("./speechSynthesisDefaults");

const EPISODE_SYNTHESIS_PLAN_ERROR_CODE = "EPISODE_SYNTHESIS_PLAN_INVALID";

function createError(message) {
  const error = new Error(message);
  error.code = EPISODE_SYNTHESIS_PLAN_ERROR_CODE;
  return error;
}

function isValidSynthesisSpeed(value) {
  return Number.isFinite(value)
    && value >= SYNTHESIS_SPEED_BOUNDS.MIN
    && value <= SYNTHESIS_SPEED_BOUNDS.MAX;
}

function resolveRoleSynthesisConfig(role, options) {
  const config = options && typeof options === "object" ? options : {};
  const defaults = {
    ...SPEECH_SYNTHESIS_DEFAULTS,
    ...((config.defaults && typeof config.defaults === "object") ? config.defaults : {})
  };
  const roleVoiceMap = (config.roleVoiceMap && typeof config.roleVoiceMap === "object")
    ? config.roleVoiceMap
    : {};

  const roleConfig = roleVoiceMap[role];
  if (!roleConfig) {
    throw createError(`Missing voice mapping for role: ${role}`);
  }

  let voice;
  if (typeof roleConfig === "string") {
    voice = roleConfig.trim();
  } else if (roleConfig && typeof roleConfig === "object") {
    voice = String(roleConfig.voice || "").trim();
  }

  if (!voice) {
    throw createError(`Missing voice mapping for role: ${role}`);
  }

  const locale = String(
    (roleConfig && typeof roleConfig === "object" && roleConfig.locale)
      || defaults.locale
      || ""
  ).trim();

  const outputFormat = String(
    (roleConfig && typeof roleConfig === "object" && roleConfig.outputFormat)
      || defaults.outputFormat
      || ""
  ).trim();

  const synthesisSettingsVersion = String(
    (roleConfig && typeof roleConfig === "object" && typeof roleConfig.synthesisSettingsVersion !== "undefined")
      ? roleConfig.synthesisSettingsVersion
      : defaults.synthesisSettingsVersion
  );

  return {
    role,
    voice,
    locale,
    outputFormat,
    synthesisSettingsVersion
  };
}

function buildIdentity(instance, roleConfig) {
  return {
    text: String(instance.speakableText || "").trim(),
    synthesisSpeed: instance.synthesisSpeed,
    role: roleConfig.role,
    voice: roleConfig.voice,
    locale: roleConfig.locale,
    outputFormat: roleConfig.outputFormat,
    synthesisSettingsVersion: roleConfig.synthesisSettingsVersion
  };
}

function buildIdentityString(identity) {
  return JSON.stringify(identity);
}

function buildEpisodeSynthesisKey(identity) {
  return `syn_${crypto.createHash("sha1").update(buildIdentityString(identity)).digest("hex")}`;
}

function buildEpisodeSynthesisPlan(playbackInstances, options) {
  if (!Array.isArray(playbackInstances) || playbackInstances.length === 0) {
    throw createError("playbackInstances must be a non-empty array.");
  }

  const seenInstanceIds = new Set();
  const requestByKey = new Map();
  const synthesisRequests = [];
  const instanceToSynthesis = [];

  for (const instance of playbackInstances) {
    const instanceId = String((instance && instance.instanceId) || "").trim();
    if (!instanceId) {
      throw createError("instanceId must be a non-empty string.");
    }
    if (seenInstanceIds.has(instanceId)) {
      throw createError(`Duplicate instanceId found: ${instanceId}`);
    }
    seenInstanceIds.add(instanceId);

    const role = String((instance && instance.role) || "").trim();
    if (!role) {
      throw createError(`Playback instance ${instanceId} must include a non-empty role.`);
    }

    const roleConfig = resolveRoleSynthesisConfig(role, options);
    if (instance.pauseOnly === true) {
      instanceToSynthesis.push({
        instanceId,
        role,
        synthesisKey: null
      });
      continue;
    }
    const identity = buildIdentity(instance || {}, roleConfig);

    if (!identity.text) {
      throw createError(`Playback instance ${instanceId} has empty speakableText.`);
    }

    if (!isValidSynthesisSpeed(identity.synthesisSpeed)) {
      throw createError(`Playback instance ${instanceId} has invalid synthesisSpeed: ${instance.synthesisSpeed}`);
    }

    const synthesisKey = buildEpisodeSynthesisKey(identity);
    let request = requestByKey.get(synthesisKey);

    if (!request) {
      request = {
        synthesisKey,
        text: identity.text,
        synthesisSpeed: identity.synthesisSpeed,
        role: identity.role,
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
      role: identity.role,
      synthesisKey
    });
  }

  return {
    synthesisRequests,
    instanceToSynthesis
  };
}

module.exports = {
  buildEpisodeSynthesisPlan,
  buildEpisodeSynthesisKey,
  buildIdentityString,
  EPISODE_SYNTHESIS_PLAN_ERROR_CODE
};
