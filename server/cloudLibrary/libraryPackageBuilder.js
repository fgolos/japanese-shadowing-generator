"use strict";

const crypto = require("node:crypto");
const { parseCloudLibraryPackage, measureAudioDuration, validatedTranscript } = require("./cloudLibraryPackage");
const { toLibraryRecord } = require("../generation/libraryEpisodeView");
const { sha256Hex } = require("./cloudLibraryStore");
const { UUID } = require("./catalogPointer");

// Both normal saves and imports must produce the exact same immutable byte layout.
async function buildLibraryPackage(lessonId, episodeId, originals, ffmpegPath, displayTitle) {
  if (!UUID.test(lessonId) || !UUID.test(episodeId) || originals.has("transcript.json") || originals.has("manifest.json")) {
    throw new Error("Invalid original package identity or inventory.");
  }
  const { record } = parseCloudLibraryPackage(lessonId, originals, { includeSourceDataUrls: false });
  if (record.metadata.lessonId !== lessonId) throw new Error("Cloud library snapshot identity mismatch.");
  const files = [...originals].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([relativePath, bytes]) => ({ relativePath, bytes }));
  const audioRevision = sha256Hex(record.audioBuffer);
  const inventory = files.map(f => [f.relativePath, sha256Hex(f.bytes)]);
  const packageRevision = sha256Hex(JSON.stringify([1, episodeId, inventory]));
  const episode = record.generationResult.episode;
  const durationSec = await measureAudioDuration(record.audioBuffer, ffmpegPath);
  const payload = validatedTranscript(record, episodeId, packageRevision, durationSec);
  files.push({ relativePath: "transcript.json", bytes: Buffer.from(JSON.stringify(payload, null, 2)) });
  const packageHash = crypto.createHash("sha256").update(`${episodeId}:${packageRevision}:`);
  for (const { relativePath, bytes } of files) packageHash.update(relativePath).update(Buffer.from(sha256Hex(bytes), "hex")).update(bytes);
  const summary = toLibraryRecord({ lessonId: episodeId, storageKind: record.storageKind, study: record.study,
    title: episode.title, displayName: record.validationMeta.displayTitle, canonicalEpisodeType: episode.episode_type,
    episodeStats: record.diagnostics });
  const manifest = {
    schemaVersion: 1, episodeId, packageRevision, packageSha256: packageHash.digest("hex"), audioRevision,
    audioSize: record.audioBuffer.length, audioSha256: audioRevision,
    title: Array.from(displayTitle || summary.title || episodeId).slice(0, 200).join(""),
    durationSec, format: summary.format, audioKind: summary.audioKind, studyReady: summary.studyReady,
    goal: summary.goal, intent: summary.intent, lessonNumber: summary.lessonNumber,
    currentTopicIds: summary.currentTopicIds, reviewTopicIds: summary.reviewTopicIds, requestedTopicIds: summary.requestedTopicIds,
    files: files.map(({ relativePath, bytes }) => ({
      relativePath, role: relativePath === "audio.mp3" ? "audio" : relativePath === "transcript.json" ? "transcript"
        : relativePath === "sync.json" ? "sync" : relativePath === "generation-result.json" ? "episode"
        : relativePath.startsWith("source-inputs/") ? "source_input" : "metadata",
      size: bytes.length, sha256: sha256Hex(bytes)
    }))
  };
  files.push({ relativePath: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest, null, 2)) });
  return { files, manifest };
}

module.exports = { buildLibraryPackage };
