"use strict";

const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const HASH = /^[a-f\d]{64}$/;
const validPointer = (revision, switchId, allowAbsent = true) =>
  (allowAbsent && revision === null && switchId === null) ||
  (typeof revision === "string" && HASH.test(revision) && typeof switchId === "string" && UUID.test(switchId));
const hasExpectedPointer = op => validPointer(op.expectedCatalogRevision, op.expectedSwitchId, !op.isRollback);
const catalogConflict = () => Object.assign(new Error("Cloud library revision conflict; staged originals retained."),
  { code: "CLOUD_LIBRARY_CONFLICT", status: 409 });

async function preflight(op, reconcile, readPointer) {
  if (!hasExpectedPointer(op)) throw new Error("Invalid expected catalog pointer.");
  const receipt = await reconcile(op);
  if (receipt?.committed === true) return receipt;
  if (receipt?.committed !== false) throw new Error("Invalid cloud operation receipt.");
  const row = await readPointer(op.episodeId, op.binding);
  if (row !== null && !validPointer(row?.active_revision, row?.switch_id, false)) throw new Error("Invalid catalog pointer.");
  if ((row?.active_revision ?? null) === op.expectedCatalogRevision && (row?.switch_id ?? null) === op.expectedSwitchId) return receipt;
  // A concurrent copy may have committed between the receipt and pointer reads.
  const concurrent = await reconcile(op);
  if (concurrent?.committed === true) return concurrent;
  if (concurrent?.committed !== false) throw new Error("Invalid cloud operation receipt.");
  throw catalogConflict();
}

module.exports = { UUID, HASH, validPointer, hasExpectedPointer, catalogConflict, preflight };
