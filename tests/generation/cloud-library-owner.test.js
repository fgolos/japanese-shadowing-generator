"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createAppServer } = require("../../server/index");
const { CLOUD_LIBRARY_TOKEN_HEADER } = require("../../server/localRequestGuard");
const { createCloudLibraryOwnerService } = require("../../server/cloudLibrary/cloudLibraryOwner");
const { createPersistentSessionStore, REMEMBER_MS } = require("../../server/cloudLibrary/cloudLibraryPersistentSession");
const { startMockSupabase } = require("./support/mockSupabase");

async function createWorld(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-library-owner-"));
  const mock = await startMockSupabase();
  t.after(async () => {
    await mock.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const env = {
    SUPABASE_URL: mock.url,
    SUPABASE_PUBLISHABLE_KEY: mock.publishableKey,
    CLOUD_LIBRARY_OWNER_EMAIL: mock.config.ownerEmail,
    LOCALAPPDATA: root
  };
  const sessionStore = createPersistentSessionStore({
    filePath: path.join(root, "session.dpapi"),
    projectUrl: mock.url,
    ownerEmail: mock.config.ownerEmail,
    now: () => mock.clock.now,
    protect: async (target, record) => {
      await fs.writeFile(target, JSON.stringify(record), "utf8");
    },
    unprotect: async (target) => {
      try { return JSON.parse(await fs.readFile(target, "utf8")); }
      catch (error) { if (error.code === "ENOENT") return null; throw error; }
    }
  });
  const createService = () => createCloudLibraryOwnerService({
    env, fetchImpl: globalThis.fetch, now: () => mock.clock.now, persistentStore: sessionStore
  });
  return { root, env, mock, sessionStore, createService };
}

test("remembered cloud account survives a server restart for the full 30-day window", async (t) => {
  const world = await createWorld(t);
  const first = world.createService();
  const session = await first.login(world.mock.config.ownerPassword, true);
  assert.equal(session.signedIn, true);
  const rememberUntil = world.sessionStore.getRememberUntil();
  assert.ok(rememberUntil - world.mock.clock.now <= REMEMBER_MS);
  assert.ok(rememberUntil - world.mock.clock.now > REMEMBER_MS - 1000);

  await first.closeAll();
  const restarted = world.createService();
  assert.equal(restarted.session().signedIn, false, "restoring is lazy and does not claim an unchecked sign-in");
  const identity = await restarted.getCloudLibraryIdentity();
  assert.equal(identity.projectId, world.mock.url);
  assert.equal(identity.ownerId, [...world.mock.users.values()].find((user) => user.email === world.mock.config.ownerEmail).id);
  assert.equal(restarted.session().signedIn, true);
  assert.equal(world.sessionStore.getRememberUntil(), rememberUntil);
  await restarted.logout();
  assert.equal(restarted.session().signedIn, false);
});

test("temporary cloud sign-in does not persist a session", async (t) => {
  const world = await createWorld(t);
  const service = world.createService();
  const session = await service.login(world.mock.config.ownerPassword, false);
  assert.equal(session.signedIn, true);
  assert.equal(world.sessionStore.getRememberUntil(), null);
  await service.closeAll();
  assert.equal(await world.sessionStore.get(), null);
});

for (const remember of [true, false]) {
  test(`desktop HTTP sign-in preserves password and remember=${remember} through the real library service`, async (t) => {
    const world = await createWorld(t);
    const owner = world.createService();
    const server = createAppServer({
      env: { ...world.env, APP_MODE: "mock", LIBRARY_ROOT: path.join(world.root, "staging"),
        ARTIFACT_ROOT: path.join(world.root, "artifacts"), STUDY_CONTEXT_PATH: path.join(world.root, "study.json"),
        CLOUD_LIBRARY_SPOOL_ROOT: path.join(world.root, "spool"), CLOUD_LIBRARY_CACHE_ROOT: path.join(world.root, "cache"),
        CLOUD_LIBRARY_CONSENT_PATH: path.join(world.root, "consent.json") },
      cloudLibraryOwnerService: owner
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const status = await (await fetch(origin + "/api/cloud-library/status")).json();
      assert.equal(status.configured, true);
      assert.equal(status.session.signedIn, false);
      const response = await fetch(origin + "/api/cloud-library/login", {
        method: "POST", headers: { origin, [CLOUD_LIBRARY_TOKEN_HEADER]: status.token, "Content-Type": "application/json" },
        body: JSON.stringify({ password: world.mock.config.ownerPassword, remember })
      });
      const result = await response.json();
      assert.equal(response.status, 200, result.code);
      assert.equal(result.session.signedIn, true);
      assert.equal(owner.session().signedIn, true);
      assert.equal(Number.isFinite(world.sessionStore.getRememberUntil()), remember);
    } finally {
      await owner.closeAll();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
