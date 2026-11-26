"use strict";

// The page-side cloud state (learning-app/app/cloud-library.js) against a stub of the local server: a sign-in that has
// run out, by its own expiry times, is never shown as current, and a status is never shown as live after that.

const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../app/cloud-library.js");

const iso = (ms) => new Date(ms).toISOString();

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
