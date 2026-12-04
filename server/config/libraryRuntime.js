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

function location(root) {
  const real = fs.realpathSync.native(root);
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function validateRuntimeRecord(root, recorded) {
  if (!validIdentity(recorded) || recorded.root !== location(root) || typeof recorded.hasContext !== "boolean") {
    throw new Error("Unrecognized owner-bound cloud library runtime.");
  }
  validateContext(root, recorded);
  return recorded;
}

function validateContext(root, recorded) {
  const file = noLinks(path.join(root, paths.STUDY_CONTEXT_PATH));
  if (!recorded.hasContext && !fs.existsSync(file)) return;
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

function protectedRuntimeRoots(env, repoRoot) {
  return [repoRoot, ...Object.keys(paths).map(key => env[key])].filter(Boolean);
}

// Create a deliberately new runtime. The configured owner is verified against Auth
// and app_owner on sign-in before any cloud operation. Never adopt existing files here.
function initializeLibraryRuntime(target, protectedRoots, contextBytes, identity) {
  const root = validateIsolatedRoot(target, protectedRoots);
  if (!validIdentity(identity)) throw new Error("A valid owner UUID and project origin are required.");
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

function resolveLibraryRuntime(env, repoRoot) {
  // In-process test harnesses inject isolated storage and a mock remote. The
  // executable desktop server requires a bound runtime before creating services.
  if (!env.CLOUD_LIBRARY_ROOT) return env;
  const root = validateIsolatedRoot(env.CLOUD_LIBRARY_ROOT, protectedRuntimeRoots(env, repoRoot));
  const file = noLinks(path.join(root, markerName));
  if (!fs.existsSync(file)) throw new Error("Cloud library runtime is not configured. Select the existing runtime or run the first-install setup.");
  const recorded = validateRuntimeRecord(root, JSON.parse(fs.readFileSync(file, "utf8")));
  configuredProjectMatches(env, recorded);
  const result = { ...env, preparedIdentity: { projectId: recorded.projectId, ownerId: recorded.ownerId } };
  for (const [key, name] of Object.entries(paths)) result[key] = noLinks(path.join(root, name));
  return result;
}

module.exports = { resolveLibraryRuntime, initializeLibraryRuntime, protectedRuntimeRoots, validateRuntimeRecord, markerName };
