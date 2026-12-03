"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { validateIsolatedRoot, noLinks } = require("../cloudLibrary/cloudLibraryDisk");
const { validateStudyContext, migrateV1StudyContext } = require("../studyContextStore");
const { validIdentity } = require("../cloudLibrary/cloudLibraryStore");

const paths = {
  LIBRARY_ROOT: "staging", ARTIFACT_ROOT: "artifacts",
  STUDY_CONTEXT_PATH: "study-context.json", CLOUD_LIBRARY_SPOOL_ROOT: "spool",
  CLOUD_LIBRARY_CACHE_ROOT: "cache", CLOUD_LIBRARY_CONSENT_PATH: "consent.json"
};
const markerName = ".cloud-library-runtime-v1";
const legacyMarkerName = ".canonical-runtime-v2";

function location(root) {
  const real = fs.realpathSync.native(root);
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function readMarker(root, name) {
  const file = noLinks(path.join(root, name));
  const recorded = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!validIdentity(recorded) || recorded.root !== location(root) || typeof recorded.hasContext !== "boolean") {
    throw new Error("Unrecognized prepared cloud library runtime.");
  }
  return recorded;
}

function validateContext(root, recorded) {
  if (!recorded.hasContext) return;
  const file = noLinks(path.join(root, paths.STUDY_CONTEXT_PATH));
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Missing prepared study context.");
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  const validate = doc?.schemaVersion === 1 ? migrateV1StudyContext : validateStudyContext;
  if (!validate(doc).ok) throw new Error("Invalid prepared study context.");
}

function configuredProjectMatches(env, recorded) {
  if (!env.SUPABASE_URL) throw new Error("Configure the prepared cloud library project before starting the application.");
  let project;
  try { project = new URL(env.SUPABASE_URL).origin; } catch { project = ""; }
  if (project !== recorded.projectId) throw new Error("Configured project differs from prepared runtime.");
}

function discoverRuntimeRoot(env, repoRoot) {
  if (env.CANONICAL_RUNTIME_ROOT) return path.resolve(env.CANONICAL_RUNTIME_ROOT);
  if (!env.SUPABASE_URL || !env.LOCALAPPDATA || !fs.existsSync(env.LOCALAPPDATA)) return null;
  const candidates = [];
  for (const entry of fs.readdirSync(env.LOCALAPPDATA, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const root = path.join(env.LOCALAPPDATA, entry.name);
    if (fs.existsSync(path.join(root, markerName)) || fs.existsSync(path.join(root, legacyMarkerName))) candidates.push(root);
  }
  if (candidates.length > 1) throw new Error("Multiple prepared cloud library runtimes were found.");
  if (candidates.length === 0) return null;
  return validateIsolatedRoot(candidates[0], [repoRoot]);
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

function canonicalRuntime(env, repoRoot) {
  const target = discoverRuntimeRoot(env, repoRoot);
  if (!target) return env;
  const protectedRoots = [repoRoot, ...Object.keys(paths).map(key => env[key])];
  const root = validateIsolatedRoot(target, protectedRoots);
  let recorded;
  if (fs.existsSync(path.join(root, markerName))) {
    recorded = readMarker(root, markerName);
  } else {
    recorded = readMarker(root, legacyMarkerName);
    configuredProjectMatches(env, recorded);
    validateContext(root, recorded);
    fs.writeFileSync(noLinks(path.join(root, markerName)), JSON.stringify(recorded), { flag: "wx", mode: 0o600 });
  }
  configuredProjectMatches(env, recorded);
  validateContext(root, recorded);
  const result = { ...env, preparedIdentity:{projectId:recorded.projectId,ownerId:recorded.ownerId} };
  for (const [key, name] of Object.entries(paths)) result[key] = noLinks(path.join(root, name));
  return result;
}

module.exports = { canonicalRuntime, initializeCanonicalRuntime };
