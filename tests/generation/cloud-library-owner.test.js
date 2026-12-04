"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createAppServer } = require("../../server/index");
const { CLOUD_LIBRARY_TOKEN_HEADER } = require("../../server/localRequestGuard");
const { createCloudLibraryOwnerService } = require("../../server/cloudLibrary/cloudLibraryOwner");
const { REMEMBER_MS } = require("../../server/cloudLibrary/cloudLibraryBrowserSession");
const { startMockSupabase } = require("./support/mockSupabase");

async function createWorld(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cloud-library-owner-"));
  const mock = await startMockSupabase();
  t.after(async () => {
    await mock.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const env = {
    SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey,
    CLOUD_LIBRARY_OWNER_EMAIL: mock.config.ownerEmail, LOCALAPPDATA: root,
    APP_MODE: "mock", LIBRARY_ROOT: path.join(root, "staging"), ARTIFACT_ROOT: path.join(root, "artifacts"),
    STUDY_CONTEXT_PATH: path.join(root, "study.json"), CLOUD_LIBRARY_SPOOL_ROOT: path.join(root, "spool"),
    CLOUD_LIBRARY_CACHE_ROOT: path.join(root, "cache"), CLOUD_LIBRARY_CONSENT_PATH: path.join(root, "consent.json")
  };
  async function start(cookie = "") {
    const owner = createCloudLibraryOwnerService({ env, fetchImpl: globalThis.fetch, now: () => mock.clock.now });
    const server = createAppServer({ env, cloudLibraryOwnerService: owner });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    let token;
    async function request(route, body, extraHeaders = {}) {
      const response = await fetch(origin + route, {
        method: body === undefined ? "GET" : "POST", headers: { origin, ...(cookie ? { Cookie: cookie } : {}),
          ...(token ? { [CLOUD_LIBRARY_TOKEN_HEADER]: token } : {}), "Content-Type": "application/json", ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const payload = await response.json();
      if (payload.token) token = payload.token;
      const header = response.headers.get("set-cookie");
      if (header) cookie = /Max-Age=0$/.test(header) ? "" : header.split(";")[0];
      return { status: response.status, payload, header };
    }
    return { owner, request, cookie: () => cookie, close: async () => {
      await owner.closeAll(); await new Promise(resolve => server.close(resolve));
    } };
  }
  return { root, mock, start };
}

for (const remember of [true, false]) {
  test(`desktop HTTP sign-in preserves password and remember=${remember} through the real library service`, async (t) => {
    const world = await createWorld(t);
    const app = await world.start();
    try {
      const status = await app.request("/api/cloud-library/status");
      assert.equal(status.payload.configured, true);
      assert.equal(status.payload.session.signedIn, false);
      const result = await app.request("/api/cloud-library/login", { password: world.mock.config.ownerPassword, remember });
      assert.equal(result.status, 200, result.payload.code);
      assert.equal(result.payload.session.signedIn, true);
      assert.equal(app.owner.session().signedIn, true);
      assert.equal(Boolean(app.cookie()), remember);
      assert.ok(!(await fs.readdir(world.root)).includes("JapaneseShadowingGenerator"), "no local session files");
      if (remember) assert.match(result.header, /HttpOnly; SameSite=Strict; Secure; Max-Age=(?:2591999|2592000)$/);
    } finally { await app.close(); }
  });
}

test("remembered cookie restores the verified owner after restart and never rotates in a detached worker", async (t) => {
  const world = await createWorld(t);
  const first = await world.start();
  let cookie, deadline;
  try {
    await first.request("/api/cloud-library/status");
    const signedIn = await first.request("/api/cloud-library/login", { password: world.mock.config.ownerPassword, remember: true });
    assert.equal(signedIn.status, 200);
    cookie = first.cookie();
    deadline = Date.parse(signedIn.payload.session.maxExpiresAt);
    assert.ok(deadline - world.mock.clock.now <= REMEMBER_MS && deadline - world.mock.clock.now > REMEMBER_MS - 1000);
  } finally { await first.close(); }
  const restarted = await world.start(cookie);
  try {
    await assert.rejects(restarted.owner.getCloudLibraryIdentity(), error => error.code === "CLOUD_LIBRARY_SESSION");
    const restored = await restarted.request("/api/cloud-library/status");
    assert.equal(restored.payload.session.signedIn, true);
    assert.equal(Date.parse(restored.payload.session.maxExpiresAt), deadline);
    assert.notEqual(restarted.cookie(), cookie);
    const identity = await restarted.owner.getCloudLibraryIdentity();
    assert.equal(identity.projectId, world.mock.url);
    assert.equal(identity.ownerId, world.mock.users.get(world.mock.config.ownerEmail).id);
    world.mock.clock.advance(3600 * 1000);
    const refreshes = () => world.mock.rawUrls.filter(url => url.includes("grant_type=refresh_token")).length;
    const before = refreshes();
    await assert.rejects(restarted.owner.getCloudLibraryIdentity(), error => error.code === "CLOUD_LIBRARY_NETWORK");
    assert.equal(refreshes(), before, "no detached refresh request reaches Supabase");
    const beforeCookie = restarted.cookie();
    const refreshed = await restarted.request("/api/cloud-library/status");
    assert.equal(refreshed.payload.session.signedIn, true);
    assert.equal(refreshes(), before + 1);
    assert.notEqual(restarted.cookie(), beforeCookie);
    assert.equal(Date.parse(refreshed.payload.session.maxExpiresAt), deadline);
    const logout = await restarted.request("/api/cloud-library/logout", {});
    assert.equal(logout.status, 200);
    assert.equal(logout.payload.session.signedIn, false);
    assert.match(logout.header, /Max-Age=0$/);
    assert.equal(restarted.cookie(), "");
  } finally { await restarted.close(); }
});

test("a foreign-origin request cannot restore or read a remembered browser session", async (t) => {
  const world = await createWorld(t);
  const first = await world.start();
  let cookie;
  try {
    await first.request("/api/cloud-library/status");
    await first.request("/api/cloud-library/login", { password: world.mock.config.ownerPassword, remember: true });
    cookie = first.cookie();
  } finally { await first.close(); }
  const restarted = await world.start(cookie);
  try {
    const result = await restarted.request("/api/cloud-library/status", undefined, { origin: "https://unrelated.example", "sec-fetch-site": "cross-site" });
    assert.equal(result.status, 403);
    assert.equal(result.header, null);
    assert.equal(restarted.owner.session().signedIn, false);
    assert.equal((await restarted.request("/api/cloud-library/status")).payload.session.signedIn, true);
  } finally { await restarted.close(); }
});


test("explicit logout with an expired remembered access token still clears the browser and revokes Supabase", async (t) => {
  const world = await createWorld(t);
  const app = await world.start();
  try {
    await app.request("/api/cloud-library/status");
    await app.request("/api/cloud-library/login", { password: world.mock.config.ownerPassword, remember: true });
    world.mock.clock.advance(3600 * 1000);
    const result = await app.request("/api/cloud-library/logout", {});
    assert.equal(result.status, 200, result.payload.code);
    assert.equal(result.payload.session.signedIn, false);
    assert.equal(app.cookie(), "");
    assert.ok([...world.mock.refreshTokens.values()].every(row => row.revoked));
  } finally { await app.close(); }
});


test("a cookie containing a valid non-owner refresh token cannot unlock the private library", async (t) => {
  const world = await createWorld(t);
  const first = await world.start();
  let cookieName;
  try {
    await first.request("/api/cloud-library/status");
    await first.request("/api/cloud-library/login", { password: world.mock.config.ownerPassword, remember: true });
    cookieName = first.cookie().split("=")[0];
  } finally { await first.close(); }
  const { session } = world.mock.recoveryFragment(world.mock.config.strangerEmail);
  const value = Buffer.from(JSON.stringify([world.mock.clock.now + REMEMBER_MS, session.refresh_token]), "utf8").toString("base64url");
  const app = await world.start(`${cookieName}=${value}`);
  try {
    const result = await app.request("/api/cloud-library/status");
    assert.equal(result.status, 200);
    assert.equal(result.payload.session.signedIn, false);
    assert.equal(app.cookie(), "");
    await assert.rejects(app.owner.getCloudLibraryIdentity(), error => error.code === "CLOUD_LIBRARY_SESSION");
  } finally { await app.close(); }
});
