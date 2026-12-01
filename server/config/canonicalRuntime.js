"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { validateIsolatedRoot, noLinks } = require("../cloudLibrary/cloudLibraryDisk");
const { validateStudyContext, migrateV1StudyContext } = require("../studyContextStore");
const { validIdentity } = require("../cloudLibrary/cloudLibraryStore");

const paths = {
  LIBRARY_ROOT: "staging", ARTIFACT_ROOT: "artifacts", PUBLICATION_ROOT: "publication",
  STUDY_CONTEXT_PATH: "study-context.json", CLOUD_LIBRARY_SPOOL_ROOT: "spool",
  CLOUD_LIBRARY_CACHE_ROOT: "cache", CLOUD_LIBRARY_CONSENT_PATH: "consent.json"
};
const markerName = ".canonical-runtime-v2";

function location(root) {
  const real = fs.realpathSync.native(root);
  return process.platform === "win32" ? real.toLowerCase() : real;
}

// Called only after final verification; publish the marker last. Never adopt a
// preexisting directory, even an empty one left by an interrupted preparation.
function initializeCanonicalRuntime(target, protectedRoots, contextBytes, identity) {
  const root = validateIsolatedRoot(target, protectedRoots);
  if (!validIdentity(identity)) throw new Error("Missing verified owner/project.");
  if (contextBytes !== null) {
    const doc = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(contextBytes));
    const validate = doc?.schemaVersion === 1 ? migrateV1StudyContext : validateStudyContext;
    if (!validate(doc).ok) throw new Error("Invalid saved study context.");
  }
  fs.mkdirSync(root, {mode:0o700});
  if (contextBytes !== null) {
    const file = noLinks(path.join(root, paths.STUDY_CONTEXT_PATH));
    fs.writeFileSync(file, contextBytes, {flag:"wx",mode:0o600});
    if (!fs.readFileSync(file).equals(contextBytes)) throw new Error("Study context readback failed.");
  }
  const marker = {root:location(root),hasContext:contextBytes !== null,projectId:identity.projectId,ownerId:identity.ownerId};
  fs.writeFileSync(noLinks(path.join(root,markerName)), JSON.stringify(marker), {flag:"wx",mode:0o600});
}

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
  const recorded = JSON.parse(fs.readFileSync(marker, "utf8"));
  if (!validIdentity(recorded) || recorded.root !== location(root) || typeof recorded.hasContext !== "boolean")
    throw new Error("Unrecognized canonical runtime root.");
  if (env.SUPABASE_URL !== recorded.projectId) throw new Error("Configured project differs from prepared runtime.");
  if (recorded.hasContext) {
    const stat = fs.lstatSync(noLinks(path.join(root,paths.STUDY_CONTEXT_PATH)));
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Missing prepared study context.");
  }
  const result = { ...env, preparedIdentity:{projectId:recorded.projectId,ownerId:recorded.ownerId} };
  for (const [key, name] of Object.entries(paths)) result[key] = noLinks(path.join(root, name));
  return result;
}

module.exports = { canonicalRuntime, requestsCanonicalRuntime, initializeCanonicalRuntime };
