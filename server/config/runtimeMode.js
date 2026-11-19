"use strict";

// One runtime mode for the whole application.
//
//   APP_MODE=mock   everything is mocked: no model call, no speech call, no cost.
//   APP_MODE=live   AI planner + real content generation + real (Azure) speech.
//
// The three low-level settings (EPISODE_PLANNER_MODE, GENERATION_MODE, SPEECH_MODE) are
// derived from this one preset and returned together in `effectiveEnv`. The server builds
// every service from that same object, so the planner, the generator, the speech service
// and the mode badge can never disagree.
//
// Fail closed: a contradictory configuration never silently picks a side, because the
// expensive side would mean an accidental paid call. Mixed combinations exist only for
// development, behind an explicit ALLOW_MODE_OVERRIDES=1.
//
// Nothing here reads, returns or logs a secret: only mode names and variable names.

const PLANNER_VALUES = Object.freeze({ mock: "mock", ai: "ai" });
const GENERATION_VALUES = Object.freeze({ mock: "mock", real: "real", azure: "real" });
const SPEECH_VALUES = Object.freeze({ mock: "mock", real: "real", azure: "real" });

const PRESETS = Object.freeze({
  mock: Object.freeze({ plannerMode: "mock", generationMode: "mock", speechMode: "mock" }),
  live: Object.freeze({ plannerMode: "ai", generationMode: "real", speechMode: "real" })
});

const LEGACY_VARIABLES = Object.freeze([
  { name: "EPISODE_PLANNER_MODE", key: "plannerMode", values: PLANNER_VALUES, accepted: "mock, ai" },
  { name: "GENERATION_MODE", key: "generationMode", values: GENERATION_VALUES, accepted: "mock, real" },
  { name: "SPEECH_MODE", key: "speechMode", values: SPEECH_VALUES, accepted: "mock, real (azure is accepted as real)" }
]);

// What a person sees. Russian, because it is shown in the interface.
const MODE_LABELS = Object.freeze({
  mock: "Демо (без платных вызовов)",
  live: "Рабочий (Azure)",
  custom: "Разработка: смешанный режим"
});

const MODE_WARNINGS = Object.freeze({
  mock: "Звук в демо-режиме синтетический (тон), а текст — заготовка. Такие занятия не подходят для учёбы.",
  live: "",
  custom: "Службы заданы по отдельности (ALLOW_MODE_OVERRIDES=1). Часть вызовов может быть платной."
});

// What a real service needs, mirroring the real providers (providerAdapter.js, azureSpeechConfig.js).
// Only names are ever reported, never values. A missing setting is a warning, not fatal: the library
// and playback still work, and generation fails with its own clear error.
const MODEL_REQUIREMENTS = Object.freeze({
  azure_openai: {
    label: "модель (Azure OpenAI)",
    required: ["AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_DEPLOYMENT"]
  },
  openai_compatible: {
    label: "модель (совместимый API)",
    required: ["MODEL_BASE_URL", "MODEL_API_KEY", "MODEL_NAME"]
  }
});
// Azure Speech needs a key and a voice, plus a region or an explicit endpoint (the locale has a default).
const SPEECH_REQUIRED = Object.freeze(["AZURE_SPEECH_KEY", "AZURE_SPEECH_VOICE"]);
const SPEECH_REGION_OR_ENDPOINT = Object.freeze(["AZURE_SPEECH_REGION", "AZURE_SPEECH_ENDPOINT"]);

function readText(env, name) {
  const value = env && env[name];
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isTruthyFlag(value) {
  return value === "1" || value === "true" || value === "yes";
}

function isSet(env, name) {
  return String((env && env[name]) || "").trim() !== "";
}

// Only the services that are really live are checked, so a developer mix (for example real
// generation with mock speech) is not blamed for Azure Speech settings it does not use.
// Returns [{ label, variables }] where variables are the names still missing.
function findMissingLiveConfig(env, modes) {
  const missing = [];
  if (modes.plannerMode === "ai" || modes.generationMode === "real") {
    const provider = readText(env, "MODEL_PROVIDER") || "openai_compatible";
    const requirement = MODEL_REQUIREMENTS[provider];
    if (!requirement) {
      missing.push({ label: `модель: неизвестный MODEL_PROVIDER «${provider}» (azure_openai или openai_compatible)`, variables: ["MODEL_PROVIDER"] });
    } else {
      const absent = requirement.required.filter((name) => !isSet(env, name));
      if (absent.length > 0) {
        missing.push({ label: requirement.label, variables: absent });
      }
    }
  }
  if (modes.speechMode === "real") {
    const absent = SPEECH_REQUIRED.filter((name) => !isSet(env, name));
    if (!SPEECH_REGION_OR_ENDPOINT.some((name) => isSet(env, name))) {
      absent.push(SPEECH_REGION_OR_ENDPOINT.join(" или "));
    }
    if (absent.length > 0) {
      missing.push({ label: "озвучка (Azure Speech)", variables: absent });
    }
  }
  return missing;
}

function fail(errors) {
  return { ok: false, errors, appMode: "invalid" };
}

// Returns { ok: true, appMode, source, plannerMode, generationMode, speechMode, speechProvider,
//           overrides, effectiveEnv, label, warning, notes, missingLiveConfig }
// or { ok: false, appMode: "invalid", errors: [{ code, message }] }.
function resolveRuntimeMode(env) {
  const source = env && typeof env === "object" ? env : {};
  const errors = [];
  const notes = [];
  const allowOverrides = isTruthyFlag(readText(source, "ALLOW_MODE_OVERRIDES"));

  // 1. The legacy per-service variables, validated one by one.
  const legacy = {};
  for (const variable of LEGACY_VARIABLES) {
    const raw = readText(source, variable.name);
    if (!raw) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(variable.values, raw)) {
      errors.push({
        code: "RUNTIME_MODE_VALUE_INVALID",
        message: `${variable.name}="${raw.slice(0, 30)}" не поддерживается. Допустимо: ${variable.accepted}. Проще всего задать одну настройку: APP_MODE=mock или APP_MODE=live.`
      });
      continue;
    }
    legacy[variable.key] = variable.values[raw];
  }

  // 2. The preset.
  const rawAppMode = readText(source, "APP_MODE");
  if (rawAppMode && !Object.prototype.hasOwnProperty.call(PRESETS, rawAppMode)) {
    errors.push({
      code: "APP_MODE_INVALID",
      message: `APP_MODE="${rawAppMode.slice(0, 30)}" не поддерживается. Допустимо: mock или live.`
    });
  }
  if (errors.length > 0) {
    return fail(errors);
  }

  let appMode;
  let origin;
  let modes;
  const overrides = [];

  if (rawAppMode) {
    origin = "APP_MODE";
    modes = { ...PRESETS[rawAppMode] };
    appMode = rawAppMode;
    for (const variable of LEGACY_VARIABLES) {
      if (!(variable.key in legacy)) {
        continue;
      }
      if (legacy[variable.key] === modes[variable.key]) {
        continue;
      }
      if (!allowOverrides) {
        errors.push({
          code: "RUNTIME_MODE_CONTRADICTION",
          message: `${variable.name} противоречит APP_MODE=${rawAppMode}. Удалите ${variable.name} из .env (достаточно одного APP_MODE) `
            + "или, только для разработки, добавьте ALLOW_MODE_OVERRIDES=1."
        });
      } else {
        modes[variable.key] = legacy[variable.key];
        overrides.push(variable.name);
      }
    }
    if (errors.length > 0) {
      return fail(errors);
    }
    if (overrides.length > 0) {
      appMode = "custom";
    }
  } else if (Object.keys(legacy).length === 0) {
    origin = "default";
    appMode = "mock";
    modes = { ...PRESETS.mock };
  } else {
    // Only the old variables are set. A fully mock or fully live set is unambiguous; anything
    // mixed (including a variable that is simply missing from a live set) is refused.
    origin = "legacy";
    modes = { ...PRESETS.mock, ...legacy };
    const sameAs = (preset) => Object.keys(preset).every((key) => modes[key] === preset[key]);
    if (sameAs(PRESETS.mock)) {
      appMode = "mock";
    } else if (sameAs(PRESETS.live) && LEGACY_VARIABLES.every((variable) => variable.key in legacy)) {
      appMode = "live";
    } else if (allowOverrides) {
      appMode = "custom";
      overrides.push(...LEGACY_VARIABLES.filter((variable) => variable.key in legacy).map((variable) => variable.name));
    } else {
      return fail([{
        code: "RUNTIME_MODE_AMBIGUOUS",
        message: "Старые настройки режимов смешанные или неполные (EPISODE_PLANNER_MODE, GENERATION_MODE, SPEECH_MODE), "
          + "поэтому непонятно, будут ли платные вызовы. Задайте одну настройку APP_MODE=mock или APP_MODE=live "
          + "и удалите три старые переменные. Для разработки смешанный режим включается через ALLOW_MODE_OVERRIDES=1."
      }]);
    }
    notes.push(`Настройки взяты из старых переменных. Лучше заменить их одной настройкой APP_MODE=${appMode === "custom" ? "…" : appMode}.`);
  }

  const speechProvider = modes.speechMode === "real"
    ? (readText(source, "SPEECH_PROVIDER") || "azure")
    : "mock";
  const missingLiveConfig = findMissingLiveConfig(source, modes);

  return {
    ok: true,
    appMode,
    source: origin,
    plannerMode: modes.plannerMode,
    generationMode: modes.generationMode,
    speechMode: modes.speechMode,
    speechProvider,
    overrides,
    effectiveEnv: {
      EPISODE_PLANNER_MODE: modes.plannerMode,
      GENERATION_MODE: modes.generationMode,
      SPEECH_MODE: modes.speechMode
    },
    label: MODE_LABELS[appMode],
    warning: MODE_WARNINGS[appMode],
    notes,
    missingLiveConfig
  };
}

// The environment the services are built from: the original one with the three resolved
// mode variables written over it. APP_MODE itself is kept for diagnostics.
function buildEffectiveEnv(env, runtime) {
  return { ...(env || {}), ...runtime.effectiveEnv };
}

class RuntimeModeError extends Error {
  constructor(errors) {
    super(errors.map((entry) => entry.message).join("\n"));
    this.name = "RuntimeModeError";
    this.code = errors[0] ? errors[0].code : "RUNTIME_MODE_INVALID";
    this.errors = errors;
  }
}

module.exports = {
  PRESETS,
  MODE_LABELS,
  MODE_WARNINGS,
  RuntimeModeError,
  resolveRuntimeMode,
  buildEffectiveEnv
};
