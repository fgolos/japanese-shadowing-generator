"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createPersistentSessionStore, REMEMBER_MS } = require("../../server/cloudLibrary/cloudLibraryPersistentSession");

const session = Object.freeze({
  access_token: "synthetic-access-token",
  refresh_token: "synthetic-refresh-token",
  expires_at: 1_900_000_000,
  user: { id: "11111111-1111-4111-8111-111111111111", email: "owner@example.test" }
});

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "persistent-session-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const filePath = path.join(root, "owner-session.dpapi");
  let now = 1_800_000_000_000;
  const protect = options.protect || (async (target, record) => {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(record), "utf8");
  });
  const unprotect = options.unprotect || (async (target) => JSON.parse(await fs.readFile(target, "utf8")));
  const create = () => createPersistentSessionStore({
    filePath, projectUrl: "https://project.example.test", ownerEmail: "owner@example.test",
    now: () => now, protect, unprotect
  });
  return { filePath, create, setNow(value) { now = value; }, getNow: () => now };
}

test("remembered session has a fixed deadline across refresh and restart, then removes the expired record", async (t) => {
  const f = await fixture(t);
  const first = f.create();
  await first.set(session, { explicitSignIn: true });
  const deadline = first.getRememberUntil();
  assert.equal(deadline, f.getNow() + REMEMBER_MS);

  f.setNow(f.getNow() + REMEMBER_MS - 1000);
  const restarted = f.create();
  assert.deepEqual(await restarted.get(), session);
  assert.equal(restarted.getRememberUntil(), deadline);
  assert.equal(await restarted.set({ ...session, refresh_token: "rotated-refresh-token" }, { refresh: true }), true);
  assert.equal(restarted.getRememberUntil(), deadline, "refresh cannot slide the deadline");

  f.setNow(deadline);
  assert.equal(await restarted.get(), null);
  assert.equal(await fs.stat(f.filePath).then(() => true, () => false), false, "expired credentials are deleted");
});

test("a refresh cannot create a new deadline after the remembered record expires", async (t) => {
  const f = await fixture(t);
  const store = f.create();
  await store.set(session, { explicitSignIn: true });
  f.setNow(store.getRememberUntil());
  assert.equal(await store.set({ ...session, refresh_token: "rotated-refresh-token" }, { refresh: true }), false);
  assert.equal(await store.get(), null);
  assert.equal(await fs.stat(f.filePath).then(() => true, () => false), false);
});

test("protected-storage read failures are reported instead of looking like a signed-out session", async (t) => {
  const f = await fixture(t, { unprotect: async () => { throw new Error("synthetic DPAPI failure"); } });
  await assert.rejects(f.create().get(), (error) => error.code === "CLOUD_LIBRARY_STORAGE");
});

test("clear fences an in-flight DPAPI read so it cannot restore credentials after logout", async (t) => {
  let entered;
  let release;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const f = await fixture(t, {
    unprotect: async (target) => {
      const record = JSON.parse(await fs.readFile(target, "utf8"));
      entered();
      await gate;
      return record;
    }
  });
  const seed = f.create();
  await seed.set(session, { explicitSignIn: true });
  const store = f.create();
  const restoring = store.get();
  await started;
  const clearing = store.clear();
  release();
  await Promise.all([restoring, clearing]);
  assert.equal(await store.get(), null);
  assert.equal(await fs.stat(f.filePath).then(() => true, () => false), false);
});

test("logout fences a DPAPI write already in progress", async (t) => {
  let entered;
  let release;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const f = await fixture(t, {
    protect: async (target, record) => {
      entered();
      await gate;
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, JSON.stringify(record), "utf8");
    }
  });
  const store = f.create();
  const writing = store.set(session, { explicitSignIn: true });
  await started;
  const clearing = store.clear();
  release();
  await Promise.all([writing, clearing]);
  assert.equal(await store.get(), null);
  assert.equal(await fs.stat(f.filePath).then(() => true, () => false), false);
});

test("Windows DPAPI protects and restores only synthetic session data", {
  skip: process.platform !== "win32"
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "persistent-session-dpapi-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const filePath = path.join(root, "owner-session.dpapi");
  const options = { filePath, projectUrl: "https://project.example.test", ownerEmail: "owner@example.test" };
  const store = createPersistentSessionStore(options);
  await store.set(session, { explicitSignIn: true });
  assert.doesNotMatch(await fs.readFile(filePath, "utf8"), /synthetic-(?:access|refresh)-token/);
  assert.deepEqual(await createPersistentSessionStore(options).get(), session);
});
