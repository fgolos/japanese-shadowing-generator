"use strict";

const path = require("node:path");
const { loadEnvironment } = require("../server/config/environment");
const { readConfig } = require("../server/cloudLibrary/cloudLibraryOwner");
const { createRemote } = require("../server/cloudLibrary/cloudLibraryRemote");
const { initializeLibraryRuntime, protectedRuntimeRoots, resolveLibraryRuntime } = require("../server/config/libraryRuntime");

// First installation only. No Auth, Storage or generation calls are made here.
// A configured owner UUID is checked against the real owner on the first sign-in.
function setupLibraryRuntime(env, repoRoot, ownerId) {
  if (!env.CLOUD_LIBRARY_ROOT) throw new Error("Set CLOUD_LIBRARY_ROOT to a new absolute directory outside the repository.");
  const cfg = readConfig(env);
  if (cfg.missing.length) throw new Error("Missing settings: " + cfg.missing.join(", "));
  const remote = createRemote({ url: cfg.url, publishableKey: cfg.key });
  initializeLibraryRuntime(env.CLOUD_LIBRARY_ROOT, protectedRuntimeRoots(env, repoRoot), null,
    { projectId: remote.baseUrl, ownerId });
  return resolveLibraryRuntime(env, repoRoot);
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error("Usage: npm run library:setup -- <owner-auth-uuid>");
    const env = loadEnvironment();
    setupLibraryRuntime(env, path.resolve(__dirname, ".."), process.argv[2]);
    console.log("Cloud library runtime created. Start the app and sign in to verify the configured owner.");
  } catch (error) {
    console.error("Cloud library setup stopped: " + error.message);
    process.exitCode = 1;
  }
}
module.exports = { setupLibraryRuntime };
