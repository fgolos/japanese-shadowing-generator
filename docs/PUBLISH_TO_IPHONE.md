# Publish to iPhone from the Windows app (issue #46)

Open a saved episode in the learning app on your PC, review it, approve it, sign in as the owner, check the plan,
confirm, and watch it publish and verify. No PowerShell is needed for the normal flow. Nothing is automatic: every
step that changes anything is its own button.

It is a front end for the code that already exists (approval, package export and verification, and the plan/apply/verify
logic of `npm run cloud-publish`). It adds no cloud backend, no account and no database change.

## One-time setup (only you can do this; nothing in the repository touches your `.env`)

Add three lines to `.env` in the repository root and restart `npm run dev`:

```
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
CLOUD_PUBLISH_EMAIL=fgolos@gmail.com
```

The key is the **publishable** one (Supabase Dashboard, Project Settings, API Keys). It is designed to be public;
row-level security protects the data. Never put the secret or service-role key here: the app refuses a `sb_secret_`
or service-role value. Optional: `CLOUD_LISTENER_URL` (default `https://japanese-shadowing-listener.vercel.app`),
the link shown after publishing.

## The flow, step by step

1. Run `npm run dev` and open <http://localhost:3000/> (use `localhost` or `127.0.0.1`, not the PC's network name).
   The dialog exists only on a wide (desktop) window.
2. Open «Мои занятия». Real-speech episodes have a button «Опубликовать на iPhone» (so does the player). Test
   recordings and text-only episodes do not.
3. **Review.** You see the title, lesson, format, topics, duration and file size, and whether it is approved.
   «Утвердить для публикации» approves **this recording** and **exactly these details**. Change the audio, title or
   topics later and the approval no longer applies; the dialog says what changed. The listed topics are what you
   *requested*, not proof that they were spoken.
4. **Sign in.** Type the owner password into the dialog and press «Войти и составить план». The password is sent once to
   your own PC (loopback), used to sign in to Supabase, and is not kept. It is not stored in a file, the page,
   the address bar, browser storage or a log. The field is marked so that browsers should not offer to save it; if yours still asks "Save password?", choose "Never" (the page cannot control the browser's own password manager).
5. **Plan** (nothing has changed yet). Destination, title, file size, what will change, whether audio leaves this PC, how many
   other recordings are in the cloud (they are not touched), the free-tier storage use, and any blocker.
6. **Confirm.** «Опубликовать на iPhone» sends exactly the plan you saw. If the episode, its approval or the cloud changed
   meanwhile, the plan is refused as stale and nothing is sent.
7. **Progress and result.** The audio is uploaded and read back (size and SHA-256 checked) before the catalog row points
   at it; then a final check compares the cloud with what you approved. A link to the iPhone listener appears only after
   that check passes.
8. On the iPhone open the listener, sign in with the same account and play it.

Closing the dialog, pressing Escape, or finishing ends the signed-in session and removes the temporary package copy.
Closing is blocked while an upload is running.

## Errors and retries

| You see | Meaning | What to do |
| --- | --- | --- |
| «Не удалось войти» | Wrong password. Five failures in ten minutes lock sign-in for a while. | Retype it. |
| «Нет связи с Supabase» | A network or service problem. A half-uploaded file is never pointed at. | «Повторить»: it re-plans on the open session, no password again. |
| «План устарел» | The episode, approval or cloud changed after the plan. Nothing was sent. | «Повторить» or «Проверить заново». |
| «Изменилось после утверждения» | Audio, title or topics changed. | Review and approve again. |
| «Публикация ещё не настроена» | The three `.env` lines are missing. | See the setup above. |
| Plan says nothing to do | Already published and identical. | «Проверить звук в облаке» reads it back. |

## Security model

- **Loopback only, fail closed.** `/api/publish/*` answers only a client on this PC, only with a `Host` of
  `localhost`, `127.0.0.1` or `[::1]` (this stops DNS rebinding), no proxy headers, a same-origin browser request,
  an `Origin` that equals the page's own, a JSON content type on every change, and a per-run random token that the app's page
  fetches once and keeps in memory. A page on another site, another machine or a form post is refused (403). The server still
  listens on all interfaces like the rest of the app; the protection is these per-request checks, which fail closed.
- **No credentials at rest.** No password, token or recovery value is written to a file, `localStorage`, a URL, a log, a
  subprocess argument or an environment variable. The Supabase session lives only in server memory (15 minutes of
  inactivity at most; the idle clock is stopped while a plan or an upload runs and restarts when it ends, so a slow upload
  never loses its sign-in or package copy) and is signed out when the dialog ends.
- **Same protections as the CLI.** It calls the same planner and applier: preconditions, plan freshness, hash checks,
  provenance re-checks before the first upload and before the catalog switch, content-addressed objects, no upsert.
- **One thing at a time.** While a publication is uploading, or a plan is being prepared, any other sign-in or plan is refused
  (`PUBLISH_BUSY`) and never closes the running one. Cancelling a session that is planning or publishing is refused (PUBLISH_BUSY), and the dialog cannot be closed during a request. Progress of a running job stays available for as long as it runs; a finished result is kept for 10 minutes and then dropped.
- **Only the chosen episode** is exported and planned, never every approved one.
- **No delete.** There is no unpublish, garbage-collection or delete control or route. Removing a recording from the cloud is
  still the explicit CLI command.
- **What is published:** the MP3 and the allow-listed listener details only. Source inputs, transcripts, images and
  diagnostics never leave this PC.
- **The honest limit.** Windows and the iPhone share one Auth identity and so the same RLS permissions. This dialog and the
  phone's read-only look are UI behavior, **not** API-level authorization isolation. Anything holding the owner's session
  could call the Supabase API directly. The accepted trade-off (issue #44 was declined) is keeping that session private.
- A local web page is trusted code on your PC. Anyone who can run code as you on this PC, or read `.env` and
  know your password, can publish. That is outside what this feature can defend against.

## Not included (on purpose)

Unpublish and garbage collection in the UI, automatic or background sync, publishing from the phone, a second account,
and any database migration. The library on this PC stays the source of truth.

## Tests (offline: mock Supabase, disposable library; no paid or real call)

- `tests/generation/publish-ui.test.js`: the guard and the endpoints: refusals (wrong host, origin, content type, token,
  proxy), explicit approval (bound to the exact reviewed recording and details) and stale reviews, one-at-a-time locking, plan is read-only, lockout, only the chosen episode, bytes before pointer, exact
  plan id, idempotent re-publish, details-only update, stale plans, dropped connection and retry, corrupt read-back,
  unreachable cloud, no delete routes, session expiry, password never persisted.
- `prototype/tests/publish-ui.test.js`: the dialog end to end in jsdom against the real server: journey, wrong password,
  unconfigured, re-approval, stale plan and retry, lost connection, nothing-to-do, Escape, phone width, foreign requests.

## Acceptance (Windows PowerShell, owner)

```powershell
cd $HOME\source\git\japanese-shadowing-generator
# 1. add the three .env lines above (editor of your choice), then:
npm run dev
# 2. open http://localhost:3000/  ->  Мои занятия  ->  an approved real episode  ->  «Опубликовать на iPhone»
#    approve, enter the owner password, read the plan, confirm, wait for «Готово: опубликовано и проверено»
# 3. open https://japanese-shadowing-listener.vercel.app on the iPhone, sign in, play, seek
```

Nothing has been published from this feature by the automated tests. The first real publication from the dialog is yours.
