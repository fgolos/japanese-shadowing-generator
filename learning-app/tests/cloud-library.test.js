"use strict";

// The page-side cloud state (learning-app/app/cloud-library.js) against a stub of the local server: a sign-in that has
// run out, by its own expiry times, is never shown as current, and a status is never shown as live after that.

const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../app/cloud-library.js");

const iso = (ms) => new Date(ms).toISOString();

test("local stop remains available without publishing setup and confirms pending offline revocation", async () => {
  let stopped = false;
  const cloud = create({ onChange() {}, fetchImpl: async (url, init) => {
    if (url === "/api/publish/config") return { ok: true, json: async () => ({ status: "ok", configured: false, token: "fixture" }) };
    if (url.endsWith("/consent/revoke")) {
      assert.equal(init.headers["X-Publish-Token"], "fixture");
      stopped = true;
      return { ok: false, json: async () => ({ status: "error" }) };
    }
    assert.equal(url, "/api/cloud-library/status");
    return { ok: true, json: async () => ({ enabled: true, localGrantActive: !stopped, pendingRevoke: stopped }) };
  } });
  await cloud.load();
  assert.equal(cloud.state.cloudLibrary.localGrantActive, true);
  await cloud.revokeCloudLibraryConsent();
  assert.equal(cloud.state.cloudLibrary.pendingRevoke, true);
  assert.equal(cloud.state.cloudLibrary.localGrantActive, false);
});

function stubServer(session, checkAt) {
  const calls = [];
  const answers = { session, check: { fresh: true, at: iso(checkAt), error: null }, episodes: { a: { state: "published", differs: [] } } };
  return {
    calls, answers,
    fetchImpl: async (url, init = {}) => {
      calls.push(`${init.method || "GET"} ${url}`);
      const body = url.endsWith("/config")
        ? { status: "ok", configured: true, email: "owner@example.test", token: "t" }
        : { status: "ok", ...answers };
      return { ok: true, json: async () => body };
    }
  };
}

test("a sign-in past its idle or absolute time is not shown as signed in, and its statuses become historical", async () => {
  const now = Date.now();
  for (const expiry of [{ idleExpiresAt: iso(now - 1000), maxExpiresAt: iso(now + 3600000) }, { idleExpiresAt: iso(now + 600000), maxExpiresAt: iso(now - 1000) }]) {
    const server = stubServer({ signedIn: true, email: "owner@example.test", busy: false, ...expiry }, now - 5000);
    const cloud = create({ fetchImpl: server.fetchImpl, onChange() {} });
    await cloud.load();
    assert.equal(cloud.signedIn(), false);
    assert.equal(cloud.fresh(), false);
    const badge = cloud.describe("a");
    assert.equal(badge.historical, true);
    assert.match(badge.text, /^Опубликовано · проверено в \d\d:\d\d$/);
    assert.match(cloud.summary(), /^Статусы устарели/);
  }
});

test("a sign-in that is valid, or busy with a running job, is shown as current", async () => {
  const now = Date.now();
  const valid = create({ fetchImpl: stubServer({ signedIn: true, email: "owner@example.test", busy: false, idleExpiresAt: iso(now + 600000), maxExpiresAt: iso(now + 3600000) }, now).fetchImpl, onChange() {} });
  await valid.load();
  assert.deepEqual([valid.signedIn(), valid.fresh(), valid.describe("a").historical], [true, true, false]);
  const busy = create({ fetchImpl: stubServer({ signedIn: true, email: "owner@example.test", busy: true, idleExpiresAt: null, maxExpiresAt: iso(now + 3600000) }, now).fetchImpl, onChange() {} });
  await busy.load();
  assert.deepEqual([busy.signedIn(), busy.fresh()], [true, true]);
});

test("a 30-day remembered session schedules bounded expiry checks without polling", async (t) => {
  let now = Date.now();
  const deadline = now + 30 * 24 * 60 * 60 * 1000;
  const server = stubServer({ signedIn: true, email: "owner@example.test", busy: false, idleExpiresAt: null, maxExpiresAt: iso(deadline) }, now);
  let timer;
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    timer = { callback, delay, unref() {} };
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", () => {});

  const cloud = create({ fetchImpl: server.fetchImpl, onChange() {}, now: () => now });
  await cloud.load();
  const initialCalls = server.calls.length;
  assert.equal(timer.delay, 2147483647);

  now += timer.delay;
  timer.callback();
  assert.equal(server.calls.length, initialCalls, "an intermediate timer must not poll the server");
  assert.equal(timer.delay, deadline - now + 50);

  server.answers.session = { signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null };
  now += timer.delay;
  await timer.callback();
  assert.ok(server.calls.slice(initialCalls).includes("GET /api/publish/cloud-status"), "the expiry triggers a server check");
  assert.equal(cloud.signedIn(), false);
});

test("when the idle time runs out the page asks the server again and redraws", async () => {
  const now = Date.now();
  const server = stubServer({ signedIn: true, email: "owner@example.test", busy: false, idleExpiresAt: iso(now + 120), maxExpiresAt: iso(now + 3600000) }, now);
  let changes = 0;
  const cloud = create({ fetchImpl: server.fetchImpl, onChange() { changes += 1; } });
  await cloud.load();
  assert.equal(cloud.signedIn(), true);
  const before = server.calls.length;
  // The server now says the sign-in has ended.
  server.answers.session = { signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null };
  server.answers.check = { fresh: false, at: iso(now), error: null };
  for (let i = 0; i < 100 && server.calls.length === before; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(server.calls.slice(before).includes("GET /api/publish/cloud-status"), "it asked the server again");
  assert.ok(changes >= 2, "and redrew");
  assert.deepEqual([cloud.signedIn(), cloud.fresh()], [false, false]);
});
