"use strict";

// One safe source of truth for the planner, script generator and speech engine.
// Never silently mix paid and mock components.
const PRESETS = Object.freeze({
  mock: Object.freeze({ plannerMode: "mock", generationMode: "mock", speechMode: "mock" }),
  live: Object.freeze({ plannerMode: "ai", generationMode: "real", speechMode: "real" })
});
const MODE_KEYS = Object.freeze({
  plannerMode: "EPISODE_PLANNER_MODE",
  generationMode: "GENERATION_MODE",
  speechMode: "SPEECH_MODE"
});
const VALID = Object.freeze({
  plannerMode: ["mock", "ai"],
  generationMode: ["mock", "real"],
  speechMode: ["mock", "real"]
});

function error(code, message) {
  return { ok: false, code, message };
}
function value(raw, key) {
  const input = raw[key];
  if (input === undefined || input === null || String(input).trim() === "") return null;
  const v = String(input).trim().toLowerCase();
  return key === "SPEECH_MODE" && v === "azure" ? "real" : v;
}

function resolveAppMode(input) {
  const raw = input && typeof input === "object" ? input : {};
  const requested = value(raw, "APP_MODE");
  if (requested && !Object.hasOwn(PRESETS, requested)) {
    return error("APP_MODE_INVALID", "APP_MODE должен быть mock или live.");
  }
  const overrides = value(raw, "ALLOW_MODE_OVERRIDES");
  if (overrides !== null && !["1", "0"].includes(overrides)) {
    return error("APP_MODE_OVERRIDES_INVALID", "ALLOW_MODE_OVERRIDES должен быть 0 или 1.");
  }
  const allowOverrides = overrides === "1";
  const legacy = {};
  for (const [field, key] of Object.entries(MODE_KEYS)) {
    const v = value(raw, key);
    if (v && !VALID[field].includes(v)) {
      return error("APP_MODE_LEGACY_INVALID", key + ": недопустимое значение.");
    }
    legacy[field] = v;
  }

  let preset = requested || "mock";
  if (!requested && !allowOverrides) {
    const allLive = Object.keys(legacy).every((key) => legacy[key] === PRESETS.live[key]);
    const anyLive = Object.keys(legacy).some((key) => legacy[key] === PRESETS.live[key]);
    if (allLive) preset = "live";
    else if (anyLive) {
      return error("APP_MODE_LEGACY_CONFLICT",
        "Старые настройки режимов противоречат друг другу. Удалите три старых флага и используйте APP_MODE=mock или live.");
    }
  }

  const effective = { ...PRESETS[preset] };
  let hasOverride = false;
  for (const field of Object.keys(MODE_KEYS)) {
    if (legacy[field] && legacy[field] !== effective[field]) {
      if (!allowOverrides) {
        return error("APP_MODE_CONFLICT",
          MODE_KEYS[field] + " конфликтует с APP_MODE=" + preset
          + ". Удалите старые флаги или явно включите ALLOW_MODE_OVERRIDES=1 для отладки.");
      }
      effective[field] = legacy[field];
      hasOverride = true;
    }
  }
  const speechProvider = effective.speechMode === "real"
    ? String(raw.SPEECH_PROVIDER || "azure").trim().toLowerCase() : "mock";
  if (effective.speechMode === "real" && speechProvider !== "azure") {
    return error("APP_MODE_SPEECH_PROVIDER_INVALID", "В рабочем режиме поддерживается только Azure Speech.");
  }
  const appMode = hasOverride ? "custom" : preset;
  const effectiveEnv = {
    ...raw,
    EPISODE_PLANNER_MODE: effective.plannerMode,
    GENERATION_MODE: effective.generationMode,
    SPEECH_MODE: effective.speechMode,
    SPEECH_PROVIDER: speechProvider
  };
  return {
    ok: true, appMode, presetMode: preset, hasOverride, ...effective,
    speechProvider, effectiveEnv
  };
}

function requireAppMode(raw) {
  const resolved = resolveAppMode(raw);
  if (!resolved.ok) {
    const err = new Error(resolved.message);
    err.code = resolved.code;
    throw err;
  }
  return resolved;
}

module.exports = { PRESETS, resolveAppMode, requireAppMode };
