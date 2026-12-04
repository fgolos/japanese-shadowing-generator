# Real Supabase cloud-library test

The PR workflow uses a fresh GitHub-hosted runner. The alternative below is **only for an already provisioned, single-use, isolated Linux VM**. Never use a workstation, shared Docker daemon, linked/cloud project, production credentials or real lessons. Do not set `CI`, `GITHUB_ACTIONS` or `RUNNER_ENVIRONMENT` to make the test run.

The PR runner starts the stack on a [loopback-bound Docker bridge](https://supabase.com/docs/guides/local-development) and records the Storage image tag. It skips the containers the test never calls (Studio, postgres-meta, Edge Runtime, Logflare and Vector) and keeps PostgreSQL, Auth, PostgREST, Storage, Kong, Realtime and Mailpit; the job log lists the running containers. FFmpeg is installed in the background during startup unless a working `ffmpeg`/`ffprobe` with libmp3lame is already present. Both hosted and local runs refuse to claim the fixture if the API gateway is published on any non-loopback address.

On an ordinary checkout, this offline preflight checks the gate, Storage error classification and mocked session handling (no Docker, network or Auth signup):

```sh
node --test --test-name-pattern="Storage denial|local fixture gate|owner session changes" tests/integration/cloud-library-supabase.test.js
```

## On the disposable VM only

The Storage read/sign checks compare the same synthetic MP3 before and after the stranger and anonymous requests, then repeat after removing owner enrollment. HTTP success is never a denial. Diagnostics report the actor, route category, MIME family, status and comparison booleans, not object names or bearer URLs. The v1.26.4 [error handler](https://github.com/supabase/storage/blob/v1.26.4/src/http/error-handler.ts) can return HTTP 400 for a 403/404 JSON `statusCode`; the [error schema](https://github.com/supabase/storage/blob/v1.26.4/src/http/schemas/error.ts) may omit `code`. Keep SQL write-policy evidence separate from HTTP write coverage.

For write checks, `inner` is the response body's status, not the HTTP status. `error`, `code` and `messageTag` report only known values or fixed labels; raw messages may contain SQL or object identifiers and are never printed. Storage v1.26.4's [database mapper](https://github.com/supabase/storage/blob/v1.26.4/src/storage/database/knex.ts) can map an unhandled constraint violation to `DatabaseError` (500), as it does other database failures. These labels help diagnose a failure; they never make HTTP 500 a passing denial.

On single-object DELETE, [Storage v1.26.4](https://github.com/supabase/storage/blob/v1.26.4/src/storage/object.ts) returns `NoSuchKey` if no row was deleted. For this owner case only, the fixture requires exact audio immediately before and after the request, an unchanged inventory and proof that active RLS admits the owner to read the row but no deployed permissive DELETE/ALL policy admits it for deletion. This does not change owner read or upload expectations. A generic `DatabaseError` with no case-linked SQLSTATE and known cause remains unexplained, even if all the original bytes survived.

The immutable revision fence raises SQLSTATE `42501` with `LIBRARY_REVISION_SEALED`. The SQL regression checks both; Storage v1.26.4 maps `42501` to `AccessDenied` with a fixed RLS message. On replace/upsert the HTTP test checks that envelope against a verified committed object and checks the protected state afterwards. This demonstrates denial, not which database rule produced a particular HTTP response. Earlier 500s were not traced to a specific SQLSTATE.

The delayed replacement after rollback must return HTTP 409 with SQLSTATE `PT409` and message `LIBRARY_CATALOG_STALE`. A gateway timeout or a PostgreSQL serialization failure (`40001`) is not a successful stale-write check. On failure CI reports container images and counts of matching log lines, not raw request/database logs.

Before opting in, verify that the VM is dedicated to this run, has no production access, uses its own local Docker socket and disks, and its Supabase ports are inaccessible outside the VM. The checks in the harness cannot establish these facts for you. If any prerequisite is missing, **stop**:

- Clean source checkout with installed lockfile dependencies, Node 22, FFmpeg with libmp3lame, Docker CLI, `jq`, Supabase CLI 2.39.2. No `.env`, provider credentials, existing lesson library or linked Supabase project.
- A separate **already running** fresh local CLI project with `project_id = "cloud-library-local-test"`, the current checkout's `supabase/migrations` applied, only its own containers on the daemon, and the API gateway published at `http://127.0.0.1:54321`. Auth must allow synthetic email/password signup without external confirmation; route no mail externally.
- Zero Auth users (including owners), objects and lessons; no other clients or concurrent jobs. Do not empty, reset or relabel an existing project to satisfy these checks.

From the checkout root, in Bash **on that VM**, substitute the directory containing the disposable project's `supabase/config.toml` (not the checkout). The command reads only the local CLI status, passes just the anonymous key to the test, and does not install, start or stop services:

```bash
(
  set -euo pipefail
  fixture=/absolute/path/to/cloud-library-local-test
  test -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}${CI:-}${GITHUB_ACTIONS:-}${RUNNER_ENVIRONMENT:-}"
  public_key=$(cd "$fixture" && supabase status -o json | jq -er '.ANON_KEY | strings | select(length > 0)')
  env -i HOME="$HOME" PATH="$PATH" CLOUD_LIBRARY_LOCAL_FIXTURE=isolated-disposable-vm \
    TEST_SUPABASE_PUBLIC_KEY="$public_key" node --test tests/integration/cloud-library-supabase.test.js
)
```

The test claims the empty fixture once. Only here, #142 permits two synthetic Auth sign-ins: an enrolled owner and a stranger who is never enrolled. Anonymous requests use the public key without a user token, not a third account. With committed data present, the test compares owner, stranger and anonymous access. It also checks the former owner's session after removing enrollment. Destroy the whole VM and disks after success **or failure**; do not retry on the used instance.

**Verification gate:** a passing offline preflight is not a real integration result. Require the complete unfiltered command above (or the corresponding hosted PR job) to exit 0 on this exact revision, including Auth, PostgreSQL/RLS, Storage, RPC, cross-identity isolation and desktop readback. This is not a production acceptance run or an iPhone playback test.
