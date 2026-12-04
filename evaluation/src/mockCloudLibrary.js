"use strict";

const { randomUUID, createHash } = require("node:crypto");

// An isolated remote for evaluation: the application still uses its real
// consent, spool, worker, catalog and revision-validation paths.
function createMockCloudLibrary() {
  const identity = {
    projectId: "https://evaluation.invalid",
    ownerId: "11111111-1111-4111-8111-111111111111",
    sessionEpoch: randomUUID(),
    expiresAt: Date.now() + 24 * 60 * 60 * 1000
  };
  const rows = new Map(), packages = new Map(), receipts = new Map();
  let consent = null;
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  return {
    describeConfig: () => ({ configured: true }),
    session: () => ({ signedIn: true }),
    closeAll: async () => {},
    getCloudLibraryIdentity: async () => ({ ...identity }),
    readCloudLibraryConsent: async () => consent && { ...consent },
    acceptCloudLibraryConsent: async categories => {
      consent = { user_id: identity.ownerId, schema_version: 1, accepted_at: new Date().toISOString(),
        categories: [...categories], revoked_at: null };
      return { accepted: true, acceptedAt: consent.accepted_at };
    },
    revokeCloudLibraryConsent: async () => {
      if (consent) consent.revoked_at = new Date().toISOString();
      return { revoked: true };
    },
    listCloudLibraryCatalog: async () => [...rows.values()],
    readCloudLibraryCatalogPointer: async episodeId => rows.get(episodeId) || null,
    reconcileCloudLibraryOperation: async op => receipts.get(op.operationId) || { committed: false },
    commitCloudLibraryOperation: async (op, read) => {
      const current = rows.get(op.episodeId);
      if ((current?.active_revision || null) !== op.expectedCatalogRevision ||
          (current?.switch_id || null) !== op.expectedSwitchId) {
        throw Object.assign(new Error("Catalog changed."), { code: "CLOUD_LIBRARY_CONFLICT" });
      }
      const files = new Map();
      for (const file of op.files) files.set(file.relativePath, await read(file.relativePath));
      const manifestBytes = files.get("manifest.json");
      if (!manifestBytes) throw new Error("Missing manifest.");
      const manifestSha256 = hash(manifestBytes);
      packages.set(`${op.episodeId}:${op.revisionId}`, {
        ...identity, manifestBytes, manifestSha256, manifest: op.manifest, files
      });
      rows.set(op.episodeId, {
        owner_id: identity.ownerId, episode_id: op.episodeId, active_revision: op.revisionId,
        previous_revision: current?.active_revision || null, switch_id: op.operationId,
        manifest_sha256: manifestSha256, listener_visible: true, created_at: current?.created_at || op.createdAt, updated_at: op.createdAt
      });
      const receipt = { committed: true, committedAt: new Date().toISOString() };
      receipts.set(op.operationId, receipt);
      return receipt;
    },
    rollbackCloudLibraryOperation: async op => {
      const current = rows.get(op.episodeId);
      const pkg = packages.get(`${op.episodeId}:${op.revisionId}`);
      if (!current || current.active_revision !== op.expectedCatalogRevision ||
          current.switch_id !== op.expectedSwitchId || !pkg ||
          pkg.manifestSha256 !== op.manifestSha256 || current.previous_revision !== op.revisionId) {
        throw Object.assign(new Error("Catalog changed."), { code: "CLOUD_LIBRARY_CONFLICT" });
      }
      rows.set(op.episodeId, { ...current, active_revision: op.revisionId,
        previous_revision: current.active_revision, switch_id: op.operationId,
        manifest_sha256: pkg.manifestSha256, updated_at: new Date().toISOString() });
      const receipt = { committed: true, committedAt: new Date().toISOString() };
      receipts.set(op.operationId, receipt);
      return receipt;
    },
    readCloudLibraryRevision: async (episodeId, revision) => {
      const pkg = packages.get(`${episodeId}:${revision}`);
      if (!pkg) throw new Error("Revision not found.");
      return pkg;
    },
    readCloudLibraryPackage: async (episodeId, revision) => {
      const pkg = packages.get(`${episodeId}:${revision}`);
      if (!pkg) throw new Error("Revision not found.");
      return pkg;
    }
  };
}

module.exports = { createMockCloudLibrary };
