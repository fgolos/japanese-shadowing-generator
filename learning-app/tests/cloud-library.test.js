"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../app/cloud-library.js");

function status(session, extra = {}) {
  return {
    status: "ok", configured: true, email: "owner@example.test", token: "fixture-token", session,
    consentAccepted: true, localGrantActive: true, pendingOperations: [], ...extra
  };
}

test("the cloud client sends its per-run token and tracks bounded session expiry", async (t) => {
  let now = Date.now();
  const deadline = now + 30 * 24 * 60 * 60 * 1000;
  const session = {
    signedIn: true, email: "owner@example.test", busy: false,
    idleExpiresAt: null, maxExpiresAt: new Date(deadline).toISOString()
  };
  const calls = [];
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    const timer = { callback, delay, unref() {} };
    calls.timer = timer;
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", () => {});

  const cloud = create({
    now: () => now,
    onChange() {},
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, json: async () => status(session) };
    }
  });
  await cloud.load();
  assert.equal(cloud.signedIn(), true);
  assert.equal(calls.timer.delay, 2147483647);

  await cloud.cloudLibraryRequest("POST", "/api/cloud-library/consent", { accepted: true });
  assert.equal(calls[1].init.headers["X-Cloud-Library-Token"], "fixture-token");
  assert.equal(calls[1].url, "/api/cloud-library/consent");

  now += calls.timer.delay;
  calls.timer.callback();
  assert.equal(cloud.signedIn(), true, "an intermediate timer does not expire a remembered session");
});

test("an expired session is hidden until the server confirms the refreshed state", async (t) => {
  let now = Date.now();
  const session = {
    signedIn: true, email: "owner@example.test", busy: false,
    idleExpiresAt: new Date(now + 100).toISOString(), maxExpiresAt: new Date(now + 3600000).toISOString()
  };
  let timer;
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    timer = { callback, delay, unref() {} };
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", () => {});
  const cloud = create({
    now: () => now,
    onChange() {},
    fetchImpl: async () => ({ ok: true, json: async () => status(session) })
  });
  await cloud.load();
  now += 101;
  assert.equal(cloud.signedIn(), false);
  session.signedIn = false;
  await timer.callback();
  assert.equal(cloud.state.session.signedIn, false);
});

test("logout clears the local account state when the server reports an unconfirmed remote sign-out", async () => {
  const session = {
    signedIn: true, email: "owner@example.test", busy: false,
    idleExpiresAt: null, maxExpiresAt: new Date(Date.now() + 3600000).toISOString()
  };
  const cloud = create({
    onChange() {},
    fetchImpl: async (url, init) => {
      if (init.method === "POST") {
        return { ok: false, json: async () => ({
          status: "error", code: "CLOUD_LIBRARY_REMOTE_SIGNOUT", userMessage: "Local sign-in ended."
        }) };
      }
      return { ok: true, json: async () => status(session) };
    }
  });
  await cloud.load();
  assert.equal(cloud.signedIn(), true);
  assert.equal(await cloud.logout(), false);
  assert.equal(cloud.signedIn(), false);
  assert.match(cloud.state.message, /Local sign-in ended/);
});

test("local consent revocation remains available and reconciles a pending offline revocation", async () => {
  let stopped = false;
  const cloud = create({
    onChange() {},
    fetchImpl: async (url, init) => {
      if (url.endsWith("/consent/revoke")) {
        assert.equal(init.headers["X-Cloud-Library-Token"], "fixture-token");
        stopped = true;
        return { ok: false, json: async () => ({ status: "error", code: "CLOUD_LIBRARY_NETWORK" }) };
      }
      return { ok: true, json: async () => status(null, {
        configured: false,
        localGrantActive: !stopped,
        pendingRevoke: stopped
      }) };
    }
  });
  await cloud.load();
  assert.equal(cloud.state.cloudLibrary.localGrantActive, true);
  await cloud.revokeCloudLibraryConsent();
  assert.equal(cloud.state.cloudLibrary.pendingRevoke, true);
  assert.equal(cloud.state.cloudLibrary.localGrantActive, false);
});


test("remembered browser session is refreshed shortly before access expiry", async (t) => {
  let now = Date.now();
  let reads = 0;
  let timer;
  const session = {
    signedIn: true, email: "owner@example.test", busy: false, idleExpiresAt: null,
    maxExpiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
    accessExpiresAt: new Date(now + 3600000).toISOString()
  };
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    timer = { callback, delay, unref() {} }; return timer;
  });
  t.mock.method(globalThis, "clearTimeout", () => {});
  const cloud = create({ now: () => now, onChange() {}, fetchImpl: async (url, init) => {
    assert.equal(url, "/api/cloud-library/status");
    assert.equal(init.method, "GET");
    reads += 1;
    if (reads > 1) session.accessExpiresAt = new Date(now + 3600000).toISOString();
    return { ok: true, json: async () => status({ ...session }) };
  } });
  await cloud.load();
  assert.ok(timer.delay > 3570000 && timer.delay < 3600000);
  now += timer.delay;
  timer.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(cloud.state.session.accessExpiresAt, session.accessExpiresAt);
  assert.ok(timer.delay > 3570000);
});
