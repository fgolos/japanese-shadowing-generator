"use strict";

const { spawn } = require("node:child_process");
const { readStudyMetadata } = require("../generation/studySelection");
const { buildTranscriptPayload } = require("../generation/transcriptView");
const transcriptCore = require("../../learning-app/scripts/transcript-core");
const { DEFAULT_MP3_DURATION_TOLERANCE_MS } = require("../generation/mp3Config");

const ORIGINAL_FILES = Object.freeze(["audio.mp3", "metadata.json", "generation-result.json", "sync.json",
  "script.txt", "settings.json", "diagnostics.json", "validation-meta.json"]);
const SOURCE_MANIFEST = "source-inputs/manifest.json";
const extensions = new Map([["image/png", "png"], ["image/jpeg", "jpg"], ["image/webp", "webp"]]);
const settingsKeys = ["targetDurationSec", "practiceLength", "learnerLevel", "lessonFocus", "repetitionIntensity", "pauseStyle"];
const diagnosticsKeys = ["generationMode", "speechMode", "provider", "playbackInstanceCount", "uniqueSynthesisRequestCount",
  "mp3DurationMs", "syncDurationMs", "durationDeltaMs", "durationBudget", "measuredDurationBudget", "durationReview"];
const budgetKeys = ["schemaVersion", "basis", "status", "estimatorVersion", "estimatedDurationSec", "estimatedAfterSec",
  "projectedAfterSec", "passCount", "replanApplied", "measuredSpeechItemCount", "missingMeasurementCount",
  "estimatedToMeasuredSpeechRatio", "appliedStrategy", "warnings"];
const reviewKeys = ["basis", "practiceLength", "requestedUniqueCount", "actualUniqueCount", "estimatedDurationSec",
  "actualAudioDurationSec", "syncDurationSec", "estimateToActualDeltaSec", "estimateToActualRatio",
  "syncToAudioDeltaSec", "calibrationApplied", "calibrationStatus"];

function check(condition) {
  if (!condition) throw new Error("Invalid or unsafe cloud library package.");
}

function onlyKeys(object, keys) {
  check(object && typeof object === "object" && !Array.isArray(object)
    && Object.keys(object).every(key => keys.includes(key)));
}

// Reject an unsafe original; never silently rewrite it and call that an exact backup.
function parseObject(bytes) {
  try {
    const obj = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes), (key, value) => {
      check(!/(?:credential|password|secret|apikey|privatekey|accesskey|subscriptionkey|authorization|accesstoken|refreshtoken|sessiontoken|servicerole|connectionstring|rawlog|rawtrace|stdout|stderr)|^(?:proto|constructor|prototype|auth|token|env|session|logs?|headers|cookie|stack)$/i
        .test(key.replace(/[-_\s]/g, "")));
      return value;
    });
    check(obj && typeof obj === "object" && !Array.isArray(obj));
    return obj;
  } catch {
    // JSON parser diagnostics may quote private package content.
    throw new Error("Invalid or unsafe cloud library JSON.");
  }
}

function parseSourceManifest(bytes) {
  const manifest = parseObject(bytes);
  onlyKeys(manifest, ["schemaVersion", "input", "practiceFormat", "practiceLength", "mixedReview", "studySelection", "ownTextConfirmation"]);
  onlyKeys(manifest.input, ["text", "images"]);
  check(manifest.schemaVersion === 1 && typeof manifest.input.text === "string" && Array.isArray(manifest.input.images)
    && (manifest.input.text.length || manifest.input.images.length)
    && typeof manifest.practiceFormat === "string" && manifest.practiceFormat.trim()
    && typeof manifest.practiceLength === "string" && manifest.practiceLength.trim());
  const ids = value => Array.isArray(value) && value.every(id => typeof id === "string" && id.trim());
  if ("mixedReview" in manifest) {
    onlyKeys(manifest.mixedReview, ["currentTopicIds", "reviewTopicIds"]);
    check(ids(manifest.mixedReview.currentTopicIds) && ids(manifest.mixedReview.reviewTopicIds));
  }
  if ("studySelection" in manifest) {
    onlyKeys(manifest.studySelection, ["lessonNumber", "topicIds"]);
    check(Number.isInteger(manifest.studySelection.lessonNumber) && ids(manifest.studySelection.topicIds));
  }
  if ("ownTextConfirmation" in manifest) {
    const own = manifest.ownTextConfirmation;
    onlyKeys(own, ["confirmed", "titleMode", "title", "meanings", "hints", "sourceRevision"]);
    check(own.confirmed === true && ["none", "first_block"].includes(own.titleMode) && typeof own.title === "string"
      && /^[a-f0-9]{64}$/.test(own.sourceRevision) && [own.meanings, own.hints].every(map =>
        map && typeof map === "object" && !Array.isArray(map) && Object.values(map).every(s => typeof s === "string")));
  }
  const names = new Set();
  for (const entry of manifest.input.images) {
    onlyKeys(entry, ["fileName", "mimeType", "byteLength"]);
    check(typeof entry.fileName === "string" && /^image-\d{3,}\.(?:png|jpg|webp)$/.test(entry.fileName)
      && entry.fileName.split(".")[1] === extensions.get(entry.mimeType) && !names.has(entry.fileName)
      && Number.isSafeInteger(entry.byteLength) && entry.byteLength > 0);
    names.add(entry.fileName);
  }
  return manifest;
}

function validateMeasurements(object, allowed) {
  if (object == null) return;
  onlyKeys(object, allowed);
  for (const [key, value] of Object.entries(object)) {
    if (["warnings", "appliedStrategy"].includes(key)) {
      check(Array.isArray(value) && value.every(code => typeof code === "string" && /^[a-z0-9_.-]{1,100}$/i.test(code)));
    } else {
      check(value == null || typeof value === "number" || typeof value === "boolean"
        || (typeof value === "string" && /^[a-z0-9_.-]{1,100}$/i.test(value)));
    }
  }
}

// `files` must come from the selected snapshot (or verified remote inventory), not
// from a second read of mutable local state. The desktop reuses this same contract.
function parseCloudLibraryPackage(lessonId, files, { includeSourceDataUrls = true } = {}) {
  const read = name => {
    const bytes = files.get(name);
    check(Buffer.isBuffer(bytes) && bytes.length);
    return bytes;
  };
  const json = name => parseObject(read(name));
  const metadata = json("metadata.json");
  onlyKeys(metadata, ["lessonId", "generationRequestId", "storageKind", "formatVersion", "episodeType", "savedAt", "savedByVersion"]);
  check(metadata.storageKind === "episode_real_package" && metadata.formatVersion === "episode_v1" && metadata.episodeType === "podcast_drill");
  const generationResult = json("generation-result.json");
  onlyKeys(generationResult, ["kind", "formatVersion", "episode", "playbackSteps", "playbackInstances", "synthesisPlan", "diagnostics"]);
  check(generationResult.episode && Array.isArray(generationResult.episode.sections));
  const settings = json("settings.json");
  onlyKeys(settings, settingsKeys);
  check(Object.values(settings).every(v => typeof v === "string" || typeof v === "number"));
  const diagnostics = json("diagnostics.json");
  onlyKeys(diagnostics, diagnosticsKeys);
  for (const [key, value] of Object.entries(diagnostics)) {
    if (key === "durationReview") validateMeasurements(value, reviewKeys);
    else if (key.endsWith("Budget")) validateMeasurements(value, budgetKeys);
    else if (["speechMode", "generationMode", "provider"].includes(key)) check(typeof value === "string" && /^[\w.-]{1,64}$/.test(value));
    else check(Number.isFinite(value));
  }
  const validationMeta = json("validation-meta.json");
  onlyKeys(validationMeta, ["requestedTopic", "settings", "promptTopicLine", "generationPath", "episodeGenerationMode",
    "repeatExpansionDeferred", "repairApplied", "errorCodes", "warningCodes", "durationReview", "grounding", "plannerMode",
    "requestedPracticeFormat", "selectedPracticeFormat", "canonicalEpisodeType", "groundingMode", "plannerConfidence",
    "displayTitle", "calculatedEstimatedDurationSec"]);
  if (validationMeta.settings) {
    onlyKeys(validationMeta.settings, settingsKeys);
    check(Object.values(validationMeta.settings).every(v => typeof v === "string" || typeof v === "number"));
  }
  validateMeasurements(validationMeta.durationReview, reviewKeys);
  let study = null;
  if (files.has("study.json")) {
    const raw = json("study.json");
    onlyKeys(raw, ["schemaVersion", "course", "catalogVersion", "intent", "lessonNumber", "currentTopicIds", "reviewTopicIds", "coverage"]);
    onlyKeys(raw.coverage, ["basis", "verified", "note"]);
    study = readStudyMetadata(raw);
    check(study);
  }
  const allowed = new Set([...ORIGINAL_FILES, SOURCE_MANIFEST, "study.json", "transcript.json", "manifest.json"]);
  let sourceInputs = null;
  if (files.has(SOURCE_MANIFEST)) {
    const source = parseSourceManifest(read(SOURCE_MANIFEST));
    const images = source.input.images.map(({ mimeType, fileName, byteLength }) => {
      const name = `source-inputs/${fileName}`;
      allowed.add(name);
      const bytes = read(name);
      check(bytes.length === byteLength);
      return includeSourceDataUrls ? { mimeType, dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}` } : null;
    });
    if (includeSourceDataUrls) sourceInputs = { ...source, lessonId, input: { text: source.input.text, images } };
  }
  for (const name of files.keys()) check(allowed.has(name));
  const audioBuffer = read("audio.mp3");
  return { record: { lessonId, storageKind: metadata.storageKind, formatVersion: metadata.formatVersion,
    episodeType: metadata.episodeType, generationResult, settings, diagnostics, validationMeta, metadata,
    sync: json("sync.json"), scriptText: read("script.txt").toString("utf8"), audioBuffer,
    audioByteLength: audioBuffer.length, hasSourceInputs: files.has(SOURCE_MANIFEST), study }, sourceInputs };
}

// Decode precisely the bytes being hashed, not a path that may now point to a
// different version. Count streamed mono s16 samples; no temp MP3 or raw logs.
function measureAudioDuration(audioBytes, ffmpegPath = "ffmpeg") {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ["-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "pipe",
      "-f", "mp3", "-c:a", "mp3", "-i", "pipe:0", "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"], timeout: 120000 });
    let size = 0;
    const fail = () => reject(new Error("Cannot decode cloud library MP3 duration."));
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("data", chunk => { size += chunk.length; });
    child.on("close", code => code === 0 && size > 0 ? resolve(size / 16000) : fail());
    child.stdin.end(audioBytes);
  });
}

function validatedTranscript(record, lessonId, revision, durationSec) {
  const { sync } = record;
  const payload = buildTranscriptPayload({ lessonId, revision, storageKind: record.storageKind,
    episode: record.generationResult.episode, sync, customDisplayName: record.validationMeta.displayTitle });
  const clean = transcriptCore.sanitizeTranscriptPayload(payload);
  const timedSteps = new Set(clean.instances?.map(instance => instance.sourceStepId));
  if (!clean.ok || !payload.hasSync || clean.syncDamaged || !Number.isFinite(sync.durationMs) || sync.durationMs <= 0
    || !Number.isFinite(durationSec) || durationSec <= 0
    || Math.abs(sync.durationMs - durationSec * 1000) > DEFAULT_MP3_DURATION_TOLERANCE_MS
    || !clean.episode.sections.some(section => section.steps.some(step => timedSteps.has(step.id) && step.text.trim()))
    || !transcriptCore.sanitizeSyncInstances(sync.instances).valid
    || Math.abs(Math.max(...clean.instances.map(i => i.endMs)) - durationSec * 1000) > DEFAULT_MP3_DURATION_TOLERANCE_MS) {
    throw new Error("Cloud library transcript or timings are invalid.");
  }
  return payload;
}

module.exports = { ORIGINAL_FILES, SOURCE_MANIFEST, parseSourceManifest, parseCloudLibraryPackage, measureAudioDuration, validatedTranscript };
