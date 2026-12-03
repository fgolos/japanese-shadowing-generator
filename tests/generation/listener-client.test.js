"use strict";

// The iPhone listener's Supabase client, the page itself in
// jsdom against a local mock, and static rules that keep secrets and unsafe patterns out of
// anything a browser could load.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { JSDOM } = require("jsdom");

const lite = require("../../listener/js/supabase-lite.js");
const { startMockSupabase } = require("./support/mockSupabase.js");
const { seedSynthetic } = require("./support/syntheticFixture.js");

const ROOT = path.resolve(__dirname, "..", "..");
const LISTENER = path.join(ROOT, "listener");
const read = (name) => fs.readFileSync(path.join(LISTENER, name), "utf8");

const jwtWithRole = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.sig`;

// ---- keys and URLs ---------------------------------------------------------------------------

test("only browser-safe keys are accepted: publishable and legacy anon", () => {
  assert.equal(lite.assertPublishableKey("sb_publishable_abc123"), "sb_publishable_abc123");
  assert.ok(lite.assertPublishableKey(jwtWithRole("anon")));
  for (const bad of ["", "   ", "sb_secret_abc123", jwtWithRole("service_role"), jwtWithRole("authenticated"), "postgres://user:pw@host/db", "not a key"]) {
    assert.throws(() => lite.assertPublishableKey(bad), lite.SupabaseError, bad);
  }
});

test("transient session-restore failures are retryable, but definitive auth failures are not", () => {
  for (const error of [
    { code: "network" },
    { code: "refresh_lock", status: 0 },
    { status: 408 },
    { status: 429 },
    { status: 500 },
    { status: 503 }
  ]) {
    assert.equal(lite.isTransientSessionError(error), true, JSON.stringify(error));
  }
  for (const error of [
    { status: 400 },
    { status: 401 },
    { status: 403 },
    { status: 404 },
    { code: "storage", status: 0 }
  ]) {
    assert.equal(lite.isTransientSessionError(error), false, JSON.stringify(error));
  }
});

test("the project URL must be https (loopback http allowed for the local mock) with no credentials or query", () => {
  assert.equal(lite.normalizeProjectUrl("https://abc.supabase.co/"), "https://abc.supabase.co");
  assert.equal(lite.normalizeProjectUrl("http://127.0.0.1:5000"), "http://127.0.0.1:5000");
  for (const bad of ["http://abc.supabase.co", "ftp://abc.supabase.co", "https://user:pw@abc.supabase.co", "https://abc.supabase.co/?x=1", "javascript:alert(1)", "", "abc.supabase.co"]) {
    assert.throws(() => lite.normalizeProjectUrl(bad), lite.SupabaseError, bad);
  }
});

// ---- the client against the mock ------------------------------------------------------------

test("a cloud catalog outage is not an empty library; unlisted private audio cannot be signed", async () => {
  const client = lite.createClient({
    url: "http://127.0.0.1:54321",
    publishableKey: "sb_publishable_test",
    store: { get: () => ({ access_token: "synthetic", expires_at: 4e9, user: { id: "synthetic" } }) },
    fetchImpl: async url => new Response("[]", { status: url.includes("/library_catalog?") ? 503 : 200 })
  });

  await assert.rejects(client.listEpisodes(), err => err.status === 503);
  await assert.rejects(client.signAudio("arbitrary/audio.mp3"), err => err.code === "bad_audio_path");
});

test("listener pages one catalog, reads only its pins and discards them on outage", async () => {
    const owner = "fixture", rev = "a".repeat(64), id = "11111111-1111-4111-8111-111111111111";
    const audio = `${owner}/${id}/${rev}/audio.mp3`;
    let offline = false;
    const requested = [];
    const client = lite.createClient({
      url: "http://127.0.0.1:54321", publishableKey: "sb_publishable_test",
      store: { get: () => ({ access_token: "fixture", expires_at: 4e9, user: { id: owner } }) },
      fetchImpl: async url => {
        const { pathname, searchParams } = new URL(url);
        requested.push(pathname);
        if (pathname === "/rest/v1/library_catalog") {
          assert.equal(searchParams.get("listener_visible"), "eq.true");
          if (offline) return new Response("[]", { status: 503 });
          return Response.json(searchParams.has("episode_id") ? [] : [{ episode_id: id, active_revision: rev, audio_path: audio }]);
        }
        if (pathname === "/rest/v1/library_transcripts") return Response.json([{ revision: rev }]);
        if (pathname.startsWith("/storage/v1/object/sign/private-library/")) return Response.json({ signedURL: "/fixture?token=fixture" });
        assert.fail("Unexpected catalog or bucket");
      }
    });
    assert.deepEqual((await client.listEpisodes()).map(r => r.id), [id]);
    assert.equal((await client.getTranscript(id, rev)).revision, rev);
    await client.signAudio(audio);
    offline = true;
    await assert.rejects(client.listEpisodes(), err => err.status === 503);
    const before = requested.length;
    await assert.rejects(client.signAudio(audio), err => err.code === "bad_audio_path");
    await assert.rejects(client.signAudio("episodes/old/r.mp3"), err => err.code === "bad_audio_path");
    await assert.rejects(client.getTranscript(id, rev), err => err.code === "bad_catalog");
    assert.equal(requested.length, before, "no A transcript or signed URL fallback");
});

async function withSeededMock(options, fn) {
  const mock = await startMockSupabase(options);
  try {
    await seedSynthetic({ config: mock.config, audio: mock.object, durationSec: 20 });
    await fn(mock);
  } finally {
    await mock.close();
  }
}

test("sign-in, catalog, signed URL and sign-out; the key is only ever an apikey header", async () => {
  await withSeededMock({}, async (mock) => {
    const requests = [];
    const spy = (url, init) => { requests.push({ url: String(url), headers: new Headers(init.headers) }); return fetch(url, init); };
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey, fetchImpl: spy });

    await assert.rejects(client.listEpisodes(), (error) => error.status === 401, "not signed in");
    await assert.rejects(client.signIn("owner@example.test", "wrong"), (error) => error.status === 400);
    await client.signIn("owner@example.test", "owner-password-1");
    const rows = await client.listEpisodes();
    assert.equal(rows.length, 1);
    const catalogRequest = requests.find((r) => r.url.includes("/rest/v1/library_catalog"));
    assert.ok(catalogRequest.url.includes("select=") && !catalogRequest.url.includes("audio_sha256"), "the client asks only for the columns the page shows");

    const signed = await client.signAudio(rows[0].audio_path, 99999);
    assert.ok(signed.url.startsWith(`${mock.url}/storage/v1/object/sign/private-library/11111111-1111-4111-8111-111111111111/`));
    assert.equal(signed.expiresIn, lite.MAX_SIGN_SECONDS, "expiry is clamped");
    const audio = await fetch(signed.url, { headers: { Range: "bytes=0-9" } });
    assert.equal(audio.status, 206);

    assert.ok(requests.every((r) => !(r.headers.get("authorization") || "").includes(mock.publishableKey)));
    assert.ok(requests.every((r) => r.headers.get("apikey") === mock.publishableKey));

    await client.signOut();
    await assert.rejects(client.listEpisodes(), (error) => error.status === 401, "signed out locally");
  });
});

test("a stranger signs in but sees an empty catalog and cannot get a URL", async () => {
  await withSeededMock({}, async (mock) => {
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey });
    await client.signIn("stranger@example.test", "stranger-password-1");
    assert.deepEqual(await client.listEpisodes(), []);
    await assert.rejects(client.signAudio("unlisted/audio.mp3"), (error) => error.code === "bad_audio_path");
  });
});

test("an expiring session is refreshed, and a refresh failure signs the client out", async () => {
  await withSeededMock({}, async (mock) => {
    let now = Date.now();
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey, now: () => now });
    const first = await client.signIn("owner@example.test", "owner-password-1");
    now += 3590 * 1000;
    const second = await client.getSession();
    assert.notEqual(second.refresh_token, first.refresh_token, "a fresh session was issued");
    await client.signOut();
  });
});

test("a refresh that gets no answer (the phone is offline) keeps the session for the next try; a refusal from the server ends it", async () => {
  await withSeededMock({}, async (mock) => {
    let now = Date.now();
    let down = false;
    const flaky = (url, init) => (down ? Promise.reject(new Error("offline")) : fetch(url, init));
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey, fetchImpl: flaky, now: () => now });
    await client.signIn("owner@example.test", "owner-password-1");

    now += 3590 * 1000;
    down = true;
    await assert.rejects(client.getSession(), (error) => error.code === "network");
    down = false;
    assert.ok(await client.getSession(), "the session survived being offline and refreshes now");

    now += 3590 * 1000;
    for (const entry of mock.refreshTokens.values()) entry.revoked = true;
    await assert.rejects(client.getSession(), (error) => error.status === 400, "a refusal is a refusal");
    assert.equal(await client.getSession(), null, "and it ended the session");
  });
});

test("sign-out clears the local session even when the network is down", async () => {
  await withSeededMock({}, async (mock) => {
    let down = false;
    const flaky = (url, init) => (down ? Promise.reject(new Error("offline")) : fetch(url, init));
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey, fetchImpl: flaky });
    await client.signIn("owner@example.test", "owner-password-1");
    down = true;
    await assert.rejects(client.signOut(), (error) => error.code === "network");
    assert.equal(await client.getSession(), null);
  });
});

// ---- the page, in jsdom -----------------------------------------------------------------------

async function openPage(mock, config, fetchImpl = fetch) {
  const dom = new JSDOM(read("index.html").replace(/<script[^>]*src=[^>]*><\/script>/g, ""), { url: "http://127.0.0.1/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.fetch = (url, init) => fetchImpl(url, init);
  window.HTMLMediaElement.prototype.play = function play() { return Promise.resolve(); };
  window.HTMLMediaElement.prototype.load = function load() {};
  if (config !== null) window.LISTENER_CONFIG = config || { supabaseUrl: mock.url, publishableKey: mock.publishableKey };
  window.eval(read("js/supabase-lite.js"));
  for (const shared of ["episode-cover.js", "sync.js", "transcript-core.js", "transcript.js"]) window.eval(read(`js/${shared}`));
  window.eval(read("js/player.js"));
  window.eval(read("js/app.js"));
  return window;
}
const until = async (check, label) => {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
};

test("the text of a recording is read with the session only, for that exact revision, and is the owner's alone", async () => {
  await withSeededMock({}, async (mock) => {
    const catalog = [...mock.episodes.values()][0];
    const { episode_id: episodeId, active_revision: revision } = catalog;
    const body = JSON.stringify({ status: "ok", revision });
    const crypto = require("node:crypto");
    mock.transcripts.set(`${episodeId}|${revision}`, {
      episode_id: episodeId, revision, owner_id: catalog.owner_id, body, body_bytes: Buffer.byteLength(body),
      body_sha256: crypto.createHash("sha256").update(body).digest("hex"), has_sync: true
    });
    const requests = [];
    const spy = (url, init) => { requests.push({ url: String(url), headers: new Headers(init.headers) }); return fetch(url, init); };

    const anonymous = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey, fetchImpl: spy });
    await assert.rejects(anonymous.getTranscript(episodeId, revision), (error) => error.status === 401 && error.code === "not_signed_in");
    assert.deepEqual(requests, [], "without a session nothing is even asked");

    const owner = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey, fetchImpl: spy });
    await owner.signIn("owner@example.test", "owner-password-1");
    await owner.listEpisodes();
    const row = await owner.getTranscript(episodeId, revision);
    assert.deepEqual(Object.keys(row).sort(), ["body", "has_sync", "revision"]);
    assert.equal(JSON.parse(row.body).revision, revision);
    await assert.rejects(owner.getTranscript(episodeId, "b".repeat(64)), (error) => error.code === "bad_catalog", "another revision is not active");
    await assert.rejects(owner.getTranscript("44444444-4444-4444-8444-444444444444", revision), (error) => error.code === "bad_catalog");
    const asked = requests.filter((r) => r.url.includes("/rest/v1/library_transcripts"));
    assert.ok(asked.every((r) => /^Bearer /.test(r.headers.get("authorization")) && r.headers.get("apikey") === mock.publishableKey));
    assert.ok(asked.every((r) => !/token=|access_token/.test(r.url)), "the session is never in a URL");

    const stranger = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey, fetchImpl: spy });
    await stranger.signIn("stranger@example.test", "stranger-password-1");
    await assert.rejects(stranger.getTranscript(episodeId, revision), (error) => error.code === "bad_catalog", "a signed-in stranger gets no catalog path to query");
  });
});

test("a project without the text table answers 404: the client reports it as a status the page treats as 'no text'", async () => {
  await withSeededMock({ noTranscriptTable: true }, async (mock) => {
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey });
    await client.signIn("owner@example.test", "owner-password-1");
    const [row] = await client.listEpisodes();
    await assert.rejects(client.getTranscript(row.id, row.revision), (error) => error.status === 404 && error.code === "PGRST205");
  });
});

test("the approved listener page clears previously visible titles on catalog outage", async () => {
  const id = "11111111-1111-4111-8111-111111111111", rev = "a".repeat(64), owner = "fixture";
  let outage = false;
  const page = await openPage(null, { supabaseUrl: "http://127.0.0.1:54321", publishableKey: "sb_publishable_test" }, async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/auth/v1/token") return Response.json({ access_token: "fixture", refresh_token: "fixture",
      expires_at: 4e9, user: { id: owner } });
    assert.equal(pathname, "/rest/v1/library_catalog");
    if (outage) return new Response("[]", { status: 503 });
    return Response.json(searchParams.has("episode_id") ? [] : [{ episode_id: id, active_revision: rev,
      audio_path: `${owner}/${id}/${rev}/audio.mp3`, title: "Каноническая запись", created_at: "2026-01-01" }]);
  });
  try {
    const el = name => page.document.getElementById(name);
    await until(() => !el("login-panel").hidden, "sign in");
    el("email").value = "fixture@example.test";
    el("password").value = "fixture";
    el("login-form").dispatchEvent(new page.Event("submit", { cancelable: true }));
    await until(() => el("episodes").children.length === 1, "verified catalog");
    outage = true;
    el("reload").click();
    await until(() => !el("library-error").hidden, "unavailable catalog");
    assert.doesNotMatch(page.document.body.textContent, /Каноническая запись/);
  } finally { page.close(); }
});

test("the page: login, private catalog, real signed audio URL, logout", async () => {
  await withSeededMock({}, async (mock) => {
    const window = await openPage(mock);
    const $ = (id) => window.document.getElementById(id);
    await until(() => !$("login-panel").hidden, "the login form");
    assert.ok($("catalog-panel").hidden);

    $("email").value = "owner@example.test";
    $("password").value = "owner-password-1";
    $("login-form").dispatchEvent(new window.Event("submit", { cancelable: true }));
    await until(() => $("episodes").children.length === 1, "the catalog");
    assert.equal($("password").value, "", "the password field is cleared");
    assert.match($("episodes").textContent, /Тестовый тон/);

    $("episodes").querySelector("button").click();
    await until(() => $("player").getAttribute("src"), "the audio source");
    const src = $("player").getAttribute("src");
    assert.ok(src.startsWith(`${mock.url}/storage/v1/object/sign/private-library/`));
    assert.match(window.document.querySelector(".about").textContent, /временную защищённую ссылку/, "the page explains the temporary link in general terms, without showing it");
    assert.ok(!window.document.body.textContent.includes("token="), "the signed URL is never written into the page text");
    assert.equal((await fetch(src, { headers: { Range: "bytes=0-9" } })).status, 206);

    $("logout").click();
    await until(() => !$("login-panel").hidden, "the login form after logout");
    assert.equal($("player").getAttribute("src"), null, "playback source is dropped on logout");
    assert.equal($("episodes").children.length, 0, "the list is emptied, not just hidden");
    assert.ok($("catalog-panel").hidden);
    assert.equal(window.sessionStorage.getItem("listener-session"), null);
  });
});

test("the page: a wrong password shows a Russian message and never reveals the catalog", async () => {
  await withSeededMock({}, async (mock) => {
    const window = await openPage(mock);
    const $ = (id) => window.document.getElementById(id);
    await until(() => !$("login-panel").hidden, "the login form");
    $("email").value = "owner@example.test";
    $("password").value = "wrong";
    $("login-form").dispatchEvent(new window.Event("submit", { cancelable: true }));
    await until(() => /Неверная почта или пароль/.test($("status").textContent), "the error");
    assert.ok($("catalog-panel").hidden);
    assert.equal($("episodes").children.length, 0);
  });
});

test("the page refuses a secret key in its config and shows no login form", async () => {
  await withSeededMock({}, async (mock) => {
    const logged = mock.log.length;
    const window = await openPage(mock, { supabaseUrl: mock.url, publishableKey: "sb_secret_0123456789abcdef" });
    const $ = (id) => window.document.getElementById(id);
    await until(() => /секретный ключ/.test($("status").textContent), "the key refusal");
    assert.ok($("login-panel").hidden);
    assert.deepEqual(mock.log.slice(logged), [], "nothing was sent");
  });
});

test("the page explains a missing config", async () => {
  await withSeededMock({}, async (mock) => {
    const window = await openPage(mock, null);
    assert.match(window.document.getElementById("status").textContent, /config\.example\.js/);
  });
});

// ---- static rules for everything in listener/ ------------------------------------------------

const BROWSER_FILES = ["index.html", "js/app.js", "js/episode-cover.js", "js/player.js", "js/transcript.js", "css/app.css", "js/supabase-lite.js", "config.example.js", "vercel.json", "reset-password.html", "js/reset-password.js"];
// Only these may keep two harmless display choices (furigana on or off, listening view or text view) in localStorage.
const MAY_STORE_DISPLAY_CHOICES = ["js/app.js", "js/transcript.js"];

test("no browser file contains a key, a connection string, an Azure setting or unsafe DOM/logging calls", () => {
  for (const name of BROWSER_FILES) {
    const text = read(name);
    assert.doesNotMatch(text, /eyJ[\w-]{20,}/, `${name}: a JWT literal`);
    assert.doesNotMatch(text, /sb_(secret|publishable)_[A-Za-z0-9]{12,}/, `${name}: a key literal`);
    assert.doesNotMatch(text, /postgres(ql)?:\/\//i, `${name}: a connection string`);
    assert.doesNotMatch(text, /AZURE|OPENAI/i, `${name}: a provider reference`);
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, `${name}: unsafe DOM or code construction`);
    assert.doesNotMatch(text, /console\./, `${name}: logging`);
    if (!MAY_STORE_DISPLAY_CHOICES.includes(name)) assert.doesNotMatch(text, /localStorage/, `${name}: persistent storage`);
  }
  // The only places a secret key may even be mentioned: the code that refuses it.
  for (const name of BROWSER_FILES.filter((n) => n !== "js/supabase-lite.js")) {
    assert.doesNotMatch(read(name), /service_role|sb_secret_/i, `${name} mentions a secret key`);
  }
});

test("the page loads only its own scripts, has no inline code, and carries a strict CSP", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, "no inline script");
  assert.doesNotMatch(html, /\son\w+\s*=|style\s*=|javascript:/i, "no inline handlers or styles");
  const sources = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(sources, ["config.js", "js/supabase-lite.js", "js/episode-cover.js", "js/sync.js", "js/transcript-core.js", "js/transcript.js", "js/player.js", "js/app.js"]);
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /img-src data:/, "only locally generated data images may load");
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*(;|$| )|127\.0\.0\.1|localhost/, "no blanket wildcard or loopback sources");
  const headers = JSON.parse(read("vercel.json")).headers[0].headers.map((h) => [h.key, h.value]);
  const header = Object.fromEntries(headers);
  assert.match(header["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.doesNotMatch(header["Content-Security-Policy"], /127\.0\.0\.1|localhost/, "the deployed policy has no loopback hosts");
  assert.equal(header["X-Content-Type-Options"], "nosniff");
  assert.match(header["X-Robots-Tag"], /noindex/);
});

test("the real config file is git-ignored and never committed; the example holds placeholders only", () => {
  const example = read("config.example.js");
  assert.match(example, /YOUR-PROJECT-REF/);
  assert.match(example, /sb_publishable_\.\.\./);
  const ignored = execFileSync("git", ["check-ignore", "listener/config.js"], { cwd: ROOT, encoding: "utf8" }).trim();
  assert.equal(ignored, "listener/config.js");
  const tracked = execFileSync("git", ["ls-files", "listener"], { cwd: ROOT, encoding: "utf8" }).split("\n");
  assert.ok(!tracked.includes("listener/config.js"));
});
