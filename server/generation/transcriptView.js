"use strict";

// GET /api/library/lessons/:id/transcript: the text of one episode and its timings, for the Learning App's
// player. It answers a narrow question, so it is a whitelist: every field that leaves is named here, and
// everything else in the stored package (audio, settings, diagnostics, validation data, the saved request
// the episode was made from, study metadata) never reaches this module. Read-only, local, nothing is cached,
// nothing is sent anywhere else.
//
// The text keeps its furigana markup; the page makes it safe when it draws it. Timings are reduced to what
// the highlight needs, and records that cannot be right are left out (see transcript-core.js).

const { sanitizeEpisodeText, sanitizeSyncInstances } = require("../../learning-app/scripts/transcript-core");
const { exportEpisodeScript } = require("./episodeScriptExporter");

// -> the response body, or null when the record has no transcript lines at all.
function buildTranscriptPayload(record) {
  const source = record && typeof record === "object" ? record : {};
  const episode = sanitizeEpisodeText(source.episode);
  const rawInstances = source.sync && Array.isArray(source.sync.instances) ? source.sync.instances : null;
  const timing = sanitizeSyncInstances(rawInstances);
  const hasSync = Boolean(rawInstances) && timing.instances.length > 0;
  const duration = source.sync && typeof source.sync.durationMs === "number" && Number.isFinite(source.sync.durationMs) && source.sync.durationMs >= 0
    ? source.sync.durationMs
    : null;
  const custom = typeof source.customDisplayName === "string" && source.customDisplayName.trim() ? source.customDisplayName.trim() : "";
  const generated = source.episode && typeof source.episode.title === "string" ? source.episode.title.trim() : "";

  return {
    status: "ok",
    lessonId: source.lessonId,
    // Which stored version of the episode these lines and timings belong to. The page compares it with the
    // revision of the audio it has loaded, and uses the timings only when they are the same.
    revision: typeof source.revision === "string" ? source.revision : null,
    title: (custom || generated).slice(0, 300),
    // "real": has audio and timings; "text_only": a text scaffold, nothing to play.
    kind: source.storageKind === "episode_real_package" ? "real" : "text_only",
    hasSync,
    episode: { sections: episode.sections },
    sync: hasSync ? { durationMs: duration, instances: timing.instances } : null
  };
}

function buildTranscriptText(record) {
  const source = record && typeof record === "object" ? record : {};
  const payload = buildTranscriptPayload(source);
  const sections = payload.episode.sections;
  if (!sections.some((section) => Array.isArray(section.steps) && section.steps.some((step) => String(step.text || "").trim()))) {
    return "";
  }
  const episode = source.episode && typeof source.episode === "object" ? source.episode : {};
  return exportEpisodeScript({
    title: payload.title,
    topic: episode.topic,
    episode_type: episode.episode_type,
    sections
  }).text;
}

module.exports = { buildTranscriptPayload, buildTranscriptText };
