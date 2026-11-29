"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const fsp = require("node:fs/promises");
const {
  sha256Hex,
  createC1ConsentStore,
  createC1SpoolStore,
  createC1CacheStore
} = require("./c1Store");

const FEATURE_ENV = "C1_CLOUD_LIBRARY_ENABLED";

function enabledFromEnv(env) {
  return String(env && env[FEATURE_ENV] || "").trim().toLowerCase() === "1";
}

function validateLessonId(lessonId) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(lessonId || ""));
}

function createC1Service({
  env,
  libraryStore,
  spoolRoot,
  cacheRoot,
  consentPath,
  remote,
  now = () => Date.now()
}) {
  const enabled = enabledFromEnv(env);
  if (enabled && !spoolRoot) throw new Error("C1_CLOUD_SPOOL_ROOT is required when C1 is enabled.");
  const consentStore = createC1ConsentStore({
    consentPath: consentPath || path.join(spoolRoot || path.join(process.cwd(), ".c1"), "consent.json"),
    now
  });
  const spoolStore = createC1SpoolStore({ spoolRoot: spoolRoot || path.join(process.cwd(), ".c1", "spool"), now });
  const cacheStore = createC1CacheStore({ cacheRoot: cacheRoot || path.join(process.cwd(), ".c1", "cache"), now });

  async function status() {
    const consent = await consentStore.read();
    return {
      enabled,
      consentAccepted: await consentStore.isAccepted(),
      consent,
      pendingOperations: enabled ? await spoolStore.listOperations() : []
    };
  }

  async function acceptConsent(categories) {
    if (!enabled) throw new Error("C1 cloud library is disabled.");
    const local = await consentStore.accept(categories);
    if (remote && typeof remote.acceptC1Consent === "function") await remote.acceptC1Consent(categories);
    return local;
  }

  async function revokeConsent() {
    const local = await consentStore.revoke();
    if (remote && typeof remote.revokeC1Consent === "function") await remote.revokeC1Consent();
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

    try {
      const transcript = await libraryStore.readLessonTranscript(lessonId);
      if (transcript && transcript.episode) {
        files.push({
          relativePath: "episode.json",
          bytes: Buffer.from(JSON.stringify(transcript.episode, null, 2), "utf8")
        });
      }
      if (transcript && transcript.sync) {
        files.push({
          relativePath: "sync.json",
          bytes: Buffer.from(JSON.stringify(transcript.sync, null, 2), "utf8")
        });
      }
    } catch { /* transcript is optional */ }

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

    return { record, audio, files };
  }

  async function stageEpisode({ lessonId }) {
    if (!enabled) throw new Error("C1 cloud library is disabled.");
    if (!await consentStore.isAccepted()) throw new Error("C1 standing consent is required.");
    const { record, audio, files } = await collectFiles(lessonId);
    const audioBytes = await fsp.readFile(audio.filePath);
    const audioRevisionId = sha256Hex(audioBytes);
    const packageRevisionId = sha256Hex(Buffer.concat([
      Buffer.from(`${lessonId}:`),
      ...files.map((file) => Buffer.concat([
        Buffer.from(file.relativePath),
        Buffer.from(sha256Hex(file.bytes), "hex"),
        file.bytes
      ]))
    ]));
    const revisionId = packageRevisionId;
    const operationKey = crypto.createHash("sha256").update(`${lessonId}:${packageRevisionId}`).digest("hex").slice(0, 32);
    const operationVariant = "89ab"[parseInt(operationKey[16], 16) % 4];
    const operationId = `${operationKey.slice(0, 8)}-${operationKey.slice(8, 12)}-4${operationKey.slice(13, 16)}-${operationVariant}${operationKey.slice(17, 20)}-${operationKey.slice(20, 32)}`;
    let expectedCatalogRevision = null;
    if (remote && typeof remote.readC1CatalogActive === "function") {
      expectedCatalogRevision = await remote.readC1CatalogActive(lessonId);
    }
    return spoolStore.stageOperation({
      operationId,
      episodeId: lessonId,
      revisionId,
      manifest: {
        schemaVersion: 1,
        contentCategoryManifestVersion: 1,
        episodeId: lessonId,
        audioRevision: audioRevisionId,
        packageRevision: packageRevisionId,
        title: String(record && (record.title || record.customDisplayName) || lessonId).slice(0, 200),
        expectedCatalogRevision,
        audioSize: audioBytes.length,
        audioSha256: sha256Hex(audioBytes)
      },
      files
    });
  }

  async function cacheOwnerRevision({ ownerId, revisionId, relativePath, bytes, expectedSha256 }) {
    await cacheStore.write({ ownerId, revisionId, relativePath, bytes });
    return cacheStore.read({ ownerId, revisionId, relativePath, expectedSha256 });
  }

  async function retryOperation(operationId) {
    if (!enabled) throw new Error("C1 cloud library is disabled.");
    if (!await consentStore.isAccepted()) throw new Error("C1 standing consent is required.");
    if (!remote) throw new Error("C1 cloud is not configured.");
    const operation = await spoolStore.readOperation(operationId);
    if (operation.state === "committed") return operation;
    await spoolStore.updateOperation(operationId, { state: "uploading" });
    // The packet is immutable: every read is hash/size checked by the spool.
    for (const file of operation.files) {
      await spoolStore.readFile(operationId, file.relativePath);
    }
    await spoolStore.updateOperation(operationId, { state: "uploaded" });
    await spoolStore.updateOperation(operationId, { state: "committing" });
    if (typeof remote.commitC1Operation === "function") {
      const committed = await remote.commitC1Operation(operation, async (relativePath) => {
        if (!await consentStore.isAccepted()) throw new Error("C1 consent was revoked during commit.");
        return spoolStore.readFile(operationId, relativePath);
      });
      if (!committed || committed.committed !== true) {
        await spoolStore.updateOperation(operationId, { state: "failed", lastError: "C1 commit receipt missing." });
        throw new Error("C1 lost commit acknowledgement.");
      }
    } else {
      await spoolStore.updateOperation(operationId, { state: "failed", lastError: "C1 cloud session unavailable." });
      throw new Error("C1 cloud is not configured.");
    }
    return spoolStore.updateOperation(operationId, { state: "committed", committedAt: new Date(now()).toISOString() });
  }

  async function reconcileOperation(operationId) {
    if (!remote || typeof remote.reconcileC1Operation !== "function") {
      return spoolStore.readOperation(operationId);
    }
    const operation = await spoolStore.readOperation(operationId);
    const reconciled = await remote.reconcileC1Operation(operation);
    if (reconciled && reconciled.committed) {
      return spoolStore.updateOperation(operationId, { state: "committed", committedAt: reconciled.committedAt || new Date(now()).toISOString() });
    }
    return spoolStore.updateOperation(operationId, { state: "failed", lastError: "Cloud commit not confirmed." });
  }

  return {
    status,
    acceptConsent,
    revokeConsent,
    stageEpisode,
    retryOperation,
    reconcileOperation,
    cacheOwnerRevision,
    listOperations: () => spoolStore.listOperations(),
    clearOwnerCache: (ownerId) => cacheStore.clearOwner(ownerId),
    spoolStore,
    cacheStore,
    consentStore
  };
}

module.exports = { FEATURE_ENV, enabledFromEnv, createC1Service };
