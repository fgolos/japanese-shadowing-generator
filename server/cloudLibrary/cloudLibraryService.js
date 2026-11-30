"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const fsp = require("node:fs/promises");
const { buildTranscriptPayload } = require("../generation/transcriptView");
const transcriptCore = require("../../learning-app/scripts/transcript-core");
const {
  sha256Hex,
  createCloudLibraryConsentStore,
  createCloudLibrarySpoolStore,
  createCloudLibraryCacheStore
} = require("./cloudLibraryStore");

const FEATURE_ENV = "CLOUD_LIBRARY_ENABLED";

function enabledFromEnv(env) {
  return String(env && env[FEATURE_ENV] || "").trim().toLowerCase() === "1";
}

function validateLessonId(lessonId) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(lessonId || ""));
}

function createCloudLibraryService({
  env,
  libraryStore,
  spoolRoot,
  cacheRoot,
  consentPath,
  remote,
  now = () => Date.now()
}) {
  const enabled = enabledFromEnv(env);
  if (enabled && !spoolRoot) throw new Error("CLOUD_LIBRARY_SPOOL_ROOT is required when cloud library is enabled.");
  if (enabled && (!path.isAbsolute(spoolRoot) || (cacheRoot && !path.isAbsolute(cacheRoot)))) {
    throw new Error("Cloud library roots must be absolute.");
  }
  if (enabled && cacheRoot) {
    const spoolResolved = path.resolve(spoolRoot);
    const cacheResolved = path.resolve(cacheRoot);
    const relativeSpool = path.relative(cacheResolved, spoolResolved);
    const relativeCache = path.relative(spoolResolved, cacheResolved);
    if (!relativeSpool.startsWith("..") || !relativeCache.startsWith("..")) {
      throw new Error("Cloud library spool and cache roots must be disjoint.");
    }
  }
  const consentStore = createCloudLibraryConsentStore({
    consentPath: consentPath || path.join(spoolRoot || path.join(process.cwd(), ".cloudLibrary"), "consent.json"),
    now
  });
  const spoolStore = createCloudLibrarySpoolStore({ spoolRoot: spoolRoot || path.join(process.cwd(), ".cloudLibrary", "spool"), now });
  const cacheStore = createCloudLibraryCacheStore({ cacheRoot: cacheRoot || path.join(process.cwd(), ".cloudLibrary", "cache"), now });
  async function shouldOwnNewEpisode() {
    return enabled && await consentStore.isAccepted();
  }

  async function status() {
    if (!enabled) {
      return { enabled: false, consentAccepted: false, consent: null, pendingOperations: [] };
    }
    const consent = await consentStore.read();
    return {
      enabled,
      consentAccepted: await consentStore.isAccepted(),
      consent,
      pendingOperations: enabled ? await spoolStore.listOperations() : []
    };
  }

  async function acceptConsent(categories) {
    if (!enabled) throw new Error("Cloud library is disabled.");
    if (typeof remote?.acceptCloudLibraryConsent !== "function") throw new Error("Cloud library owner session required.");
    await remote.acceptCloudLibraryConsent(categories);
    const local = await consentStore.accept(categories);
    return local;
  }

  async function revokeConsent() {
    if (!enabled) throw new Error("Cloud library is disabled.");
    const local = await consentStore.revoke();
    if (typeof remote?.revokeCloudLibraryConsent !== "function") throw new Error("Remote revocation not confirmed.");
    await remote.revokeCloudLibraryConsent();
    return local;
  }

  async function collectFiles(lessonId) {
    if (!validateLessonId(lessonId)) throw new Error("Invalid episode id.");
    const record = await libraryStore.readLesson(lessonId);
    const audio = await libraryStore.getLessonAudioFile(lessonId);
    const packageRecord = { ...record };
    delete packageRecord.audioBuffer;
    const files = [
      { relativePath: "metadata.json", bytes: Buffer.from(JSON.stringify(packageRecord.metadata || packageRecord, null, 2), "utf8") },
      { relativePath: "package.json", bytes: Buffer.from(JSON.stringify(packageRecord, null, 2), "utf8") },
      { relativePath: "audio.mp3", bytes: await fsp.readFile(audio.filePath) }
    ];

    const transcript = await libraryStore.readLessonTranscript(lessonId, audio.revision);
    if (!transcript?.episode || !transcript.sync) throw new Error("Cloud library transcript or timings are missing.");
    files.push({ relativePath: "episode.json", bytes: Buffer.from(JSON.stringify(transcript.episode, null, 2)) },
      { relativePath: "sync.json", bytes: Buffer.from(JSON.stringify(transcript.sync, null, 2)) });

    try {
      const source = await libraryStore.readLessonSourceInputs(lessonId);
      if (source && source.manifest) {
        files.push({
          relativePath: "source-inputs/manifest.json",
          bytes: Buffer.from(JSON.stringify(source.manifest, null, 2), "utf8")
        });
      } else {
        const manifestImages = (source.input && source.input.images || []).map((image, index) => {
          const match = /^data:([^;,]+);base64,(.+)$/s.exec(String(image.dataUrl || ""));
          const mime = match ? match[1] : "application/octet-stream";
          const extension = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "img";
          return { mimeType: mime, fileName: `image-${String(index + 1).padStart(3, "0")}.${extension}` };
        });
        files.push({
          relativePath: "source-inputs/manifest.json",
          bytes: Buffer.from(JSON.stringify({
            schemaVersion: 1,
            input: {
              text: source.input.text,
              images: manifestImages
            },
            practiceFormat: source.practiceFormat,
            practiceLength: source.practiceLength,
            ...(source.mixedReview ? { mixedReview: source.mixedReview } : {}),
            ...(source.studySelection ? { studySelection: source.studySelection } : {}),
            ...(source.ownTextConfirmation ? { ownTextConfirmation: source.ownTextConfirmation } : {})
          }, null, 2), "utf8")
        });
      }
      for (let index = 0; index < (source.input && source.input.images || []).length; index += 1) {
        const image = source.input.images[index];
        const match = /^data:([^;,]+);base64,(.+)$/s.exec(String(image.dataUrl || ""));
        if (!match) continue;
        const mime = match[1];
        const extension = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "img";
        files.push({
          relativePath: `source-inputs/image-${String(index + 1).padStart(3, "0")}.${extension}`,
          bytes: Buffer.from(match[2], "base64")
        });
      }
    } catch (error) {
      if (record.hasSourceInputs) throw error;
      // Without a source-input manifest, source data is genuinely optional.
    }

    return { record, files };
  }

  async function stageEpisode({ lessonId }) {
    if (!enabled) throw new Error("CloudLibrary cloud library is disabled.");
    if (!await consentStore.isAccepted()) throw new Error("CloudLibrary standing consent is required.");
    if (!await libraryStore.isCloudLibraryOwned(lessonId)) {
      throw new Error("Only newly created episodes may enter the cloud library.");
    }
    const { record, files } = await collectFiles(lessonId);
    const audioBytes = files.find(file => file.relativePath === "audio.mp3").bytes;
    const audioRevisionId = sha256Hex(audioBytes);
    const episodeFile = files.find((file) => file.relativePath === "episode.json");
    const syncFile = files.find((file) => file.relativePath === "sync.json");
    // Hash original inputs before creating anything that embeds the revision.
    const inventory = files.map(file => [file.relativePath, sha256Hex(file.bytes)])
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const packageRevisionId = sha256Hex(JSON.stringify([1, lessonId, inventory]));
    if (episodeFile && syncFile) {
      const episode = JSON.parse(episodeFile.bytes.toString("utf8"));
      const sync = JSON.parse(syncFile.bytes.toString("utf8"));
      const payload = buildTranscriptPayload({
        lessonId,
        revision: packageRevisionId,
        storageKind: record.storageKind,
        episode,
        sync,
        customDisplayName: record.customDisplayName
      });
      const clean = transcriptCore.sanitizeTranscriptPayload(payload);
      const timedSteps = new Set(clean.instances?.map(instance => instance.sourceStepId));
      if (!clean.ok || !payload.hasSync || clean.syncDamaged || !Number.isFinite(sync.durationMs) || sync.durationMs <= 0
        || !clean.episode.sections.some(section => section.steps.some(step => timedSteps.has(step.id) && step.text.trim()))
        || transcriptCore.sanitizeSyncInstances(sync.instances).dropped
        || !transcriptCore.timingsFitAudio(clean.instances, sync.durationMs / 1000)) {
        throw new Error("Cloud library transcript or timings are invalid.");
      }
      const existingTranscript = files.find((file) => file.relativePath === "transcript.json");
      if (existingTranscript) {
        existingTranscript.bytes = Buffer.from(JSON.stringify(payload, null, 2), "utf8");
      } else {
        files.push({
          relativePath: "transcript.json",
          bytes: Buffer.from(JSON.stringify(payload, null, 2), "utf8")
        });
      }
    }
    const payloadFiles = files.filter((file) => file.relativePath !== "manifest.json");
    const packageContentSha = sha256Hex(Buffer.concat([
      Buffer.from(`${lessonId}:${packageRevisionId}:`),
      ...payloadFiles.map((file) => Buffer.concat([
        Buffer.from(file.relativePath),
        Buffer.from(sha256Hex(file.bytes), "hex"),
        file.bytes
      ]))
    ]));
    const metadata = record.metadata || {};
    const manifest = {
      schemaVersion: 1,
      episodeId: lessonId,
      packageRevision: packageRevisionId,
      packageSha256: packageContentSha,
      audioRevision: audioRevisionId,
      audioSize: audioBytes.length,
      audioSha256: audioRevisionId,
      title: Array.from(String(record.customDisplayName || record.title || lessonId)).slice(0, 200).join(""),
      durationSec: metadata.durationSec ?? null,
      goal: metadata.goal ?? null,
      intent: metadata.intent ?? null,
      lessonNumber: metadata.lessonNumber ?? null,
      currentTopicIds: metadata.currentTopicIds ?? [],
      reviewTopicIds: metadata.reviewTopicIds ?? [],
      requestedTopicIds: metadata.requestedTopicIds ?? [],
      expectedCatalogRevision: null,
      files: payloadFiles.map((file) => ({
        relativePath: file.relativePath,
        role: file.relativePath === "audio.mp3" ? "audio"
          : file.relativePath === "transcript.json" ? "transcript"
          : file.relativePath === "sync.json" ? "sync"
          : file.relativePath === "episode.json" ? "episode"
          : file.relativePath.includes("source-inputs") ? "source_input"
          : "metadata",
        size: file.bytes.length,
        sha256: sha256Hex(file.bytes)
      }))
    };
    files.push({
      relativePath: "manifest.json",
      bytes: Buffer.from(JSON.stringify(manifest, null, 2), "utf8")
    });
    const revisionId = packageRevisionId;
    const operationKey = crypto.createHash("sha256").update(`${lessonId}:${packageRevisionId}`).digest("hex").slice(0, 32);
    const operationVariant = "89ab"[parseInt(operationKey[16], 16) % 4];
    const operationId = `${operationKey.slice(0, 8)}-${operationKey.slice(8, 12)}-4${operationKey.slice(13, 16)}-${operationVariant}${operationKey.slice(17, 20)}-${operationKey.slice(20, 32)}`;
    return spoolStore.stageOperation({
      operationId,
      episodeId: lessonId,
      revisionId,
      manifest,
      files
    });
  }

  async function cacheOwnerRevision({ ownerId, revisionId, relativePath, bytes, expectedSha256 }) {
    await cacheStore.write({ ownerId, revisionId, relativePath, bytes });
    return cacheStore.read({ ownerId, revisionId, relativePath, expectedSha256 });
  }

  async function retryOperation(operationId) {
    if (!enabled) throw new Error("CloudLibrary cloud library is disabled.");
    if (!await consentStore.isAccepted()) throw new Error("CloudLibrary standing consent is required.");
    if (!remote) throw new Error("CloudLibrary cloud is not configured.");
    const operation = await spoolStore.readOperation(operationId);
    if (operation.state === "committed") return operation;
    await spoolStore.updateOperation(operationId, { state: "uploading" });
    // The packet is immutable: every read is hash/size checked by the spool.
    for (const file of operation.files) {
      await spoolStore.readFile(operationId, file.relativePath);
    }
    await spoolStore.updateOperation(operationId, { state: "uploaded" });
    await spoolStore.updateOperation(operationId, { state: "committing" });
    if (typeof remote.commitCloudLibraryOperation === "function") {
      const committed = await remote.commitCloudLibraryOperation(operation, async (relativePath) => {
        if (!await consentStore.isAccepted()) throw new Error("CloudLibrary consent was revoked during commit.");
        return spoolStore.readFile(operationId, relativePath);
      });
      if (!committed || committed.committed !== true) {
        await spoolStore.updateOperation(operationId, { state: "failed", lastError: "CloudLibrary commit receipt missing." });
        throw new Error("CloudLibrary lost commit acknowledgement.");
      }
    } else {
      await spoolStore.updateOperation(operationId, { state: "failed", lastError: "CloudLibrary cloud session unavailable." });
      throw new Error("CloudLibrary cloud is not configured.");
    }
    return spoolStore.updateOperation(operationId, { state: "committed", committedAt: new Date(now()).toISOString() });
  }

  async function reconcileOperation(operationId) {
    if (!enabled || !await consentStore.isAccepted()) throw new Error("Cloud library standing consent is required.");
    if (!remote || typeof remote.reconcileCloudLibraryOperation !== "function") {
      throw new Error("Cloud library owner session required.");
    }
    const operation = await spoolStore.readOperation(operationId);
    const reconciled = await remote.reconcileCloudLibraryOperation(operation);
    if (reconciled && reconciled.committed) {
      return spoolStore.updateOperation(operationId, { state: "committed", committedAt: reconciled.committedAt || new Date(now()).toISOString() });
    }
    return spoolStore.updateOperation(operationId, { state: "failed", lastError: "Cloud commit not confirmed." });
  }

  function startWorker() {
    if (!enabled) return () => {};
    let stopped = false;
    let timer = null;
    async function tick() {
      if (stopped) return;
      try {
        const operations = await spoolStore.listOperations();
        for (const operation of operations) {
          if (!operation || !operation.operationId || operation.state === "committed") continue;
          if (!await consentStore.isAccepted()) break;
          try {
            await retryOperation(operation.operationId);
          } catch {
            await spoolStore.updateOperation(operation.operationId, {
              state: "failed",
              lastError: "Cloud sync pending. Retry remains available."
            }).catch(() => null);
          }
        }
      } catch { /* worker state remains pending */ }
      timer = setTimeout(tick, 30 * 1000);
      if (timer.unref) timer.unref();
    }
    timer = setTimeout(tick, 100);
    if (timer.unref) timer.unref();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }

  return {
    status,
    acceptConsent,
    revokeConsent,
    shouldOwnNewEpisode,
    stageEpisode,
    retryOperation,
    reconcileOperation,
    startWorker,
    cacheOwnerRevision,
    listOperations: () => spoolStore.listOperations(),
    clearOwnerCache: (ownerId) => cacheStore.clearOwner(ownerId),
    spoolStore,
    cacheStore,
    consentStore
  };
}

module.exports = { FEATURE_ENV, enabledFromEnv, createCloudLibraryService };
