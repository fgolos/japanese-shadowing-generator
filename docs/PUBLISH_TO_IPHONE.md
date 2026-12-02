# Publish to iPhone from the Windows app (issues #46 and #51)

Open the learning app on your PC, see which of your episodes are already in the cloud, sign in to the cloud once, and then
review, approve and publish episode after episode. No PowerShell is needed for the normal flow. Nothing is automatic:
every step that changes anything is its own button.

It is a front end for the code that already exists (approval, package export and verification, and the plan/apply/verify
logic of `npm run cloud-publish`). It adds no cloud backend and no account. Since issue #62 it also publishes the **text** of the
episode (see below), which needs one database migration (`supabase/migrations/20261121000100_episode_transcripts.sql`).
Issue #74 adds deterministic square covers rendered independently on the PC and iPhone from the already-published episode id,
title and practice format. No cover image, private script or additional metadata is uploaded, and no image provider is called.

## The text of the episode (issue #62)

Together with the audio, the plan now covers the Japanese lines (with furigana) and the verified timings of **that** recording, so
the iPhone can show the text and follow it. What you see in the dialog:

- **«Текст»** row in the plan: will be published / replaced / already published, how many lines, with or without timings.
- A notice when text leaves the PC («Текст этого занятия (…) уйдёт с компьютера в вашу частную таблицу Supabase»), next to the one for audio.
- **Already published episodes**: if the cloud has the audio but no text (everything published before this change), the card shows
  «Изменено после публикации» (hover: «текст на iPhone»), and the plan is **«text only»**: no audio is sent, the catalog row is not
  touched, and the confirmation is the same reviewed plan.
- **Timings that cannot be verified** (damaged, pointing at no line, or not fitting the recording) are not published: the text goes
  without them and the plan says so. The phone then shows the text without highlighting.
- **Replacing a recording** publishes the new text under the new audio revision before the catalog switches to it, then removes the
  older text. **Removing an episode** removes its text with it (the database does that) and the final check proves none is left.
- An episode with no text lines is published as audio only, as before.
- If the cloud already has a text for the recording but the library can no longer read or vouch for it, the plan warns
  (`text_unverifiable`), leaves the text as it is, `verify` reports a problem and the card shows «Изменено после публикации»
  («опубликованный текст не удалось сверить с библиотекой»). It is never called verified and never removed without your say-so
  («Удалить из облака» removes it with the episode).
- **Older text is never deleted without a verified replacement.** When the library has no readable text for the current recording,
  a sync keeps the text of earlier recordings (it may be the only copy), warns `older_text_kept`, and does not call the plan
  «text only». Older text is removed only in the same plan that publishes (or confirms) the text of the current recording.
- If the migration has not been applied yet, the plan says so («В Supabase ещё нет таблицы для текста…») and changes nothing.

Data model and access: [../supabase/README.md](../supabase/README.md#episode-text-issue-62). The phone side:
[IPHONE_LISTENER.md](IPHONE_LISTENER.md#the-text-view-c2-issue-62).

## Episode covers (issue #74)

The Windows app and private iPhone listener use the same local-only SVG renderer. A limited set of situation words in the approved
episode title selects a fixed illustration; without a recognized clue, dialogue and speaking goals use conversation art and other
formats use their consistent fallback scene. The episode id picks a stable palette. Reopening or publishing the same episode
therefore does not generate a different random cover. The renderer does not infer unrecognized scenarios by reading the episode
script, contact a provider, add a database migration, or upload image bytes. Covers are decorative: if a browser cannot display one,
its styled placeholder and all playback controls remain available. No live Supabase setting or release step is needed.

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

## «Мои занятия»: the account bar and cloud status (issue #51)

On a wide (desktop) window, «Мои занятия» shows a compact bar and a badge on every episode:

| Bar | Meaning |
| --- | --- |
| «Облако iPhone: вход не выполнен. Статусы не проверены.» + «Войти в облако» | При первом входе или когда 30-дневный срок закончился. Ничего не запрашивается до явного входа. |
| «…вы вошли как fgolos@gmail.com. Статусы проверены в 14:05.» + «Обновить статусы», «Выйти из облака» | Signed in, and the badges below come from a catalog read made in this sign-in. |
| «Статусы устарели: последняя проверка в 14:05.» | Not signed in any more, or the last refresh failed: the badges are the result of that earlier check. |

| Badge | Meaning |
| --- | --- |
| «Опубликовано» | The cloud has this recording **and** the same listener details (title, lesson, topics, format, length, coverage note). |
| «Изменено после публикации» | The cloud has the episode, but another recording or other details (hover shows what differs). Publish again to update it. |
| «Не опубликовано» | The cloud catalog has no entry for it. |
| «Не проверено» | The cloud has not been checked in this app run. This is **not** the same as not published. |
| «Не для облака» | A test recording or an episode without audio: it can never be published. |
| «… · проверено в 14:05» (dashed) | The result of an earlier check, not the current state of the cloud. |

How the status is made: **one** authenticated read of the whole catalog (the same completeness-proven read that publishing uses, so
a partial list can never produce a wrong badge), compared in memory with every local episode. The recording is compared by its
SHA-256 revision, so a replaced MP3 shows as «Изменено». Audio is not downloaded: the badge reflects the **catalog**; use
«Проверить звук в облаке» in the dialog to read an episode's audio back and verify it.

The last result is kept **in server memory only** (never in a file or in the browser). It survives logout, expiry and a failed
refresh, labelled as historical with the time of its check, and it is gone when the app restarts (then: «Не проверено»).
After a publication or a verification the status is refreshed from the live catalog immediately.

## One cloud switch in «Мои занятия» (issue #78)

On desktop, each episode card has one «В облаке» switch. It is disabled for test recordings and episodes without playable audio,
with the reason shown on the card. The account bar and its sign-in/refresh controls are unchanged.
If the live status still confirms a cloud copy, the switch remains available to remove that copy even when the local audio is no
longer playable; the server still checks the selected episode and removal confirmation, and never changes the local library.

- Turning the switch on runs the existing eligibility and current-version approval checks, creates the existing read-only plan,
  publishes the selected episode, and verifies the audio, matching metadata and available episode text before showing success.
  The plan and upload progress stay in one dialog; there is no separate review-plan screen. The click is consent to publish this
  selected episode and its text to the configured private cloud.
- If the owner session is missing or expired, the app asks for the password then continues. It is sent once to the local server
  and is not retained in the page.
- If the cloud already contains another version, the switch does not overwrite it. The card shows the difference and offers
  «Обновить»; that action shows a short confirmation before applying the existing reviewed plan.
- Turning the switch off first reads a plan for this exact episode, then asks for a brief confirmation. Only the cloud copy is
  removed; the local recording, metadata and approval remain. The existing extra guard for removing the last published episode
  still applies. A partial failure is reported as unverified, with a retry that plans from the current cloud state.
- The switch is shown as on after this flow only when its final verification succeeds. If verification fails or the result is
  uncertain, the card says «Проверка не завершена» and offers a retry; it never claims success optimistically.
- «Проверить остатки в облаке» remains available for recovering files left by an interrupted earlier removal. It only checks the
  selected episode and does not run on every card.

## One sign-in per app run (issue #51)

- «Войти в облако» (or the password field of the first publication) signs in as the single owner account. The password is sent once
  to your own PC (loopback), used for that one sign-in and not kept. After that, you can publish or verify **several different
  episodes** with no password. Each episode still gets its own approval and reviewed plan. The «Мои занятия» switch can run these
  steps automatically after your explicit click; the player’s full dialog still asks you to review and confirm each step.
- The current Supabase session lives in server memory. If «Запомнить вход на 30 дней» is selected, Windows also stores an
  encrypted DPAPI copy under the current Windows user's local application data, outside the library, publication folder and its
  backups. The file is scoped to this project checkout, Supabase project and configured owner. The password is never persisted.
- A remembered session's deadline is established only after successful owner verification and is not extended by token refresh.
  The desktop UI, canonical-library identity and restore path all use that same deadline. A transient network/service error does
  not erase the protected copy or report the account as revoked; owner verification must succeed online before a restored session
  can be used. Temporary desktop login keeps the existing 30-minute idle and 8-hour maximum limits.
- The iPhone listener stores a remembered session in browser `localStorage` with its fixed 30-day deadline; temporary login stays
  in that tab's `sessionStorage`. Browser storage is readable by JavaScript running on this origin, so it is not an OS vault,
  HttpOnly cookie or protection against a successful same-origin script injection. Tabs coordinate refresh and observe logout;
  logging out a temporary tab does not delete a separate remembered session.
- Temporary login: **30 minutes without activity** or **8 hours in total**, whichever comes first.
- Remembered login: the 30-calendar-day marker starts on explicit successful sign-in and is not reset by access-token refresh. Restarting Windows, the app or the listener restores it, while a temporary login is not restored.
- On desktop, a canonical-library request after restart also triggers the guarded restore; if it is temporarily unavailable, the account bar offers «Повторить восстановление». On iPhone, a transient startup refresh error with a retained session opens the library and its existing retry control.
- «Выйти из облака» immediately attempts to clear local credentials on both desktop and iPhone, and asks Supabase to revoke the session.
  An in-flight remembered-session refresh revokes its rotated session before releasing the shared tab lock. If remote revocation
  cannot be confirmed, the UI reports that explicitly; Supabase may retain the refresh token, which can be revoked there if needed.
  If desktop protected-storage removal and remote revocation both fail, the warning reports both risks: remembered credentials may
  remain locally and the Supabase session may remain active.
- **Never under a running job.** A plan, an upload, a verification or a status refresh keeps the sign-in busy: logout and cancel are
  refused (`PUBLISH_BUSY`), the idle and the absolute limits wait, and they end the sign-in right after the work is over. A failed job
  keeps the sign-in (and its plan, for a retry) until the normal idle limit.
- The access token is refreshed by the Supabase client shortly before it expires. A temporary network error preserves a
  remembered session for retry. If Supabase definitively rejects it (for example, because it was revoked elsewhere), the
  protected copy is cleared and the screen asks for the password again; the error is never presented as a wrong password.
- The page knows the expiry times: when they pass, the bar and the badges switch to «вход не выполнен» and the historical labels by themselves (and the
  page asks the server again), and again when you come back to the tab. A job that fails after the cloud may have changed re-reads the catalog; if that
  fails too, the statuses are marked as historical rather than live.
- Five wrong passwords in ten minutes lock sign-in for a while.

## Publishing from the player, step by step

1. Run `npm run dev` and open <http://localhost:3000/> (use `localhost` or `127.0.0.1`, not the PC's network name).
2. In the player, press «Опубликовать на iPhone» for a real-speech episode. For the one-action flow, use its «В облаке» switch
   in «Мои занятия» instead. Test recordings and episodes without playable audio cannot be published.
3. **Review.** You see the title, lesson, format, topics, duration and file size, and whether it is approved.
   «Утвердить для публикации» approves **this recording** and **exactly these details**. Change the audio, title or
   topics later and the approval no longer applies; the dialog says what changed. The listed topics are what you
   *requested*, not proof that they were spoken.
4. **Sign in** (only if you are not signed in yet): type the owner password and press «Войти и составить план». If you are signed
   in, press «Составить план»; no password is asked. The field is marked so that browsers should not offer to save it; if yours
   still asks "Save password?", choose "Never" (the page cannot control the browser's own password manager).
5. **Plan** (nothing has changed yet). Destination, title, file size, what will change, whether audio leaves this PC, how many
   other recordings are in the cloud (they are not touched), the free-tier storage use, and any blocker.
6. **Confirm.** «Опубликовать на iPhone» sends exactly the plan you saw. If the episode, its approval or the cloud changed
   meanwhile, the plan is refused as stale and nothing is sent.
7. **Progress and result.** The audio is uploaded and read back (size and SHA-256 checked) before the catalog row points
   at it; then a final check compares the cloud with what you approved, and the badges are refreshed. A link to the iPhone
   listener appears only after that check passes.
8. On the iPhone open the listener, sign in with the same account and play it.
9. For the next episode, repeat from step 2: no password.

Closing the dialog or pressing Escape drops the reviewed plan and removes its temporary package copy; you stay signed in. Closing is
blocked while an upload is running.

## Removing one episode from the cloud (issue #52, from the issue #78 switch)

Removes **one** episode from your private Supabase, **without touching the local recording**. The local episode, its audio, its
metadata and its approval stay exactly as they are, so it can be published again the ordinary way. On desktop, turn off the «В облаке»
switch on that episode's card. It is available only when the **live** cloud check of the current sign-in shows that episode as
published or changed after publication. If the owner session is missing or expired, sign in first.

1. **Brief confirmation.** The dialog names the selected episode, summarizes the cloud files and their total size, says that only
   this episode's cloud copy will be removed, and warns that removal cannot be undone. The local version stays on the computer;
   links issued earlier may work until they expire, and copies already on devices are not cleared. Nothing has been removed yet.
2. **Last published episode.** The normal guard still applies. The dialog explains that removing it leaves no published episodes on
   the iPhone, then offers a separate «Понимаю, убрать последнее занятие» choice before showing the removal confirmation. A record
   that is not a library episode (for example one added by hand) is never a target and never counts as an episode.
3. **Result.** The existing server re-plans from the live cloud and refuses unless the plan is still current (otherwise «План
   устарел», nothing is removed), removes the **catalog row first**, then only this episode's audio files (re-reading the catalog
   before each, so a file a row points at is never removed), and reads the cloud again to confirm nothing is left. Progress is
   shown in the same dialog.
4. **Partial failure.** If the connection or Supabase fails midway, the dialog reports what did happen (for example «Запись убрана
   из каталога») and does not claim success. «Проверить и повторить» makes a fresh plan for what remains. You can also close the
   dialog and use «Проверить остатки в облаке» after signing in again; see the next section.

Only the exact UUID of a local library episode can be chosen: anything else (including a non-library record id such as `poc-synthetic-tone`, malformed ids and
test recordings) is refused before Supabase is asked anything. It is not garbage collection, bulk removal or synchronization.

### Finishing an interrupted removal later («Проверить остатки в облаке»)

The catalog row is removed first, so a removal that stops midway leaves the episode «Не опубликовано» while some of its audio files
are still stored. **«Не опубликовано» only means the catalog has no row; it is not proof that nothing is stored.** The catalog cannot show
leftover files, and the app does not list Storage for every card, so «Удалить из облака» is no longer offered for that episode.
The way back is a separate, non-destructive button on the same card:

1. Sign in («Войти в облако»). This also works after closing the failed dialog, refreshing the statuses or restarting the app: nothing about
   the interrupted removal is kept in memory, the check reads the live cloud.
2. On the affected episode (status «Не опубликовано») press **«Проверить остатки в облаке»**. It is offered for a real-speech episode that the
   live check shows as not published; a published one has «Удалить из облака» instead.
3. **Read-only check of this one episode.** It is the same exact-episode plan as a removal. If nothing is left, it says «Остатков нет… Удалять
   нечего» and offers nothing to delete. Otherwise it lists exactly what remains: whether a catalog row exists, and each leftover audio file
   by name and size. Nothing has been removed yet.
4. **The same confirmation and the same safe removal.** Type `УДАЛИТЬ`; the plan is re-checked against the live cloud (a changed cloud means
   «План устарел», nothing removed), only this episode's files are removed, and the cloud is read again to confirm that nothing is left.

It finds leftovers of the one episode you chose and nothing else. There is still no garbage collection, no bulk cleanup and no automatic scan.
Leftover files of an episode that no longer exists in the local library are not reachable from the app; that remains the CLI's explicit
`unpublish --id` or `gc`.

### Testing it safely first (before any real removal)

1. Use a disposable library and the mock Supabase of the test suite (`npm test`); it deletes nothing real.
2. For a manual look with real settings but nothing at stake, open the dialog and read the plan, then press «Отмена»: a plan is read-only
   and cancelling removes nothing. Never type `УДАЛИТЬ` on a real episode until you separately decide to. «Проверить остатки в облаке» on a
   not published episode is equally safe to try: it only reads, and with nothing left it offers nothing to delete.
3. For a real removal, pick a throwaway episode you published for the purpose, note its id from the plan, and re-check afterwards that the
   other episodes are still listed on the iPhone and that the local episode is still in «Мои занятия».

## Errors and retries

| You see | Meaning | What to do |
| --- | --- | --- |
| «Не удалось войти» | Wrong password. | Retype it. |
| «Нет связи с Supabase» | A network or service problem. A half-uploaded file is never pointed at. | «Повторить»: it re-plans on the open sign-in, no password again. |
| «Нет связи с облаком: показаны данные последней проверки» | A status refresh failed; the old badges stay, marked as historical. | «Обновить статусы» again. |
| «Вход в облако закончился» | Idle or absolute limit, or Supabase ended the session. | «Войти в облако». Nothing was changed. |
| «Сейчас идёт публикация… выйти и отменить пока нельзя» | A job is running. | Wait for it to finish. |
| «План устарел» | The episode, approval or cloud changed after the plan. Nothing was sent. | «Повторить» or «Проверить заново». |
| «Изменилось после утверждения» | Audio, title or topics changed. | Review and approve again. |
| «Публикация ещё не настроена» | The three `.env` lines are missing. | See the setup above. |
| Plan says nothing to do | Already published and identical. | «Проверить звук в облаке» reads it back. |

## Security model

- **Loopback only, fail closed.** `/api/publish/*` answers only a client on this PC, only with a `Host` of
  `localhost`, `127.0.0.1` or `[::1]` (this stops DNS rebinding), no proxy headers, a same-origin browser request,
  an `Origin` that equals the page's own, a JSON content type on every change, and a per-run random token that the app's page
  fetches once and keeps in memory. A page on another site, another machine or a form post is refused (403). This covers every
  route, including login, logout and the status refresh. The server still listens on all interfaces like the rest of the app; the
  protection is these per-request checks, which fail closed. There is **no global session a stranger could ride**: without the
  token, the headers and the loopback peer, a signed-in server is as closed as a signed-out one.
- **No credentials at rest.** No password, token or recovery value is written to a file, `localStorage`, a cookie, a URL, a log, a
  subprocess argument or an environment variable (see the sign-in section for the lifetime of the in-memory session).
- **Same protections as the CLI.** It calls the same planner and applier: preconditions, plan freshness, hash checks,
  provenance re-checks before the first upload and before the catalog switch, content-addressed objects, no upsert. A signed-in
  session changes none of this: the owner is re-proven before every operation, and a plan belongs to one episode and one plan id,
  not to the sign-in.
- **One thing at a time.** While a publication is uploading, or a plan is being prepared, any other plan is refused
  (`PUBLISH_BUSY`) and never disturbs the running one. Progress of a running job stays available for as long as it runs; a
  finished result is kept for 10 minutes and then dropped.
- **Only the chosen episode** is exported and planned, never every approved one.
- **Removal is one episode, separately.** «Удалить из облака» (see above) is the only removal: there is no delete-everything,
  garbage-collection or overwrite route. It reuses the CLI's `unpublish` plan and apply, behind this same guard and owner session.
  «Проверить остатки в облаке» is that same plan opened as a read-only check, not a second way to delete.
- **What is published:** the MP3, the allow-listed listener details, and (since #62) the **text of the episode**: its Japanese lines
  with furigana markup and the verified timings, taken from the same stored version as the audio and shown in the plan before they
  leave. The issue #74 cover is rendered locally from those listener details and is not a cloud object. Source inputs, textbook
  images, prompts, diagnostics, request ids and local paths never leave this PC.
- **The honest limit.** Windows and the iPhone share one Auth identity and so the same RLS permissions. This dialog and the
  phone's read-only look are UI behavior, **not** API-level authorization isolation. Anything holding the owner's session
  could call the Supabase API directly. The accepted trade-off (issue #44 was declined) is keeping that session private.
  Staying signed in for hours makes that session live longer in this process's memory than a one-publication session did; the
  idle and absolute limits and «Выйти из облака» bound it.
- A local web page is trusted code on your PC. Anyone who can run code as you on this PC (and so read this process's memory), or read
  `.env` and know your password, can publish. That is outside what this feature can defend against.

## Not included (on purpose)

Persistent sign-in across restarts (if ever wanted: a separately reviewed, opt-in Windows Credential Manager or DPAPI design; never a
plaintext password), garbage collection and bulk removal in the UI, automatic or background sync, publishing from the
phone, and a second account. The library on this PC stays the source of truth.

## Tests (offline: mock Supabase, disposable library; no paid or real call)

- `tests/generation/publish-ui.test.js`: the guard and the endpoints: refusals (wrong host, origin, content type, token,
  proxy) on every route including login and logout, login and logout, one sign-in for several episodes, plans bound to their episode,
  explicit approval (bound to the exact reviewed recording and details) and stale reviews, one-at-a-time locking, parallel tabs, plan is
  read-only, lockout, only the chosen episode, bytes before pointer, exact plan id, idempotent re-publish, details-only update, stale
  plans, dropped connection and retry, corrupt read-back, unreachable cloud, only the one-episode removal route; cloud status reconciliation (one catalog
  read, published/different/not published/not for the cloud), historical labelling after a failed refresh and after logout; token
  refresh and a lost refresh; idle and absolute expiry; busy protection of jobs, plans and refreshes; job record retention; no password
  or token persisted. **Removal (#52):** exact single episode with several audio revisions, catalog row before objects, unchanged local
  library and approvals (byte-for-byte), the confirmation word, plan kinds that cannot be swapped, stale plans, the last-episode guard
  and its explicit opt-in, protected and malformed ids, extra request fields, ended or lost sign-in, partial failure with a safe re-plan,
  nothing-to-do, referenced objects never removed, hostile requests, busy protection, republishing afterwards. **Resuming an interrupted
  removal:** after a restart (a fresh service with nothing in memory) the plan names only the files that are left and removes only them,
  the no-op check of an episode that has nothing in the cloud, and leftovers of the only episode (the last-episode guard does not block them).
- `learning-app/tests/cloud-library.test.js`: the page-side state: a sign-in past its idle or absolute time is not shown as current, and the page asks the server again at expiry.
- `learning-app/tests/publish-ui.test.js`: the account bar, the badges and the dialog end to end in jsdom against the real server:
  journey, two episodes with one password, switching episodes, statuses and historical labels, wrong password, unconfigured,
  re-approval, stale plan and retry, lost connection, nothing-to-do, Escape, phone width, foreign requests; removal: visibility of the
  button, the read-only plan, the confirmation word, the full removal and badge, the last-episode step, stale and partial failures, expired sign-in;
  resuming: fail after the catalog row, close the dialog, refresh (no Storage scan), sign out and in, reopen through «Проверить остатки в облаке»,
  the exact leftover files, confirm, verify that the other episode and the local library are untouched; the no-op check.

## Acceptance (Windows PowerShell, owner)

```powershell
cd $HOME\source\git\japanese-shadowing-generator
# 1. the three .env lines above are in place, then:
npm run dev
# 2. open http://localhost:3000/  ->  Мои занятия: the bar says «вход не выполнен», cards say «Не проверено»
# 3. «Войти в облако», type the owner password: statuses become Опубликовано / Не опубликовано
# 4. an approved real episode -> «Опубликовано» ones need nothing; for another: «Опубликовать на iPhone» -> plan -> confirm (no password)
# 5. «Выйти из облака»: badges stay but say «проверено в ЧЧ:ММ»; Ctrl+C and npm run dev again: «Не проверено»
```

Nothing has been published from this feature by the automated tests. The first real publication from the dialog is yours.
