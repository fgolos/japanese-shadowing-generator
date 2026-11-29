"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const SNAPSHOT_FORMAT_VERSION = 1;
const MANIFEST_FILE = "manifest.json";

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function assertAbsolute(label, value) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be an absolute path.`);
  const resolved = path.resolve(value);
  if (!path.isAbsolute(resolved)) throw new Error(`${label} must be an absolute path.`);
  return resolved;
}

function normalizeRelative(relativePath) {
  return relativePath.split(path.sep).join("/").replace(/^\.\//, "");
}

function overlaps(a, b) {
  const rel = path.relative(path.resolve(a), path.resolve(b));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isNested(a, b) {
  const rel = path.relative(path.resolve(a), path.resolve(b));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function realLocation(target) {
  const tail = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(await fsp.realpath(current), ...tail.reverse());
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

async function assertSafeDestination(destination, sources) {
  const dest = path.resolve(destination);
  const realDest = await realLocation(dest);
  for (const source of sources) {
    if (!source) continue;
    const realSource = await realLocation(source);
    if (overlaps(dest, source) || isNested(source, dest) || isNested(dest, source)
      || overlaps(realDest, realSource) || isNested(realSource, realDest) || isNested(realDest, realSource)) {
      throw new Error(`Destination overlaps a source root: ${source}`);
    }
  }
  try {
    await fsp.lstat(dest);
    throw new Error(`Destination already exists: ${dest}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return dest;
}

async function assertNoReparseOrSpecial(entryPath, stat) {
  if (stat.isSymbolicLink()) throw new Error(`Symlinks and reparse points are rejected: ${entryPath}`);
  if (!stat.isFile() && !stat.isDirectory()) throw new Error(`Special files are rejected: ${entryPath}`);
}

async function inventoryRoot(root, alias, kind, optional = false) {
  let stat;
  try {
    stat = await fsp.lstat(root);
  } catch (error) {
    if (error.code === "ENOENT" && optional) return { alias, kind, exists: false, entries: [] };
    throw new Error(`Cannot inventory ${alias}: ${error.message}`);
  }
  await assertNoReparseOrSpecial(root, stat);
  const entries = [];
  if (kind === "file") {
    if (!stat.isFile()) throw new Error(`${alias} must be a file: ${root}`);
    const data = await fsp.readFile(root);
    entries.push({ alias, relativePath: path.basename(root), size: data.length, sha256: sha256(data) });
  } else {
    if (!stat.isDirectory()) throw new Error(`${alias} must be a directory: ${root}`);
    await walkDirectory(root, root, alias, entries);
  }
  return { alias, kind, exists: true, entries };
}

async function walkDirectory(root, current, alias, entries) {
  const dirEntries = await fsp.readdir(current, { withFileTypes: true });
  dirEntries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of dirEntries) {
    const full = path.join(current, entry.name);
    const stat = await fsp.lstat(full);
    await assertNoReparseOrSpecial(full, stat);
    if (stat.isDirectory()) {
      await walkDirectory(root, full, alias, entries);
    } else {
      const data = await fsp.readFile(full);
      entries.push({
        alias,
        relativePath: normalizeRelative(path.relative(root, full)),
        size: data.length,
        sha256: sha256(data)
      });
    }
  }
}

function assertCaseCollisions(entries) {
  const seen = new Map();
  for (const entry of entries) {
    const key = `${entry.alias}/${entry.relativePath}`.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`Case-collision in snapshot paths: ${seen.get(key)} and ${entry.relativePath}`);
    }
    seen.set(key, `${entry.alias}/${entry.relativePath}`);
  }
}

async function getRepoSha(repoRoot) {
  try {
    const result = await execFileAsync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { windowsHide: true });
    return result.stdout.trim();
  } catch (_error) {
    return null;
  }
}

async function renameWithRetry(source, destination) {
  const delays = [100, 200, 400];
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await fsp.lstat(destination);
      throw new Error(`Snapshot destination appeared during publication: ${destination}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    try {
      await fsp.rename(source, destination);
      return;
    } catch (error) {
      if (attempt === delays.length || !["EPERM", "EBUSY", "ENOTEMPTY"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

async function inventory({ libraryRoot, publicationRoot, studyContextPath, artifactRoot, optionalArtifact = false }) {
  const roots = [];
  roots.push(await inventoryRoot(libraryRoot, "library", "directory"));
  roots.push(await inventoryRoot(publicationRoot, "publication", "directory", true));
  roots.push(await inventoryRoot(studyContextPath, "study-context", "file", true));
  if (artifactRoot) roots.push(await inventoryRoot(artifactRoot, "artifacts", "directory", optionalArtifact));

  const entries = roots.flatMap((root) => root.entries);
  assertCaseCollisions(entries);
  const bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
  return { roots, entries, totals: { files: entries.length, bytes } };
}

async function copyInventoryToSnapshot(inventoryResult, payloadRoot) {
  const sourceByAlias = new Map([
    ["library", { root: inventoryResult.libraryRoot, kind: "directory" }],
    ["publication", { root: inventoryResult.publicationRoot, kind: "directory" }],
    ["study-context", { root: inventoryResult.studyContextPath, kind: "file" }],
    ["artifacts", { root: inventoryResult.artifactRoot, kind: "directory" }]
  ]);
  for (const entry of inventoryResult.entries) {
    const source = sourceByAlias.get(entry.alias);
    if (!source || !source.root) continue;
    const sourcePath = entry.alias === "study-context"
      ? source.root
      : path.join(source.root, ...entry.relativePath.split("/"));
    const destPath = path.join(payloadRoot, entry.alias, ...entry.relativePath.split("/"));
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    await fsp.copyFile(sourcePath, destPath);
  }
}

function fileExistsInEntries(entries, alias, relativePath) {
  return entries.some((entry) => entry.alias === alias && entry.relativePath === relativePath);
}

function readJsonFromEntries(entries, payloadRoot, alias, relativePath) {
  const found = fileExistsInEntries(entries, alias, relativePath);
  if (!found) return null;
  return fsp.readFile(path.join(payloadRoot, alias, ...relativePath.split("/")), "utf8");
}

async function inspectLibraryIntegrity(entries, payloadRoot) {
  const problems = [];
  const exceptions = [];
  const indexText = await readJsonFromEntries(entries, payloadRoot, "library", "index.json");
  if (indexText !== null) {
    try {
      const index = JSON.parse(await indexText);
      if (!index || !Array.isArray(index.lessons)) problems.push("Library index.json is not a valid lesson index.");
    } catch (_error) {
      problems.push("Library index.json is corrupt.");
    }
  }

  const pointerEntries = entries.filter((entry) => entry.alias === "library" && entry.relativePath.endsWith("/package-versions.json"));
  const seenLessonDirs = new Set();
  for (const pointerEntry of pointerEntries) {
    const lessonDir = pointerEntry.relativePath.slice(0, -"/package-versions.json".length);
    seenLessonDirs.add(lessonDir);
    let pointer;
    try {
      pointer = JSON.parse(await fsp.readFile(path.join(payloadRoot, "library", ...pointerEntry.relativePath.split("/")), "utf8"));
    } catch (_error) {
      problems.push(`Corrupt package pointer: ${lessonDir}/package-versions.json`);
      continue;
    }
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    if (!pointer || pointer.schemaVersion !== 1
      || typeof pointer.activeVersionId !== "string"
      || (pointer.activeVersionId !== "initial" && !uuidPattern.test(pointer.activeVersionId))
      || (pointer.previousVersionId !== null && pointer.previousVersionId !== undefined
        && (typeof pointer.previousVersionId !== "string" || !uuidPattern.test(pointer.previousVersionId)))
      || pointer.previousVersionId === pointer.activeVersionId) {
      problems.push(`Invalid package pointer: ${lessonDir}/package-versions.json`);
      continue;
    }
    const activeDir = pointer.activeVersionId === "initial"
      ? lessonDir
      : `${lessonDir}/versions/${pointer.activeVersionId}`;
    const previousDir = pointer.previousVersionId
      ? `${lessonDir}/versions/${pointer.previousVersionId}`
      : null;
    for (const [label, dir] of [["active", activeDir], ["previous", previousDir]]) {
      if (!dir) continue;
      if (!fileExistsInEntries(entries, "library", `${dir}/metadata.json`)) {
        problems.push(`Missing ${label} package metadata: ${dir}/metadata.json`);
      }
      if (!fileExistsInEntries(entries, "library", `${dir}/generation-result.json`)) {
        problems.push(`Missing ${label} package generation result: ${dir}/generation-result.json`);
      }
    }
  }

  for (const entry of entries.filter((e) => e.alias === "library")) {
    const parts = entry.relativePath.split("/");
    if (parts.length === 2 && parts[0] && entry.relativePath.endsWith("/metadata.json")) {
      seenLessonDirs.add(parts[0]);
      if (!fileExistsInEntries(entries, "library", `${parts[0]}/generation-result.json`)) {
        problems.push(`Missing initial package generation result: ${parts[0]}/generation-result.json`);
      }
    }
  }
  return { problems, exceptions, orphanPackages: [], staleApprovals: [] };
}

async function inspectApprovals(entries, payloadRoot) {
  const stale = [];
  const orphaned = [];
  const approvalEntry = entries.find((entry) => entry.alias === "publication" && entry.relativePath === "approvals.json");
  if (!approvalEntry) return { stale, orphaned };
  try {
    const parsed = JSON.parse(await fsp.readFile(path.join(payloadRoot, "publication", "approvals.json"), "utf8"));
    const approvals = parsed && parsed.approvals ? parsed.approvals : {};
    const libraryIds = new Set(entries
      .filter((entry) => entry.alias === "library" && entry.relativePath.endsWith("/metadata.json"))
      .map((entry) => entry.relativePath.split("/")[0]));
    for (const [id, approval] of Object.entries(approvals)) {
      if (!libraryIds.has(id)) orphaned.push(id);
      else stale.push({ id, revision: approval.revision || null });
    }
  } catch (_error) {
    return { stale: [{ id: null, revision: null, corrupt: true }], orphaned };
  }
  return { stale, orphaned };
}

async function createBackup(options) {
  const cfg = options || {};
  if (cfg.confirmedWritersStopped !== true) {
    throw new Error("Backup refused: explicitly confirm that all writers are stopped.");
  }
  const libraryRoot = assertAbsolute("libraryRoot", cfg.libraryRoot);
  const publicationRoot = cfg.publicationRoot ? assertAbsolute("publicationRoot", cfg.publicationRoot) : null;
  const studyContextPath = cfg.studyContextPath ? assertAbsolute("studyContextPath", cfg.studyContextPath) : null;
  const artifactRoot = cfg.artifactRoot ? assertAbsolute("artifactRoot", cfg.artifactRoot) : null;
  const destination = assertAbsolute("destination", cfg.destination);
  const sources = [libraryRoot, publicationRoot, studyContextPath, artifactRoot].filter(Boolean);
  await assertSafeDestination(destination, sources);

  const inventoryOptions = {
    libraryRoot,
    publicationRoot: publicationRoot || path.join(path.dirname(libraryRoot), "publication"),
    studyContextPath: studyContextPath || path.join(path.dirname(libraryRoot), "study-context.json"),
    artifactRoot,
    optionalArtifact: true
  };
  const before = await inventory(inventoryOptions);
  const beforeAgain = await inventory(inventoryOptions);
  if (JSON.stringify(before.entries) !== JSON.stringify(beforeAgain.entries)) {
    throw new Error("Source changed during two-pass inventory; backup aborted.");
  }

  const parent = path.dirname(destination);
  await fsp.mkdir(parent, { recursive: true });
  const stage = path.join(parent, `.${path.basename(destination)}.tmp-${randomUUID()}`);
  await fsp.mkdir(stage, { recursive: true });
  const payloadRoot = path.join(stage, "payload");
  await fsp.mkdir(payloadRoot, { recursive: true });

  try {
    await copyInventoryToSnapshot({
      ...inventoryOptions,
      entries: before.entries
    }, payloadRoot);

    const after = await inventory(inventoryOptions);
    if (JSON.stringify(before.entries) !== JSON.stringify(after.entries)) {
      throw new Error("Source changed during copy; backup aborted.");
    }
    for (const entry of before.entries) {
      const copied = path.join(payloadRoot, entry.alias, ...entry.relativePath.split("/"));
      const data = await fsp.readFile(copied);
      if (data.length !== entry.size || sha256(data) !== entry.sha256) {
        throw new Error(`Copied file failed verification: ${entry.alias}/${entry.relativePath}`);
      }
    }
    assertCaseCollisions(before.entries);

    const manifest = {
      manifestVersion: SNAPSHOT_FORMAT_VERSION,
      snapshotId: randomUUID(),
      createdAtUtc: new Date().toISOString(),
      repoSha: await getRepoSha(cfg.repoRoot || path.resolve(__dirname, "..")),
      formatVersions: {
        snapshot: SNAPSHOT_FORMAT_VERSION,
        library: 1,
        publicationApprovals: 1,
        studyContext: 2,
        sourceInputs: 1
      },
      roots: before.roots.map((root) => ({ alias: root.alias, kind: root.kind, exists: root.exists })),
      totals: before.totals,
      exceptions: before.roots.filter((root) => !root.exists).map((root) => `${root.alias}: absent optional`),
      entries: before.entries
    };
    await fsp.writeFile(path.join(stage, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const verified = await verifySnapshot(stage);
    if (!verified.ok) throw new Error(`Completed snapshot failed verification: ${verified.problems.join("; ")}`);

    await renameWithRetry(stage, destination);
    return { destination, manifest, verified };
  } catch (error) {
    await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function readManifest(snapshotRoot) {
  const manifestPath = path.join(snapshotRoot, MANIFEST_FILE);
  const stat = await fsp.lstat(manifestPath).catch(() => null);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) throw new Error("Snapshot manifest is missing or unsafe.");
  let manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  } catch (_error) {
    throw new Error("Snapshot manifest is corrupt.");
  }
  if (!manifest || manifest.manifestVersion !== SNAPSHOT_FORMAT_VERSION || !Array.isArray(manifest.entries)) {
    throw new Error("Snapshot manifest version or entry list is invalid.");
  }
  if (typeof manifest.snapshotId !== "string" || typeof manifest.createdAtUtc !== "string") {
    throw new Error("Snapshot identity or UTC timestamp is missing.");
  }
  return manifest;
}

function safeRelative(relativePath) {
  if (typeof relativePath !== "string" || !relativePath || path.isAbsolute(relativePath)
    || relativePath.includes("\\") || relativePath.startsWith("/") || relativePath.split("/").includes("..")) {
    throw new Error(`Unsafe snapshot relative path: ${relativePath}`);
  }
  return relativePath;
}

async function verifySnapshot(snapshotRoot) {
  const root = path.resolve(snapshotRoot);
  const problems = [];
  let manifest;
  try {
    manifest = await readManifest(root);
  } catch (error) {
    return { ok: false, problems: [error.message], manifest: null, totals: { files: 0, bytes: 0 } };
  }

  const allowedAliases = new Set(["library", "publication", "study-context", "artifacts"]);
  const seen = new Set();
  let bytes = 0;
  for (const entry of manifest.entries) {
    try {
      const relativePath = safeRelative(entry.relativePath);
      if (!allowedAliases.has(entry.alias) || !/^[0-9]+$/.test(String(entry.size))
        || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        problems.push(`Invalid manifest entry: ${entry.alias}/${entry.relativePath}`);
        continue;
      }
      const key = `${entry.alias}/${relativePath}`;
      if (seen.has(key)) {
        problems.push(`Duplicate manifest entry: ${key}`);
        continue;
      }
      seen.add(key);
      const filePath = path.join(root, "payload", entry.alias, ...relativePath.split("/"));
      const stat = await fsp.lstat(filePath).catch(() => null);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        problems.push(`Missing or unsafe payload file: ${key}`);
        continue;
      }
      const data = await fsp.readFile(filePath);
      if (data.length !== entry.size) problems.push(`Size mismatch: ${key}`);
      if (sha256(data) !== entry.sha256) problems.push(`SHA-256 mismatch: ${key}`);
      bytes += data.length;
    } catch (error) {
      problems.push(error.message);
    }
  }

  const payloadRoot = path.join(root, "payload");
  const payloadStat = await fsp.lstat(payloadRoot).catch(() => null);
  if (!payloadStat || payloadStat.isSymbolicLink() || !payloadStat.isDirectory()) {
    problems.push("Snapshot payload root is missing or unsafe.");
  } else {
    for (const alias of allowedAliases) {
      const aliasDir = path.join(payloadRoot, alias);
      const aliasStat = await fsp.lstat(aliasDir).catch(() => null);
      if (!aliasStat) continue;
      if (aliasStat.isSymbolicLink() || !aliasStat.isDirectory()) {
        problems.push(`Unsafe payload alias directory: ${alias}`);
      }
    }
  }
  async function findActualFiles(current, alias, actual) {
    let dirEntries;
    try {
      dirEntries = await fsp.readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const dirent of dirEntries) {
      const full = path.join(current, dirent.name);
      if (dirent.isSymbolicLink()) problems.push(`Unsafe reparse point in payload: ${full}`);
      else if (dirent.isDirectory()) {
        const stat = await fsp.lstat(full).catch(() => null);
        if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
          problems.push(`Unsafe payload directory: ${full}`);
        } else {
          await findActualFiles(full, alias, actual);
        }
      } else if (dirent.isFile()) {
        const stat = await fsp.lstat(full).catch(() => null);
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
          problems.push(`Unsafe payload file: ${full}`);
        } else {
          actual.push(`${alias}/${normalizeRelative(path.relative(path.join(payloadRoot, alias), full))}`);
        }
      } else {
        problems.push(`Special payload entry rejected: ${full}`);
      }
    }
  }
  const actual = [];
  for (const alias of allowedAliases) await findActualFiles(path.join(payloadRoot, alias), alias, actual);
  for (const key of actual) {
    if (!seen.has(key)) problems.push(`Extra payload file: ${key}`);
  }
  try {
    assertCaseCollisions(manifest.entries);
  } catch (error) {
    problems.push(error.message);
  }

  const integrity = await inspectLibraryIntegrity(manifest.entries, payloadRoot);
  problems.push(...integrity.problems);
  const approval = await inspectApprovals(manifest.entries, payloadRoot);

  return {
    ok: problems.length === 0,
    problems,
    manifest,
    totals: { files: manifest.entries.length, bytes },
    exceptions: manifest.exceptions || [],
    staleApprovals: approval.stale,
    orphanedApprovals: approval.orphaned
  };
}

async function restoreSnapshot(options) {
  const cfg = options || {};
  const snapshotRoot = assertAbsolute("snapshotRoot", cfg.snapshotRoot);
  const targetRoot = assertAbsolute("targetRoot", cfg.targetRoot);
  const originalRoots = [];
  for (const field of ["libraryRoot", "publicationRoot", "studyContextPath", "artifactRoot"]) {
    if (cfg[field]) originalRoots.push(assertAbsolute(field, cfg[field]));
  }
  await assertSafeDestination(targetRoot, [snapshotRoot, ...originalRoots]);
  const verification = await verifySnapshot(snapshotRoot);
  if (!verification.ok) throw new Error(`Restore refused: snapshot verification failed: ${verification.problems.join("; ")}`);
  await fsp.mkdir(path.dirname(targetRoot), { recursive: true });
  await fsp.mkdir(targetRoot, { recursive: false });
  const targetStat = await fsp.lstat(targetRoot);
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
    await fsp.rm(targetRoot, { recursive: true, force: true }).catch(() => {});
    throw new Error("Restore target is not a safe directory.");
  }

  const mapping = [];
  try {
    for (const entry of verification.manifest.entries) {
      const source = path.join(snapshotRoot, "payload", entry.alias, ...entry.relativePath.split("/"));
      const targetAliasDir = path.join(targetRoot, entry.alias);
      const destination = entry.alias === "study-context"
        ? path.join(targetAliasDir, entry.relativePath)
        : path.join(targetAliasDir, ...entry.relativePath.split("/"));
      await fsp.mkdir(targetAliasDir, { recursive: false }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
      const aliasStat = await fsp.lstat(targetAliasDir);
      if (aliasStat.isSymbolicLink() || !aliasStat.isDirectory()) throw new Error(`Unsafe restore alias directory: ${entry.alias}`);
      await fsp.mkdir(path.dirname(destination), { recursive: true });
      const destinationParentStat = await fsp.lstat(path.dirname(destination));
      if (destinationParentStat.isSymbolicLink() || !destinationParentStat.isDirectory()) {
        throw new Error(`Unsafe restore destination: ${entry.alias}/${entry.relativePath}`);
      }
      const data = await fsp.readFile(source);
      try {
        await fsp.lstat(destination);
        throw new Error(`Restore destination already exists: ${entry.alias}/${entry.relativePath}`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await fsp.writeFile(destination, data, { flag: "wx" });
      if (data.length !== entry.size || sha256(data) !== entry.sha256) {
        throw new Error(`Restored file failed hash verification: ${entry.alias}/${entry.relativePath}`);
      }
      mapping.push({ alias: entry.alias, relativePath: entry.relativePath, restoredPath: destination });
    }
  } catch (error) {
    await fsp.rm(targetRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return { targetRoot, verification, mapping };
}

module.exports = {
  SNAPSHOT_FORMAT_VERSION,
  inventory,
  createBackup,
  verifySnapshot,
  restoreSnapshot,
  assertAbsolute
};
