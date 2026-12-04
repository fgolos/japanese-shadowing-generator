"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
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
    } else {
      assert.equal((await request(restarted, () => restarted.logout())).signedIn, false);
      assert.ok([...mock.refreshTokens.values()].every(row => row.revoked));
    }
    assert.equal(cookie, "");
    assert.equal(restarted.session().signedIn, false);
  });
}
