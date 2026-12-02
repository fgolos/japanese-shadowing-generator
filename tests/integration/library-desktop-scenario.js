"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createAppServer } = require("../../server/index");
const { createStudyContextStore } = require("../../server/studyContextStore");
const { CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");

// Only called with the synthetic owner and test roots of the disposable integration.
async function desktop(root, remote, { canonicalOnly = false, prepared = false } = {}) {
  const env = {
    APP_MODE: "mock", LIBRARY_ROOT: path.join(root, "library"), ARTIFACT_ROOT: path.join(root, "artifacts"),
    PUBLICATION_ROOT: path.join(root, "publication"), STUDY_CONTEXT_PATH: path.join(root, "study.json"),
    CLOUD_LIBRARY_ENABLED: "1", CLOUD_LIBRARY_SPOOL_ROOT: path.join(root, "spool"),
    CLOUD_LIBRARY_CACHE_ROOT: path.join(root, "cache"), CLOUD_LIBRARY_CONSENT_PATH: path.join(root, "consent.json")
  };
  if (canonicalOnly) {
    await require("node:fs/promises").mkdir(root, { recursive:true });
    env.CLOUD_LIBRARY_CUTOVER_APPROVED = "1";
    env.CLOUD_LIBRARY_CUTOVER_ROOT = path.join(root,"canonical");
    const identity = await remote.getCloudLibraryIdentity();
    env.SUPABASE_URL = identity.projectId;
    if (!prepared) require("../../server/config/canonicalRuntime").initializeCanonicalRuntime(env.CLOUD_LIBRARY_CUTOVER_ROOT,
      [env.LIBRARY_ROOT,env.ARTIFACT_ROOT,env.STUDY_CONTEXT_PATH,env.PUBLICATION_ROOT],null,identity);
  }
  const server = createAppServer({ env, ...(canonicalOnly ? {} : {studyContextStore: createStudyContextStore({ filePath: env.STUDY_CONTEXT_PATH })}),
    publishService: { ...remote, describeConfig: () => ({ configured: true }), session: () => ({ signedIn:true }),
      cloudStatus: async () => ({ session: { signedIn: true }, check: { fresh: false }, episodes: {} }),
      closeAll: async () => {} } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const token = (await (await fetch(`${origin}/api/publish/config`)).json()).token;
  assert.ok(token);
  return {
    origin,
    async request(route, body) {
      const response = await fetch(origin + route, {
        method: body === undefined ? "GET" : "POST", headers: { origin, "x-publish-token": token, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      assert.equal(response.status, 200, route);
      return response;
    },
    close: () => new Promise(resolve => server.close(resolve))
  };
}

async function generateThroughDesktop(root, remote) {
  const app = await desktop(root, remote);
  try {
    await app.request("/api/cloud-library/consent", { accepted: true, categories: CONSENT_CATEGORIES });
    const request = { input: { text: "Практика ～たら и ～ても, урок 25", images: [] },
      practiceFormat: "active_production_drill", practiceLength: "short",
      studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } };
    const result = await (await app.request("/api/generate-episode", request)).json();
    assert.ok(result.lessonId, "mock generation must return a durable episode");
    const deadline = Date.now() + 90000;
    for (;;) {
      const row = (await remote.listCloudLibraryCatalog()).find(r => `cloud-${r.episode_id}` === result.lessonId);
      if (row) return { request, row };
      assert.ok(Date.now() < deadline, "automatic worker did not commit generated episode");
      await delay(350);
    }
  } finally { await app.close(); }
}

module.exports = { desktop, generateThroughDesktop };
