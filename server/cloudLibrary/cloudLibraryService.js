"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { parseCloudLibraryPackage, measureAudioDuration, validatedTranscript } = require("./cloudLibraryPackage");
const { toLibraryRecord } = require("../generation/libraryEpisodeView");
const { validateRoots, withDiskLock } = require("./cloudLibraryDisk");
const { validPointer, catalogConflict, preflight } = require("./catalogPointer");
const {
  sha256Hex,
  validIdentity, sameIdentity, sameGrant, matchesSaveIntent, exactCategories, validDate, validateOperationId,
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
  protectedRoots = [],
  remote,
  now = () => Date.now()
}) {
  const enabled = enabledFromEnv(env);
  if (enabled) validateRoots({ spoolRoot, cacheRoot, consentPath,
    protectedRoots: [...protectedRoots, libraryStore?.libraryRoot, env.LIBRARY_ROOT, env.ARTIFACT_ROOT, env.STUDY_CONTEXT_PATH, env.PUBLICATION_ROOT,
      libraryStore?.libraryRoot && path.join(path.dirname(libraryStore.libraryRoot), "publication"),
      path.resolve(__dirname, "../..")] });
  const consentStore = enabled ? createCloudLibraryConsentStore({ consentPath, now }) : null;
  const spoolStore = enabled ? createCloudLibrarySpoolStore({ spoolRoot, now, isUnusedReservation }) : null;
  const cacheStore = enabled ? createCloudLibraryCacheStore({ cacheRoot }) : null;
  async function withConsentLock(work) {
    const deadline = Date.now() + 30000;
    for (;;) {
      let acquired = false;
      try {
        return await withDiskLock(spoolRoot, "consent", () => { acquired = true; return work(); });
      } catch (e) {
        if (acquired || e.code !== "CLOUD_LIBRARY_BUSY" || Date.now() >= deadline) throw e;
        await new Promise(resolve => setTimeout(resolve, crypto.randomInt(15, 60)));
      }
    }
  }
  async function identity() {
    const value = await remote?.getCloudLibraryIdentity?.();
    if (!validIdentity(value)) throw new Error("Validated cloud library owner session required.");
    return { ownerId: value.ownerId, projectId: value.projectId };
  }
  async function remoteConsent(id) {
    const row = await remote?.readCloudLibraryConsent?.(id);
    if (row?.schema_version !== 1 || row.user_id !== id.ownerId || row.revoked_at !== null ||
        !validDate(row.accepted_at) || !exactCategories(row.categories)) throw new Error("Validated remote cloud library consent required.");
    return row;
  }
  async function activeGrant(expected) {
    const local = enabled && await consentStore.read();
    if (!local || local.revokedAt || (expected && !sameGrant(local, expected))) throw new Error("Matching cloud library standing consent required.");
    const id = await identity();
    if (!sameIdentity(local, id) || (await remoteConsent(id)).accepted_at !== local.acceptedAt ||
        !await consentStore.isAccepted(local)) throw new Error("Cloud library consent does not match the live owner and project.");
    return { ...id, consentId: local.consentId, acceptedAt: local.acceptedAt };
  }
  async function shouldOwnNewEpisode() {
    try { return Boolean(await activeGrant()); } catch { return false; }
  }
  async function getCreationBinding() {
    if (!enabled) return null;
    const grant = await consentStore.read();
    return grant && !grant.revokedAt ? activeGrant(grant) : null;
  }

  async function isUnusedReservation(intent) {
    if (!libraryStore?.isCloudLibrarySaveAbsent) return false;
    try {
      return await withDiskLock(spoolRoot, "consent", async () => {
        const fresh = await spoolStore.readIntent(intent.lessonId);
        return fresh.savePhase === "reserved" && !fresh.operationId &&
          await libraryStore.isCloudLibrarySaveAbsent(intent.lessonId) === true;
      });
    } catch { return false; } // A writer may still be publishing; never skip ambiguous originals.
  }
  async function prepareLocked(lessonId, options = {}, reserved = false) {
    const { episodeId = lessonId, binding: requiredGrant } = options;
    const { expectedCatalogRevision, expectedSwitchId } = ("expectedCatalogRevision" in options || "expectedSwitchId" in options)
      ? options : { expectedCatalogRevision: null, expectedSwitchId: null };
    validateOperationId(lessonId);
    validateOperationId(episodeId);
    if (!validPointer(expectedCatalogRevision, expectedSwitchId)) throw new Error("Invalid expected catalog pointer.");
    if (!enabled) return null;
    if (requiredGrant === null && episodeId === lessonId) return null;
    const grant = await consentStore.read();
    if ((!grant || grant.revokedAt) && !requiredGrant && episodeId === lessonId && expectedCatalogRevision === null) return null;
    let binding;
    if (requiredGrant) {
      if (grant?.revokedAt || !sameGrant(grant, requiredGrant)) throw new Error("Cloud consent changed during save.");
      binding = { projectId: grant.projectId, ownerId: grant.ownerId, consentId: grant.consentId, acceptedAt: grant.acceptedAt };
    } else binding = await activeGrant(grant);
    await withDiskLock(spoolRoot, `intent-${lessonId}`, async () => {
      let existing;
      try { existing = await spoolStore.readIntent(lessonId); } catch (e) { if (e.code !== "ENOENT") throw e; }
      if (existing) {
        if (!sameGrant(existing.binding, binding) || existing.episodeId !== episodeId ||
            existing.expectedCatalogRevision !== expectedCatalogRevision || existing.expectedSwitchId !== expectedSwitchId) throw new Error("Conflicting cloud library save intent.");
      } else await spoolStore.writeIntent({ lessonId, episodeId, expectedCatalogRevision, expectedSwitchId, binding,
        ...(reserved ? { savePhase: "reserved" } : {}), createdAt: new Date(now()).toISOString() });
    });
    return binding;
  }
  async function prepareEpisodeIntent(lessonId, options) {
    if (!enabled) return null;
    return withConsentLock(() => prepareLocked(lessonId, options));
  }
  async function saveWithEpisodeIntent(lessonId, options, save) {
    if (!enabled) return { binding: null, result: await save(null) };
    return withConsentLock(async () => {
      const binding = await prepareLocked(lessonId, options, true);
      if (!binding) return { binding, result: await save(binding) };
      return withDiskLock(spoolRoot, `intent-${lessonId}`, async () => {
        const intent = await spoolStore.readIntent(lessonId);
        if (intent.operationId || intent.savePhase === "saved") throw new Error("Cloud episode already saved.");
        const result = await save(binding);
        await spoolStore.writeIntent({ ...intent, savePhase: "saved" });
        return { binding, result };
      });
    });
  }
  async function requireEpisodeBinding(lessonId) {
    let intent;
    try { intent = await spoolStore.readIntent(lessonId); }
    catch (e) { if (e.code === "ENOENT") throw new Error("Only newly created episodes with a save intent may enter the cloud library."); throw e; }
    await activeGrant(intent.binding);
    const marker = await libraryStore.getCloudLibraryBinding(lessonId);
    if (!sameGrant(marker, intent.binding)) throw new Error("Cloud library episode ownership marker does not match its creation intent.");
    return intent;
  }

  async function status() {
    if (!enabled) {
      return { enabled: false, consentAccepted: false, consent: null, pendingOperations: [] };
    }
    const consent = await consentStore.read();
    const id = await identity().catch(() => null);
    const operations = await spoolStore.listOperations();
    const intents = await spoolStore.listIncompleteIntents();
    return {
      enabled,
      consentAccepted: await shouldOwnNewEpisode(),
      localGrantActive: Boolean(consent && !consent.revokedAt),
      consent: sameIdentity(consent, id) ? consent : null,
      pendingRevoke: Boolean(consent?.pendingRevoke),
      corruptQueueCount: sameIdentity(consent, id)
        ? intents.filter(intent => intent.corrupt).length + operations.filter(op => op.corrupt).length : 0,
      pendingIntentCount: intents.filter(intent => !intent.corrupt && sameIdentity(intent.binding, id || consent)).length,
      pendingOperations: operations.filter(op => !op.corrupt && sameIdentity(op.binding, id)).map(
        ({ operationId, episodeId, state, attempts, nextAttemptAt, lastError }) => ({ operationId, episodeId, state, attempts, nextAttemptAt, lastError }))
    };
  }

  async function acceptConsent(categories) {
    if (!enabled) throw new Error("Cloud library is disabled.");
    if (!exactCategories(categories)) throw new Error("Explicit consent to every cloud library category is required.");
    return withConsentLock(async () => {
      const current = await consentStore.read();
      if (current?.pendingRevoke) throw new Error("Pending remote revocation must be confirmed first.");
      const id = await identity();
      if (current && !current.revokedAt && !sameIdentity(current, id)) throw new Error("Revoke the previous owner's local cloud consent first.");
      if (current && !current.revokedAt && sameIdentity(current, id) && await shouldOwnNewEpisode()) return current;
      const receipt = await remote.acceptCloudLibraryConsent(categories, id);
      if (receipt?.accepted !== true) throw new Error("Cloud library consent acceptance not confirmed.");
      const row = await remoteConsent(id);
      if (receipt.acceptedAt && receipt.acceptedAt !== row.accepted_at) throw new Error("Remote cloud library consent changed during acceptance.");
      return consentStore.accept(categories, id, row.accepted_at);
    });
  }

  async function revokeConsent() {
    if (!enabled) throw new Error("Cloud library is disabled.");
    return withConsentLock(async () => {
      const local = await consentStore.revoke();
      return finishRevocation(local);
    });
  }

  async function finishRevocation(local) {
    if (!local?.pendingRevoke) return local;
    if (!sameIdentity(local, await identity())) throw new Error("Pending revocation requires the original project and owner.");
    let receipt;
    try { receipt = await remote.revokeCloudLibraryConsent(local); }
    catch (error) {
      if (error?.code !== "LIBRARY_CONSENT_CHANGED") throw error;
      const current = await remote.readCloudLibraryConsent(local);
      if (current?.user_id !== local.ownerId || !validDate(current.accepted_at) || current.accepted_at === local.acceptedAt) throw error;
      return consentStore.confirmRevoke(local);
    }
    if (receipt?.revoked !== true) throw new Error("Remote revocation not confirmed.");
    return consentStore.confirmRevoke(local);
  }

  async function collectFiles(lessonId) {
    if (!validateLessonId(lessonId)) throw new Error("Invalid episode id.");
    const originals = await libraryStore.readCloudLibraryOriginals(lessonId);
    const { record } = parseCloudLibraryPackage(lessonId, originals, { includeSourceDataUrls: false });
    if (record.metadata.lessonId !== lessonId) throw new Error("Cloud library snapshot identity mismatch.");
    const files = [...originals].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([relativePath, bytes]) => ({ relativePath, bytes }));
    return { record, files };
  }

  async function stageEpisode({ lessonId }) {
    if (!enabled) throw new Error("CloudLibrary cloud library is disabled.");
    const { binding, episodeId, expectedCatalogRevision, expectedSwitchId } = await requireEpisodeBinding(lessonId);
    const { record, files } = await collectFiles(lessonId);
    const audioBytes = record.audioBuffer;
    const audioRevisionId = sha256Hex(audioBytes);
    const inventory = files.map(file => [file.relativePath, sha256Hex(file.bytes)]);
    const packageRevisionId = sha256Hex(JSON.stringify([1, episodeId, inventory]));
    const episode = record.generationResult.episode;
    const durationSec = await measureAudioDuration(audioBytes, env?.FFMPEG_PATH);
    const payload = validatedTranscript(record, episodeId, packageRevisionId, durationSec);
    files.push({ relativePath: "transcript.json", bytes: Buffer.from(JSON.stringify(payload, null, 2)) });
    const packageHash = crypto.createHash("sha256").update(`${episodeId}:${packageRevisionId}:`);
    for (const { relativePath, bytes } of files) packageHash.update(relativePath).update(Buffer.from(sha256Hex(bytes), "hex")).update(bytes);
    const summary = toLibraryRecord({ lessonId: episodeId, storageKind: record.storageKind, study: record.study,
      title: episode.title, displayName: record.validationMeta.displayTitle, canonicalEpisodeType: episode.episode_type,
      episodeStats: record.diagnostics });
    const manifest = {
      schemaVersion: 1,
      episodeId,
      packageRevision: packageRevisionId,
      packageSha256: packageHash.digest("hex"),
      audioRevision: audioRevisionId,
      audioSize: audioBytes.length,
      audioSha256: audioRevisionId,
      title: Array.from(summary.title || episodeId).slice(0, 200).join(""),
      durationSec, format: summary.format, audioKind: summary.audioKind, studyReady: summary.studyReady,
      goal: summary.goal, intent: summary.intent, lessonNumber: summary.lessonNumber,
      currentTopicIds: summary.currentTopicIds, reviewTopicIds: summary.reviewTopicIds, requestedTopicIds: summary.requestedTopicIds,
      files: files.map((file) => ({
        relativePath: file.relativePath,
        role: file.relativePath === "audio.mp3" ? "audio"
          : file.relativePath === "transcript.json" ? "transcript"
          : file.relativePath === "sync.json" ? "sync"
          : file.relativePath === "generation-result.json" ? "episode"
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
    const operationKey = sha256Hex(JSON.stringify([lessonId, episodeId, packageRevisionId, expectedCatalogRevision, expectedSwitchId])).slice(0, 32);
    const operationVariant = "89ab"[parseInt(operationKey[16], 16) % 4];
    const operationId = `${operationKey.slice(0, 8)}-${operationKey.slice(8, 12)}-4${operationKey.slice(13, 16)}-${operationVariant}${operationKey.slice(17, 20)}-${operationKey.slice(20, 32)}`;
    return spoolStore.stageOperation({
      operationId,
      episodeId, localLessonId: lessonId, expectedCatalogRevision, expectedSwitchId, binding,
      revisionId,
      manifest,
      files
    });
  }

  function failure(previous, message) {
    const attempts = Math.min(20, (previous.attempts || 0) + 1);
    return { attempts, lastError: message, nextAttemptAt: new Date(now() + Math.min(3600000, 30000 * 2 ** (attempts - 1))).toISOString() };
  }
  function syncFailure(error) {
    switch (error.code) {
      case "PUBLISH_AUTH": case "PUBLISH_SESSION": case "PUBLISH_NOT_OWNER": case "PUBLISH_DENIED":
        return "Cloud owner authorization required.";
      case "PUBLISH_TOO_LARGE": return "Cloud quota or transfer limit reached.";
      case "PUBLISH_NETWORK": return "Cloud service unavailable.";
      default: return "Cloud sync pending.";
    }
  }
  async function finishStage({ lessonId }) {
    if (!enabled) throw new Error("Cloud library is disabled.");
    validateOperationId(lessonId);
    return withDiskLock(spoolRoot, `intent-${lessonId}`, async () => {
      let intent;
      try {
        try { intent = await spoolStore.readIntent(lessonId); }
        catch (e) { if (e.code === "ENOENT") throw new Error("Only newly created episodes with a save intent may enter the cloud library."); throw e; }
        await requireEpisodeBinding(lessonId);
        if (intent.operationId) {
          const op = await spoolStore.readOperation(intent.operationId);
          if (!matchesSaveIntent(op, intent)) throw new Error("Cloud library intent conflicts with operation.");
          return op;
        }
        const existing = (await spoolStore.listOperations()).filter(op => !op.isRollback && op.localLessonId === lessonId);
        if (existing.length > 1 || (existing.length && !matchesSaveIntent(existing[0], intent))) {
          throw new Error("Cloud library save intent has conflicting operations.");
        }
        const operation = existing[0] || await stageEpisode({ lessonId });
        if (existing.length) for (const file of operation.files) await spoolStore.readFile(operation.operationId, file.relativePath);
        await spoolStore.writeIntent({ ...intent, operationId: operation.operationId, nextAttemptAt: null, lastError: null });
        return operation;
      } catch (e) {
        if (intent && !intent.operationId) await spoolStore.writeIntent({ ...intent, ...failure(intent, "Cloud package staging pending.") });
        throw e;
      }
    });
  }

  async function cacheOwnerRevision(key) {
    if (!enabled || !sameIdentity(await identity(), key)) throw new Error("Invalid cloud library cache session.");
    await cacheStore.write(key);
    if (!sameIdentity(await identity(), key)) throw new Error("Cloud library cache session changed.");
    return cacheStore.read(key);
  }

  async function runOperation(operationId, reconcileOnly) {
    if (!enabled) throw new Error("Cloud library is disabled.");
    const grant = await activeGrant();
    return withDiskLock(spoolRoot, validateOperationId(operationId), async () => {
      const op = await spoolStore.readOperation(operationId);
      if (!sameGrant(grant, op.binding)) throw new Error("Cloud operation is not bound to the current consent.");
      if (!op.isRollback) {
        const intent = await spoolStore.readIntent(op.localLessonId);
        if (intent.operationId !== operationId || !matchesSaveIntent(op, intent)) {
          throw new Error("Cloud library save intent does not authorize this operation.");
        }
      }
      if (op.state === "committed" && !reconcileOnly) return op;
      if (op.state === "conflict" && !reconcileOnly) throw catalogConflict();
      let missingReceipt = false;
      try {
        let receipt = reconcileOnly ? await remote.reconcileCloudLibraryOperation(op)
          : await preflight(op, remote.reconcileCloudLibraryOperation, remote.readCloudLibraryCatalogPointer);
        if (receipt?.committed !== true && !reconcileOnly) {
          await spoolStore.updateOperation(operationId, { state: "uploading" });
          for (const file of op.files) await spoolStore.readFile(operationId, file.relativePath);
          await activeGrant(op.binding);
          // A crash from here on must reconcile the receipt before retransmission.
          await spoolStore.updateOperation(operationId, { state: "committing" });
          receipt = op.isRollback ? await remote.rollbackCloudLibraryOperation(op) : await remote.commitCloudLibraryOperation(op, async name => {
            if (!await consentStore.isAccepted(op.binding)) throw new Error("Cloud library consent was revoked during transfer.");
            return spoolStore.readFile(operationId, name);
          });
        }
        if (receipt?.committed !== true) {
          missingReceipt = true;
          throw new Error("Cloud library commit receipt missing.");
        }
        return spoolStore.updateOperation(operationId, { state: "committed", lastError: null, nextAttemptAt: null,
          committedAt: receipt.committedAt || new Date(now()).toISOString() });
      } catch (e) {
        if (op.state === "conflict" || e.code === "CLOUD_LIBRARY_CONFLICT" || e.code === "CLOUD_LIBRARY_IMMUTABLE_CONFLICT") {
          await spoolStore.updateOperation(operationId, { state: "conflict", lastError: op.state === "conflict" ? op.lastError
            : e.code === "CLOUD_LIBRARY_IMMUTABLE_CONFLICT" ? "Immutable data conflict. Explicit resolution required."
            : "Cloud catalog base changed. Explicit resolution required.", nextAttemptAt: null });
        } else if (op.state !== "committed") await spoolStore.updateOperation(operationId, { state: "failed",
          ...failure(op, missingReceipt ? "Cloud commit receipt missing." : syncFailure(e)) });
        throw e;
      }
    });
  }
  const retryOperation = id => runOperation(id, false);
  const reconcileOperation = id => runOperation(id, true);
  async function executeRollback({ episodeId, expectedCatalogRevision, expectedSwitchId, revisionId, binding, manifestSha256, operationId }) {
    await activeGrant(binding);
    if (!binding || !expectedCatalogRevision || expectedCatalogRevision === revisionId) throw new Error("Invalid rollback.");
    await spoolStore.stageOperation({ episodeId, expectedCatalogRevision, expectedSwitchId, revisionId, binding, manifestSha256, operationId, files: [], isRollback: true });
    return retryOperation(operationId);
  }
  let stopWorker;
  async function runWorkerOnce(stopped = () => false) {
    if (!enabled || stopped()) return;
    const local = await consentStore.read();
    if (local?.pendingRevoke) {
      await withDiskLock(spoolRoot, "consent", async () => finishRevocation(await consentStore.read()));
      return;
    }
    if (!local || local.revokedAt) return;
    const grant = await activeGrant(local);
    const due = item => sameGrant(grant, item.binding) && !(Date.parse(item.nextAttemptAt) > now());
    for (const intent of (await spoolStore.listIncompleteIntents()).filter(due)) {
      if (stopped()) return;
      try { await finishStage(intent); } catch { /* retain exact intent, not a local-library scan */ }
    }
    for (const op of (await spoolStore.listOperations()).filter(due)) {
      if (stopped()) return;
      if (op.state !== "committed" && op.state !== "conflict") try { await retryOperation(op.operationId); } catch { /* state is durable */ }
    }
  }
  function startWorker() {
    if (!enabled) return () => {};
    if (stopWorker) return stopWorker;
    let stopped = false;
    let timer;
    function schedule(delay) { timer = setTimeout(tick, delay); timer.unref?.(); }
    async function tick() {
      try { await runWorkerOnce(() => stopped); } catch { /* no validated session or unavailable storage */ }
      if (!stopped) schedule(30000);
    }
    schedule(100);
    stopWorker = () => { if (!stopped) { stopped = true; clearTimeout(timer); stopWorker = null; } };
    return stopWorker;
  }

  return {
    status,
    acceptConsent,
    revokeConsent,
    shouldOwnNewEpisode,
    requireLiveBinding: activeGrant,
    getCreationBinding,
    prepareEpisodeIntent,
    saveWithEpisodeIntent,
    stageEpisode: finishStage,
    retryOperation,
    reconcileOperation,
    executeRollback,
    startWorker,
    runWorkerOnce,
    cacheOwnerRevision,
    listOperations: async () => enabled ? spoolStore.listOperations() : [],
    clearOwnerCache: async (ownerId, projectId) => { if (enabled) await cacheStore.clearOwner(ownerId, projectId); },
    spoolStore,
    cacheStore,
    consentStore
  };
}

module.exports = { FEATURE_ENV, enabledFromEnv, createCloudLibraryService };
