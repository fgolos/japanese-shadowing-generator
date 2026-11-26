"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { planLibraryReset, executeLibraryReset, RESET_ERROR_CODES } = require("../../server/generation/libraryReset");
const { main } = require("../../scripts/library-reset");

// The explicit reset of the OLD local library. Every test works on a throwaway
// <tmp>/runtime/library; the real runtime folder is never touched.

const EPISODE_A = "11111111-1111-4111-8111-111111111111";
const EPISODE_B = "22222222-2222-4222-8222-222222222222";
const STAGING = ".tmp-33333333-3333-4333-8333-333333333333-1700000000000";

const bases = [];
function makeWorld() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "library-reset-"));
  bases.push(base);
  const runtime = path.join(base, "runtime");
  const library = path.join(runtime, "library");
  const write = (relative, content) => {
    const target = path.join(base, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  write("runtime/library/index.json", "{\"lessons\":[]}");
  write("runtime/library/index.json.tmp", "{}");
  write(`runtime/library/${EPISODE_A}/audio.mp3`, "a".repeat(100));
  write(`runtime/library/${EPISODE_A}/metadata.json`, "{}");
  write(`runtime/library/${EPISODE_A}/versions/v1/audio.mp3`, "b".repeat(50));
  write(`runtime/library/${EPISODE_B}/generation-result.json`, "{}");
  write(`runtime/library/${STAGING}/partial.bin`, "x");
  write("runtime/library/notes.txt", "my own notes");
  write("runtime/library/keep-me/file.txt", "unrelated folder");
  // Things the reset must never reach.
  write("runtime/study-context.json", "{\"currentLesson\":25}");
  write("runtime/artifacts/leftover/a.mp3", "artifact");
  write("runtime/traces/t.json", "{}");
  write(".env", "SECRET=1");
  write("server/data/minna-catalog.json", "{}");
  return { base, library, exists: (relative) => fs.existsSync(path.join(base, relative)) };
}

test.after(() => {
  for (const base of bases) {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("the plan lists exactly the library entries and sizes, and changes nothing", async () => {
  const world = makeWorld();
  const plan = await planLibraryReset({ libraryRoot: world.library });

  assert.deepEqual(plan.items.map((item) => item.name).sort(), [STAGING, EPISODE_A, EPISODE_B, "index.json", "index.json.tmp"].sort());
  assert.equal(plan.items[0].kind, "index", "the index is deleted first");
  assert.equal(plan.items.find((item) => item.name === EPISODE_A).files, 3);
  assert.equal(plan.items.find((item) => item.name === EPISODE_A).bytes, 100 + 2 + 50);
  assert.equal(plan.totals.episodes, 2);
  assert.deepEqual(plan.skipped.map((entry) => entry.name).sort(), ["keep-me", "notes.txt"]);

  // Planning is read-only.
  assert.equal(world.exists(`runtime/library/${EPISODE_A}/audio.mp3`), true);
  assert.equal(world.exists("runtime/library/index.json"), true);
});

test("the command is a dry run by default and prints what would be deleted", async () => {
  const world = makeWorld();
  const lines = [];
  const code = await main([], { libraryRoot: world.library, log: (line) => lines.push(line) });

  assert.equal(code, 0);
  const output = lines.join("\n");
  assert.match(output, /DRY RUN: nothing was deleted/);
  assert.ok(output.includes(EPISODE_A) && output.includes("index.json"));
  assert.match(output, /keep\s+notes\.txt/);
  assert.equal(world.exists(`runtime/library/${EPISODE_A}`), true);
  assert.equal(world.exists("runtime/library/index.json"), true);
});

test("an unknown option never deletes", async () => {
  const world = makeWorld();
  const lines = [];
  assert.equal(await main(["--yes"], { libraryRoot: world.library, log: (line) => lines.push(line) }), 2);
  assert.equal(world.exists(`runtime/library/${EPISODE_A}`), true);
});

test("--confirm removes only the index and episode folders; everything else survives", async () => {
  const world = makeWorld();
  const lines = [];
  assert.equal(await main(["--confirm"], { libraryRoot: world.library, log: (line) => lines.push(line) }), 0);

  for (const gone of ["index.json", "index.json.tmp", EPISODE_A, EPISODE_B, STAGING]) {
    assert.equal(world.exists(`runtime/library/${gone}`), false, gone);
  }
  for (const kept of [
    "runtime/library/notes.txt",
    "runtime/library/keep-me/file.txt",
    "runtime/study-context.json",
    "runtime/artifacts/leftover/a.mp3",
    "runtime/traces/t.json",
    ".env",
    "server/data/minna-catalog.json"
  ]) {
    assert.equal(world.exists(kept), true, kept);
  }
  assert.equal(fs.readFileSync(path.join(world.base, "runtime", "study-context.json"), "utf8"), "{\"currentLesson\":25}");
  assert.equal(world.exists("runtime/library"), true, "the library folder itself stays");
});

test("a repeated reset is harmless, and a missing library is an empty one", async () => {
  const world = makeWorld();
  await executeLibraryReset(await planLibraryReset({ libraryRoot: world.library }));
  const again = await planLibraryReset({ libraryRoot: world.library });
  assert.equal(again.items.length, 0);
  assert.deepEqual(await executeLibraryReset(again), { removed: [] });

  const missing = await planLibraryReset({ libraryRoot: path.join(world.base, "elsewhere", "runtime", "library") });
  assert.deepEqual([missing.exists, missing.items], [false, []]);
  const lines = [];
  assert.equal(await main(["--confirm"], { libraryRoot: world.library, log: (line) => lines.push(line) }), 0);
  assert.match(lines.join("\n"), /Nothing to delete/);
});

test("only a runtime/library folder is accepted, never a parent, a sibling or a plain folder", async () => {
  const world = makeWorld();
  for (const unsafe of [
    world.base,
    path.join(world.base, "runtime"),
    path.join(world.base, "runtime", "artifacts"),
    path.join(world.base, "server"),
    path.join(world.base, "library"),
    path.parse(world.base).root,
    "",
    undefined
  ]) {
    await assert.rejects(
      () => planLibraryReset({ libraryRoot: unsafe }),
      (error) => error.code === RESET_ERROR_CODES.UNSAFE_ROOT,
      String(unsafe)
    );
  }
  assert.equal(world.exists(`runtime/library/${EPISODE_A}`), true);
});

test("a crafted plan cannot reach outside the library", async () => {
  const world = makeWorld();
  const plan = await planLibraryReset({ libraryRoot: world.library });
  for (const evil of [
    { name: "study-context.json", kind: "index", path: path.join(world.base, "runtime", "study-context.json") },
    { name: EPISODE_A, kind: "episode", path: path.join(world.library, "..", "artifacts") },
    { name: "..", kind: "episode", path: path.join(world.library, "..") },
    { name: "x", kind: "episode", path: path.join(world.library, "keep-me", "file.txt") }
  ]) {
    await assert.rejects(
      () => executeLibraryReset({ ...plan, items: [evil] }),
      (error) => error.code === RESET_ERROR_CODES.OUT_OF_SCOPE,
      evil.path
    );
  }
  assert.equal(world.exists("runtime/study-context.json"), true);
  assert.equal(world.exists("runtime/artifacts/leftover/a.mp3"), true);
});

test("links are never followed: a linked library is refused and a linked episode folder is skipped with its target intact", async (t) => {
  const world = makeWorld();
  const outside = path.join(world.base, "precious");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "do not delete");

  const linkedEpisode = path.join(world.library, "44444444-4444-4444-8444-444444444444");
  try {
    fs.symlinkSync(outside, linkedEpisode, "junction");
  } catch (_error) {
    t.skip("this machine cannot create directory links");
    return;
  }
  const plan = await planLibraryReset({ libraryRoot: world.library });
  assert.ok(plan.skipped.some((entry) => entry.name === "44444444-4444-4444-8444-444444444444" && /link/.test(entry.reason)));
  assert.ok(!plan.items.some((item) => item.name === "44444444-4444-4444-8444-444444444444"));
  await executeLibraryReset(plan);
  assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "do not delete");

  // A library folder that is itself a link is refused outright.
  const realRuntime = path.join(world.base, "linked", "runtime");
  fs.mkdirSync(realRuntime, { recursive: true });
  fs.symlinkSync(path.join(world.base, "runtime", "library"), path.join(realRuntime, "library"), "junction");
  await assert.rejects(
    () => planLibraryReset({ libraryRoot: path.join(realRuntime, "library") }),
    (error) => error.code === RESET_ERROR_CODES.UNSAFE_ROOT
  );
});

test("nothing in the server or the generation path can run the reset", () => {
  const root = path.join(__dirname, "..", "..");
  const offenders = [];
  const scan = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        scan(full);
      } else if (entry.name.endsWith(".js") && entry.name !== "libraryReset.js" && /libraryReset|library-reset/.test(fs.readFileSync(full, "utf8"))) {
        offenders.push(path.relative(root, full));
      }
    }
  };
  scan(path.join(root, "server"));
  scan(path.join(root, "learning-app", "scripts"));
  assert.deepEqual(offenders, []);

  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(manifest.scripts["library:reset"], "node scripts/library-reset.js");
  for (const name of ["start", "dev", "test", "test:m1", "test:m2", "test:eval", "pretest", "prestart", "predev"]) {
    assert.ok(!String(manifest.scripts[name] || "").includes("library:reset"), `${name} must not run the reset`);
  }
});
