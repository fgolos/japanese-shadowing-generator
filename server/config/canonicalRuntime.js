"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { validateIsolatedRoot, noLinks } = require("../cloudLibrary/cloudLibraryDisk");

const paths = {
  LIBRARY_ROOT: "staging", ARTIFACT_ROOT: "artifacts", PUBLICATION_ROOT: "publication",
  STUDY_CONTEXT_PATH: "study-context.json", CLOUD_LIBRARY_SPOOL_ROOT: "spool",
  CLOUD_LIBRARY_CACHE_ROOT: "cache", CLOUD_LIBRARY_CONSENT_PATH: "consent.json"
};
const markerName = ".canonical-runtime-v1";

function requestsCanonicalRuntime(env) {
  return Boolean(env.CLOUD_LIBRARY_CUTOVER_ROOT) || ![undefined, "", "0"].includes(env.CLOUD_LIBRARY_CUTOVER_APPROVED);
}

function canonicalRuntime(env, repoRoot) {
  const approval = env.CLOUD_LIBRARY_CUTOVER_APPROVED;
  const target = env.CLOUD_LIBRARY_CUTOVER_ROOT;
  if (!requestsCanonicalRuntime(env)) return env;
  if (approval !== "1" || env.CLOUD_LIBRARY_ENABLED !== "1" || !target) {
    throw new Error("Canonical runtime requires explicit cutover approval, cloud library enablement and a fresh root.");
  }
  const protectedRoots = [repoRoot, ...Object.keys(paths).map(key => env[key])];
  if (env.LIBRARY_ROOT) protectedRoots.push(path.join(path.dirname(path.resolve(env.LIBRARY_ROOT)), "publication"));
  const root = validateIsolatedRoot(target, protectedRoots);
  const marker = noLinks(path.join(root, markerName));
  // Never adopt an existing A library, a pilot spool or an unverified restore.
  // A crash before writing the marker leaves an unstartable root, not an adopted one.
  let created = false;
  try { fs.mkdirSync(root, { mode: 0o700 }); created = true; }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const realRoot = fs.realpathSync.native(root);
  const signature = JSON.stringify(["canonical-only-v1", process.platform === "win32" ? realRoot.toLowerCase() : realRoot]);
  if (created) fs.writeFileSync(marker, signature, { flag: "wx", mode: 0o600 });
  if (fs.readFileSync(marker, "utf8") !== signature) throw new Error("Unrecognized canonical runtime root.");
  const result = { ...env };
  for (const [key, name] of Object.entries(paths)) result[key] = noLinks(path.join(root, name));
  return result;
}

module.exports = { canonicalRuntime, requestsCanonicalRuntime };
