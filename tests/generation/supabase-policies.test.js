"use strict";

// Supabase migrations: static review rules (always run) and the real row-level-security
// behaviour on a throw-away local PostgreSQL (runs when PostgreSQL binaries are installed, for
// example on the Windows dev machine and on GitHub's Ubuntu runners; skipped otherwise).
// Nothing here talks to a network or to a real Supabase project.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const SUPABASE = path.join(ROOT, "supabase");
const MIGRATIONS = fs.readdirSync(path.join(SUPABASE, "migrations")).filter((n) => n.endsWith(".sql")).sort();
const readSql = (...parts) => fs.readFileSync(path.join(SUPABASE, ...parts), "utf8");
const stripComments = (sql) => sql.replace(/--[^\n]*/g, "");

// ---------------------------------------------------------------------------------------------
// Static review: the rules a reviewer would check by eye, written down so they cannot regress.
// ---------------------------------------------------------------------------------------------

test("migrations are ordered, have a matching rollback, and are non-empty", () => {
  assert.deepEqual(MIGRATIONS, [
    "20261120000100_private_catalog.sql",
    "20261120000200_owner_write.sql",
    "20261121000100_episode_transcripts.sql",
    "20261129000200_cloud_library.sql",
    "20261201000100_keep_hidden_revisions.sql"
  ]);
  for (const name of MIGRATIONS) {
    assert.ok(stripComments(readSql("migrations", name)).trim().length > 0);
    assert.ok(fs.existsSync(path.join(SUPABASE, "rollback", name.replace(/\.sql$/, "_down.sql"))), `${name} has a rollback`);
  }
});

test("every policy targets authenticated only and none is unconditional", () => {
  for (const name of MIGRATIONS) {
    const sql = stripComments(readSql("migrations", name));
    const policies = sql.split(/create policy/i).slice(1);
    if (name === "20261201000100_keep_hidden_revisions.sql") {
      assert.equal(policies.length,0,"the visibility guard must not add a policy");
      assert.doesNotMatch(sql,/\bgrant\b/i,"the guard must not grant access");
    } else assert.ok(policies.length > 0, `${name} creates policies`);
    for (const policy of policies) {
      const head = policy.slice(0, 160);
      assert.match(head, /to authenticated/i, `policy must name its role: ${head.split("\n")[0]}`);
      assert.doesNotMatch(policy, /\bto\s+(anon|public)\b/i);
      assert.doesNotMatch(policy, /(using|with check)\s*\(\s*true\s*\)/i, "no unconditional policy");
      assert.match(policy, /app_owner/i, "every policy is gated on the owner row");
    }
  }
});

test("every public table enables RLS, drops default API grants, and the bucket is private", () => {
  const all = MIGRATIONS.map((n) => stripComments(readSql("migrations", n))).join("\n");
  const tables = [...all.matchAll(/create table(?: if not exists)? public\.(\w+)/gi)].map((m) => m[1]);
  assert.deepEqual(tables.sort(), [
    "app_owner",
    "episode_transcripts",
    "episodes",
    "library_catalog",
    "library_consents",
    "library_operations",
    "library_revisions",
    "library_transcripts"
  ]);
  for (const table of tables) {
    assert.match(all, new RegExp(`alter table public\\.${table} enable row level security`, "i"), `${table} enables RLS`);
    assert.match(all, new RegExp(`revoke all on public\\.${table} from anon, authenticated`, "i"), `${table} revokes default grants`);
    assert.doesNotMatch(all, new RegExp(`grant[^;]*on public\\.${table}[^;]*to[^;]*\\banon\\b`, "i"));
  }
  assert.match(all, /values \('listening-audio', 'listening-audio', false, 52428800, array\['audio\/mpeg'\]\)/);
  assert.match(all, /values \('private-library', 'private-library', false, 52428800/i);
  const securityDefiners = [...all.matchAll(/create or replace function ([^(]+)[^;]*security definer/gi)].map((m) => m[1].trim());
  assert.deepEqual(securityDefiners.sort(), [
    "public.accept_library_consent",
    "public.commit_library_operation",
    "public.guard_library_object",
    "public.revoke_library_consent"
  ]);
  assert.doesNotMatch(all, /service_role/i, "the migrations never mention the service role");
});

test("storage write policies exist only for insert and delete (objects are immutable)", () => {
  const sql = stripComments(readSql("migrations", "20261120000200_owner_write.sql"));
  const storage = [...sql.matchAll(/create policy (\w+) on storage\.objects\s+for (\w+)/gi)].map((m) => m[2].toLowerCase());
  assert.deepEqual(storage.sort(), ["delete", "insert"]);
});

test("the transcript table has its own owner-only policies and cascades with the catalog row", () => {
  const sql = stripComments(readSql("migrations", "20261121000100_episode_transcripts.sql"));
  assert.match(sql, /references public\.episodes \(id\) on delete cascade/i);
  const commands = [...sql.matchAll(/create policy \w+ on public\.episode_transcripts\s+for (\w+)/gi)].map((m) => m[1].toLowerCase());
  assert.deepEqual(commands.sort(), ["delete", "insert", "select", "update"]);
});

test("rollbacks drop exactly what the migrations create", () => {
  for (const name of MIGRATIONS) {
    const up = stripComments(readSql("migrations", name));
    const down = stripComments(readSql("rollback", name.replace(/\.sql$/, "_down.sql")));
    for (const [, policy, table] of up.matchAll(/create policy (\w+) on ([\w.]+)/gi)) {
      assert.match(down, new RegExp(`drop policy if exists ${policy} on ${table.replace(".", "\\.")}`, "i"), `rollback drops ${policy}`);
    }
    for (const [, table] of up.matchAll(/create table(?: if not exists)? (public\.\w+)/gi)) {
      assert.match(down, new RegExp(`drop table if exists ${table.replace(".", "\\.")}`, "i"));
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Real PostgreSQL: the policies behave as claimed for anonymous callers, a stranger and the owner.
// ---------------------------------------------------------------------------------------------

function findPostgresBin() {
  const candidates = [process.env.PG_BIN];
  for (const base of [process.env.ProgramFiles && path.join(process.env.ProgramFiles, "PostgreSQL"), "/usr/lib/postgresql"]) {
    if (!base || !fs.existsSync(base)) continue;
    for (const version of fs.readdirSync(base).sort().reverse()) {
      candidates.push(path.join(base, version, "bin"));
    }
  }
  const exe = process.platform === "win32" ? ".exe" : "";
  return candidates.find((dir) => dir && ["initdb", "pg_ctl", "psql"].every((n) => fs.existsSync(path.join(dir, n + exe)))) || null;
}

const PG_BIN = findPostgresBin();
const EXE = process.platform === "win32" ? ".exe" : "";
const OWNER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const SHA = "a".repeat(64);
const REVISION = SHA.slice(0, 16);
const sha256Of = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const TRANSCRIPT_BODY = JSON.stringify({ status: "ok", note: "nihongo" });

// The text row of an episode. `overrides` replace single columns (already SQL literals).
const transcriptInsert = (id, overrides = {}) => {
  const bodyBytes = Buffer.byteLength(TRANSCRIPT_BODY, "utf8");
  const row = {
    episode_id: `'${id}'`, revision: `'${REVISION}'`, body: `'${TRANSCRIPT_BODY}'`, body_bytes: String(bodyBytes),
    body_sha256: `'${sha256Of(TRANSCRIPT_BODY)}'`, has_sync: "true", ...overrides
  };
  const keys = Object.keys(row);
  return `insert into public.episode_transcripts (${keys.join(", ")}) values (${keys.map((k) => row[k]).join(", ")})`;
};

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const episodeInsert = (id, overrides = {}) => {
  const revision = overrides.revision || REVISION;
  const row = {
    id, revision, title: "Synthetic", goal: "'speak'", intent: "free_practice", coverage_basis: "requested",
    audio_path: `episodes/${id}/${revision}.mp3`, audio_bytes: 1000, audio_sha256: `'${overrides.sha || SHA}'`,
    created_at: "now()", ...overrides.columns
  };
  const quote = (k, v) => (["goal", "audio_sha256", "created_at", "audio_bytes"].includes(k) ? v : `'${v}'`);
  const keys = Object.keys(row);
  return `insert into public.episodes (${keys.join(", ")}) values (${keys.map((k) => quote(k, row[k])).join(", ")})`;
};

test("RLS on a real PostgreSQL", { skip: PG_BIN ? false : "PostgreSQL binaries not found (set PG_BIN to run)" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rls-pg-"));
  const port = await freePort();
  const bin = (name) => path.join(PG_BIN, name + EXE);
  const run = (cmd, args, input) => spawnSync(bin(cmd), args, { encoding: "utf8", input, timeout: 120000 });
  // The server inherits pg_ctl's output handles, so a captured pipe would never close: ignore them.
  const control = (...args) => spawnSync(bin("pg_ctl"), args, { stdio: "ignore", timeout: 120000 });
  const connection = ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1"];

  const init = run("initdb", ["-D", path.join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8", "--no-sync"]);
  if (init.status !== 0 && !process.env.REQUIRE_PG_TESTS) {
    // A PostgreSQL that cannot create a cluster (for example a binaries-only install) is an
    // environment problem, not a policy regression. REQUIRE_PG_TESTS=1 makes it a failure.
    fs.rmSync(dir, { recursive: true, force: true });
    t.skip(`PostgreSQL in ${PG_BIN} could not initialise a cluster: ${(init.stderr || "").split("\n")[0]}`);
    return;
  }
  assert.equal(init.status, 0, init.stderr);
  const options = `-p ${port} -c fsync=off -c listen_addresses=127.0.0.1` + (process.platform === "win32" ? "" : ` -c unix_socket_directories=${dir}`);
  const started = control("-D", path.join(dir, "data"), "-o", options, "-l", path.join(dir, "log.txt"), "-w", "start");
  assert.equal(started.status, 0, (fs.existsSync(path.join(dir, "log.txt")) ? fs.readFileSync(path.join(dir, "log.txt"), "utf8") : ""));
  t.after(() => {
    control("-D", path.join(dir, "data"), "-m", "immediate", "stop");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const sql = (db, text) => {
    const r = run("psql", [...connection, "-d", db], text);
    return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const must = (db, text) => {
    const r = sql(db, text);
    assert.ok(r.ok, r.err);
    return r.out;
  };
  // One request as a given role, in a transaction that is always rolled back.
  const as = (db, role, sub, text) => sql(db, `begin; set local role ${role}; ${sub ? `set local request.jwt.claim.sub = '${sub}';` : ""} ${text}; rollback;`);

  const applyAll = (db) => {
    must(db, readSql("tests", "supabase-shim.sql"));
    for (const name of MIGRATIONS) must(db, readSql("migrations", name));
    must(db, `
      insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test');
      insert into public.app_owner (user_id) values ('${OWNER}');
      ${episodeInsert("ep-one")};
      insert into storage.objects (bucket_id, name) values ('listening-audio', 'episodes/ep-one/${REVISION}.mp3');`);
  };
  must("postgres", "create database base");
  applyAll("base");

  await t.test("the cloud library owner receives the same committed receipt on retry", () => {
    must("base", readSql("tests", "cloud-library-commit.sql"));
  });

  await t.test("the policies apply to a clean project and the shim matches the migrations' assumptions", () => {
    assert.equal(must("base", "select count(*) from public.episodes"), "1");
  });

  await t.test("anonymous callers are refused everywhere", () => {
    for (const query of ["select * from public.episodes", "select * from public.app_owner"]) {
      const r = as("base", "anon", null, query);
      assert.equal(r.ok, false, query);
      assert.match(r.err, /permission denied/);
    }
    const objects = as("base", "anon", null, "select count(*) from storage.objects");
    assert.equal(objects.out.split("\n")[0], "0", "anonymous sees no storage objects");
    assert.equal(as("base", "anon", null, episodeInsert("anon-ep")).ok, false);
    assert.equal(as("base", "anon", null, "insert into storage.objects (bucket_id, name) values ('listening-audio', 'x')").ok, false);
  });

  await t.test("a signed-in stranger sees nothing and writes nothing", () => {
    const count = (q) => as("base", "authenticated", STRANGER, q).out.split("\n")[0];
    assert.equal(count("select count(*) from public.episodes"), "0");
    assert.equal(count("select count(*) from public.app_owner"), "0");
    assert.equal(count("select count(*) from storage.objects"), "0");
    for (const write of [
      episodeInsert("stranger-ep"),
      "update public.episodes set title = 'taken over' returning 1",
      "insert into storage.objects (bucket_id, name) values ('listening-audio', 'episodes/x/y.mp3')",
      `insert into public.app_owner (user_id) values ('${STRANGER}')`,
      `update public.app_owner set user_id = '${STRANGER}'`
    ]) {
      const r = as("base", "authenticated", STRANGER, write);
      assert.ok(!r.ok || r.out === "", `stranger write must fail or change nothing: ${write}\n${r.out}`);
    }
    // update/delete that match no visible row report zero changes, not success on someone's data.
    assert.equal(count("with u as (update public.episodes set title = 'x' returning 1) select count(*) from u"), "0");
    assert.equal(count("with d as (delete from public.episodes returning 1) select count(*) from d"), "0");
  });

  await t.test("an authenticated token with no subject is not the owner", () => {
    const r = as("base", "authenticated", null, "select count(*) from public.episodes");
    assert.equal(r.out.split("\n")[0], "0");
  });

  await t.test("the owner reads the catalog and objects, and manages them with their own session", () => {
    const one = (q) => as("base", "authenticated", OWNER, q);
    assert.equal(one("select count(*) from public.episodes").out.split("\n")[0], "1");
    assert.equal(one("select count(*) from storage.objects").out.split("\n")[0], "1");
    assert.equal(one("select count(*) from public.app_owner").out.split("\n")[0], "1");
    assert.ok(one(`${episodeInsert("ep-two")}; select count(*) from public.episodes`).out.endsWith("2"));
    assert.ok(one("update public.episodes set title = 'Renamed' where id = 'ep-one'; select title from public.episodes where id = 'ep-one'").out.endsWith("Renamed"));
    assert.ok(one("delete from public.episodes where id = 'ep-one'; select count(*) from public.episodes").out.endsWith("0"));
    assert.ok(one("insert into storage.objects (bucket_id, name) values ('listening-audio', 'episodes/b/c.mp3'); select count(*) from storage.objects").out.endsWith("2"));
    assert.ok(one("delete from storage.objects where bucket_id = 'listening-audio'; select count(*) from storage.objects").out.endsWith("0"));
  });

  await t.test("the owner still cannot rewrite the owner row, overwrite an object, or write another bucket", () => {
    const one = (q) => as("base", "authenticated", OWNER, q);
    assert.equal(one(`insert into public.app_owner (user_id) values ('${STRANGER}')`).ok, false, "no API write to app_owner");
    assert.equal(one(`update public.app_owner set user_id = '${STRANGER}'`).ok, false);
    assert.equal(one("with u as (update storage.objects set name = 'episodes/ep-one/moved.mp3' returning 1) select count(*) from u").out, "0", "no update policy on objects, so no row changes");
    assert.equal(one("insert into storage.objects (bucket_id, name) values ('other-bucket', 'x')").ok, false);
  });

  await t.test("transcripts: anonymous and stranger see and write nothing, the owner manages them, a deleted episode takes its text along", () => {
    const owner = (q) => as("base", "authenticated", OWNER, q);
    assert.equal(as("base", "anon", null, "select count(*) from public.episode_transcripts").ok, false);
    assert.equal(as("base", "anon", null, transcriptInsert("ep-one")).ok, false);
    const stranger = (q) => as("base", "authenticated", STRANGER, q);
    assert.equal(stranger(`${transcriptInsert("ep-one")}; select count(*) from public.episode_transcripts`).ok, false, "a stranger cannot insert");
    assert.equal(owner(`${transcriptInsert("ep-one")}; select count(*) from public.episode_transcripts`).out.split("\n").pop(), "1");
    // A committed text row to read as different callers.
    must("base", `${transcriptInsert("ep-one")}`);
    assert.equal(stranger("select count(*) from public.episode_transcripts").out.split("\n")[0], "0", "a stranger reads no text");
    assert.equal(stranger("with d as (delete from public.episode_transcripts returning 1) select count(*) from d").out.split("\n")[0], "0");
    assert.equal(owner("select count(*) from public.episode_transcripts").out.split("\n")[0], "1");
    assert.ok(owner("update public.episode_transcripts set has_sync = false where episode_id = 'ep-one'; select has_sync::text from public.episode_transcripts").out.endsWith("false"));
    assert.equal(owner(transcriptInsert("ep-one")).ok, false, "one text per episode and revision");
    assert.ok(owner("delete from public.episodes where id = 'ep-one'; select count(*) from public.episode_transcripts").out.endsWith("0"), "the text goes with its catalog row");
    must("base", "delete from public.episode_transcripts");
  });

  await t.test("transcripts: the database refuses text that does not match its size or hash, a bad revision, or a missing episode", () => {
    const owner = (q) => as("base", "authenticated", OWNER, q);
    assert.equal(owner(transcriptInsert("ep-one", { body_sha256: `'${"0".repeat(64)}'` })).ok, false, "hash must match the text");
    assert.equal(owner(transcriptInsert("ep-one", { body_bytes: "5" })).ok, false, "size must match the text");
    assert.equal(owner(transcriptInsert("ep-one", { revision: "'xyz'" })).ok, false, "revision is 16 hex digits");
    assert.equal(owner(transcriptInsert("no-such-episode")).ok, false, "the episode must exist");
    assert.equal(owner(transcriptInsert("ep-one", { body: "''", body_bytes: "0" })).ok, false, "an empty body is refused");
  });

  await t.test("the database rejects a catalog row that points at the wrong object path or revision", () => {
    const one = (q) => as("base", "authenticated", OWNER, q);
    assert.equal(one(episodeInsert("bad-path", { columns: { audio_path: "episodes/someone-else/" + REVISION + ".mp3" } })).ok, false);
    assert.equal(one(episodeInsert("bad-rev", { revision: "b".repeat(16) })).ok, false, "revision must be the start of the hash");
    assert.equal(one(episodeInsert("bad goal", {})).ok, false);
    assert.equal(one(episodeInsert("bad-goal", { columns: { goal: "'transcript'" } })).ok, false);
  });

  await t.test("a singleton owner row: a second owner is impossible even from the SQL editor", () => {
    const r = sql("base", `insert into public.app_owner (user_id) values ('${STRANGER}')`);
    assert.equal(r.ok, false);
    assert.match(r.err, /duplicate key|singleton/);
  });

  await t.test("the bucket is private with an MP3-only, size-limited configuration", () => {
    assert.equal(must("base", "select public::text || '|' || file_size_limit || '|' || allowed_mime_types::text from storage.buckets where id = 'listening-audio'"), "false|52428800|{audio/mpeg}");
  });

  await t.test("every public table has RLS on, and no policy or grant reaches anon or public", () => {
    assert.equal(must("base", "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity"), "0");
    assert.equal(must("base", "select count(*) from pg_policies where roles::text ~ '(anon|public)'"), "0");
    assert.equal(must("base", "select count(*) from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'PUBLIC')"), "0");
  });

  await t.test("rolling back the write side removes only the write policies", () => {
    must("postgres", "create database rollback_write template base");
    must("rollback_write", readSql("rollback", "20261120000200_owner_write_down.sql"));
    assert.equal(as("rollback_write", "authenticated", OWNER, episodeInsert("late")).ok, false, "owner can no longer write");
    assert.equal(as("rollback_write", "authenticated", OWNER, "select count(*) from public.episodes").out.split("\n")[0], "1", "owner can still read");
  });

  await t.test("the full rollback leaves nothing behind, and the migrations can be applied again", () => {
    must("postgres", "create database rollback_all template base");
    must("rollback_all", readSql("rollback", "20261201000100_keep_hidden_revisions_down.sql"));
    must("rollback_all", readSql("rollback", "20261129000200_cloud_library_down.sql"));
    must("rollback_all", readSql("rollback", "20261121000100_episode_transcripts_down.sql"));
    must("rollback_all", readSql("rollback", "20261120000200_owner_write_down.sql"));
    must("rollback_all", "delete from storage.objects; delete from storage.buckets where id = 'listening-audio';");
    must("rollback_all", readSql("rollback", "20261120000100_private_catalog_down.sql"));
    assert.equal(must("rollback_all", "select count(*) from information_schema.tables where table_schema = 'public'"), "0");
    assert.equal(must("rollback_all", "select count(*) from pg_policies"), "0");
    for (const name of MIGRATIONS) must("rollback_all", readSql("migrations", name));
    assert.equal(must("rollback_all", "select count(*) from pg_policies"), "19", "all policies are back");
  });

  await t.test("rolling back only the transcripts keeps the catalog and the audio", () => {
    must("postgres", "create database rollback_text template base");
    must("rollback_text", readSql("rollback", "20261121000100_episode_transcripts_down.sql"));
    assert.equal(must("rollback_text", "select count(*) from public.episodes"), "1");
    assert.equal(must("rollback_text", "select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'episode_transcripts'"), "0");
  });
});
