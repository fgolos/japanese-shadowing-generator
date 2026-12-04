"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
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
  return { env, mock, sessionStore, createService };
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
