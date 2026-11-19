"use strict";

// Explicit, scoped reset of the OLD local episode library (runtime/library).
//
// This is only ever run by the owner, through scripts/library-reset.js. Nothing in the
// server, the tests or the generation path imports it, so it can never run by itself.
//
// Scope, by construction:
// - The library folder must be `<something>/runtime/library`; anything else is refused.
// - Only recognised library entries are touched: the index file, episode folders named
//   by a UUID, and leftover `.tmp-` staging folders. Everything else in the folder is
//   reported and left alone.
// - Symbolic links and junctions are never followed or deleted through; they are
//   reported and skipped.
// - The plan (what WOULD be deleted) is built first and printed. Deleting needs a
//   separate call with that plan, so a dry run is the default everywhere.
//
// Nothing outside runtime/library is read or written: Study Context, the Minna catalog,
// settings, .env, traces and artifacts are not in scope.

const fsp = require("node:fs/promises");
const path = require("node:path");

const INDEX_FILES = Object.freeze(["index.json", "index.json.tmp"]);
const EPISODE_DIR_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STAGING_DIR_PATTERN = /^\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-\d+)?$/;
const REMOVE_OPTIONS = Object.freeze({ recursive: true, force: true, maxRetries: 4, retryDelay: 100 });

const RESET_ERROR_CODES = Object.freeze({
  UNSAFE_ROOT: "LIBRARY_RESET_UNSAFE_ROOT",
  OUT_OF_SCOPE: "LIBRARY_RESET_OUT_OF_SCOPE"
});

function resetError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Only `<...>/runtime/library` is accepted, and never through a link.
async function assertSafeLibraryRoot(libraryRoot) {
  if (typeof libraryRoot !== "string" || !libraryRoot.trim()) {
    throw resetError(RESET_ERROR_CODES.UNSAFE_ROOT, "A library folder is required.");
  }
  const root = path.resolve(libraryRoot);
  if (path.basename(root) !== "library" || path.basename(path.dirname(root)) !== "runtime") {
    throw resetError(RESET_ERROR_CODES.UNSAFE_ROOT, `Refusing to reset ${root}: only a runtime${path.sep}library folder is allowed.`);
  }
  try {
    const info = await fsp.lstat(root);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw resetError(RESET_ERROR_CODES.UNSAFE_ROOT, `Refusing to reset ${root}: it is a link or not a folder.`);
    }
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { root, exists: false };
    }
    throw error;
  }
  return { root, exists: true };
}

// Files and bytes under a folder, without following links.
async function measureTree(directory) {
  let files = 0;
  let bytes = 0;
  const stack = [directory];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch (_error) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else {
        files += 1;
        try {
          bytes += (await fsp.lstat(full)).size;
        } catch (_error) {
          // vanished while measuring: not worth failing a report
        }
      }
    }
  }
  return { files, bytes };
}

// What a reset would delete. Reads sizes, changes nothing.
// Returns { root, exists, items, skipped, totals }, where an item is
// { name, kind: "index" | "episode" | "staging", path, files, bytes }.
async function planLibraryReset(options) {
  const { root, exists } = await assertSafeLibraryRoot(options && options.libraryRoot);
  const plan = { root, exists, items: [], skipped: [], totals: { items: 0, episodes: 0, files: 0, bytes: 0 } };
  if (!exists) {
    return plan;
  }

  const entries = await fsp.readdir(root, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(root, entry.name);
    if (entry.isSymbolicLink()) {
      plan.skipped.push({ name: entry.name, reason: "link, never followed or deleted" });
    } else if (entry.isFile() && INDEX_FILES.includes(entry.name)) {
      const info = await fsp.lstat(full);
      plan.items.push({ name: entry.name, kind: "index", path: full, files: 1, bytes: info.size });
    } else if (entry.isDirectory() && EPISODE_DIR_PATTERN.test(entry.name)) {
      plan.items.push({ name: entry.name, kind: "episode", path: full, ...(await measureTree(full)) });
    } else if (entry.isDirectory() && STAGING_DIR_PATTERN.test(entry.name)) {
      plan.items.push({ name: entry.name, kind: "staging", path: full, ...(await measureTree(full)) });
    } else {
      plan.skipped.push({ name: entry.name, reason: "not part of the episode library, left alone" });
    }
  }
  // The index goes first: with it gone the library is simply empty, and a reset that is
  // interrupted can be run again to remove the remaining folders.
  plan.items.sort((a, b) => (a.kind === "index" ? -1 : 0) - (b.kind === "index" ? -1 : 0));
  plan.totals = {
    items: plan.items.length,
    episodes: plan.items.filter((item) => item.kind === "episode").length,
    files: plan.items.reduce((sum, item) => sum + item.files, 0),
    bytes: plan.items.reduce((sum, item) => sum + item.bytes, 0)
  };
  return plan;
}

// Delete exactly what `plan` lists, after re-checking each path is still a direct,
// non-link child of the planned library folder. Safe to repeat: a missing item is fine.
async function executeLibraryReset(plan) {
  const { root } = await assertSafeLibraryRoot(plan && plan.root);
  const removed = [];
  for (const item of (plan && plan.items) || []) {
    const resolved = path.resolve(item.path);
    if (path.dirname(resolved) !== root || path.basename(resolved) !== item.name) {
      throw resetError(RESET_ERROR_CODES.OUT_OF_SCOPE, `Refusing to delete ${item.path}: not a direct child of the library.`);
    }
    let info;
    try {
      info = await fsp.lstat(resolved);
    } catch (error) {
      if (error && error.code === "ENOENT") {
        continue;
      }
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw resetError(RESET_ERROR_CODES.OUT_OF_SCOPE, `Refusing to delete ${item.path}: it became a link.`);
    }
    await fsp.rm(resolved, REMOVE_OPTIONS);
    removed.push(item.name);
  }
  return { removed };
}

module.exports = {
  RESET_ERROR_CODES,
  planLibraryReset,
  executeLibraryReset
};
