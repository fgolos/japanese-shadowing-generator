"use strict";

// The owner-run security checks for the private-listening proof of concept, run offline against a
// local mock of the Supabase HTTP API. The honest mock must pass; every deliberately leaky variant
// must be caught by exactly the check that exists to catch it, otherwise the checks prove nothing.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const { runChecks, seedSynthetic, cleanupSynthetic, requireEnv, makeScrubber, SYNTHETIC_ID } = require("../../server/cloudPoc/checks.js");
const { startMockSupabase } = require("./support/mockSupabase.js");
const { createStaticServer } = require("../../server/cloudPoc/staticServer.js");

const ROOT = path.resolve(__dirname, "..", "..");
const CLI = path.join(ROOT, "scripts", "cloud-poc.js");

async function withMock(options, fn) {
  const mock = await startMockSupabase(options);
  try {
    await fn(mock);
  } finally {
    await mock.close();
  }
}

async function seededChecks(mock, extra = {}) {
  await seedSynthetic({ config: mock.config, audio: mock.object, durationSec: 20 });
  const results = await runChecks({ config: mock.config, sleep: mock.sleep, expirySeconds: 5, ...extra });
  return Object.fromEntries(results.map((r) => [r.id, r]));
}

const failing = (byId) => Object.values(byId).filter((r) => r.status === "fail").map((r) => r.id);

test("a correctly locked-down project passes every check", async () => {
  await withMock({}, async (mock) => {
    const byId = await seededChecks(mock);
    assert.deepEqual(failing(byId), []);
    for (const id of [
      "signup-disabled", "wrong-password", "anonymous-catalog", "anonymous-owner-table", "anonymous-unsigned-object", "anonymous-list-bucket",
      "anonymous-sign-url", "anonymous-write", "stranger-catalog", "stranger-owner-table", "stranger-unsigned-object", "stranger-list-bucket",
      "stranger-sign-url", "stranger-write", "owner-unsigned-object", "signed-url-full", "range-start", "range-middle", "range-suffix",
      "range-unsatisfiable", "signed-url-tampered", "signed-url-expiry", "signed-url-expiry-after-use", "logout-revokes-refresh"
    ]) {
      assert.equal(byId[id] && byId[id].status, "pass", `${id}: ${byId[id] && byId[id].detail}`);
    }
    assert.equal(byId["logout-access-token"].status, "info", "the stateless access token is reported, not asserted");
  });
});

test("the signed URL answers Range with 206 and a Content-Range that matches the object", async () => {
  await withMock({}, async (mock) => {
    const byId = await seededChecks(mock);
    assert.match(byId["range-start"].detail, new RegExp(`206, Content-Range bytes 0-99/${mock.object.length}`));
    assert.match(byId["range-suffix"].detail, new RegExp(`bytes ${mock.object.length - 50}-${mock.object.length - 1}/${mock.object.length}`));
  });
});

// Each hole, and the check that must notice it.
const LEAKS = [
  ["anonCatalog", ["anonymous-catalog"]],
  ["strangerSees", ["stranger-catalog"]],
  ["publicBucket", ["anonymous-unsigned-object", "stranger-unsigned-object"]],
  ["anonSigns", ["anonymous-sign-url"]],
  ["strangerSigns", ["stranger-sign-url"]],
  ["signup", ["signup-disabled"]],
  ["strangerWrites", ["stranger-write"]],
  ["strangerWritesMasked", ["stranger-write"]],
  ["noRange", ["range-start", "range-middle", "range-suffix"]],
  ["wrongContentRange", ["range-start", "range-middle", "range-suffix"]],
  ["noExpiry", ["signed-url-expiry"]],
  ["logoutKeepsRefresh", ["logout-revokes-refresh"]]
];

for (const [leak, expected] of LEAKS) {
  test(`a project that leaks (${leak}) fails ${expected.join(", ")}`, async () => {
    await withMock({ leaks: { [leak]: true } }, async (mock) => {
      const byId = await seededChecks(mock);
      for (const id of expected) assert.equal(byId[id].status, "fail", `${id} should fail: ${byId[id].detail}`);
    });
  });
}

test("a refusal that is only a constraint error is not mistaken for an authorisation refusal", async () => {
  await withMock({ leaks: { strangerWritesMasked: true } }, async (mock) => {
    const byId = await seededChecks(mock);
    assert.match(byId["stranger-write"].detail, /INCONCLUSIVE/);
    assert.equal(byId["anonymous-write"].status, "pass", "the same project still refuses anonymous writes");
  });
});

test("sign-up refused for some other reason (rate limit, rejected address) is inconclusive, not a pass", async () => {
  await withMock({}, async (mock) => {
    await seedSynthetic({ config: mock.config, audio: mock.object });
    const rateLimited = (url, init) => (String(url).endsWith("/auth/v1/signup")
      ? Promise.resolve(new Response(JSON.stringify({ error_code: "over_email_send_rate_limit" }), { status: 429 }))
      : fetch(url, init));
    const results = await runChecks({ config: mock.config, sleep: mock.sleep, expirySeconds: 5, fetchImpl: rateLimited });
    const signup = results.find((r) => r.id === "signup-disabled");
    assert.equal(signup.status, "fail");
    assert.match(signup.detail, /INCONCLUSIVE/);
  });
});

test("a CDN copy served after expiry is reported, not hidden and not a hard failure", async () => {
  await withMock({ leaks: { cdnCopy: true } }, async (mock) => {
    const byId = await seededChecks(mock);
    assert.equal(byId["signed-url-expiry"].status, "pass", "a never-used URL is still refused after expiry");
    assert.equal(byId["signed-url-expiry-after-use"].status, "info");
    assert.match(byId["signed-url-expiry-after-use"].detail, /CDN/);
  });
});

test("the checks stop early and say why when the synthetic episode was never seeded", async () => {
  await withMock({}, async (mock) => {
    const results = await runChecks({ config: mock.config, sleep: mock.sleep });
    assert.equal(results.at(-1).id, "setup-catalog");
    assert.equal(results.at(-1).status, "fail");
    assert.match(results.at(-1).detail, /seed/);
  });
});

test("the second test user must be a different account from the owner", async () => {
  await withMock({}, async (mock) => {
    const config = { ...mock.config, strangerEmail: mock.config.ownerEmail, strangerPassword: mock.config.ownerPassword };
    const results = await runChecks({ config, sleep: mock.sleep });
    assert.equal(results.at(-1).id, "setup-two-users");
    assert.equal(results.at(-1).status, "fail");
  });
});

test("the output never contains passwords, tokens, signed URLs or the key", async () => {
  await withMock({}, async (mock) => {
    const lines = [];
    const results = await runChecks({
      config: mock.config, sleep: mock.sleep, expirySeconds: 5, onResult: (r) => lines.push(JSON.stringify(r))
    }).catch(() => []);
    await seedSynthetic({ config: mock.config, audio: mock.object });
    const again = await runChecks({ config: mock.config, sleep: mock.sleep, expirySeconds: 5, onResult: (r) => lines.push(JSON.stringify(r)) });
    const text = lines.join("\n") + JSON.stringify(results) + JSON.stringify(again);
    for (const secret of [mock.config.ownerPassword, mock.config.strangerPassword, mock.config.publishableKey]) assert.ok(!text.includes(secret));
    assert.doesNotMatch(text, /token=/);
    assert.doesNotMatch(text, /eyJ[\w-]+\.[\w-]+\.[\w-]+/);
  });
});

test("no request in a full run sends the publishable key as a bearer token or hits an unexpected host", async () => {
  await withMock({}, async (mock) => {
    const seen = [];
    const spy = (url, init) => {
      const headers = new Headers((init && init.headers) || {});
      seen.push({ url: String(url), auth: headers.get("authorization") });
      return fetch(url, init);
    };
    await seedSynthetic({ config: mock.config, audio: mock.object, fetchImpl: spy });
    await runChecks({ config: mock.config, sleep: mock.sleep, expirySeconds: 5, fetchImpl: spy });
    assert.ok(seen.length > 40);
    assert.ok(seen.every((r) => r.url.startsWith(mock.url)), "only the project host is contacted");
    assert.ok(seen.every((r) => !r.auth || !r.auth.includes(mock.config.publishableKey)), "the publishable key is never a bearer token");
    assert.ok(seen.some((r) => !r.auth && r.url.includes("token=")), "signed URLs are fetched with no session header at all");
  });
});

test("a secret or service-role key is refused before any request is made", async () => {
  await withMock({}, async (mock) => {
    const payload = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
    for (const key of ["sb_secret_abcdefghijklmnop", `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`]) {
      await assert.rejects(runChecks({ config: { ...mock.config, publishableKey: key } }), /ключ|key/i);
    }
    assert.deepEqual(mock.log, []);
  });
});

test("seed and cleanup are idempotent and only touch the synthetic episode", async () => {
  await withMock({}, async (mock) => {
    const first = await seedSynthetic({ config: mock.config, audio: mock.object, durationSec: 20 });
    assert.deepEqual([first.object, first.row], ["uploaded", "inserted"]);
    const second = await seedSynthetic({ config: mock.config, audio: mock.object });
    assert.deepEqual([second.object, second.row], ["already present", "already present"]);
    assert.equal(first.id, SYNTHETIC_ID);
    assert.deepEqual([...mock.episodes.keys()], [SYNTHETIC_ID]);
    assert.deepEqual((await cleanupSynthetic({ config: mock.config })).removed, 1);
    assert.equal(mock.episodes.size, 0);
    assert.equal(mock.objects.size, 0);
  });
});

test("seeding with a stranger's login is refused by the project", async () => {
  await withMock({}, async (mock) => {
    const config = { ...mock.config, ownerEmail: mock.config.strangerEmail, ownerPassword: mock.config.strangerPassword };
    await assert.rejects(seedSynthetic({ config, audio: mock.object }), /refused/);
  });
});

test("missing environment variables are named, and never echoed back with values", () => {
  assert.throws(() => requireEnv({ SUPABASE_URL: "https://x.supabase.co", CLOUD_POC_OWNER_PASSWORD: "hunter2-secret" }), (error) => {
    assert.ok(error.missing.includes("SUPABASE_PUBLISHABLE_KEY"));
    assert.ok(!error.message.includes("hunter2-secret"));
    return true;
  });
  const config = requireEnv({
    SUPABASE_URL: " https://x.supabase.co ", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x", CLOUD_POC_OWNER_EMAIL: "a@b.c",
    CLOUD_POC_OWNER_PASSWORD: "p", CLOUD_POC_STRANGER_EMAIL: "d@e.f", CLOUD_POC_STRANGER_PASSWORD: "q"
  });
  assert.equal(config.url, "https://x.supabase.co");
});

test("the scrubber removes known secrets, signed-URL tokens and JWTs from error text", () => {
  const scrub = makeScrubber(["correct-horse-battery"]);
  const out = scrub("failed for correct-horse-battery at /object/sign/x?token=abc.def.ghi&y=1 with eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig");
  assert.doesNotMatch(out, /correct-horse|abc\.def|eyJ/);
});

// ---- the command-line entry point and the local page server -------------------------------------

const hasFfmpeg = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

function cli(args, env) {
  // Asynchronous, because the mock server lives in this very process.
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, cwd: ROOT });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("close", (status) => resolve({ status, out }));
  });
}

test("the command line makes a synthetic MP3, seeds, verifies and cleans up; output holds no secrets", { skip: hasFfmpeg ? false : "ffmpeg is not installed" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-poc-cli-"));
  try {
    await withMock({}, async (mock) => {
      const env = {
        SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_POC_OWNER_EMAIL: mock.config.ownerEmail,
        CLOUD_POC_OWNER_PASSWORD: mock.config.ownerPassword, CLOUD_POC_STRANGER_EMAIL: mock.config.strangerEmail,
        CLOUD_POC_STRANGER_PASSWORD: mock.config.strangerPassword, CLOUD_POC_FIXTURE_DIR: dir, CLOUD_POC_EXPIRY_SECONDS: "1"
      };
      const fixture = await cli(["fixture"], env);
      assert.equal(fixture.status, 0, fixture.out);
      assert.ok(fs.statSync(path.join(dir, "synthetic-test.mp3")).size > 10000);

      const seed = await cli(["seed"], env);
      assert.equal(seed.status, 0, seed.out);
      assert.match(seed.out, /object uploaded, catalog row inserted/);

      const verify = await cli(["verify"], env);
      assert.equal(verify.status, 0, verify.out);
      assert.match(verify.out, /All \d+ checks passed/);
      assert.doesNotMatch(verify.out, /FAIL/);
      for (const secret of [env.CLOUD_POC_OWNER_PASSWORD, env.CLOUD_POC_STRANGER_PASSWORD, env.SUPABASE_PUBLISHABLE_KEY]) assert.ok(!verify.out.includes(secret));
      assert.doesNotMatch(verify.out, /token=|eyJ/);

      const cleanup = await cli(["cleanup"], env);
      assert.match(cleanup.out, /Removed 1 synthetic/);
      assert.equal(mock.episodes.size, 0);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the command line exits non-zero when a check fails, and 2 when connection values are missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-poc-cli-"));
  try {
    const missing = await cli(["verify"], { SUPABASE_URL: "", SUPABASE_PUBLISHABLE_KEY: "", CLOUD_POC_OWNER_EMAIL: "", CLOUD_POC_OWNER_PASSWORD: "", CLOUD_POC_STRANGER_EMAIL: "", CLOUD_POC_STRANGER_PASSWORD: "" });
    assert.equal(missing.status, 2);
    assert.match(missing.out, /Missing environment variables/);

    await withMock({ leaks: { anonCatalog: true } }, async (mock) => {
      await seedSynthetic({ config: mock.config, audio: mock.object });
      const env = {
        SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_POC_OWNER_EMAIL: mock.config.ownerEmail,
        CLOUD_POC_OWNER_PASSWORD: mock.config.ownerPassword, CLOUD_POC_STRANGER_EMAIL: mock.config.strangerEmail,
        CLOUD_POC_STRANGER_PASSWORD: mock.config.strangerPassword, CLOUD_POC_FIXTURE_DIR: dir, CLOUD_POC_EXPIRY_SECONDS: "1"
      };
      const verify = await cli(["verify"], env);
      assert.equal(verify.status, 1);
      assert.match(verify.out, /FAIL {2}anonymous-catalog/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the local page server serves only the page's own files, with the security headers", async () => {
  const server = createStaticServer(path.join(ROOT, "cloud-poc"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await fetch(`${base}/app.js`)).status, 200);
    const reset = await fetch(`${base}/reset-password.html`);
    assert.equal(reset.status, 200);
    assert.match(reset.headers.get("content-security-policy"), /default-src 'none'/);
    assert.equal((await fetch(`${base}/reset-password.js`)).status, 200);
    for (const denied of ["/vercel.json", "/..%2Fpackage.json", "/%2e%2e/package.json", "/nope.js", "/%E0%A4%A", "/supabase-lite.js/x"]) {
      assert.equal((await fetch(`${base}${denied}`)).status, 404, denied);
    }
    assert.equal((await fetch(`${base}/`, { method: "POST" })).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});