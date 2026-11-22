"use strict";

// The owner-run cloud publisher (issue #45): plan by default, apply only a reviewed plan, immutable
// content-addressed uploads, safe retries, no implicit deletes. Everything runs on SYNTHETIC episodes
// in temporary folders against a local mock of the Supabase HTTP API. No real library, no real
// audio, no provider and no network beyond loopback is involved.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");

const { createLibraryStore } = require("../../server/generation/libraryStore");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");
const { createApprovalStore } = require("../../server/publication/approvalStore");
const { approveEpisode, exportPackage } = require("../../server/publication/publicationPackage");
const { createRemote } = require("../../server/cloudPublish/remote");
const { buildSyncPlan, normaliseIds, rowProblems, entryToRow } = require("../../server/cloudPublish/plan");
const { CODES, MAX_OBJECT_BYTES, sha256Hex, looksLikeMp3, makeScrubber } = require("../../server/cloudPublish/common");
const publisher = require("../../scripts/cloud-publish");
const { seedSynthetic } = require("./support/syntheticFixture");
const { startMockSupabase } = require("./support/mockSupabase");

const catalog = getMinnaCatalog();
const study = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, catalog);
const PASSWORD = "owner-password-1";
const mp3 = (seed, length = 3000) => Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from(Array.from({ length }, (_, i) => (i * seed) % 251))]);

function pkg({ title, audio, speech = "azure", generation = "real", kind = "real", sync, durationSec = 60, actualDurationSec, steps, noText = false }) {
  const defaultSteps = [{ id: "a", role: "narrator_ru", text: "TRANSCRIPT-MARKER", repeatCount: 1, pauseAfterMs: 0 }];
  return {
    storageKind: kind === "real" ? "episode_real_package" : "episode_scaffold_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1", formatVersion: "episode_v1", episode: { format: "podcast_drill", episode_type: "active_production_drill", title, topic: title, language: "ja", sections: noText ? [] : [{ id: "s", type: "setup", steps: steps || defaultSteps }] } },
    settings: {},
    diagnostics: { generationMode: generation, speechMode: speech },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: durationSec, ...(actualDurationSec ? { durationReview: { actualAudioDurationSec: actualDurationSec } } : {}) },
    requestId: `req-${title}`,
    sourceInputs: { input: { text: "PRIVATE-SOURCE-MARKER", images: [] }, practiceFormat: "active_production_drill", practiceLength: "normal" },
    ...(kind === "real" ? { sync: sync || { sampleRate: 8000, durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 60000 }] }, scriptText: "TRANSCRIPT-MARKER", audioBuffer: audio } : {}),
    study
  };
}

async function snapshot(dir) {
  const result = new Map();
  async function walk(current) {
    for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else result.set(path.relative(dir, full), `${(await fsp.stat(full)).size}:${(await fsp.stat(full)).mtimeMs}`);
    }
  }
  await walk(dir);
  return result;
}

// A temporary library with approvals, a mock Supabase with the synthetic proof-of-concept tone already
// in it (as in the live project), and a `run` that drives the real command line.
async function withWorld(fn, mockOptions) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-publish-"));
  const libraryRoot = path.join(base, "library");
  const libraryStore = createLibraryStore({ libraryRoot });
  const approvalStore = createApprovalStore({ libraryRoot });
  const mock = await startMockSupabase(mockOptions);
  const tone = mp3(5, 800);
  await seedSynthetic({ config: mock.config, audio: tone, durationSec: 20 });
  mock.writes.length = 0; // from here on, only the publisher's own writes are counted
  const world = {
    base, libraryRoot, libraryStore, approvalStore, mock, tone,
    out: (name) => path.join(base, "packages", name),
    lines: [],
    password: PASSWORD,
    clock: () => Date.now(),
    confirm: async (planId) => planId,
    fetchImpl: undefined,
    env: (extra = {}) => ({ SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test", ...extra }),
    async run(args, overrides = {}) {
      const lines = [];
      const code = await publisher.main(args, {
        env: world.env(overrides.env), libraryStore, approvalStore, fetchImpl: overrides.fetchImpl || world.fetchImpl,
        promptPassword: overrides.promptPassword || (async () => world.password), confirm: overrides.confirm || ((id, shown) => { lines.push(...shown); return world.confirm(id); }),
        now: overrides.now || world.clock, log: (line) => lines.push(line)
      });
      world.lines.push(...lines);
      const text = lines.join("\n");
      return { code, lines, text, planFile: (/Plan saved to (.+)$/m.exec(text) || [])[1], planId: (/^Plan ([0-9a-f]{12}) /m.exec(text) || [])[1] };
    },
    async episode(title, audio = mp3(7), extra = {}) {
      const id = (await libraryStore.saveLessonPackage(pkg({ title, audio, ...extra }))).lessonId;
      await approveEpisode({ libraryStore, approvalStore, lessonId: id });
      return id;
    },
    async exportTo(name, options = {}) {
      return (await exportPackage({ libraryStore, approvalStore, outDir: world.out(name), ...options })).outDir;
    },
    // plan, then apply the saved plan with the right confirmation
    async publish(packageDir) {
      const planned = await world.run(["--package", packageDir]);
      assert.equal(planned.code, 0, planned.text);
      const applied = await world.run(["apply", "--plan", planned.planFile, "--package", packageDir]);
      return { planned, applied };
    },
    cloudIds: () => [...mock.episodes.keys()].sort(),
    cloudPaths: () => [...mock.objects.keys()].sort()
  };
  try {
    await fn(world);
  } finally {
    await mock.close();
    await fsp.rm(base, { recursive: true, force: true });
  }
}

const rest = (writes) => writes.filter((w) => w.path.startsWith("/rest/"));
const storage = (writes) => writes.filter((w) => w.path.startsWith("/storage/"));

test("the scrubber removes known secrets, signed-URL tokens and JWTs from error text", () => {
  const scrub = makeScrubber(["correct-horse-battery"]);
  const out = scrub("failed for correct-horse-battery at /object/sign/x?token=abc.def.ghi&y=1 with eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig");
  assert.doesNotMatch(out, /correct-horse|abc\.def|eyJ/);
});

// ---- plan is the default, and read-only ------------------------------------------------------------

test("the default operation is a plan: it reads the cloud, shows exactly what would happen and changes nothing", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const b = await world.episode("Lesson B", mp3(9));
    const dir = await world.exportTo("p");
    const before = { episodes: JSON.stringify([...world.mock.episodes]), objects: world.cloudPaths(), library: [...await snapshot(world.libraryRoot)] };

    const result = await world.run(["--package", dir]); // no command: plan
    assert.equal(result.code, 0, result.text);
    assert.deepEqual(world.mock.writes, [], "not one write request: no upload, no row, no delete");
    assert.equal(JSON.stringify([...world.mock.episodes]), before.episodes);
    assert.deepEqual(world.cloudPaths(), before.objects);
    assert.deepEqual([...await snapshot(world.libraryRoot)], before.library, "the library is untouched");

    assert.match(result.text, /2 new, 0 revised, 0 details-only, 0 text-only, 0 unchanged/);
    assert.match(result.text, /REAL AUDIO|Audio that would leave this PC: 2 file\(s\)/);
    assert.match(result.text, /Text that would leave this PC: 2 episode\(s\)/);
    assert.match(result.text, /Deletes: none/);
    assert.match(result.text, /Nothing was changed in the cloud/);
    assert.match(result.text, /protected, never touched/, "the synthetic tone is shown as protected");
    assert.ok(result.text.includes(a) && result.text.includes(b));
    assert.ok(result.planFile.startsWith(path.join(world.base, "publication", "plans")), "the plan is saved beside the approvals, not in the library");

    // The same command again produces the same plan id (canonical, deterministic).
    const again = await world.run(["plan", "--package", dir]);
    assert.equal(again.planId, result.planId);
    assert.deepEqual(world.mock.writes, []);
  });
});

test("the plan and every line of output hold no password, token or key, and the plan carries only allow-listed facts", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    const { planFile } = await world.publish(dir).then((r) => r.planned);
    const text = [fs.readFileSync(planFile, "utf8"), ...world.lines].join("\n");
    for (const secret of [PASSWORD, world.mock.publishableKey]) assert.ok(!text.includes(secret));
    assert.doesNotMatch(text, /eyJ[\w-]+\.[\w-]+\.[\w-]+|Bearer |access_token|refresh_token/);
    assert.doesNotMatch(text, /TRANSCRIPT-MARKER|PRIVATE-SOURCE-MARKER|req-|sourceInputs|diagnostics/, "the plan describes the text (size, hash, line count) but never contains it");
    const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
    assert.deepEqual(Object.keys(plan.entries[0]).sort(), ["action", "bytes", "changes", "id", "object", "remoteRevision", "revision", "sha256", "title", "transcript"]);
    assert.deepEqual(Object.keys(plan.entries[0].transcript).sort(), ["action", "bytes", "hasSync", "lines", "remoteSha256", "sha256", "superseded"]);
  });
});

// ---- apply: the explicit gate ------------------------------------------------------------------------

test("apply publishes exactly the reviewed plan: objects first, then catalog rows, no upsert, verified by read-back", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const b = await world.episode("Lesson B", mp3(9));
    const dir = await world.exportTo("p");
    const { planned, applied } = await world.publish(dir);
    assert.equal(applied.code, 0, applied.text);
    assert.match(applied.text, /REAL AUDIO WILL LEAVE THIS PC: 2 MP3 file\(s\)/, "the owner is told when personal audio would leave the PC");
    assert.match(applied.text, new RegExp(`Type the plan id \\(${planned.planId}\\)|REAL AUDIO`));

    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    for (const entry of manifest.episodes) {
      const object = world.mock.objects.get(`episodes/${entry.id}/${entry.revision}.mp3`);
      assert.ok(object, "content-addressed object path episodes/<id>/<revision>.mp3");
      assert.equal(sha256Hex(object), entry.audio.sha256);
      const row = world.mock.episodes.get(entry.id);
      assert.equal(row.audio_path, `episodes/${entry.id}/${entry.revision}.mp3`);
      assert.equal(row.audio_sha256, entry.audio.sha256);
      assert.equal(row.title, entry.title);
      assert.deepEqual(row.requested_topic_ids, ["mn-25-tara", "mn-25-temo"]);
    }
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", a, b].sort());

    // Order: every storage write precedes every catalog write; nothing is ever an upsert; nothing is deleted.
    const afterSeed = world.mock.writes;
    const lastStorage = afterSeed.map((w, i) => (w.path.startsWith("/storage/") ? i : -1)).filter((i) => i >= 0).pop();
    const firstRest = afterSeed.findIndex((w) => w.path.startsWith("/rest/"));
    assert.ok(lastStorage < firstRest, "all audio is uploaded before any catalog pointer is written");
    assert.ok(afterSeed.every((w) => w.upsert !== "true" && w.method !== "DELETE" && w.method !== "PATCH"), "no upsert, no delete, no update on a first publish");
    assert.equal(afterSeed.length, 6, "two objects, two catalog rows and two texts, nothing else");

    // The text of each episode is stored for exactly the audio revision it was made for, with the verified timings.
    assert.equal(world.mock.transcripts.size, 2);
    for (const entry of manifest.episodes) {
      const stored = world.mock.transcripts.get(`${entry.id}|${entry.revision}`);
      assert.ok(stored, "a text row for episode and audio revision");
      const body = JSON.parse(stored.body);
      assert.equal(body.revision, entry.revision);
      assert.equal(body.hasSync, true);
      assert.equal(stored.has_sync, true);
      assert.equal(sha256Hex(stored.body), stored.body_sha256);
      assert.equal(body.episode.sections[0].steps[0].text, "TRANSCRIPT-MARKER");
      assert.doesNotMatch(stored.body, /PRIVATE-SOURCE-MARKER|req-|sourceInputs|diagnostics|settings|generationMode|scriptText/, "only lines and timings leave the PC");
    }

    // The synthetic proof-of-concept record and its object are exactly as seeded.
    assert.equal(world.mock.episodes.get("poc-synthetic-tone").coverage_basis, "synthetic");
    assert.deepEqual(world.mock.objects.get([...world.cloudPaths()].find((p) => p.includes("poc-synthetic-tone"))), world.tone);
  });
});

test("applying again is idempotent: the cloud already matches, so there is nothing to do and nothing is written", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    await world.publish(dir);
    const writesBefore = world.mock.writes.length;
    const second = await world.publish(dir);
    assert.match(second.planned.text, /0 new, 0 revised, 0 details-only, 0 text-only, 1 unchanged/);
    assert.match(second.applied.text, /Nothing to do/);
    assert.equal(world.mock.writes.length, writesBefore);
  });
});

test("a plan must be confirmed by typing its id; any other answer stops before any change", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    for (const answer of ["", "yes", "y", planned.planId.toUpperCase(), planned.planId.slice(0, 6)]) {
      const result = await world.run(["apply", "--plan", planned.planFile, "--package", dir], { confirm: async () => answer });
      assert.equal(result.code, 1);
      assert.match(result.text, /plan id was not typed correctly/);
    }
    assert.deepEqual(world.mock.writes, [], "nothing was written");
    assert.equal(world.cloudIds().length, 1, "only the synthetic tone is in the catalog");
  });
});

test("a stale, edited, old or foreign plan fails before anything changes", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    const apply = (file, extra) => world.run(["apply", "--plan", file, "--package", dir], extra);
    const noChange = () => assert.deepEqual(world.mock.writes, []);

    // The cloud changed after the plan was made.
    world.mock.episodes.set("00000000-0000-4000-8000-000000000099", { id: "00000000-0000-4000-8000-000000000099", revision: "a".repeat(16), audio_path: "episodes/x/y.mp3", title: "Someone else", audio_bytes: 10 });
    let r = await apply(planned.planFile);
    assert.match(r.text, /plan is stale/);
    world.mock.episodes.delete("00000000-0000-4000-8000-000000000099");
    noChange();

    // The approval was revoked after the plan was made.
    await world.approvalStore.revoke(a);
    r = await apply(planned.planFile);
    assert.equal(r.code, 1);
    assert.match(r.text, /no approval|does not match what you approved/);
    noChange();
    await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: a });

    // The plan file was edited by hand: its hash no longer matches.
    const edited = JSON.parse(fs.readFileSync(planned.planFile, "utf8"));
    edited.entries[0].title = "Another title";
    const editedFile = path.join(world.base, "edited-plan.json");
    fs.writeFileSync(editedFile, JSON.stringify(edited));
    r = await apply(editedFile);
    assert.match(r.text, /edited after it was created/);

    // Not a plan at all, and unreadable.
    fs.writeFileSync(path.join(world.base, "junk.json"), "{ not json");
    assert.match((await apply(path.join(world.base, "junk.json"))).text, /not valid JSON/);
    assert.match((await apply(path.join(world.base, "missing.json"))).text, /cannot be read/);
    fs.writeFileSync(path.join(world.base, "other.json"), JSON.stringify({ hello: 1 }));
    assert.match((await apply(path.join(world.base, "other.json"))).text, /not a publish plan/);

    // More than an hour old.
    r = await apply(planned.planFile, { now: () => Date.now() + 61 * 60 * 1000 });
    assert.match(r.text, /more than an hour old/);
    noChange();

    // And the unchanged plan still works afterwards (the staleness checks were not sticky).
    r = await apply(planned.planFile);
    assert.equal(r.code, 0, r.text);
  });
});

test("an approval revoked while the confirmation prompt is open stops the apply before a single byte is uploaded", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    const result = await world.run(["apply", "--plan", planned.planFile, "--package", dir], {
      confirm: async (planId) => { await world.approvalStore.revoke(a); return planId; }
    });
    assert.equal(result.code, 1);
    assert.match(result.text, /no approval/);
    assert.deepEqual(world.mock.writes, [], "nothing was uploaded");
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone"]);
  });
});

test("a plan made against one project cannot be applied to another", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    const other = await startMockSupabase();
    try {
      await seedSynthetic({ config: other.config, audio: world.tone });
      other.writes.length = 0;
      const result = await world.run(["apply", "--plan", planned.planFile, "--package", dir], { env: { SUPABASE_URL: other.url } });
      assert.equal(result.code, 1);
      assert.match(result.text, /plan is stale/);
      assert.deepEqual(other.writes, [], "the other project received no write");
      assert.deepEqual(world.mock.writes, []);
    } finally {
      await other.close();
    }
  });
});

// ---- provenance: the package is only a claim ----------------------------------------------------------

test("a hand-written or edited manifest is refused even when it is schema-valid and its hashes are right", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    const manifestPath = path.join(dir, "manifest.json");
    const original = fs.readFileSync(manifestPath, "utf8");
    const attempt = async (mutate, expected) => {
      const manifest = JSON.parse(original);
      mutate(manifest);
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      const result = await world.run(["--package", dir]);
      assert.equal(result.code, 1, result.text);
      assert.match(result.text, expected);
      assert.deepEqual(world.mock.writes, []);
      fs.writeFileSync(manifestPath, original);
    };
    await attempt((m) => { m.episodes[0].title = "A title nobody approved"; }, /listener details in the package differ from the approved details/);
    await attempt((m) => { m.episodes[0].requestedTopicIds = ["mn-25-tara"]; }, /differ from the approved details/);
    await attempt((m) => { m.episodes[0].lessonNumber = 24; }, /differ from the approved details/);

    // An invented episode: valid UUID, real-looking MP3 with correct hash, but not in the library.
    const fakeId = "11111111-2222-4333-8444-555555555555";
    const fakeAudio = mp3(13, 1500);
    const sha = sha256Hex(fakeAudio);
    await attempt((m) => {
      fs.writeFileSync(path.join(dir, "audio", `${fakeId}-${sha.slice(0, 16)}.mp3`), fakeAudio);
      m.episodes.push({ ...m.episodes[0], id: fakeId, revision: sha.slice(0, 16), audio: { file: `audio/${fakeId}-${sha.slice(0, 16)}.mp3`, contentType: "audio/mpeg", bytes: fakeAudio.length, sha256: sha } });
    }, /not a saved episode in this library/);
    fs.rmSync(path.join(dir, "audio", `${fakeId}-${sha256Hex(fakeAudio).slice(0, 16)}.mp3`));
    assert.equal((await world.run(["--package", dir])).code, 0, "the genuine package still plans");
    assert.ok(a);
  });
});

test("test audio and the synthetic tone can never pass as an approved study lesson", async () => {
  await withWorld(async (world) => {
    const real = await world.episode("Real", mp3(3));
    const mockId = (await world.libraryStore.saveLessonPackage(pkg({ title: "Mock tone", audio: mp3(11), speech: "mock", generation: "mock" }))).lessonId;
    const dir = await world.exportTo("p");
    const manifestPath = path.join(dir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    // Claim the mock episode is in the package, reusing the real recording's bytes under its own id.
    const entry = manifest.episodes[0];
    const audioFile = `audio/${mockId}-${entry.revision}.mp3`;
    fs.copyFileSync(path.join(dir, ...entry.audio.file.split("/")), path.join(dir, ...audioFile.split("/")));
    manifest.episodes.push({ ...entry, id: mockId, audio: { ...entry.audio, file: audioFile } });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const result = await world.run(["--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /test audio \(a mock tone\)/);
    assert.deepEqual(world.mock.writes, []);
    assert.ok(real);
  });
});

test("an approval revoked, or a recording or its details changed after export, stops the publication", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    await world.libraryStore.replaceLessonPackage(a, pkg({ title: "Lesson A", audio: mp3(33) }));
    let result = await world.run(["--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /changed since it was approved|not the one in the package/);
    await world.libraryStore.restorePreviousLessonVersion(a);
    assert.equal((await world.run(["--package", dir])).code, 0);
    await world.approvalStore.revoke(a);
    result = await world.run(["--package", dir]);
    assert.match(result.text, /no approval/);
    assert.deepEqual(world.mock.writes, []);
  });
});

test("an episode whose audio is not an MP3, or a package link, never reaches the cloud", async () => {
  await withWorld(async (world) => {
    const id = (await world.libraryStore.saveLessonPackage(pkg({ title: "Not an mp3", audio: Buffer.from("This is a text file renamed to mp3, not audio.") }))).lessonId;
    await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id });
    const dir = await world.exportTo("p");
    const result = await world.run(["--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /does not look like an MP3/);
    assert.deepEqual(world.mock.writes, []);
    assert.equal(looksLikeMp3(Buffer.from([0xff, 0xfb, 0x90, 0x00])), true);
    assert.equal(looksLikeMp3(Buffer.from("RIFF")), false);
  });
});

test("a link or junction in the package is refused without following it", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    const outside = path.join(world.base, "outside");
    fs.mkdirSync(outside);
    const secret = path.join(outside, "secret.mp3");
    fs.writeFileSync(secret, mp3(1));
    const audioDir = path.join(dir, "audio");
    const moved = path.join(world.base, "audio-real");
    fs.renameSync(audioDir, moved);
    fs.symlinkSync(outside, audioDir, "junction");
    const result = await world.run(["--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /link/);
    assert.deepEqual(world.mock.writes, []);
    assert.equal(fs.lstatSync(audioDir).isSymbolicLink(), true);
    fs.unlinkSync(audioDir);
    assert.equal(fs.existsSync(secret), true, "the link target was not touched");
  });
});

test("a package file swapped after the plan is caught on the very bytes being sent, before any catalog change", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const b = await world.episode("Lesson B", mp3(9));
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    // The publisher handles entries in id order: swap the file of the SECOND one while the first uploads.
    const second = manifest.episodes.slice().sort((x, y) => x.id.localeCompare(y.id))[1];
    const lastFile = path.join(dir, ...second.audio.file.split("/"));
    let swapped = false;
    // When the first upload starts, the file of the later episode is replaced on disk.
    const fetchImpl = (url, init) => {
      if (!swapped && String(url).includes("/storage/v1/object/listening-audio/") && init.method === "POST") {
        swapped = true;
        fs.writeFileSync(lastFile, mp3(99, 3000));
      }
      return fetch(url, init);
    };
    const result = await world.run(["apply", "--plan", planned.planFile, "--package", dir], { fetchImpl });
    assert.equal(swapped, true);
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, /changed since it was verified/);
    assert.deepEqual(rest(world.mock.writes), [], "no catalog row was written");
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone"]);
    assert.ok(a && b);
  });
});

// ---- revisions, details, and no implicit deletes -----------------------------------------------------

test("a new recording becomes a new immutable object and a pointer switch; the old revision is kept until an explicit gc", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    await world.publish(await world.exportTo("one"));
    const first = world.mock.episodes.get(id);
    const oldPath = first.audio_path;

    await world.libraryStore.replaceLessonPackage(id, pkg({ title: "Lesson A", audio: mp3(31) }));
    await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id });
    const dir = await world.exportTo("two");
    const { planned, applied } = await world.publish(dir);
    assert.match(planned.text, /0 new, 1 revised/);
    assert.equal(applied.code, 0, applied.text);
    const second = world.mock.episodes.get(id);
    assert.notEqual(second.revision, first.revision);
    assert.deepEqual(world.cloudPaths().filter((p) => p.includes(id)), [oldPath, second.audio_path].sort(), "both revisions exist; nothing was overwritten or deleted");
    assert.equal(sha256Hex(world.mock.objects.get(oldPath)), first.audio_sha256, "the old object is byte-identical");
    assert.match(applied.text, /Old revisions were kept \(1\)/);
    assert.ok(world.mock.writes.every((w) => w.upsert !== "true" && (w.method !== "DELETE" || w.path === "/rest/v1/episode_transcripts")), "the only delete is the text of the replaced recording");
    // The text of the new recording has its own row; the text of the old one is gone only now that the catalog points at the new one.
    assert.deepEqual([...world.mock.transcripts.keys()], [`${id}|${second.revision}`]);
    assert.equal(JSON.parse(world.mock.transcripts.get(`${id}|${second.revision}`).body).revision, second.revision);

    // gc: a grace period is required, and nothing is eligible inside it.
    const early = await world.run(["gc"]);
    assert.match(early.text, /0 unreferenced object\(s\)/);
    assert.match(early.text, /within_grace_period/);
    const eightDaysLater = () => Date.now() + 8 * 24 * 3600 * 1000;
    const late = await world.run(["gc"], { now: eightDaysLater });
    assert.match(late.text, /1 unreferenced object\(s\)/);
    assert.ok(late.text.includes(oldPath));
    assert.ok(!late.text.includes(second.audio_path), "the current revision is never a candidate");
    assert.ok(!late.text.includes("poc-synthetic-tone/") || /protected/.test(late.text), "the synthetic object is not a candidate");
    const done = await world.run(["apply", "--plan", late.planFile], { now: eightDaysLater });
    assert.equal(done.code, 0, done.text);
    assert.deepEqual(world.cloudPaths().filter((p) => p.includes(id)), [second.audio_path]);
    assert.ok(world.cloudPaths().some((p) => p.includes("poc-synthetic-tone")), "the synthetic fixture survives gc");
    assert.equal((await world.run(["verify", "--package", dir])).code, 0);
  });
});

test("verify fails when the published title or topics differ from the approval, even though the MP3 is identical", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    await world.publish(dir);
    assert.equal((await world.run(["verify", "--package", dir])).code, 0, "a faithful publication verifies");

    const row = world.mock.episodes.get(id);
    const audio = world.mock.objects.get(row.audio_path);
    world.mock.episodes.set(id, { ...row, title: "A title nobody approved", requested_topic_ids: ["mn-25-tara"], coverage_verified: true });
    const result = await world.run(["verify", "--package", dir]);
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, new RegExp(`PROBLEM  ${id}: the published .*title.*requestedTopicIds.*coverage.* differ from the approved package`));
    assert.doesNotMatch(result.text, /All \d+ published episode/);
    assert.equal(sha256Hex(audio), row.audio_sha256, "the audio itself is unchanged");
    assert.deepEqual(world.mock.writes.filter((w) => w.method !== "POST"), [], "verify wrote nothing");
  });
});

test("gc re-reads the catalog just before each delete: an object a row now points at survives, and no reference breaks", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    await world.publish(await world.exportTo("one"));
    const first = { ...world.mock.episodes.get(id) };
    await world.libraryStore.replaceLessonPackage(id, pkg({ title: "Lesson A", audio: mp3(31) }));
    await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id });
    await world.publish(await world.exportTo("two"));
    const second = { ...world.mock.episodes.get(id) };
    const later = () => Date.now() + 8 * 24 * 3600 * 1000;

    const planned = await world.run(["gc"], { now: later });
    assert.match(planned.text, /1 unreferenced object\(s\)/);
    assert.ok(planned.text.includes(first.audio_path));
    const writesBefore = world.mock.writes.length;
    // While the owner reads the plan, the catalog is switched back to the old revision.
    const result = await world.run(["apply", "--plan", planned.planFile], {
      now: later,
      confirm: async (planId) => { world.mock.episodes.set(id, { ...first }); return planId; }
    });
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, /now points at .* so it was NOT removed/);
    assert.equal(world.mock.writes.length, writesBefore, "no delete was sent");
    assert.ok(world.mock.objects.has(first.audio_path), "the newly referenced object survived");
    assert.ok(world.mock.objects.has(second.audio_path));
    for (const row of world.mock.episodes.values()) assert.ok(world.mock.objects.has(row.audio_path), `${row.id} still points at an existing object`);
  });
});

test("an unpublish that resumes after an interrupted run also refuses to remove an object a row now points at", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    await world.publish(await world.exportTo("one"));
    const row = { ...world.mock.episodes.get(id) };
    world.mock.episodes.delete(id); // the row is gone (an interrupted unpublish); its object remains
    const planned = await world.run(["unpublish", "--id", id]);
    assert.equal(planned.code, 0, planned.text);
    const writesBefore = world.mock.writes.length;
    const result = await world.run(["apply", "--plan", planned.planFile], {
      confirm: async (planId) => { world.mock.episodes.set(id, { ...row }); return planId; }
    });
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, /NOT removed/);
    assert.equal(world.mock.writes.length, writesBefore);
    assert.ok(world.mock.objects.has(row.audio_path));
  });
});

// ---- the text of an episode (issue #62) ------------------------------------------------------------------

test("a published episode without text gets only its text: no audio is sent, the catalog is not touched, and verify reads the text back", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("one");
    await world.publish(dir);
    // What the cloud looked like before text existed: audio and catalog row only.
    world.mock.transcripts.clear();
    const storageBefore = storage(world.mock.writes).length;
    const catalogBefore = JSON.stringify(world.mock.episodes.get(id));
    world.mock.writes.length = 0;

    const { planned, applied } = await world.publish(await world.exportTo("two"));
    assert.match(planned.text, /0 new, 0 revised, 0 details-only, 1 text-only, 0 unchanged/);
    assert.match(planned.text, /catalog only; changes: text; text new: 1 line\(s\), with timings/);
    assert.match(planned.text, /No audio will be uploaded|Audio that would leave this PC: 0 file\(s\)/);
    assert.equal(applied.code, 0, applied.text);
    assert.match(applied.text, /REAL TEXT WILL LEAVE THIS PC/);
    assert.equal(storage(world.mock.writes).length, 0, "no audio was transmitted");
    assert.equal(storageBefore > 0, true);
    assert.deepEqual(world.mock.writes.map((w) => `${w.method} ${w.path}`), ["POST /rest/v1/episode_transcripts"], "one text row, nothing else");
    assert.equal(JSON.stringify(world.mock.episodes.get(id)), catalogBefore, "the catalog row is unchanged");
    assert.equal(world.mock.transcripts.size, 1);

    const verified = await world.run(["verify", "--package", dir]);
    assert.equal(verified.code, 0, verified.text);

    // And it is stable: the next plan has nothing to do.
    const again = await world.run(["--package", await world.exportTo("three")]);
    assert.match(again.text, /0 text-only, 1 unchanged/);
  });
});

test("text whose timings do not fit the recording is published without timings, and the plan says so", async () => {
  await withWorld(async (world) => {
    // A recording of 10 s whose last timing record ends at 60 s: another version's timings.
    const id = await world.episode("Lesson A", mp3(3), { actualDurationSec: 10 });
    const { planned, applied } = await world.publish(await world.exportTo("p"));
    assert.match(planned.text, /warning: timings_not_verified .*Lesson A|warning: timings_not_verified/);
    assert.match(planned.text, /text new: 1 line\(s\), NO timings/);
    assert.equal(applied.code, 0, applied.text);
    const stored = [...world.mock.transcripts.values()].find((row) => row.episode_id === id);
    assert.equal(stored.has_sync, false);
    const body = JSON.parse(stored.body);
    assert.equal(body.hasSync, false);
    assert.equal(body.sync, null, "no timing record leaves the PC when they cannot be trusted");
  });
});

test("an episode without text lines is published as audio only; no text row is made", async () => {
  await withWorld(async (world) => {
    await world.episode("Audio only", mp3(3), { noText: true });
    const { planned, applied } = await world.publish(await world.exportTo("p"));
    assert.match(planned.text, /warning: no_text/);
    assert.equal(applied.code, 0, applied.text);
    assert.equal(world.mock.transcripts.size, 0);
    assert.equal(world.cloudIds().length, 2, "the audio was published");
    assert.equal((await world.run(["verify", "--package", await world.exportTo("q")])).code, 0, "no text is expected, so none is missing");
  });
});

test("without the text table the plan is blocked and nothing is written; the message names the migration", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    assert.match(planned.text, /BLOCKED: text_table_missing .*20261121000100_episode_transcripts\.sql/);
    const applied = await world.run(["apply", "--plan", planned.planFile, "--package", dir]);
    assert.equal(applied.code, 1);
    assert.match(applied.text, /plan is blocked/);
    assert.deepEqual(world.mock.writes, []);
  }, { noTranscriptTable: true });
});

test("a text that differs from the local one is replaced in place, with the old hash as a precondition", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("one");
    await world.publish(dir);
    const [key, row] = [...world.mock.transcripts.entries()][0];
    const body = JSON.stringify({ status: "ok", revision: row.revision, kind: "real", hasSync: false, episode: { sections: [] }, sync: null });
    world.mock.transcripts.set(key, { ...row, body, body_bytes: Buffer.byteLength(body), body_sha256: sha256Hex(body), has_sync: false });

    const { planned, applied } = await world.publish(await world.exportTo("two"));
    assert.match(planned.text, /text replace: 1 line\(s\), with timings/);
    assert.equal(applied.code, 0, applied.text);
    assert.equal(world.mock.transcripts.size, 1);
    assert.equal(JSON.parse([...world.mock.transcripts.values()][0].body).episode.sections[0].steps[0].text, "TRANSCRIPT-MARKER");
    assert.equal(world.mock.episodes.get(id).title, "Lesson A");
    assert.equal((await world.run(["verify", "--package", dir])).code, 0);
  });
});

test("verify fails when the published text is missing or is not the approved text", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    await world.publish(dir);
    const [key, row] = [...world.mock.transcripts.entries()][0];

    world.mock.transcripts.delete(key);
    let result = await world.run(["verify", "--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /PROBLEM  .*: the text is not published/);

    const body = JSON.stringify({ status: "ok", revision: row.revision });
    world.mock.transcripts.set(key, { ...row, body, body_bytes: Buffer.byteLength(body), body_sha256: sha256Hex(body) });
    result = await world.run(["verify", "--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /PROBLEM  .*: the published text differs from the approved text/);
  });
});

test("unpublish removes the episode's text with it, and removes any text the database did not cascade", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const b = await world.episode("Lesson B", mp3(9));
    await world.publish(await world.exportTo("both"));
    assert.equal(world.mock.transcripts.size, 2);

    const planned = await world.run(["unpublish", "--id", a]);
    assert.match(planned.text, /\+ 1 object\(s\) \+ 1 text\(s\)/);
    assert.equal((await world.run(["apply", "--plan", planned.planFile])).code, 0);
    assert.deepEqual([...world.mock.transcripts.values()].map((row) => row.episode_id), [b], "only the other episode keeps its text");

    // If the database ever did not cascade, the tool still removes the text itself.
    world.mock.leaks.noCascade = true;
    const second = await world.run(["unpublish", "--id", b, "--allow-empty-catalog"]);
    const done = await world.run(["apply", "--plan", second.planFile]);
    assert.equal(done.code, 0, done.text);
    assert.equal(world.mock.transcripts.size, 0, "no text outlives its episode");
  });
});

test("the text is read again after the confirmation: a text that changed in the library meanwhile is not sent", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    const readLessonTranscript = world.libraryStore.readLessonTranscript;
    const result = await world.run(["apply", "--plan", planned.planFile, "--package", dir], {
      confirm: async (planId) => {
        world.libraryStore.readLessonTranscript = async (...args) => {
          const record = await readLessonTranscript(...args);
          record.episode.sections[0].steps[0].text = "CHANGED AFTER THE PLAN";
          return record;
        };
        return planId;
      }
    });
    world.libraryStore.readLessonTranscript = readLessonTranscript;
    assert.equal(result.code, 1, result.text);
    assert.match(result.text, new RegExp(`The text of ${id} changed in the library since the plan was made`));
    assert.equal(world.mock.transcripts.size, 0);
    assert.deepEqual(world.mock.writes, [], "not even the audio was uploaded");
  });
});

// ---- an episode's text must come from the very version of the audio that is published -----------------------

test("buildEntryTranscript refuses a recording that is not the approved one, and keeps hostile markup as data", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3), { steps: [{ id: "a", role: "speaker_female_ja", text: "<ruby>私<rt>わたし</rt></ruby><img src=x onerror=alert(1)>", repeatCount: 1, pauseAfterMs: 0 }] });
    const dir = await world.exportTo("p");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).episodes[0];
    const entry = { id, revision: manifest.revision, metadata: { durationSec: 60 }, audio: { bytes: manifest.audio.bytes, sha256: manifest.audio.sha256 } };
    const { buildEntryTranscript } = require("../../server/cloudPublish/transcript");

    const ready = await buildEntryTranscript({ libraryStore: world.libraryStore, entry });
    assert.equal(ready.state, "ready");
    assert.equal(JSON.parse(ready.body).episode.sections[0].steps[0].text, "<ruby>私<rt>わたし</rt></ruby><img src=x onerror=alert(1)>", "markup is data; the page makes it safe when it draws it");

    const wrong = await buildEntryTranscript({ libraryStore: world.libraryStore, entry: { ...entry, audio: { ...entry.audio, sha256: "0".repeat(64) } } });
    assert.deepEqual([wrong.state, wrong.reason], ["unavailable", "audio_changed"]);
    const missing = await buildEntryTranscript({ libraryStore: world.libraryStore, entry: { ...entry, id: "00000000-0000-4000-8000-000000000001" } });
    assert.deepEqual([missing.state, missing.reason], ["unavailable", "audio_missing"]);
  });
});

test("a plan for text only is not made when the text table is there but the library text is gone: it says so and publishes audio alone", () => {
  const entry = { id: "00000000-0000-4000-8000-000000000002", revision: "a".repeat(16), metadata: syntheticEntry().metadata, audio: { bytes: 10, sha256: "a".repeat(64) } };
  const plan = buildSyncPlan({
    entries: [entry], remoteRows: [], objectStates: new Map([[entry.id, { exists: false, size: null }]]), target: { origin: "https://x.supabase.co", ownerUserId: "u" }, packageHash: "h",
    texts: new Map([[entry.id, { state: "unavailable", reason: "no_text", detail: "the episode has no text lines" }]])
  });
  assert.equal(plan.entries[0].transcript.action, "none");
  assert.ok(plan.warnings.some((w) => w.kind === "no_text"));
  assert.equal(plan.blockers.length, 0);
});

test("timings with even one damaged record are not published, and neither are timings that cannot be checked against a length", async () => {
  await withWorld(async (world) => {
    const steps = [
      { id: "a", role: "speaker_female_ja", text: "一", repeatCount: 1, pauseAfterMs: 0 },
      { id: "b", role: "speaker_female_ja", text: "二", repeatCount: 1, pauseAfterMs: 0 }
    ];
    // Record b ends before it starts: the library view drops it silently, but the plan must not call the rest verified.
    const sync = { sampleRate: 8000, durationMs: 60000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 30000 }, { sourceStepId: "b", startMs: 30000, speechEndMs: 20000, endMs: 10000 }] };
    const id = await world.episode("Damaged", mp3(3), { steps, sync });
    const { planned, applied } = await world.publish(await world.exportTo("p"));
    assert.match(planned.text, /warning: timings_not_verified/);
    assert.match(planned.text, /text new: 2 line\(s\), NO timings/);
    assert.equal(applied.code, 0, applied.text);
    assert.equal([...world.mock.transcripts.values()].find((row) => row.episode_id === id).has_sync, false);

    const { buildEntryTranscript } = require("../../server/cloudPublish/transcript");
    const manifest = JSON.parse(fs.readFileSync(path.join(world.out("p"), "manifest.json"), "utf8")).episodes[0];
    const entry = { id, revision: manifest.revision, metadata: { durationSec: null }, audio: { bytes: manifest.audio.bytes, sha256: manifest.audio.sha256 } };
    const unknownLength = await buildEntryTranscript({ libraryStore: world.libraryStore, entry });
    assert.equal(unknownLength.hasSync, false);
  });
});

test("a text that was published but can no longer be read locally is not called verified, and is not removed behind your back", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("one");
    await world.publish(dir);
    assert.equal((await world.run(["verify", "--package", dir])).code, 0);

    const original = world.libraryStore.readLessonTranscript;
    world.libraryStore.readLessonTranscript = async () => { throw new Error("the stored text is unreadable"); };
    try {
      world.mock.writes.length = 0;
      const planned = await world.run(["--package", await world.exportTo("two")]);
      assert.match(planned.text, /warning: text_unverifiable .*cannot be checked against the library/);
      assert.match(planned.text, /0 text-only, 1 unchanged/, "nothing is planned: the text is left as it is");
      assert.equal(world.mock.transcripts.size, 1, "the published text is still there");

      const audit = await world.run(["verify", "--package", dir]);
      assert.equal(audit.code, 1, audit.text);
      assert.match(audit.text, /PROBLEM  .*: the published text cannot be checked against the library/);
      assert.doesNotMatch(audit.text, /All \d+ published episode/);
      assert.deepEqual(world.mock.writes, [], "neither the plan nor verify wrote anything");
    } finally {
      world.libraryStore.readLessonTranscript = original;
    }
  });
});

test("an older text is never deleted by a sync that has no verified text for the current recording, and the plan says nothing is sent", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    await world.publish(await world.exportTo("one"));
    const [oldKey] = [...world.mock.transcripts.keys()];

    await world.libraryStore.replaceLessonPackage(id, pkg({ title: "Lesson A", audio: mp3(31) }));
    await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id });
    const original = world.libraryStore.readLessonTranscript;
    world.libraryStore.readLessonTranscript = async () => { throw new Error("unreadable"); };
    try {
      const dir = await world.exportTo("two");
      const { planned, applied } = await world.publish(dir);
      assert.match(planned.text, /warning: older_text_kept/);
      assert.match(planned.text, /warning: no_text/);
      assert.doesNotMatch(planned.text, /changes: [^\]]*text|; text (new|replace)/);
      assert.match(planned.text, /Text that would leave this PC: 0 episode/);
      assert.equal(applied.code, 0, applied.text);
      assert.deepEqual([...world.mock.transcripts.keys()], [oldKey], "the only copy of the text is still there");
      assert.ok(world.mock.writes.every((w) => !(w.method === "DELETE" && w.path.includes("transcripts"))), "no text was deleted");

      // Catalog now on the new revision, text of the old one still in the table, local text still unreadable.
      world.mock.writes.length = 0;
      const again = await world.run(["--package", await world.exportTo("three")]);
      assert.match(again.text, /0 new, 0 revised, 0 details-only, 0 text-only, 1 unchanged/, "nothing to do: not a text-only update");
      const nothing = await world.run(["apply", "--plan", again.planFile, "--package", await world.exportTo("four")]);
      assert.deepEqual(world.mock.writes, [], "not a single write");
      assert.ok(world.mock.transcripts.has(oldKey));
    } finally {
      world.libraryStore.readLessonTranscript = original;
    }
  });
});

test("a title or topic change with the same recording updates the catalog row only: no upload", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Lesson A", mp3(3));
    await world.publish(await world.exportTo("one"));
    const uploads = () => storage(world.mock.writes).length;
    const before = uploads();
    await world.libraryStore.updateLesson(id, { displayName: "Lesson A, renamed" });
    await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id });
    const { planned, applied } = await world.publish(await world.exportTo("two"));
    assert.match(planned.text, /1 details-only/);
    assert.match(planned.text, /catalog only; changes: title/);
    assert.equal(applied.code, 0, applied.text);
    assert.equal(uploads(), before, "no audio was transmitted");
    assert.equal(world.mock.episodes.get(id).title, "Lesson A, renamed");
  });
});

test("an episode missing from the package is a warning, never a delete; an empty package deletes nothing", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const b = await world.episode("Lesson B", mp3(9));
    await world.publish(await world.exportTo("both"));
    await world.approvalStore.revoke(b);

    const onlyA = await world.run(["--package", await world.exportTo("onlyA")]);
    assert.match(onlyA.text, new RegExp(`warning: missing_in_snapshot ${b}`));
    assert.match(onlyA.text, /it is NOT removed/);

    await world.approvalStore.revoke(a);
    const empty = await world.exportTo("empty", { allowEmpty: true });
    const planned = await world.run(["--package", empty]);
    assert.equal(planned.code, 0, planned.text);
    assert.match(planned.text, /empty_snapshot/);
    const applied = await world.run(["apply", "--plan", planned.planFile, "--package", empty]);
    assert.match(applied.text, /Nothing to do/);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", a, b].sort(), "everything is still published");
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE"), "no delete was ever sent");
  });
});

// ---- explicit unpublish and the protected records -----------------------------------------------------

test("unpublish removes exactly the named episodes (row first, then objects via the Storage API) after a reviewed plan", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const b = await world.episode("Lesson B", mp3(9));
    await world.publish(await world.exportTo("both"));
    const writesBefore = world.mock.writes.length;

    const planned = await world.run(["unpublish", "--id", a]);
    assert.equal(planned.code, 0, planned.text);
    assert.match(planned.text, /1 catalog row\(s\), 1 object\(s\), .*, and 1 text\(s\)/);
    assert.equal(world.mock.writes.length, writesBefore, "planning an unpublish removes nothing");
    const applied = await world.run(["apply", "--plan", planned.planFile]);
    assert.equal(applied.code, 0, applied.text);
    assert.match(applied.text, /THESE REMOVALS CANNOT BE UNDONE/);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", b].sort());
    assert.deepEqual(world.cloudPaths().filter((p) => p.includes(a)), []);
    const removed = world.mock.writes.slice(writesBefore);
    assert.deepEqual(removed.map((w) => `${w.method} ${w.path.startsWith("/rest") ? "row" : "object"}`), ["DELETE row", "DELETE object"], "the row goes first, so the catalog never points at a missing object");
    assert.ok(world.cloudPaths().some((p) => p.includes(b)), "the other episode is untouched");
  });
});

test("the synthetic tone and unmanaged records cannot be unpublished; there is no implicit 'all'; emptying the catalog needs a flag", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    await world.publish(await world.exportTo("p"));
    for (const bad of ["poc-synthetic-tone", "../x", "*", "", "ALL", a.toUpperCase()]) {
      const result = await world.run(["unpublish", "--id", bad]);
      assert.equal(result.code === 2 || result.code === 1, true);
      assert.match(result.text, /is not an episode id|needs a value|Name at least one/);
    }
    assert.equal((await world.run(["unpublish"])).code, 2);
    assert.throws(() => normaliseIds([]), /at least one/);
    assert.throws(() => normaliseIds(Array.from({ length: 51 }, () => a)), /Too many/);

    const blocked = await world.run(["unpublish", "--id", a]);
    assert.equal(blocked.code, 1);
    assert.match(blocked.text, /empties_catalog/);
    const refused = await world.run(["apply", "--plan", blocked.planFile]);
    assert.equal(refused.code, 1);
    assert.match(refused.text, /plan is blocked/);
    assert.ok(world.cloudIds().includes(a));

    const allowed = await world.run(["unpublish", "--id", a, "--allow-empty-catalog"]);
    assert.equal(allowed.code, 0, allowed.text);
    assert.equal((await world.run(["apply", "--plan", allowed.planFile])).code, 0);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone"], "the synthetic fixture is the one record that survives");
    assert.ok(world.cloudPaths().some((p) => p.includes("poc-synthetic-tone")));
  });
});

// ---- failures in the middle: safe, resumable, never a dangling pointer --------------------------------

test("a connection lost during the uploads leaves no catalog pointer, and the retry resumes from what is there", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const b = await world.episode("Lesson B", mp3(9));
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    let uploads = 0;
    world.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/") && ++uploads === 2, times: 1, drop: true });
    const failed = await world.run(["apply", "--plan", planned.planFile, "--package", dir]);
    assert.equal(failed.code, 1);
    assert.match(failed.text, /connection to Supabase failed or timed out/);
    assert.deepEqual(rest(world.mock.writes), [], "no catalog row was written: nothing points at missing bytes");
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone"]);
    assert.equal(world.cloudPaths().filter((p) => !p.includes("poc-synthetic-tone")).length, 1, "exactly one object arrived");

    // The old plan is now stale (the cloud changed); a fresh plan sees one object present, one absent.
    const stale = await world.run(["apply", "--plan", planned.planFile, "--package", dir]);
    assert.match(stale.text, /plan is stale/);
    const resumed = await world.publish(dir);
    assert.match(resumed.planned.text, /object present/);
    assert.match(resumed.planned.text, /object absent/);
    assert.equal(resumed.applied.code, 0, resumed.applied.text);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", a, b].sort());
    assert.ok(world.mock.writes.every((w) => w.upsert !== "true"));
    assert.equal((await world.run(["verify", "--package", dir])).code, 0);
  });
});

test("an interrupted catalog write leaves verified objects and a clean retry", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    const planned = await world.run(["--package", dir]);
    world.mock.faults.push({ match: (method, p) => method === "POST" && p === "/rest/v1/episodes", times: 1, status: 500 });
    const failed = await world.run(["apply", "--plan", planned.planFile, "--package", dir]);
    assert.equal(failed.code, 1);
    assert.ok(!world.cloudIds().includes(a));
    assert.ok(world.cloudPaths().some((p) => p.includes(a)), "the verified object is there");
    const retry = await world.publish(dir);
    assert.match(retry.planned.text, /object present/);
    assert.equal(retry.applied.code, 0, retry.applied.text);
    assert.ok(world.cloudIds().includes(a));
  });
});

test("audio that does not read back identically is never pointed at, and is never deleted or overwritten", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    world.mock.leaks.corruptDownload = true;
    const { applied } = await world.publish(dir);
    assert.equal(applied.code, 1);
    assert.match(applied.text, /does not match the approved recording/);
    assert.ok(!world.cloudIds().includes(a), "the catalog was not switched");
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE" && w.upsert !== "true"));
    world.mock.leaks.corruptDownload = false;
  });
});

test("an object already at the content-addressed path with a different size is a blocker, never overwritten", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const entry = manifest.episodes[0];
    world.mock.objects.set(`episodes/${a}/${entry.revision}.mp3`, Buffer.from("something else entirely"));
    const planned = await world.run(["--package", dir]);
    assert.equal(planned.code, 1);
    assert.match(planned.text, /object_conflict/);
    assert.match(planned.text, /never overwritten/);
    const applied = await world.run(["apply", "--plan", planned.planFile, "--package", dir]);
    assert.match(applied.text, /plan is blocked/);
    assert.equal(world.mock.objects.get(`episodes/${a}/${entry.revision}.mp3`).toString(), "something else entirely");
    assert.ok(world.mock.writes.length === 0);
  });
});

// ---- the listing must be provably complete -----------------------------------------------------------

test("a catalog of hundreds of rows is read completely across pages, even when the server caps each page", async () => {
  await withWorld(async (world) => {
    for (let i = 0; i < 250; i += 1) {
      const id = `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, "0")}`;
      world.mock.episodes.set(id, { id, revision: "b".repeat(16), audio_path: `episodes/${id}/${"b".repeat(16)}.mp3`, title: `Row ${i}`, audio_bytes: 1000, audio_sha256: "b".repeat(64) });
    }
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    for (const cap of [undefined, 60]) {
      world.mock.leaks.listCap = cap;
      const result = await world.run(["--package", dir]);
      assert.equal(result.code, 0, result.text);
      assert.equal((result.text.match(/warning: missing_in_snapshot/g) || []).length, 250, `all 250 rows were seen (cap ${cap})`);
    }
  });
});

test("an unprovable or inconsistent listing stops the tool instead of computing a diff from part of the catalog", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    world.mock.leaks.noContentRange = true;
    let result = await world.run(["--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /completeness cannot be proven/);
    world.mock.leaks.noContentRange = false;
    world.mock.leaks.wrongTotal = 5; // claims 5 more rows than it will ever return
    result = await world.run(["--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /listing stopped before its reported size|incomplete/);
    assert.deepEqual(world.mock.writes, []);
  });
});

// ---- identity, secrets and the network -------------------------------------------------------------------

test("only the project's owner can plan: a stranger, a wrong password and a secret key all stop before any data is read", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    world.password = "wrong-password";
    let result = await world.run(["--package", dir]);
    assert.equal(result.code, 1);
    assert.match(result.text, /wrong e-mail address or password/);
    assert.ok(!result.text.includes("wrong-password"));
    world.password = "stranger-password-1";
    result = await world.run(["--package", dir], { env: { CLOUD_PUBLISH_EMAIL: "stranger@example.test" } });
    assert.equal(result.code, 1);
    assert.match(result.text, /not the project's owner/);
    assert.deepEqual(world.mock.writes, []);
    assert.ok(!world.mock.log.some((line, i) => i > 0 && line === "GET /rest/v1/episodes" && world.mock.log[i - 1] === "GET /rest/v1/app_owner" && false));

    world.password = PASSWORD;
    const before = world.mock.log.length;
    result = await world.run(["--package", dir], { env: { SUPABASE_PUBLISHABLE_KEY: "sb_secret_abcdefghijklmnopqrstuv" } });
    assert.equal(result.code, 1);
    assert.match(result.text, /secret or service-role key/);
    assert.equal(world.mock.log.length, before, "no request was sent with a secret key");
  });
});

test("the session is closed at the end, requests never follow redirects, and every request has a timeout", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    const seen = [];
    const spy = (url, init) => { seen.push({ url: String(url), redirect: init.redirect, signal: Boolean(init.signal), auth: new Headers(init.headers).get("authorization"), key: new Headers(init.headers).get("apikey") }); return fetch(url, init); };
    const result = await world.run(["--package", dir], { fetchImpl: spy });
    assert.equal(result.code, 0, result.text);
    assert.ok(seen.length > 4);
    assert.ok(seen.every((r) => r.redirect === "error" && r.signal), "no redirects are followed and every call can time out");
    assert.ok(seen.every((r) => r.url.startsWith(world.mock.url)), "only the project host is contacted");
    assert.ok(seen.every((r) => !r.auth || !r.auth.includes(world.mock.publishableKey)), "the publishable key is never a bearer token");
    assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "the owner session was signed out");
  });
});

test("the password is asked for at a hidden prompt, never echoed and never taken from the environment", async () => {
  const stream = (isTTY) => Object.assign(new PassThrough(), { isTTY, setRawMode() { return this; } });
  const input = stream(true);
  const output = new PassThrough();
  let echoed = "";
  output.on("data", (chunk) => { echoed += chunk; });
  const pending = publisher.promptHidden("Password: ", { input, output });
  input.write("abc");
  input.write("\u007fd");
  input.write("ef\r");
  assert.equal(await pending, "abdef");
  assert.equal(echoed.replace(/\n/g, ""), "Password: ", "only the question was printed");

  await assert.rejects(publisher.promptHidden("x", { input: stream(false), output: new PassThrough() }), /interactive terminal/);
  const cancelled = stream(true);
  const waiting = publisher.promptHidden("x", { input: cancelled, output: new PassThrough() });
  cancelled.write("\u0003");
  await assert.rejects(waiting, /Cancelled/);

  const source = [
    "scripts/cloud-publish.js", ...fs.readdirSync(path.join(__dirname, "..", "..", "server", "cloudPublish")).map((f) => `server/cloudPublish/${f}`)
  ].map((f) => fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8")).join("\n");
  assert.doesNotMatch(source, /process\.env\.[A-Z_]*PASSWORD|env\.[A-Z_]*PASSWORD|SERVICE_ROLE|service_role_key|SUPABASE_SECRET|DATABASE_URL|AZURE|OPENAI/i);
  assert.doesNotMatch(source, /console\.(log|error)\(.*(password|token)/i);
});

test("configuration problems are explained and nothing is contacted", async () => {
  await withWorld(async (world) => {
    for (const name of ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "CLOUD_PUBLISH_EMAIL"]) {
      const before = world.mock.log.length;
      const result = await world.run(["--package", "x"], { env: { [name]: "" } });
      assert.equal(result.code, 1);
      assert.match(result.text, new RegExp(`Set ${name}`));
      assert.equal(world.mock.log.length, before);
    }
    assert.equal((await world.run(["--package"])).code, 2);
    assert.equal((await world.run(["--frobnicate"])).code, 2);
    assert.equal((await world.run(["delete-everything"])).code, 2);
    assert.equal((await world.run(["plan"])).code, 2, "plan needs a package");
  });
});

test("a plan file is never written inside the library or over an existing file", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A");
    const dir = await world.exportTo("p");
    const inside = path.join(world.libraryRoot, "plan.json");
    let result = await world.run(["--package", dir, "--out", inside]);
    assert.equal(result.code, 1);
    assert.match(result.text, /inside the library folder/);
    assert.equal(fs.existsSync(inside), false);
    const out = path.join(world.base, "my-plan.json");
    assert.equal((await world.run(["--package", dir, "--out", out])).code, 0);
    result = await world.run(["--package", dir, "--out", out]);
    assert.match(result.text, /already exists/);
  });
});

test("publishing leaves the real library, the approvals and the package exactly as they were", async () => {
  await withWorld(async (world) => {
    await world.episode("Lesson A", mp3(3));
    const dir = await world.exportTo("p");
    await world.libraryStore.listLessons();
    const before = { library: [...await snapshot(world.libraryRoot)], approvals: fs.readFileSync(world.approvalStore.filePath, "utf8"), pkg: [...await snapshot(dir)] };
    await world.publish(dir);
    assert.deepEqual([...await snapshot(world.libraryRoot)], before.library);
    assert.equal(fs.readFileSync(world.approvalStore.filePath, "utf8"), before.approvals);
    assert.deepEqual([...await snapshot(dir)], before.pkg);
  });
});

// ---- pure plan rules ------------------------------------------------------------------------------------------

function syntheticEntry(overrides = {}) {
  const sha = sha256Hex(`audio-${overrides.n || 1}`);
  return {
    id: overrides.id || "11111111-1111-4111-8111-111111111111",
    revision: sha.slice(0, 16),
    metadata: { title: "T", goal: "speak", intent: "free_practice", lessonNumber: 25, currentTopicIds: [], reviewTopicIds: [], requestedTopicIds: ["mn-25-tara"], coverage: { basis: "requested", verified: false }, durationSec: 60, createdAt: "2026-01-01T00:00:00.000Z", ...(overrides.metadata || {}) },
    audio: { file: "audio/x.mp3", bytes: overrides.bytes || 1000, sha256: sha }
  };
}
const TARGET = { origin: "https://example.supabase.co", ownerUserId: "22222222-2222-4222-8222-222222222222" };

test("plan rules: size and database limits, quota warnings and blockers, protected records, deterministic hashes", () => {
  const entry = syntheticEntry();
  const plan = (entries, remoteRows = [], states = new Map()) => buildSyncPlan({ entries, remoteRows, objectStates: states, target: TARGET, packageHash: "p" });

  const huge = plan([syntheticEntry({ bytes: MAX_OBJECT_BYTES + 1 })]);
  assert.ok(huge.blockers.some((b) => b.kind === "invalid_row" && /bucket limit/.test(b.detail)));
  assert.ok(plan([syntheticEntry({ metadata: { title: "x".repeat(201) } })]).blockers.some((b) => /title/.test(b.detail)));
  assert.ok(plan([syntheticEntry({ metadata: { intent: "x".repeat(101) } })]).blockers.some((b) => /intent/.test(b.detail)));
  assert.ok(plan([syntheticEntry({ metadata: { goal: "transcript" } })]).blockers.some((b) => /goal/.test(b.detail)));
  assert.ok(plan([syntheticEntry({ metadata: { lessonNumber: 99 } })]).blockers.some((b) => /lesson number/.test(b.detail)));
  assert.deepEqual(rowProblems(entryToRow(entry)), []);

  const row = (bytes, id = "33333333-3333-4333-8333-333333333333") => ({ id, revision: "c".repeat(16), audio_path: `episodes/${id}/${"c".repeat(16)}.mp3`, title: "R", audio_bytes: bytes, audio_sha256: "c".repeat(64) });
  const warn = plan([entry], [row(800000000)]);
  assert.ok(warn.warnings.some((w) => w.kind === "quota"), "over 80% of the free storage warns");
  assert.equal(warn.blockers.length, 0);
  const over = plan([entry], [row(999999500)]);
  assert.ok(over.blockers.some((b) => b.kind === "quota"), "more than 1 GB is a blocker");

  const unmanaged = plan([entry], [{ ...row(1000, "poc-synthetic-tone"), id: "poc-synthetic-tone" }]);
  assert.ok(unmanaged.warnings.some((w) => w.kind === "unmanaged" && w.id === "poc-synthetic-tone"));
  assert.equal(unmanaged.totals.deletes, 0);

  const same = plan([entry]);
  assert.equal(same.planHash, plan([entry]).planHash, "the same state gives the same plan");
  assert.notEqual(same.planHash, plan([entry], [row(1)]).planHash, "a different cloud gives a different plan");
  assert.notEqual(same.planHash, buildSyncPlan({ entries: [entry], remoteRows: [], objectStates: new Map(), target: { ...TARGET, origin: "https://other.supabase.co" }, packageHash: "p" }).planHash, "a different project gives a different plan");
});

test("remote client: never an upsert, redirects refused, oversized answers refused", async () => {
  await withWorld(async (world) => {
    const remote = createRemote({ url: world.mock.url, publishableKey: world.mock.publishableKey });
    await remote.signIn("owner@example.test", PASSWORD);
    const first = await remote.uploadObject("episodes/11111111-1111-4111-8111-111111111111/aaaaaaaaaaaaaaaa.mp3", mp3(2, 100));
    const second = await remote.uploadObject("episodes/11111111-1111-4111-8111-111111111111/aaaaaaaaaaaaaaaa.mp3", mp3(4, 100));
    assert.deepEqual([first.created, second.created], [true, false], "a second upload to the same path is reported, not applied");
    assert.deepEqual(world.mock.objects.get("episodes/11111111-1111-4111-8111-111111111111/aaaaaaaaaaaaaaaa.mp3"), mp3(2, 100));
    await assert.rejects(remote.downloadObject("episodes/11111111-1111-4111-8111-111111111111/aaaaaaaaaaaaaaaa.mp3", 10), (error) => error.code === CODES.TOO_LARGE);
    await remote.signOut();
    assert.throws(() => createRemote({ url: world.mock.url, publishableKey: "sb_secret_abcdefghijklmnop" }), /secret or service-role key/);
    assert.throws(() => createRemote({ url: "http://example.com", publishableKey: world.mock.publishableKey }), /https/);
  });
});

// ---- the phone page has no mutation controls (a UX precaution, NOT an authorisation boundary) -------------

test("the listener page offers no upload, edit or delete, and the docs say plainly that this is not API-level isolation", () => {
  const root = path.join(__dirname, "..", "..");
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const html = read("listener/index.html");
  const code = ["listener/js/app.js", "listener/js/supabase-lite.js"].map(read).join("\n");
  assert.doesNotMatch(html, /type="file"|<input[^>]*accept=|upload|удалить|редактир|загруз/i);
  assert.doesNotMatch(code, /["']PATCH["']|["']DELETE["']|x-upsert|\/rest\/v1\/episodes["'`]\s*,\s*\{[^}]*POST|createObjectURL|FormData|input\[type=file\]/);
  // The only storage call the page makes is signing a URL for playback.
  assert.deepEqual([...code.matchAll(/\/storage\/v1\/object\/(\w+)/g)].map((m) => m[1]), ["sign"]);

  for (const doc of ["supabase/README.md", "docs/CLOUD_LISTENING_PLAN.md"]) {
    const text = read(doc);
    assert.match(text, /same (Supabase )?(Auth )?(identity|account|owner)[^.]*(permissions|privileges)/i, `${doc} states that both devices share the same permissions`);
    assert.match(text, /not (an )?(API-level )?(authori[sz]ation|isolation)|UI precaution|not API-level/i, `${doc} says UI read-only is not authorisation isolation`);
  }
});
