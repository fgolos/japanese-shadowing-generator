"use strict";

// Owner password recovery in listener/: the request page (index.html) and the reset page
// (reset-password.html), against a local mock of Supabase Auth. Offline: no e-mail is sent and no
// provider is contacted. The properties that matter: the recovery e-mail needs an explicit click and
// can only lead back to this app's own reset page; the link's token never lingers in the address bar,
// storage, requests, page text or console; invalid links are refused; and the account stays the same
// account (same user id, no sign-up, no admin call) with only its password changed.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const lite = require("../../listener/js/supabase-lite.js");
const { startMockSupabase } = require("./support/mockSupabase.js");

const LISTENER = path.resolve(__dirname, "..", "..", "listener");
const read = (name) => fs.readFileSync(path.join(LISTENER, name), "utf8");
const ORIGIN = "http://127.0.0.1:5174";
const RESET_URL = `${ORIGIN}/reset-password.html`;
const OWNER = "owner@example.test";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const NEW_PASSWORD = "a-brand-new-passphrase-42";

const openWindows = [];

async function withMock(options, fn) {
  const mock = await startMockSupabase(options);
  mock.allowedRedirects.push(RESET_URL);
  try {
    await fn(mock);
  } finally {
    // Closing a window cancels its timers (the page pauses 60 s between recovery requests).
    for (const window of openWindows.splice(0)) window.close();
    await mock.close();
  }
}

const until = async (check, label) => {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
};

// A page in jsdom with fetch recorded (including where the address bar pointed at each call) and the
// console captured. `wrapFetch` lets a test break one endpoint.
function openPage(mock, file, url, { wrapFetch, config } = {}) {
  const dom = new JSDOM(read(file).replace(/<script[^>]*src=[^>]*><\/script>/g, ""), { url, runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  openWindows.push(window);
  const calls = [];
  const consoleOutput = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) window.console[method] = (...args) => consoleOutput.push(args.join(" "));
  window.fetch = (target, init) => {
    calls.push({ url: String(target), method: (init && init.method) || "GET", body: init && init.body, hrefAtCall: window.location.href });
    if (wrapFetch) {
      const replaced = wrapFetch(String(target), init);
      if (replaced) return replaced;
    }
    return fetch(target, init);
  };
  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.load = () => {};
  window.LISTENER_CONFIG = config === undefined ? { supabaseUrl: mock.url, publishableKey: mock.publishableKey } : config;
  window.eval(read("js/supabase-lite.js"));
  if (file === "index.html") for (const shared of ["sync.js", "transcript-core.js", "transcript.js", "player.js"]) window.eval(read(`js/${shared}`));
  window.eval(read(file === "index.html" ? "js/app.js" : "js/reset-password.js"));
  return { window, calls, consoleOutput, $: (id) => window.document.getElementById(id) };
}

const requestRecoveryViaClient = async (mock) => {
  const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey });
  await client.requestRecovery(OWNER, RESET_URL);
  return mock.recoveries.at(-1);
};

// Everything a leak could hide in: URLs, bodies, the DOM, storage, console, and the mock's raw log.
function assertNoSecrets(page, mock, secrets, label) {
  const haystacks = {
    "request URLs": [...page.calls.map((c) => c.url), ...mock.rawUrls].join("\n"),
    "page text": page.window.document.documentElement.outerHTML,
    "address bar": page.window.location.href,
    "session storage": JSON.stringify({ ...page.window.sessionStorage }),
    "local storage": JSON.stringify({ ...page.window.localStorage }),
    "console": page.consoleOutput.join("\n"),
    "mock request log": mock.log.join("\n")
  };
  for (const [where, text] of Object.entries(haystacks)) {
    for (const secret of secrets) assert.ok(!text.includes(secret), `${label}: a secret appeared in ${where}`);
  }
}

const tokensOf = (link) => {
  const params = new URLSearchParams(link.slice(link.indexOf("#") + 1));
  return [params.get("access_token"), params.get("refresh_token")];
};

// ---- the redirect target and the pure parsing -----------------------------------------------------

test("the e-mail link may only return to this app's own reset page", () => {
  assert.equal(lite.recoveryRedirectUrl("http://127.0.0.1:5174"), RESET_URL);
  assert.equal(lite.recoveryRedirectUrl("https://my-app.vercel.app"), "https://my-app.vercel.app/reset-password.html");
  for (const bad of [
    "http://example.com/reset-password.html", "https://my-app.vercel.app/other.html", "https://my-app.vercel.app/reset-password.html?next=//evil",
    "https://my-app.vercel.app/reset-password.html#x", "https://user:pw@my-app.vercel.app/reset-password.html", "javascript:alert(1)",
    "https://my-app.vercel.app/reset-password.html/../x", "ftp://127.0.0.1/reset-password.html", "", "reset-password.html"
  ]) {
    assert.throws(() => lite.assertRecoveryRedirect(bad), (error) => error.code === "bad_redirect", bad);
  }
  assert.throws(() => lite.recoveryRedirectUrl("http://evil.example"), (error) => error.code === "bad_redirect");
});

test("a recovery link is parsed only when it is a live, well-formed recovery session for this project", async () => {
  await withMock({}, async (mock) => {
    const now = Date.now();
    const good = mock.recoveryFragment(OWNER);
    const parsed = lite.parseRecoveryFragment(good.fragment, "", now, mock.url);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.userId, OWNER_ID);
    assert.equal(parsed.accessToken, good.session.access_token);
    assert.ok(!("refreshToken" in parsed) && !JSON.stringify(parsed).includes(good.session.refresh_token), "the refresh token is dropped");

    const reason = (hash, search = "", origin = mock.url) => {
      const result = lite.parseRecoveryFragment(hash, search, now, origin);
      assert.equal(result.ok, false, hash);
      return result.reason;
    };
    assert.equal(reason(""), "missing");
    assert.equal(reason("#"), "missing");
    assert.equal(reason("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired"), "expired");
    assert.equal(reason("#error=access_denied&error_code=otp_disabled"), "invalid");
    assert.equal(reason("#error=server_error"), "invalid");
    assert.equal(reason(mock.recoveryFragment(OWNER, { expiresIn: -30 }).fragment), "expired");
    assert.equal(reason(mock.recoveryFragment(OWNER, { type: "magiclink" }).fragment), "invalid", "a different kind of link");
    assert.equal(reason(mock.recoveryFragment(OWNER, { type: "signup" }).fragment), "invalid");
    assert.equal(reason(mock.recoveryFragment(OWNER, { iss: "https://other-project.supabase.co/auth/v1" }).fragment), "invalid", "another project's token");
    assert.equal(reason(good.fragment.replace("token_type=bearer", "token_type=mac")), "invalid");
    assert.equal(reason(good.fragment.replace("&token_type=bearer", "")), "invalid");
    assert.equal(reason(`${good.fragment}&access_token=second`), "invalid", "a duplicated token");
    assert.equal(reason(good.fragment, "?code=abc"), "invalid", "a PKCE-style query is not this flow");
    assert.equal(reason("", "?code=abc"), "invalid");
    assert.equal(reason("#access_token=not-a-jwt&type=recovery&token_type=bearer"), "invalid");
    assert.equal(reason("#access_token=a.b.c&type=recovery&token_type=bearer"), "invalid");
    assert.equal(reason("#%E0%A4%A&&=&"), "invalid");

    const forge = (claims) => `#access_token=${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig&type=recovery&token_type=bearer`;
    const base = { sub: OWNER_ID, role: "authenticated", iss: `${mock.url}/auth/v1`, exp: Math.floor(now / 1000) + 600 };
    assert.equal(lite.parseRecoveryFragment(forge(base), "", now, mock.url).ok, true, "the forged-shape baseline parses");
    assert.equal(reason(forge({ ...base, role: "anon" })), "invalid");
    assert.equal(reason(forge({ ...base, role: "service_role" })), "invalid");
    assert.equal(reason(forge({ ...base, sub: "not-a-uuid" })), "invalid");
    assert.equal(reason(forge({ ...base, sub: undefined })), "invalid");
    assert.equal(reason(forge({ ...base, exp: "soon" })), "invalid");
    assert.equal(reason(forge({ ...base, exp: undefined })), "invalid");
  });
});

test("the password rules: length, byte limit and confirmation, without ever echoing the password", () => {
  assert.equal(lite.passwordProblem("x".repeat(11), "x".repeat(11)), "short");
  assert.equal(lite.passwordProblem("", ""), "short");
  assert.equal(lite.passwordProblem(undefined, undefined), "short");
  assert.equal(lite.passwordProblem("x".repeat(73), "x".repeat(73)), "long");
  assert.equal(lite.passwordProblem("я".repeat(40), "я".repeat(40)), "long", "bytes, not characters");
  assert.equal(lite.passwordProblem(NEW_PASSWORD, `${NEW_PASSWORD}!`), "mismatch");
  assert.equal(lite.passwordProblem(NEW_PASSWORD, NEW_PASSWORD), null);
  assert.equal(lite.passwordProblem("x".repeat(72), "x".repeat(72)), null);
});

// ---- asking for the e-mail ---------------------------------------------------------------------------

test("the recovery e-mail is requested only by an explicit click, and only for this app's reset page", async () => {
  await withMock({}, async (mock) => {
    const page = openPage(mock, "index.html", `${ORIGIN}/`);
    await until(() => !page.$("login-panel").hidden, "the login form");
    assert.equal(mock.log.filter((line) => line.includes("/recover")).length, 0, "nothing is sent on load");
    assert.ok(page.$("recovery-form").hidden, "the recovery form starts closed");

    page.$("forgot").click();
    assert.ok(!page.$("recovery-form").hidden);
    assert.equal(mock.log.filter((line) => line.includes("/recover")).length, 0, "opening the form sends nothing either");

    page.$("recovery-email").value = OWNER;
    page.$("recovery-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await until(() => /письмо отправлено/.test(page.$("status").textContent), "the confirmation");
    assert.equal(mock.recoveries.length, 1);
    assert.equal(mock.recoveries[0].redirectTo, RESET_URL, "exactly the app's own reset page");
    assert.equal(mock.recoveries[0].link.split("#")[0], RESET_URL, "and Supabase honoured it");
    assert.equal(page.$("recovery-send").disabled, true, "a pause before a second request");
    assert.ok(!mock.log.some((line) => line.includes("/signup") || line.includes("/admin")));
  });
});

test("an unknown address gets the same answer and creates nothing", async () => {
  await withMock({}, async (mock) => {
    const page = openPage(mock, "index.html", `${ORIGIN}/`);
    await until(() => !page.$("login-panel").hidden, "the login form");
    page.$("forgot").click();
    page.$("recovery-email").value = "nobody@example.test";
    page.$("recovery-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await until(() => /письмо отправлено/.test(page.$("status").textContent), "the confirmation");
    assert.equal(mock.recoveries.length, 0);
    assert.equal(mock.users.size, 2, "no account was created");
  });
});

test("rate limits and unavailable e-mail delivery give a clear Russian message, never server text", async () => {
  for (const [leak, expected] of [["recoveryRateLimited", /Слишком много писем/], ["recoveryMailDown", /почтовая служба недоступна/]]) {
    await withMock({ leaks: { [leak]: true } }, async (mock) => {
      const page = openPage(mock, "index.html", `${ORIGIN}/`);
      await until(() => !page.$("login-panel").hidden, "the login form");
      page.$("forgot").click();
      page.$("recovery-email").value = OWNER;
      page.$("recovery-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
      await until(() => expected.test(page.$("status").textContent), leak);
      assert.ok(page.$("status").classList.contains("error"));
      assert.doesNotMatch(page.$("status").textContent, /rate limit|Error sending|unexpected_failure/i);
      assert.equal(page.$("recovery-send").disabled, false, "the owner can try again");
    });
  }
});

test("an unreachable project (wrong address in config.js) is reported as a connection problem, not as broken e-mail", async () => {
  await withMock({}, async (mock) => {
    const page = openPage(mock, "index.html", `${ORIGIN}/`, { wrapFetch: () => Promise.reject(new TypeError("Failed to fetch")) });
    await until(() => !page.$("login-panel").hidden || page.$("status").textContent !== "", "the page");
    page.$("forgot").click();
    page.$("recovery-email").value = OWNER;
    page.$("recovery-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await until(() => /config\.js/.test(page.$("status").textContent), "the connection message");
    assert.doesNotMatch(page.$("status").textContent, /почтовая служба/);
    assert.equal(page.$("recovery-send").disabled, false);
  });
});

test("a page served from an address that could not be a valid callback sends no request", async () => {
  await withMock({}, async (mock) => {
    const page = openPage(mock, "index.html", "http://example.com/");
    await until(() => !page.$("login-panel").hidden, "the login form");
    const before = mock.log.length;
    page.$("forgot").click();
    page.$("recovery-email").value = OWNER;
    page.$("recovery-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await until(() => /нельзя использовать/.test(page.$("status").textContent), "the refusal");
    assert.equal(mock.log.slice(before).filter((line) => line.includes("/recover")).length, 0);
  });
});

test("if the callback is not on the dashboard allow-list, Supabase's fallback is the only thing that can go wrong, and it is documented", async () => {
  await withMock({}, async (mock) => {
    mock.allowedRedirects.length = 0;
    const sent = await requestRecoveryViaClient(mock);
    assert.equal(sent.link.split("#")[0], mock.siteUrl, "the link lands on the Site URL instead of the reset page");
    assert.match(fs.readFileSync(path.resolve(LISTENER, "..", "supabase", "README.md"), "utf8"), /Redirect URLs/);
  });
});

// ---- the reset page ----------------------------------------------------------------------------------

async function recoverySetup(mock, options) {
  const sent = await requestRecoveryViaClient(mock);
  const [access, refresh] = tokensOf(sent.link);
  const page = openPage(mock, "reset-password.html", sent.link, options);
  return { sent, access, refresh, page, secrets: [access, refresh] };
}

const fill = (page, a, b) => {
  page.$("new-password").value = a;
  page.$("confirm-password").value = b === undefined ? a : b;
};
const submit = (page) => page.$("reset-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));

test("successful recovery: same account, new password, every session ended, nothing leaked", async () => {
  await withMock({}, async (mock) => {
    const usersBefore = [...mock.users.values()].map((u) => ({ id: u.id, email: u.email }));
    const { page, access, refresh, secrets } = await recoverySetup(mock);

    await until(() => !page.$("reset-form").hidden, "the password form");
    // The address bar is clean, and was clean before the first request left the page.
    assert.equal(page.window.location.hash, "");
    assert.equal(page.window.location.href, RESET_URL);
    assert.ok(page.calls.length > 0 && page.calls.every((c) => c.hrefAtCall === RESET_URL), "no request was made while the token was still in the URL");
    assert.deepEqual(page.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`), ["GET /auth/v1/user"], "the link was validated by Supabase Auth, nothing else yet");

    fill(page, NEW_PASSWORD);
    submit(page);
    await until(() => /Пароль изменён/.test(page.$("status").textContent), "the success message");
    assert.ok(page.$("reset-form").hidden, "the form is gone");
    assert.ok(!page.$("next").hidden, "the link to the normal sign-in is shown");
    assert.equal(page.$("new-password").value + page.$("confirm-password").value, "", "the fields are emptied");
    assert.equal(page.$("status").classList.contains("error"), false);

    // The documented calls only, in order, and the password only in the PUT body.
    assert.deepEqual(page.calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`), [
      "GET /auth/v1/user", "PUT /auth/v1/user", "POST /auth/v1/logout?scope=global"
    ]);
    assert.equal(JSON.parse(page.calls[1].body).password, NEW_PASSWORD);
    assert.ok(page.calls.every((c, i) => i === 1 || !String(c.body || "").includes(NEW_PASSWORD)));

    // The account is the same account, with a different password.
    assert.deepEqual([...mock.users.values()].map((u) => ({ id: u.id, email: u.email })), usersBefore, "no user was created, replaced or renumbered");
    assert.equal(mock.users.get(OWNER).id, OWNER_ID);
    assert.ok(!mock.log.some((line) => /signup|admin/.test(line)), "no sign-up and no admin call");
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey });
    await assert.rejects(client.signIn(OWNER, "owner-password-1"), (error) => error.status === 400, "the old password is dead");
    const session = await client.signIn(OWNER, NEW_PASSWORD);
    assert.equal(session.user.id, OWNER_ID, "signing in with the new password reaches the original user id");

    // The recovery session is over: its token is useless and every older session was ended too.
    const ended = await fetch(`${mock.url}/auth/v1/user`, { headers: { apikey: mock.publishableKey, Authorization: `Bearer ${access}` } });
    assert.equal(ended.status, 403);
    const stale = await fetch(`${mock.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST", headers: { apikey: mock.publishableKey, "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: refresh })
    });
    assert.equal(stale.status, 400);

    assertNoSecrets(page, mock, [...secrets, NEW_PASSWORD, mock.users.get(OWNER).password], "after success");
    assert.deepEqual(page.consoleOutput, []);
  });
});

test("a recovered owner can use the catalog afterwards with unchanged ownership", async () => {
  await withMock({}, async (mock) => {
    const { page } = await recoverySetup(mock);
    await until(() => !page.$("reset-form").hidden, "the password form");
    fill(page, NEW_PASSWORD);
    submit(page);
    await until(() => /Пароль изменён/.test(page.$("status").textContent), "the success message");
    const client = lite.createClient({ url: mock.url, publishableKey: mock.publishableKey });
    await client.signIn(OWNER, NEW_PASSWORD);
    assert.deepEqual(await client.listEpisodes(), [], "the owner (same id) is still the owner: the catalog call is allowed");
  });
});

test("links that are missing, malformed, unrelated, expired or from another project are refused without trusting them", async () => {
  await withMock({}, async (mock) => {
    const cases = [
      ["no link data at all", RESET_URL, /Откройте эту страницу по ссылке из письма/],
      ["an error from Supabase (expired)", `${RESET_URL}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`, /устарела/],
      ["an error from Supabase (other)", `${RESET_URL}#error=access_denied&error_code=otp_disabled`, /недействительна/],
      ["garbage", `${RESET_URL}#access_token=garbage&type=recovery&token_type=bearer`, /недействительна/],
      ["a magic-link session", `${RESET_URL}${mock.recoveryFragment(OWNER, { type: "magiclink" }).fragment}`, /недействительна/],
      ["a sign-up confirmation session", `${RESET_URL}${mock.recoveryFragment(OWNER, { type: "signup" }).fragment}`, /недействительна/],
      ["another project's token", `${RESET_URL}${mock.recoveryFragment(OWNER, { iss: "https://other.supabase.co/auth/v1" }).fragment}`, /недействительна/],
      ["an expired token", `${RESET_URL}${mock.recoveryFragment(OWNER, { expiresIn: -60 }).fragment}`, /устарела/],
      ["a code query instead of a session", `${RESET_URL}?code=abc123`, /недействительна/]
    ];
    for (const [name, url, expected] of cases) {
      const before = mock.log.length;
      const page = openPage(mock, "reset-password.html", url);
      await until(() => !page.$("next").hidden, name);
      assert.match(page.$("status").textContent, expected, name);
      assert.ok(page.$("status").classList.contains("error"), name);
      assert.ok(page.$("reset-form").hidden, `${name}: no password form is offered`);
      assert.equal(page.window.location.href, RESET_URL, `${name}: the address bar is cleaned even for a bad link`);
      assert.equal(mock.log.length, before, `${name}: a locally invalid link sends nothing to Supabase`);
      page.window.close();
    }
  });
});

test("a token that looks right but Supabase Auth does not accept shows no form", async () => {
  await withMock({}, async (mock) => {
    const { access, refresh } = (() => { const m = mock.recoveryFragment(OWNER); return { access: m.session.access_token, refresh: m.session.refresh_token, fragment: m.fragment }; })();
    for (const entry of mock.refreshTokens.values()) entry.revoked = true; // the session was already ended
    const link = `${RESET_URL}#access_token=${access}&refresh_token=${refresh}&expires_in=3600&token_type=bearer&type=recovery`;
    const page = openPage(mock, "reset-password.html", link);
    await until(() => !page.$("next").hidden, "the refusal");
    assert.match(page.$("status").textContent, /устарела/);
    assert.ok(page.$("reset-form").hidden);
    assert.ok(!page.calls.some((c) => c.method === "PUT"), "no password change was attempted");
    assertNoSecrets(page, mock, [access, refresh], "rejected link");
  });
});

test("mismatched or weak passwords are stopped locally, and a correction then succeeds with the same link", async () => {
  await withMock({}, async (mock) => {
    const { page } = await recoverySetup(mock);
    await until(() => !page.$("reset-form").hidden, "the password form");
    const calls = () => page.calls.filter((c) => c.method === "PUT").length;

    fill(page, NEW_PASSWORD, `${NEW_PASSWORD}x`);
    submit(page);
    assert.match(page.$("status").textContent, /Пароли не совпадают/);
    fill(page, "short", "short");
    submit(page);
    assert.match(page.$("status").textContent, /не короче 12/);
    fill(page, "я".repeat(40), "я".repeat(40));
    submit(page);
    assert.match(page.$("status").textContent, /слишком длинный/);
    assert.equal(calls(), 0, "nothing was sent to Supabase");
    assert.equal(mock.users.get(OWNER).password, "owner-password-1", "the password is unchanged");
    assert.ok(!page.$("reset-form").hidden, "the form stays so the owner can fix it");

    fill(page, NEW_PASSWORD);
    submit(page);
    await until(() => /Пароль изменён/.test(page.$("status").textContent), "the success message");
    assert.equal(mock.users.get(OWNER).password, NEW_PASSWORD);
  });
});

test("when Supabase rejects the new password the owner is told why, the fields are cleared and the account is untouched", async () => {
  await withMock({ leaks: { weakList: ["correct-horse-battery-staple"] } }, async (mock) => {
    const { page, secrets } = await recoverySetup(mock);
    await until(() => !page.$("reset-form").hidden, "the password form");

    fill(page, "owner-password-1");
    submit(page);
    await until(() => /совпадает со старым/.test(page.$("status").textContent), "same password");
    assert.equal(page.$("new-password").value, "");

    fill(page, "correct-horse-battery-staple");
    submit(page);
    await until(() => /слишком простым/.test(page.$("status").textContent), "weak password");
    assert.equal(mock.users.get(OWNER).password, "owner-password-1");
    assert.equal(mock.users.get(OWNER).id, OWNER_ID);
    assert.ok(!page.$("reset-form").hidden && page.$("status").classList.contains("error"));
    assert.ok(!page.calls.some((c) => c.url.includes("/logout")), "a failed change does not end the recovery session");

    fill(page, NEW_PASSWORD);
    submit(page);
    await until(() => /Пароль изменён/.test(page.$("status").textContent), "success after corrections");
    assertNoSecrets(page, mock, [...secrets, "correct-horse-battery-staple", NEW_PASSWORD], "after failures");
  });
});

test("a server error while changing the password shows a generic message and leaks nothing", async () => {
  await withMock({ leaks: { passwordUpdateFails: true } }, async (mock) => {
    const { page, secrets } = await recoverySetup(mock);
    await until(() => !page.$("reset-form").hidden, "the password form");
    fill(page, NEW_PASSWORD);
    submit(page);
    await until(() => /Не удалось сменить пароль/.test(page.$("status").textContent), "the failure");
    assert.doesNotMatch(page.$("status").textContent, /Database error|unexpected_failure/);
    assert.equal(mock.users.get(OWNER).password, "owner-password-1");
    assertNoSecrets(page, mock, [...secrets, NEW_PASSWORD], "after a server error");
  });
});

test("a recovery session that expires before the form is submitted ends the attempt", async () => {
  await withMock({}, async (mock) => {
    const { page } = await recoverySetup(mock);
    await until(() => !page.$("reset-form").hidden, "the password form");
    for (const entry of mock.refreshTokens.values()) entry.revoked = true; // the session ended meanwhile
    fill(page, NEW_PASSWORD);
    submit(page);
    await until(() => /устарела/.test(page.$("status").textContent), "the expiry message");
    assert.ok(page.$("reset-form").hidden && !page.$("next").hidden);
    assert.equal(mock.users.get(OWNER).password, "owner-password-1");
    page.$("reset-form").dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    assert.equal(page.calls.filter((c) => c.method === "PUT").length, 1, "the discarded token is never used again");
  });
});

test("if closing the temporary session fails, the password is still reported as changed, honestly", async () => {
  await withMock({}, async (mock) => {
    const { page, secrets } = await recoverySetup(mock, {
      wrapFetch: (target) => (target.includes("/logout") ? Promise.reject(new Error("offline")) : null)
    });
    await until(() => !page.$("reset-form").hidden, "the password form");
    fill(page, NEW_PASSWORD);
    submit(page);
    await until(() => /Закрыть временную сессию не удалось/.test(page.$("status").textContent), "the honest message");
    assert.equal(mock.users.get(OWNER).password, NEW_PASSWORD);
    assert.ok(page.$("reset-form").hidden);
    assertNoSecrets(page, mock, [...secrets, NEW_PASSWORD], "after a failed sign-out");
  });
});

test("the reset page without a config, or with a secret key, shows a message and sends nothing", async () => {
  await withMock({}, async (mock) => {
    const sent = await requestRecoveryViaClient(mock);
    const before = mock.log.length;
    const missing = openPage(mock, "reset-password.html", sent.link, { config: null });
    assert.match(missing.$("status").textContent, /config\.example\.js/);
    const secret = openPage(mock, "reset-password.html", sent.link, { config: { supabaseUrl: mock.url, publishableKey: "sb_secret_0123456789abcdef" } });
    assert.match(secret.$("status").textContent, /секретный ключ/);
    for (const page of [missing, secret]) assert.equal(page.window.location.href, RESET_URL, "the token is removed from the address bar even then");
    assert.equal(mock.log.length, before);
  });
});

// ---- static rules ---------------------------------------------------------------------------------------

test("the reset page keeps the strict CSP, loads only its own scripts and has no inline code", () => {
  const html = read("reset-password.html");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(html, /\son\w+\s*=|style\s*=|javascript:/i);
  assert.deepEqual([...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]), ["config.js", "js/supabase-lite.js", "js/reset-password.js"]);
  const resetCsp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  const appCsp = /Content-Security-Policy" content="([^"]+)"/.exec(read("index.html"))[1];
  assert.doesNotMatch(resetCsp, /img-src/, "the reset page does not permit images it does not use");
  assert.match(appCsp, /img-src data:/, "the listener enables local covers only on the app page");
  assert.equal(resetCsp, appCsp.replace("img-src data:; ", ""), "the rest of the strict policy stays consistent");
  assert.match(html, /name="referrer" content="no-referrer"/);
  assert.doesNotMatch(html, /(href|src|action)="https?:/i, "no external link or resource");
});

test("the reset script removes the URL fragment before anything else can run, and never stores or logs a token", () => {
  const script = read("js/reset-password.js");
  const replaceAt = script.indexOf("history.replaceState");
  assert.ok(replaceAt > 0);
  assert.ok(replaceAt < script.indexOf("parseRecoveryFragment"), "the address bar is cleaned before parsing");
  assert.ok(replaceAt < script.indexOf("createClient"), "and before any client exists");
  assert.doesNotMatch(script, /localStorage|console\.|sessionStorage\.(set|get)Item|document\.cookie|innerHTML|refresh_token|refreshToken/);
  assert.doesNotMatch(script, /location\.(href|assign|replace)\s*=|window\.open/, "no navigation to a computed address");
});
