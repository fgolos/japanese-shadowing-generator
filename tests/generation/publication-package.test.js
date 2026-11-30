"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

const { createLibraryStore } = require("../../server/generation/libraryStore");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");
const {
  createApprovalStore, resolvePublicationRoot, PUBLICATION_ERROR_CODES
} = require("../../server/publication/approvalStore");
const {
  STATUS, inspectEpisodes, approveEpisode, exportPackage, verifyPackage
} = require("../../server/publication/publicationPackage");
const cli = require("../../scripts/publication");

// The offline publication boundary (issue #39), on synthetic episodes in temporary folders only.
// Nothing here may upload, touch a real library, or publish test audio.

const catalog = getMinnaCatalog();
const study = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, catalog);
const AUDIO_A = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) % 251));
const AUDIO_B = Buffer.from(Array.from({ length: 3500 }, (_, i) => (i * 11) % 249));
const TRANSCRIPT_MARKER = "TRANSCRIPT-MARKER-QQ";
const SOURCE_MARKER = "PRIVATE-SOURCE-MARKER-ZZ";

test("legacy publication inspection never requests cloud-owned staging copies", async () => {
  const store = { listLessons: async opts => { assert.equal(opts.localOnly, true); return []; } };
  assert.deepEqual(await inspectEpisodes({ libraryStore: store, approvalStore: { read: async () => ({ approvals: {} }) } }), []);
});

function pkg({ title, speech = "azure", generation = "real", kind = "real", audio = AUDIO_A, withStudy = true }) {
  return {
    storageKind: kind === "real" ? "episode_real_package" : "episode_scaffold_preview",
    formatVersion: "episode_v1",
    episodeType: "podcast_drill",
    generationResult: {
      kind: "episode_v1", formatVersion: "episode_v1",
      episode: { format: "podcast_drill", episode_type: "active_production_drill", title, topic: title, language: "ja", sections: [{ id: "s", type: "setup", steps: [{ id: "a", role: "narrator_ru", text: TRANSCRIPT_MARKER, repeatCount: 1, pauseAfterMs: 0 }] }] }
    },
    settings: {},
    diagnostics: { generationMode: generation, speechMode: speech },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: 60 },
    requestId: `req-${title}`,
    sourceInputs: { input: { text: SOURCE_MARKER, images: [] }, practiceFormat: "active_production_drill", practiceLength: "normal" },
    ...(kind === "real"
      ? { sync: { sampleRate: 8000, durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 60000 }] }, scriptText: TRANSCRIPT_MARKER, audioBuffer: audio }
      : {}),
    ...(withStudy ? { study } : {})
  };
}

async function snapshot(dir) {
  const result = new Map();
  async function walk(current) {
    for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        const stat = await fsp.stat(full);
        result.set(path.relative(dir, full), `${stat.size}:${stat.mtimeMs}`);
      }
    }
  }
  await walk(dir);
  return result;
}

async function withWorld(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "publication-"));
  const libraryRoot = path.join(base, "library");
  const libraryStore = createLibraryStore({ libraryRoot });
  const approvalStore = createApprovalStore({ libraryRoot });
  try {
    await fn({ base, libraryRoot, libraryStore, approvalStore, out: (name) => path.join(base, "publication", name) });
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
}

async function withNoNetwork(fn) {
  const calls = [];
  const originals = { fetch: global.fetch, hr: http.request, hg: http.get, sr: https.request, sg: https.get };
  global.fetch = (...args) => { calls.push(String(args[0])); throw new Error("network forbidden"); };
  http.request = http.get = https.request = https.get = (...args) => { calls.push(String(args[0])); throw new Error("network forbidden"); };
  try {
    await fn();
  } finally {
    global.fetch = originals.fetch;
    http.request = originals.hr; http.get = originals.hg; https.request = originals.sr; https.get = originals.sg;
  }
  assert.deepEqual(calls, [], "no outbound request was attempted");
}

test("only study-ready real-speech episodes are candidates; test audio and text-only scaffolds can never be approved", async () => {
  await withWorld(async ({ libraryStore, approvalStore }) => {
    const real = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    const mock = (await libraryStore.saveLessonPackage(pkg({ title: "Mock", speech: "mock", generation: "mock" }))).lessonId;
    const mockSpeechOnly = (await libraryStore.saveLessonPackage(pkg({ title: "Tone", speech: "mock", generation: "real" }))).lessonId;
    const scaffold = (await libraryStore.saveLessonPackage(pkg({ title: "Scaffold", kind: "scaffold" }))).lessonId;

    const rows = Object.fromEntries((await inspectEpisodes({ libraryStore, approvalStore })).map((row) => [row.id, row]));
    assert.equal(rows[real].status, STATUS.NOT_APPROVED, "eligible, but approval is a separate, explicit step");
    assert.deepEqual([rows[mock].status, rows[mock].reason], [STATUS.NOT_STUDY_READY, "test_audio"]);
    assert.deepEqual([rows[mockSpeechOnly].status, rows[mockSpeechOnly].reason], [STATUS.NOT_STUDY_READY, "test_audio"]);
    assert.deepEqual([rows[scaffold].status, rows[scaffold].reason], [STATUS.NOT_STUDY_READY, "no_audio"]);

    for (const id of [mock, mockSpeechOnly, scaffold]) {
      await assert.rejects(() => approveEpisode({ libraryStore, approvalStore, lessonId: id }), { code: PUBLICATION_ERROR_CODES.NOT_STUDY_READY });
    }
    await assert.rejects(() => approveEpisode({ libraryStore, approvalStore, lessonId: "not-an-id" }), { code: PUBLICATION_ERROR_CODES.INVALID_ID });
    await assert.rejects(() => approveEpisode({ libraryStore, approvalStore, lessonId: "99999999-9999-4999-8999-999999999999" }), { code: PUBLICATION_ERROR_CODES.EPISODE_NOT_FOUND });
    assert.deepEqual((await approvalStore.read()).approvals, {}, "nothing was approved by the refusals");
  });
});

test("approving, revoking and exporting change nothing in the library, and need no network", async () => {
  await withWorld(async ({ libraryRoot, libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await libraryStore.saveLessonPackage(pkg({ title: "Mock", speech: "mock", generation: "mock" }));
    await libraryStore.listLessons();
    const before = await snapshot(libraryRoot);

    await withNoNetwork(async () => {
      await approveEpisode({ libraryStore, approvalStore, lessonId: id, note: "first listening copy" });
      await exportPackage({ libraryStore, approvalStore, outDir: out("one") });
      await approvalStore.revoke(id);
    });

    assert.deepEqual([...await snapshot(libraryRoot)].sort(), [...before].sort(), "no library file was added, changed or removed");
    assert.ok(fs.existsSync(approvalStore.filePath), "the approval record is outside the library");
    assert.equal(approvalStore.filePath.startsWith(libraryRoot), false);
  });
});

test("the package holds only allow-listed listener facts and the approved MP3, never inputs, transcript or diagnostics", async () => {
  await withWorld(async ({ libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Урок 25: ～たら и ～ても" }))).lessonId;
    await libraryStore.saveLessonPackage(pkg({ title: "Mock tone", speech: "mock", generation: "mock" }));
    await libraryStore.updateLesson(id, { isFavorite: true });
    await libraryStore.incrementLessonPlayCount(id);
    const approved = await approveEpisode({ libraryStore, approvalStore, lessonId: id });

    const result = await exportPackage({ libraryStore, approvalStore, outDir: out("pkg") });
    assert.equal(result.manifest.episodes.length, 1, "the mock episode is not in the package");
    const [episode] = result.manifest.episodes;
    assert.deepEqual(Object.keys(episode).sort(), [
      "audio", "coverage", "createdAt", "currentTopicIds", "durationSec", "goal", "id", "intent", "lessonNumber",
      "requestedTopicIds", "revision", "reviewTopicIds", "title"
    ].sort());
    assert.deepEqual(Object.keys(episode.audio).sort(), ["bytes", "contentType", "file", "sha256"]);
    assert.equal(episode.id, id, "the stable local id is the published id");
    assert.equal(episode.revision, approved.revision);
    assert.deepEqual([episode.lessonNumber, episode.requestedTopicIds], [25, ["mn-25-tara", "mn-25-temo"]]);
    assert.deepEqual(episode.coverage, { basis: "requested", verified: false });
    assert.equal(episode.audio.file, `audio/${id}-${approved.revision}.mp3`);
    assert.deepEqual(fs.readFileSync(path.join(result.outDir, ...episode.audio.file.split("/"))), AUDIO_A);

    // Everything in the package, byte for byte, is free of the private material.
    const names = [];
    const collect = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => (entry.isDirectory() ? collect(path.join(dir, entry.name)) : names.push(path.join(dir, entry.name))));
    collect(result.outDir);
    assert.deepEqual(names.map((name) => path.relative(result.outDir, name).replace(/\\/g, "/")).sort(), [`audio/${id}-${approved.revision}.mp3`, "manifest.json"].sort());
    for (const name of names.filter((file) => file.endsWith(".json"))) {
      const text = fs.readFileSync(name, "utf8");
      for (const forbidden of [TRANSCRIPT_MARKER, SOURCE_MARKER, "req-", "playCount", "isFavorite", "diagnostics", "speechMode", "generationMode", "source-inputs"]) {
        assert.equal(text.includes(forbidden), false, `${forbidden} must not be in the package`);
      }
    }
    assert.deepEqual(await verifyPackage(result.outDir), { ok: true, episodes: 1, problems: [] });
  });
});

test("a recording that changed after approval is left out until it is approved again; restoring the approved one re-qualifies it", async () => {
  await withWorld(async ({ libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real", audio: AUDIO_A }))).lessonId;
    const other = (await libraryStore.saveLessonPackage(pkg({ title: "Other", audio: AUDIO_B }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    await approveEpisode({ libraryStore, approvalStore, lessonId: other });

    await libraryStore.replaceLessonPackage(id, pkg({ title: "Real v2", audio: Buffer.concat([AUDIO_A, Buffer.from([1, 2, 3])]) }));
    const stale = (await inspectEpisodes({ libraryStore, approvalStore })).find((row) => row.id === id);
    assert.equal(stale.status, STATUS.NEEDS_REAPPROVAL);

    const result = await exportPackage({ libraryStore, approvalStore, outDir: out("stale") });
    assert.deepEqual(result.manifest.episodes.map((episode) => episode.id), [other]);
    assert.deepEqual(result.skipped.map((item) => [item.id, item.status]), [[id, STATUS.NEEDS_REAPPROVAL]]);

    await libraryStore.restorePreviousLessonVersion(id);
    assert.equal((await inspectEpisodes({ libraryStore, approvalStore })).find((row) => row.id === id).status, STATUS.APPROVED);
  });
});

test("unpublishing is a revoke plus a new snapshot: a revoked episode is simply absent, and an empty set needs a deliberate flag", async () => {
  await withWorld(async ({ libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    assert.equal((await exportPackage({ libraryStore, approvalStore, outDir: out("a") })).manifest.episodes.length, 1);

    assert.equal(await approvalStore.revoke(id), true);
    assert.equal(await approvalStore.revoke(id), false);
    await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: out("b") }), { code: PUBLICATION_ERROR_CODES.NOTHING_APPROVED });
    assert.equal(fs.existsSync(out("b")), false, "a refused export leaves no folder behind");

    const empty = await exportPackage({ libraryStore, approvalStore, outDir: out("c"), allowEmpty: true });
    assert.deepEqual(empty.manifest.episodes, []);
    assert.equal((await verifyPackage(empty.outDir)).ok, true);

    // Deleting an approved episode from the library leaves a dangling approval that is reported, not exported.
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    await libraryStore.deleteLesson(id);
    const afterDelete = await exportPackage({ libraryStore, approvalStore, outDir: out("d"), allowEmpty: true });
    assert.deepEqual([afterDelete.manifest.episodes.length, afterDelete.orphanedApprovals], [0, [id]]);
  });
});

test("the output folder must be new or empty and apart from the library, and a failed export is rolled back", async () => {
  await withWorld(async ({ base, libraryRoot, libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });

    for (const unsafe of [libraryRoot, path.join(libraryRoot, "export"), base, path.dirname(libraryRoot)]) {
      await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: unsafe }), { code: PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT }, unsafe);
    }
    await fsp.mkdir(out("busy"), { recursive: true });
    await fsp.writeFile(path.join(out("busy"), "keep.txt"), "mine");
    await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: out("busy") }), { code: PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT });
    assert.equal(fs.readFileSync(path.join(out("busy"), "keep.txt"), "utf8"), "mine", "a folder with content is never written to");
    await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: "" }), { code: PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT });

    // An empty existing folder is accepted, and survives (empty) a failure; a new one is removed again.
    await fsp.mkdir(out("empty"), { recursive: true });
    let reads = 0;
    const tamperingApprovals = {
      ...approvalStore,
      read: async () => {
        reads += 1;
        if (reads === 2) {
          // After the audio was hashed and before it is copied: the recording changes.
          await fsp.appendFile((await libraryStore.getLessonAudioFile(id)).filePath, Buffer.from([9, 9, 9]));
        }
        return approvalStore.read();
      }
    };
    for (const target of ["empty", "fresh"]) {
      reads = 0;
      await assert.rejects(() => exportPackage({ libraryStore, approvalStore: tamperingApprovals, outDir: out(target) }), { code: PUBLICATION_ERROR_CODES.EXPORT_FAILED });
      assert.equal(fs.existsSync(out("empty")) ? fs.readdirSync(out("empty")).length : 0, 0, "nothing was left in the folder");
      // Put the audio back to what was approved for the second round.
      await libraryStore.replaceLessonPackage(id, pkg({ title: "Real" }));
    }
    assert.equal(fs.existsSync(out("fresh")), false, "a folder created by the failed export was removed again");
  });
});

test("verify catches a changed file, a stray file and a field that is not allowed", async () => {
  await withWorld(async ({ libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const { outDir, manifest } = await exportPackage({ libraryStore, approvalStore, outDir: out("v") });
    const file = path.join(outDir, ...manifest.episodes[0].audio.file.split("/"));

    await fsp.appendFile(file, Buffer.from([1]));
    let result = await verifyPackage(outDir);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => /size|SHA-256/.test(problem)));
    await fsp.writeFile(file, AUDIO_A);
    assert.equal((await verifyPackage(outDir)).ok, true);

    await fsp.writeFile(path.join(outDir, "audio", "stray.mp3"), "x");
    assert.ok((await verifyPackage(outDir)).problems.some((problem) => /Unlisted file/.test(problem)));
    await fsp.rm(path.join(outDir, "audio", "stray.mp3"));

    const tampered = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
    tampered.episodes[0].sourceInputs = { text: "x" };
    await fsp.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(tampered));
    result = await verifyPackage(outDir);
    assert.ok(result.problems.some((problem) => /not allowed: sourceInputs/.test(problem)));
    assert.equal((await verifyPackage(path.join(outDir, "missing"))).ok, false);
  });
});

test("approvals live beside the library by default, follow PUBLICATION_ROOT, and a damaged file is never overwritten", async () => {
  const library = path.join(os.tmpdir(), "x", "runtime", "library");
  assert.equal(resolvePublicationRoot({ libraryRoot: library }), path.join(os.tmpdir(), "x", "runtime", "publication"));
  assert.equal(resolvePublicationRoot({ libraryRoot: library, env: { PUBLICATION_ROOT: " C:\\Temp\\pub " } }), path.resolve("C:\\Temp\\pub"));
  assert.equal(resolvePublicationRoot({ libraryRoot: library, env: { PUBLICATION_ROOT: "  " } }), path.join(os.tmpdir(), "x", "runtime", "publication"));

  await withWorld(async ({ libraryStore, approvalStore }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    await fsp.writeFile(approvalStore.filePath, "{ not json");
    await assert.rejects(() => approvalStore.read(), { code: PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE });
    const row = (await inspectEpisodes({ libraryStore, approvalStore: createApprovalStore({ filePath: path.join(path.dirname(approvalStore.filePath), "other.json") }) })).find((candidate) => candidate.id === id);
    await assert.rejects(() => approvalStore.approve(id, { revision: row.revision, metadata: row.metadata }), { code: PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE });
    assert.equal(fs.readFileSync(approvalStore.filePath, "utf8"), "{ not json", "the damaged file was left as it was");
  });
});

test("the command line lists, approves, exports and verifies, refuses test audio, and uploads nothing", async () => {
  await withWorld(async ({ libraryStore, approvalStore, out }) => {
    const real = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    const mock = (await libraryStore.saveLessonPackage(pkg({ title: "Mock", speech: "mock", generation: "mock" }))).lessonId;
    const lines = [];
    const run = (...argv) => cli.main(argv, { libraryStore, approvalStore, log: (line) => lines.push(line) });

    await withNoNetwork(async () => {
      assert.equal(await run("list"), 0);
      assert.ok(lines.some((line) => line.includes(real) && /eligible, NOT approved/.test(line)));
      assert.ok(lines.some((line) => line.includes(mock) && /test audio, never publishable/.test(line)));

      await assert.rejects(() => run("approve", mock), { code: PUBLICATION_ERROR_CODES.NOT_STUDY_READY });
      await assert.rejects(() => run("export", "--out", out("cli")), { code: PUBLICATION_ERROR_CODES.NOTHING_APPROVED });
    });

    assert.equal(fs.existsSync(out("cli")), false, "nothing is exported before something is approved");
    assert.equal(await run("approve", real, "--note", "ok"), 0);
    assert.equal((await approvalStore.read()).approvals[real].note, "ok");
    assert.equal(await run("export", "--out", out("final")), 0);
    assert.equal(await run("verify", out("final")), 0);
    assert.ok(lines.some((line) => /Nothing was uploaded/.test(line)));
    assert.equal(await run("bogus"), 2);
    assert.equal(await run("export"), 2);
    assert.equal(await run("approve"), 2);
    assert.equal(await run("list", "--what"), 2);
    assert.equal(await run("revoke", real), 0);
  });
});

test("the publication code has no network, upload or credential access at all", () => {
  const root = path.join(__dirname, "..", "..");
  for (const file of ["server/publication/approvalStore.js", "server/publication/publicationPackage.js", "scripts/publication.js"]) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(source, /require\(["']node:(http|https|net|dns|tls|http2)["']\)|require\(["'](http|https|net|dns|tls|axios|node-fetch|@supabase[^"']*)["']\)/, `${file}: no network module`);
    assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|WebSocket/, `${file}: no network call`);
    assert.doesNotMatch(source, /process\.env\.(AZURE|MODEL|SUPABASE|VERCEL|API)|_KEY\b|SECRET|TOKEN/, `${file}: no credentials`);
  }
});

test("overlap with the library is caught even for dot-named children, links and junctions", async () => {
  await withWorld(async ({ base, libraryRoot, libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const before = await snapshot(libraryRoot);

    // A folder whose NAME starts with two dots is still inside the library.
    await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: path.join(libraryRoot, "..out") }), { code: PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT });

    // A junction (no admin rights needed on Windows) that points into the library, and a path below it.
    const junction = path.join(base, "innocent-looking");
    fs.symlinkSync(libraryRoot, junction, "junction");
    for (const target of [junction, path.join(junction, "sub")]) {
      await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: target }), { code: PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT }, target);
    }
    // A link to an empty folder elsewhere is refused too: the package goes into a real folder.
    const elsewhere = path.join(base, "elsewhere");
    fs.mkdirSync(elsewhere);
    const link = path.join(base, "link-to-empty");
    fs.symlinkSync(elsewhere, link, "junction");
    await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: link }), { code: PUBLICATION_ERROR_CODES.UNSAFE_OUTPUT });
    assert.deepEqual(fs.readdirSync(elsewhere), []);

    assert.deepEqual([...await snapshot(libraryRoot)].sort(), [...before].sort(), "the library was never written to");
  });
});

test("verify never builds a path from untrusted manifest text, and checks the type of every field", async () => {
  await withWorld(async ({ base, libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const { outDir } = await exportPackage({ libraryStore, approvalStore, outDir: out("strict") });
    const manifestPath = path.join(outDir, "manifest.json");
    const good = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const verifyWith = async (change) => {
      const copy = JSON.parse(JSON.stringify(good));
      change(copy.episodes[0]);
      await fsp.writeFile(manifestPath, JSON.stringify(copy));
      return verifyPackage(outDir);
    };

    // A file outside the package that a crafted manifest would point at.
    await fsp.writeFile(path.join(base, "outside.mp3"), "outside");
    const traversal = await verifyWith((episode) => {
      episode.id = "..\\..\\outside";
      episode.revision = "x";
      episode.audio.file = "audio/..\\..\\outside-x.mp3";
    });
    assert.equal(traversal.ok, false);
    assert.equal(traversal.problems.some((problem) => /outside/.test(problem) && /missing|differs|SHA/.test(problem)), false, "the outside file was never opened");

    const extraCoverage = await verifyWith((episode) => { episode.coverage.transcript = "secret words"; });
    assert.ok(extraCoverage.problems.some((problem) => /coverage must be exactly/.test(problem)));
    const badTopics = await verifyWith((episode) => { episode.requestedTopicIds = ["mn-25-tara", { note: "x" }]; });
    assert.ok(badTopics.problems.some((problem) => /requestedTopicIds must be a list of topic ids/.test(problem)));
    const badTitle = await verifyWith((episode) => { episode.title = { text: "x" }; });
    assert.ok(badTitle.problems.some((problem) => /title must be text/.test(problem)));

    await fsp.writeFile(manifestPath, JSON.stringify(good));
    assert.equal((await verifyPackage(outDir)).ok, true);
  });
});

test("an approvals file with one unreadable entry stops the tool and is never rewritten", async () => {
  await withWorld(async ({ libraryStore, approvalStore }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const document = JSON.parse(fs.readFileSync(approvalStore.filePath, "utf8"));
    document.approvals["hand-edited"] = { revision: "nope" };
    const edited = JSON.stringify(document);
    await fsp.writeFile(approvalStore.filePath, edited);
    await assert.rejects(() => approvalStore.read(), { code: PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE });
    await assert.rejects(() => approvalStore.revoke(id), { code: PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE });
    assert.equal(fs.readFileSync(approvalStore.filePath, "utf8"), edited, "the file is exactly as the owner left it");
  });
});
// ---------------------------------------------------------------------------------------------
// Hardening pass (PR #40 review): hostile manifests, links, and approval bound to the details.
// ---------------------------------------------------------------------------------------------

// A directory link: a junction on Windows (needs no rights), an ordinary directory symlink elsewhere.
function junction(target, linkPath) {
  fs.symlinkSync(target, linkPath, "junction");
}

// Removes a link itself, never what it points to: the path must really be a link, it is unlinked (never
// rmdir'd or removed recursively, which fails with ENOTDIR on Linux or could descend into the target),
// and the target is checked to be still there afterwards. unlink works on Windows junctions, Linux
// directory symlinks and file symlinks alike.
function removeLink(linkPath, target) {
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, `${linkPath} must be a link before it is removed`);
  fs.unlinkSync(linkPath);
  assert.throws(() => fs.lstatSync(linkPath), { code: "ENOENT" }, "the link is gone");
  assert.equal(fs.existsSync(target), true, "the target of the link was not touched");
}

async function exportedPackage(world, name = "p") {
  const id = (await world.libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
  await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id });
  const result = await exportPackage({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, outDir: world.out(name) });
  return { id, ...result, file: path.join(result.outDir, ...result.manifest.episodes[0].audio.file.split("/")) };
}

const isStructuredFailure = (result) => result && result.ok === false && Array.isArray(result.problems)
  && result.problems.length > 0 && result.problems.every((problem) => typeof problem === "string") && Number.isInteger(result.episodes);

test("malformed or hostile manifest data is always a structured failure, never an exception", async () => {
  await withWorld(async (world) => {
    const { outDir, manifest } = await exportedPackage(world);
    const good = manifest.episodes[0];
    const write = (value) => fsp.writeFile(path.join(outDir, "manifest.json"), typeof value === "string" ? value : JSON.stringify(value));
    const withEpisode = (change) => { const copy = JSON.parse(JSON.stringify(good)); change(copy); return { ...manifest, episodes: [copy] }; };

    const manifests = [
      "null", "42", "\"text\"", "true", "[]", "{}", "[1,2]", "",
      { ...manifest, episodes: null }, { ...manifest, episodes: "x" }, { ...manifest, episodes: {} }, { ...manifest, kind: 5 }, { ...manifest, schemaVersion: "1" },
      { ...manifest, episodes: [null] }, { ...manifest, episodes: [5, "s", true, [], {}, [[]]] },
      withEpisode((e) => { e.audio = null; }), withEpisode((e) => { e.audio = "x"; }), withEpisode((e) => { e.audio = 7; }), withEpisode((e) => { e.audio = []; }),
      withEpisode((e) => { e.coverage = null; }), withEpisode((e) => { e.coverage = "x"; }), withEpisode((e) => { e.coverage = { basis: {}, verified: [] }; }),
      withEpisode((e) => { e.currentTopicIds = null; }), withEpisode((e) => { e.currentTopicIds = "mn-25-tara"; }), withEpisode((e) => { e.requestedTopicIds = [[], {}, null, 5]; }),
      withEpisode((e) => { e.id = {}; }), withEpisode((e) => { e.id = ["a"]; }), withEpisode((e) => { e.id = null; }), withEpisode((e) => { e.revision = { toString: 1 }; }), withEpisode((e) => { e.revision = 5; }),
      withEpisode((e) => { e.title = null; e.goal = {}; e.intent = []; e.lessonNumber = "25"; e.durationSec = "60"; e.createdAt = {}; }),
      withEpisode((e) => { e.audio = { file: {}, contentType: [], bytes: "3", sha256: 1 }; }),
      withEpisode((e) => { e.__proto__ = { x: 1 }; e.constructor = "x"; }),
      JSON.parse('{"schemaVersion":1,"kind":"japanese-shadowing-publication","episodes":[{"__proto__":{"polluted":true}}]}'),
      { ...manifest, episodes: Array.from({ length: 50 }, () => null) }
    ];
    for (const [index, value] of manifests.entries()) {
      await write(value);
      let result;
      await assert.doesNotReject(async () => { result = await verifyPackage(outDir); }, `manifest #${index} must not throw`);
      assert.equal(isStructuredFailure(result), true, `manifest #${index}: ${JSON.stringify(result)}`);
    }
    assert.equal({}.polluted, undefined, "nothing polluted Object.prototype");

    // Not a package at all.
    for (const input of [undefined, null, 42, "", "   ", {}, [], path.join(outDir, "nope"), path.join(outDir, "manifest.json")]) {
      let result;
      await assert.doesNotReject(async () => { result = await verifyPackage(input); });
      assert.equal(isStructuredFailure(result), true, String(input));
    }
    // A manifest that is a folder, and one that is far too large.
    await fsp.rm(path.join(outDir, "manifest.json"));
    await fsp.mkdir(path.join(outDir, "manifest.json"));
    assert.equal(isStructuredFailure(await verifyPackage(outDir)), true);
    await fsp.rmdir(path.join(outDir, "manifest.json"));
    await fsp.writeFile(path.join(outDir, "manifest.json"), Buffer.alloc(5 * 1024 * 1024 + 10, 32));
    assert.match((await verifyPackage(outDir)).problems.join(" "), /unreasonably large/);
    await write(manifest);
    assert.equal((await verifyPackage(outDir)).ok, true, "the untouched package still verifies");
  });
});

test("verification rejects links and junctions in the package and never follows them out of it", async () => {
  await withWorld(async (world) => {
    const base = world.base;
    const { outDir, manifest, file } = await exportedPackage(world);
    const entry = manifest.episodes[0];
    const mp3Name = path.basename(file);

    // A decoy outside the package holding the correct bytes: if it were followed, verification would pass.
    const decoy = path.join(base, "decoy");
    fs.mkdirSync(decoy);
    fs.copyFileSync(file, path.join(decoy, mp3Name));
    const problemsOf = async () => (await verifyPackage(outDir)).problems.join(" | ");

    // 1. audio/ is a junction to the decoy folder.
    fs.renameSync(path.join(outDir, "audio"), path.join(base, "audio-original"));
    junction(decoy, path.join(outDir, "audio"));
    let result = await verifyPackage(outDir);
    assert.equal(result.ok, false);
    assert.match(await problemsOf(), /link/i);
    assert.doesNotMatch(await problemsOf(), /SHA-256|size differs|revision does not match/, "the linked content was never read");
    removeLink(path.join(outDir, "audio"), decoy);
    fs.renameSync(path.join(base, "audio-original"), path.join(outDir, "audio"));
    assert.equal((await verifyPackage(outDir)).ok, true);

    // 2. The MP3 itself is a link (a junction on Windows needs no rights; a file symlink only where allowed).
    assert.equal(fs.lstatSync(file).isFile(), true, "the exported MP3 is a regular file before it is replaced by a link");
    fs.unlinkSync(file);
    junction(decoy, file);
    result = await verifyPackage(outDir);
    assert.equal(result.ok, false);
    assert.match(await problemsOf(), /link/i);
    removeLink(file, decoy);
    try {
      fs.symlinkSync(path.join(decoy, mp3Name), file, "file");
      assert.match(await problemsOf(), /link/i, "a file symlink is rejected too");
      removeLink(file, path.join(decoy, mp3Name));
    } catch (error) {
      if (!error || !["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) throw error; // file symlinks need rights on Windows
    }
    fs.copyFileSync(path.join(decoy, mp3Name), file);
    assert.equal((await verifyPackage(outDir)).ok, true);

    // 3. manifest.json is a link.
    fs.mkdirSync(path.join(base, "m"));
    fs.renameSync(path.join(outDir, "manifest.json"), path.join(base, "m", "manifest.json"));
    junction(path.join(base, "m"), path.join(outDir, "manifest.json"));
    assert.match(await problemsOf(), /manifest\.json is a link/);
    removeLink(path.join(outDir, "manifest.json"), path.join(base, "m"));
    fs.renameSync(path.join(base, "m", "manifest.json"), path.join(outDir, "manifest.json"));

    // 4. An extra link next to the manifest, and an extra link inside audio/.
    junction(decoy, path.join(outDir, "extra"));
    assert.match(await problemsOf(), /Unexpected link in the package: extra/);
    removeLink(path.join(outDir, "extra"), decoy);
    junction(decoy, path.join(outDir, "audio", "stowaway"));
    assert.match(await problemsOf(), /audio\/stowaway is a link/);
    removeLink(path.join(outDir, "audio", "stowaway"), decoy);

    // 5. The package folder itself is a link to a perfectly good package.
    const alias = path.join(base, "alias");
    junction(outDir, alias);
    result = await verifyPackage(alias);
    assert.equal(result.ok, false);
    assert.match(result.problems.join(" "), /package folder is a link/);
    removeLink(alias, outDir);

    assert.equal((await verifyPackage(outDir)).ok, true, "back to a clean package, still valid");
    assert.equal(entry.audio.file.startsWith("audio/"), true);
  });
});

test("an approval covers the exact listener details: a rename or a tag change needs a new approval, private changes do not", async () => {
  await withWorld(async ({ libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    const approved = await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const statusOf = async () => (await inspectEpisodes({ libraryStore, approvalStore })).find((row) => row.id === id);
    assert.equal((await statusOf()).status, STATUS.APPROVED);

    // Things the listener never sees do not matter: favourite, play count.
    await libraryStore.updateLesson(id, { isFavorite: true });
    await libraryStore.incrementLessonPlayCount(id);
    assert.equal((await statusOf()).status, STATUS.APPROVED);

    // The title is part of what was approved.
    await libraryStore.updateLesson(id, { displayName: "A different title" });
    let row = await statusOf();
    assert.deepEqual([row.status, row.changes], [STATUS.NEEDS_REAPPROVAL, ["title"]]);
    await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: out("a") }), { code: PUBLICATION_ERROR_CODES.NOTHING_APPROVED });
    const stale = await exportPackage({ libraryStore, approvalStore, outDir: out("a2"), allowEmpty: true });
    assert.deepEqual(stale.skipped.map((item) => [item.id, item.changes]), [[id, ["title"]]]);
    assert.match(stale.skipped[0].reason, /title/);

    // Renaming it back restores exactly what was approved.
    await libraryStore.updateLesson(id, { displayName: "Real" });
    assert.equal((await statusOf()).status, STATUS.APPROVED);

    // New topic tags with the very same recording: the audio is unchanged, the details are not.
    const otherStudy = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara"] } }, catalog);
    await libraryStore.replaceLessonPackage(id, { ...pkg({ title: "Real" }), study: otherStudy });
    row = await statusOf();
    assert.equal(row.status, STATUS.NEEDS_REAPPROVAL);
    assert.equal(row.revision, approved.revision, "same recording");
    assert.equal(row.changes.includes("audio"), false);
    assert.deepEqual(row.changes.filter((field) => /TopicIds/.test(field)).sort(), ["currentTopicIds", "requestedTopicIds"]);

    // A new decision covers the new details, and the package carries exactly those.
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const result = await exportPackage({ libraryStore, approvalStore, outDir: out("b") });
    assert.deepEqual(result.manifest.episodes[0].requestedTopicIds, ["mn-25-tara"]);
    assert.equal((await verifyPackage(result.outDir)).ok, true);
  });
});

test("the approval record holds only the allow-listed details, and old or tampered records cannot slip through", async () => {
  await withWorld(async ({ libraryStore, approvalStore, out }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real" }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id, note: "listening copy" });
    const text = fs.readFileSync(approvalStore.filePath, "utf8");
    const stored = JSON.parse(text);
    assert.equal(stored.schemaVersion, 2);
    assert.deepEqual(Object.keys(stored.approvals[id].metadata).sort(), [
      "coverage", "createdAt", "currentTopicIds", "durationSec", "goal", "intent", "lessonNumber", "requestedTopicIds", "reviewTopicIds", "title"
    ]);
    for (const forbidden of [TRANSCRIPT_MARKER, SOURCE_MARKER, "req-", "diagnostics", "source-inputs", "playCount", "isFavorite"]) {
      assert.equal(text.includes(forbidden), false, `${forbidden} must not be in approvals.json`);
    }

    // A version 1 record (revision only, from before details were covered) must be approved again.
    const v1 = { schemaVersion: 1, approvals: { [id]: { approvedAt: stored.approvals[id].approvedAt, revision: stored.approvals[id].revision, note: "" } } };
    await fsp.writeFile(approvalStore.filePath, JSON.stringify(v1));
    const row = (await inspectEpisodes({ libraryStore, approvalStore })).find((candidate) => candidate.id === id);
    assert.deepEqual([row.status, row.changes], [STATUS.NEEDS_REAPPROVAL, ["details_not_recorded"]]);
    await assert.rejects(() => exportPackage({ libraryStore, approvalStore, outDir: out("v1") }), { code: PUBLICATION_ERROR_CODES.NOTHING_APPROVED });
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    assert.equal(JSON.parse(fs.readFileSync(approvalStore.filePath, "utf8")).schemaVersion, 2, "approving again upgrades the record");

    // A version 1 entry survives the file being rewritten for another episode: still readable, still needs approving again.
    const second = (await libraryStore.saveLessonPackage(pkg({ title: "Second", audio: AUDIO_B }))).lessonId;
    await fsp.writeFile(approvalStore.filePath, JSON.stringify(v1));
    await approveEpisode({ libraryStore, approvalStore, lessonId: second });
    await approvalStore.revoke("99999999-9999-4999-8999-999999999999");
    const rewritten = await approvalStore.read();
    assert.deepEqual(Object.keys(rewritten.approvals).sort(), [id, second].sort());
    assert.equal(rewritten.approvals[id].metadata, null);
    const rows = await inspectEpisodes({ libraryStore, approvalStore });
    assert.deepEqual(rows.map((candidate) => [candidate.id === id ? "v1" : "new", candidate.status]).sort(), [["new", STATUS.APPROVED], ["v1", STATUS.NEEDS_REAPPROVAL]]);
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });

    // A snapshot with an extra field (somewhere private text could ride along) makes the file unreadable.
    const tampered = JSON.parse(fs.readFileSync(approvalStore.filePath, "utf8"));
    tampered.approvals[id].metadata.transcript = "private words";
    await fsp.writeFile(approvalStore.filePath, JSON.stringify(tampered));
    await assert.rejects(() => approvalStore.read(), { code: PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE });
  });
});

test("the command line shows exactly what an approval covers and why an episode needs approving again", async () => {
  await withWorld(async ({ libraryStore, approvalStore }) => {
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Урок 25" }))).lessonId;
    const lines = [];
    const run = (...argv) => cli.main(argv, { libraryStore, approvalStore, log: (line) => lines.push(line) });
    assert.equal(await run("approve", id), 0);
    assert.ok(lines.some((line) => line.includes("title: Урок 25")));
    assert.ok(lines.some((line) => line.includes("topics: mn-25-tara, mn-25-temo")));
    assert.ok(lines.some((line) => /needs a new approval/.test(line)));

    await libraryStore.updateLesson(id, { displayName: "Новое название" });
    lines.length = 0;
    assert.equal(await run("list"), 0);
    assert.ok(lines.some((line) => line.includes(id) && /CHANGED since approval.*\(title\)/.test(line)), lines.join("\n"));
  });
});
