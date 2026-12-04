"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { createCloudLibraryOwnerService } = require("../../server/cloudLibrary/cloudLibraryOwner");
const { startMockSupabase } = require("./support/mockSupabase");

for (const offline of [false, true]) {
  test(`logout immediately after restart clears cookie and ${offline ? "reports unconfirmed revocation" : "revokes remote session"}`, async (t) => {
    const mock = await startMockSupabase();
    const env = { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_LIBRARY_OWNER_EMAIL: mock.config.ownerEmail };
    const start = () => createCloudLibraryOwnerService({ env, now: () => mock.clock.now });
    let cookie = "";
    async function request(owner, work) {
      const res = { headersSent: false, destroyed: false, setHeader(name, value) {
        if (name === "Set-Cookie") cookie = /Max-Age=0$/.test(value) ? "" : value.split(";")[0];
      } };
      return owner.withBrowserSession({ headers: { cookie } }, res, work);
    }
    const first = start();
    const restarted = start();
    t.after(async () => { await first.closeAll(); await restarted.closeAll(); await mock.close(); });
    assert.equal((await request(first, () => first.login(mock.config.ownerPassword, true))).signedIn, true);
    assert.ok(cookie);
    await first.closeAll();
    assert.equal(restarted.session().signedIn, false);
    if (offline) {
      mock.faults.push({ match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, status: 503 });
      await assert.rejects(request(restarted, () => restarted.logout()), error => error.code === "CLOUD_LIBRARY_REMOTE_SIGNOUT");
      await assert.rejects(request(restarted, () => restarted.logout()), error => error.code === "CLOUD_LIBRARY_REMOTE_SIGNOUT");
    } else {
      assert.equal((await request(restarted, () => restarted.logout())).signedIn, false);
      assert.ok([...mock.refreshTokens.values()].every(row => row.revoked));
    }
    assert.equal(cookie, "");
    assert.equal(restarted.session().signedIn, false);
  });
}

test("logout refuses to report success while a password sign-in is in flight", async (t) => {
  const mock = await startMockSupabase();
  const env = { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_LIBRARY_OWNER_EMAIL: mock.config.ownerEmail };
  const owner = createCloudLibraryOwnerService({ env, now: () => mock.clock.now });
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const fault = { match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, hold };
  mock.faults.push(fault);
  const login = owner.login(mock.config.ownerPassword, false);
  // Attach a rejection handler before releasing the held request.
  login.catch(() => {});
  t.after(async () => { release(); await login.catch(() => {}); await owner.closeAll(); await mock.close(); });
  for (let i = 0; i < 1000 && !fault.entered; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(fault.entered, true);
  try {
    await assert.rejects(owner.logout(), error => error.code === "CLOUD_LIBRARY_BUSY");
  } finally { release(); }
  assert.equal((await login).signedIn, true);
  assert.equal((await owner.logout()).signedIn, false);
  assert.ok([...mock.refreshTokens.values()].every(row => row.revoked));
});

for (const offline of [false, true]) {
  test(`logout waits for expiry sign-out and ${offline ? "preserves revocation failure" : "confirms remote revocation"}`, async (t) => {
    const mock = await startMockSupabase();
    const env = { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_LIBRARY_OWNER_EMAIL: mock.config.ownerEmail };
    let release, entered;
    const hold = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    let signOuts = 0;
    const owner = createCloudLibraryOwnerService({
      env, now: () => mock.clock.now, ownerIdleMs: 1000,
      fetchImpl: async (url, init) => {
        if (new URL(url).pathname === "/auth/v1/logout") {
          signOuts++;
          entered();
          await hold;
        }
        return fetch(url, init);
      }
    });
    t.after(async () => { release(); t.mock.timers.reset(); await owner.closeAll(); await mock.close(); });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    assert.equal((await owner.login(mock.config.ownerPassword, false)).signedIn, true);
    if (offline) mock.faults.push({ match: (method, p) => method === "POST" && p === "/auth/v1/logout", times: 1, status: 503 });
    mock.clock.advance(1000);
    t.mock.timers.tick(1000);
    await started;
    assert.equal(owner.session().signedIn, false, "local access ends before remote revocation");

    let settled = false;
    const logout = owner.logout();
    logout.then(() => { settled = true; }, () => { settled = true; });
    await nextTurn();
    try {
      assert.equal(settled, false, "explicit logout must wait for the pending remote sign-out");
      await assert.rejects(owner.login(mock.config.ownerPassword, false), error => error.code === "CLOUD_LIBRARY_BUSY");
    } finally { release(); }

    if (offline) {
      await assert.rejects(logout, error => error.code === "CLOUD_LIBRARY_REMOTE_SIGNOUT");
      await assert.rejects(owner.logout(), error => error.code === "CLOUD_LIBRARY_REMOTE_SIGNOUT");
      assert.ok([...mock.refreshTokens.values()].some(row => !row.revoked));
    } else {
      assert.equal((await logout).signedIn, false);
      assert.equal((await owner.logout()).signedIn, false);
      assert.ok([...mock.refreshTokens.values()].every(row => row.revoked));
    }
    assert.equal(owner.session().signedIn, false);
    assert.equal(signOuts, 1, "expiry and explicit logout share one revocation request");
  });
}

test("a completed background expiry failure remains visible to later logout requests", async (t) => {
  const mock = await startMockSupabase();
  const env = { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_LIBRARY_OWNER_EMAIL: mock.config.ownerEmail };
  let signOuts = 0;
  const owner = createCloudLibraryOwnerService({
    env, now: () => mock.clock.now, ownerIdleMs: 1000,
    fetchImpl: async (url, init) => {
      if (new URL(url).pathname === "/auth/v1/logout") {
        signOuts++;
        return new Response(JSON.stringify({ error: "injected failure" }), { status: 503 });
      }
      return fetch(url, init);
    }
  });
  t.after(async () => { t.mock.timers.reset(); await owner.closeAll(); await mock.close(); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await owner.login(mock.config.ownerPassword, false);
  mock.clock.advance(1000);
  t.mock.timers.tick(1000);
  await nextTurn();

  assert.equal(signOuts, 1);
  assert.equal(owner.session().signedIn, false);
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(owner.logout(), error => error.code === "CLOUD_LIBRARY_REMOTE_SIGNOUT");
  }
});
