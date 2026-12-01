"use strict";

function syntheticOwner() {
  const identity = { projectId: "https://synthetic.invalid", ownerId: "11111111-1111-4111-8111-111111111111" };
  let row = null;
  return {
    getCloudLibraryIdentity: async () => ({ ...identity }),
    readCloudLibraryCatalogPointer: async () => null,
    reconcileCloudLibraryOperation: async () => ({ committed: false }),
    readCloudLibraryConsent: async () => row && { ...row },
    acceptCloudLibraryConsent: async categories => {
      row = { user_id: identity.ownerId, schema_version: 1, accepted_at: new Date().toISOString(),
        categories: [...categories], revoked_at: null };
      return { accepted: true };
    },
    revokeCloudLibraryConsent: async () => {
      if (row) row.revoked_at = new Date().toISOString();
      return { revoked: true };
    }
  };
}
async function stageLinkedUpload(store, args) {
  const op = await store.stageOperation(args);
  const { operationId, episodeId, localLessonId, binding, expectedCatalogRevision, expectedSwitchId } = op;
  await store.writeIntent({ lessonId: localLessonId, episodeId, binding, expectedCatalogRevision, expectedSwitchId, operationId });
  return op;
}
module.exports = { syntheticOwner, stageLinkedUpload };
