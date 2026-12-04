"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { CookieJar } = require("jsdom");
const { createBrowserSessionStore, REMEMBER_MS } = require("../../server/cloudLibrary/cloudLibraryBrowserSession");

const session = Object.freeze({
  access_token: "synthetic-access-token", refresh_token: "synthetic-refresh-token",
  expires_at: 1_900_000_000, user: { id: "11111111-1111-4111-8111-111111111111" }
});
function fixture() {
  let now = 1_800_000_000_000;
  const create = (ownerEmail = "owner@example.test") => createBrowserSessionStore({
    projectUrl: "https://project.example.test", ownerEmail, now: () => now
  });
  async function request(store, cookie, work) {
    const headers = {};
    const res = { headersSent: false, destroyed: false, setHeader(name, value) { headers[name] = value; } };
    const result = await store.withBrowserSession({ headers: { cookie } }, res, work);
    return { result, header: headers["Set-Cookie"], cookie: headers["Set-Cookie"]?.split(";")[0] };
  }
  return { create, request, setNow(value) { now = value; }, now: () => now };
}

test("remembered browser cookie has a fixed deadline and stores only a refresh token", async () => {
  const f = fixture();
  const first = f.create();
  const saved = await f.request(first, "", () => first.set(session, { explicitSignIn: true }));
  assert.equal(saved.result, true);
  assert.match(saved.header, /; Path=\/api\/cloud-library\/; HttpOnly; SameSite=Strict; Secure; Max-Age=2592000$/);
  const value = saved.cookie.slice(saved.cookie.indexOf("=") + 1);
  assert.deepEqual(JSON.parse(Buffer.from(value, "base64url").toString("utf8")), [f.now() + REMEMBER_MS, session.refresh_token]);
  assert.equal(await first.get(), null, "background work cannot restore a remembered session");
  const restarted = f.create();
  const restored = await f.request(restarted, saved.cookie, async () => {
    const result = await restarted.get();
    assert.equal(restarted.canRefresh(), true);
    return result;
  });
  assert.deepEqual(restored.result, { refresh_token: session.refresh_token, access_token: "", expires_at: 0, user: null });
  const deadline = restarted.getRememberUntil();
  f.setNow(deadline - 1000);
  const rotated = await f.request(restarted, saved.cookie, async () => {
    assert.equal(await restarted.set({ ...session, refresh_token: "rotated-refresh-token" }), true);
    assert.equal(restarted.canRefresh(), false, "wait for browser acknowledgement before another rotation");
  });
  assert.match(rotated.header, /Max-Age=1$/);
  assert.equal(restarted.getRememberUntil(), deadline);
  const recovered = await f.request(restarted, saved.cookie, () => restarted.canRefresh());
  assert.equal(recovered.result, false);
  assert.equal(recovered.cookie, rotated.cookie, "a lost cookie response can be repaired from the immediate parent");
  assert.equal((await f.request(restarted, rotated.cookie, () => restarted.canRefresh())).result, true);
  f.setNow(deadline);
  const store = f.create();
  const discarded = await f.request(store, rotated.cookie, () => store.get());
  assert.equal(discarded.result, null);
  assert.match(discarded.header, /Max-Age=0$/);
});

test("logout clears the browser cookie and blocks stale requests in the same process", async () => {
  const f = fixture();
  const store = f.create();
  const saved = await f.request(store, "", () => store.set(session, { explicitSignIn: true }));
  const cleared = await f.request(store, saved.cookie, () => store.clear());
  assert.match(cleared.header, /Max-Age=0$/);
  assert.equal((await f.request(store, saved.cookie, () => store.get())).result, null);
  assert.equal((await f.request(store, saved.cookie, () => store.set(session))).result, false);
  store.enable();
  assert.equal((await f.request(store, "", () => store.set(session, { explicitSignIn: true }))).result, true);
});

test("no cookie or a different project/owner cookie cannot restore the account", async () => {
  const f = fixture();
  const first = f.create();
  const saved = await f.request(first, "", () => first.set(session, { explicitSignIn: true }));
  const other = f.create("other@example.test");
  assert.equal((await f.request(other, saved.cookie, () => other.get())).result, null);
  const restarted = f.create();
  assert.equal((await f.request(restarted, "", () => restarted.get())).result, null);
  assert.equal((await f.request(restarted, saved.cookie, () => restarted.get())).result.refresh_token, session.refresh_token);
});


test("the browser cookie jar accepts the remembered session on localhost and hides it from JavaScript", async () => {
  const f = fixture();
  const store = f.create();
  const saved = await f.request(store, "", () => store.set(session, { explicitSignIn: true }));
  const jar = new CookieJar();
  const origin = "http://localhost:3000";
  jar.setCookieSync(saved.header, origin + "/api/cloud-library/login");
  assert.equal(jar.getCookieStringSync(origin + "/api/cloud-library/status"), saved.cookie);
  assert.equal(jar.getCookieStringSync(origin + "/api/cloud-library/status", { http: false }), "");
  assert.equal(jar.getCookieStringSync(origin + "/api/library/episodes"), "");
  assert.equal(jar.getCookieStringSync("https://example.test/api/cloud-library/status"), "");
});
