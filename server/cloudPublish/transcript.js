"use strict";

// The text of a published episode (issue #62): what the publisher derives from the local library for the iPhone.
//
// It is built from the SAME stored version of the episode as the audio that is published: the version the audio file
// was read from is the version the lines and timings are read from, and the audio bytes are hashed again here, so
// text from another version of the episode can never be attached to a recording. The body is the same whitelist the
// desktop player gets (server/generation/transcriptView.js) run through the same sanitizer the phone uses
// (learning-app/scripts/transcript-core.js): lines, furigana markup, roles and timings, and nothing else. No source
// inputs, textbook images, prompts, diagnostics, local paths or request ids can be in it.
//
// Timings are published only when they are all valid, point at lines that exist, and fit the recording. Otherwise
// the text goes without them and says so: a listener must never highlight a wrong line.

const fsp = require("node:fs/promises");

const core = require("../../learning-app/scripts/transcript-core");
const { buildTranscriptPayload } = require("../generation/transcriptView");
const { TRANSCRIPT_MAX_BYTES, canonicalJson, sha256Hex } = require("./common");

const unavailable = (reason, detail) => ({ state: "unavailable", reason, detail });

const REASON_TEXT = Object.freeze({
  audio_missing: "the audio file of the episode cannot be found",
  audio_changed: "the audio in the library is not the recording that was approved",
  unreadable: "the text of the episode cannot be read",
  no_audio_version: "the episode has no real recording",
  no_text: "the episode has no text lines",
  malformed: "the text of the episode is not in a usable shape",
  too_large: "the text is larger than the table allows"
});

// -> { state: "ready", body, bytes, sha256, hasSync, lines, warnings: [{ kind, detail }] }
//  | { state: "unavailable", reason, detail }
async function buildEntryTranscript({ libraryStore, entry }) {
  let located;
  try {
    located = await libraryStore.getLessonAudioFile(entry.id);
  } catch (_error) {
    return unavailable("audio_missing", REASON_TEXT.audio_missing);
  }
  let audio;
  try {
    audio = await fsp.readFile(located.filePath);
  } catch (_error) {
    return unavailable("audio_missing", REASON_TEXT.audio_missing);
  }
  if (audio.length !== entry.audio.bytes || sha256Hex(audio) !== entry.audio.sha256) {
    return unavailable("audio_changed", REASON_TEXT.audio_changed);
  }

  let record;
  try {
    // Pinned to the version the audio was read from, not to "whatever is active now".
    record = await libraryStore.readLessonTranscript(entry.id, located.revision);
  } catch (_error) {
    return unavailable("unreadable", REASON_TEXT.unreadable);
  }
  const payload = buildTranscriptPayload(record);
  if (payload.kind !== "real") return unavailable("no_audio_version", REASON_TEXT.no_audio_version);
  const clean = core.sanitizeTranscriptPayload(payload);
  if (!clean.ok) return unavailable(clean.reason === "no_text" ? "no_text" : "malformed", REASON_TEXT[clean.reason === "no_text" ? "no_text" : "malformed"]);

  const warnings = [];
  let sync = null;
  const durationSec = Number(entry.metadata && entry.metadata.durationSec);
  // The shared payload builder silently drops invalid records, so damage is counted on the raw timings first.
  const rawInstances = record && record.sync && Array.isArray(record.sync.instances) ? record.sync.instances : null;
  const rawDropped = rawInstances ? core.sanitizeSyncInstances(rawInstances).dropped : 0;
  if (!payload.sync) {
    warnings.push({ kind: "timings_missing", detail: "the episode has no timings; the text will be shown without highlighting" });
  } else if (rawDropped > 0 || clean.syncDamaged || clean.instances.length === 0) {
    warnings.push({ kind: "timings_not_verified", detail: "some timing records are damaged or point at no line; the text will be published without timings" });
  } else if (!(durationSec > 0)) {
    warnings.push({ kind: "timings_not_verified", detail: "the length of the recording is not known, so the timings cannot be checked against it; the text will be published without timings" });
  } else if (!core.timingsFitAudio(clean.instances, durationSec)) {
    warnings.push({ kind: "timings_not_verified", detail: "the timings do not fit the length of the recording; the text will be published without timings" });
  } else {
    sync = { durationMs: clean.durationMs, instances: clean.instances };
  }

  const document = {
    status: "ok",
    revision: entry.revision,
    kind: "real",
    hasSync: Boolean(sync),
    episode: clean.episode,
    sync
  };
  const body = canonicalJson(document);
  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes > TRANSCRIPT_MAX_BYTES) return unavailable("too_large", REASON_TEXT.too_large);
  const lines = clean.episode.sections.reduce((sum, section) => sum + section.steps.length, 0);
  return { state: "ready", body, bytes, sha256: sha256Hex(body), hasSync: Boolean(sync), lines, warnings };
}

// The table row for one published text.
const transcriptRow = (entry, text) => ({
  episode_id: entry.id,
  revision: entry.revision,
  body: text.body,
  body_bytes: text.bytes,
  body_sha256: text.sha256,
  has_sync: text.hasSync
});

module.exports = { buildEntryTranscript, transcriptRow, REASON_TEXT };
