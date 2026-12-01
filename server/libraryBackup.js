"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const {
  createLibraryStore,
  SOURCE_INPUTS_SCHEMA_VERSION,
  PACKAGE_VERSIONS_SCHEMA_VERSION
} = require("./generation/libraryStore");
const { createStudyContextStore, STUDY_CONTEXT_SCHEMA_VERSION } = require("./studyContextStore");
const { createApprovalStore, APPROVALS_SCHEMA_VERSION } = require("./publication/approvalStore");
const { inspectEpisodes, STATUS } = require("./publication/publicationPackage");

const execFileAsync = promisify(execFile);
const SNAPSHOT_FORMAT_VERSION = 2;
const MANIFEST_FILE = "manifest.json";

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function hashPath(filePath) {
  return sha256(await fsp.readFile(filePath));
}

async function lstatIfPresent(target) {
  try {
    return await fsp.lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function readCatalogVersion(repoRoot) {
  const catalog = JSON.parse(await fsp.readFile(path.join(repoRoot, "server", "data", "minna-catalog.json"), "utf8"));
  if (typeof catalog.catalogVersion !== "string" || !catalog.catalogVersion.trim()) {
    throw new Error("Minna catalog is missing its version.");
  }
  return catalog.catalogVersion;
}

function assertAbsolute(label, value) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`${label} must be an absolute path.`);
  }
  if (process.platform === "win32") {
    const windowsUncRoot = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(value);
    const windowsDriveRoot = /^[a-z]:[\\/]/i.test(value);
    if (/^(?:\\\\[?.]\\|\/\/[?.]\/)/i.test(value)
      || !path.win32.isAbsolute(value)
      || (!windowsDriveRoot && !windowsUncRoot)) {
      throw new Error(`${label} must be a drive-rooted or UNC absolute path, not a root-relative or device path.`);
    }
  } else if (!path.isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path.`);
  }
  return path.normalize(value);
}

function assertSafePathComponents(label, value) {
  const resolved = path.resolve(value);
  const parsed = path.parse(resolved);
  const relative = path.relative(parsed.root, resolved);
  for (const component of relative.split(path.sep).filter(Boolean)) {
    assertSafeComponent(component, `${label}: ${value}`);
  }
}

function normalizeRelative(relativePath) {
  return relativePath.split(path.sep).join("/").replace(/^\.\//, "");
}

function overlaps(a, b) {
  const parent = path.resolve(a);
  const child = path.resolve(b);
  const rel = path.relative(parent.toLowerCase(), child.toLowerCase());
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function isNested(a, b) {
  const rel = path.relative(path.resolve(a).toLowerCase(), path.resolve(b).toLowerCase());
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const SENSITIVE_NAME = /^(?:\.env(?:\..*)?|credentials?(?:\..*)?|secrets?(?:\..*)?|.*(?:auth[-_.]?session|access[-_.]?token|refresh[-_.]?token).*)$/i;

function assertSafeComponent(component, fullPath) {
  if (!component || component === "." || component === ".." || /[<>:"|?*\u0000-\u001f]/.test(component)
    || /[. ]$/.test(component) || RESERVED_WINDOWS_NAMES.test(component) || SENSITIVE_NAME.test(component)) {
    throw new Error(`Unsafe or sensitive path component rejected without reading it: ${fullPath}`);
  }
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
  assertSafePathComponents("destination", dest);
  await assertNoReparseAncestors(path.dirname(dest));
  const realDest = await realLocation(dest);
  for (const source of sources) {
    if (!source) continue;
    assertSafePathComponents("source", source);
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

async function assertSourcesOutsideRepository(sources, repoRoot) {
  const resolvedRepo = path.resolve(repoRoot);
  const realRepo = await realLocation(resolvedRepo);
  for (const source of sources) {
    if (!source) continue;
    assertSafePathComponents("source", source);
    const resolvedSource = path.resolve(source);
    const realSource = await realLocation(resolvedSource);
    if (overlaps(resolvedSource, resolvedRepo) || overlaps(resolvedRepo, resolvedSource)
      || overlaps(realSource, realRepo) || overlaps(realRepo, realSource)) {
      throw new Error(`Repository and source roots must be disjoint: ${source}`);
    }
  }
}

async function assertNoReparseOrSpecial(entryPath, stat) {
  if (stat.isSymbolicLink()) throw new Error(`Symlinks and reparse points are rejected: ${entryPath}`);
  if (!stat.isFile() && !stat.isDirectory()) throw new Error(`Special files are rejected: ${entryPath}`);
}

async function assertNoReparseAncestors(target) {
  let current = path.resolve(target);
  const resolvedTarget = current;
  for (;;) {
    let stat;
    try {
      stat = await fsp.lstat(current);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (stat) {
      if (stat.isSymbolicLink()) throw new Error(`Reparse point in path ancestors: ${current}`);
      if (current !== resolvedTarget && !stat.isDirectory()) throw new Error(`Non-directory path ancestor: ${current}`);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function inventoryRoot(root, alias, kind, optional = false) {
  assertSafePathComponents(alias, root);
  await assertNoReparseAncestors(root);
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
    if (stat.nlink > 1) throw new Error(`Hard-linked files are rejected: ${root}`);
    const data = await fsp.readFile(root);
    entries.push({ alias, relativePath: path.basename(root), fileType: "file", size: data.length, sha256: sha256(data) });
  } else {
    if (!stat.isDirectory()) throw new Error(`${alias} must be a directory: ${root}`);
    await walkDirectory(root, root, alias, entries);
  }
  return { alias, kind, exists: true, entries };
}

async function inventoryArtifactsOnly(root) {
  const result = await inventoryRootMetadata(root);
  return { alias: "artifacts", kind: "directory", exists: result.exists, excluded: true, totals: result.totals, entries: [] };
}

async function inventoryRootMetadata(root) {
  const files = [];
  assertSafePathComponents("artifacts", root);
  await assertNoReparseAncestors(root);
  let rootStat;
  try {
    rootStat = await fsp.lstat(root);
  } catch (error) {
    if (error.code === "ENOENT") return { exists: false, totals: { files: 0, bytes: 0 } };
    throw error;
  }
  await assertNoReparseOrSpecial(root, rootStat);
  if (!rootStat.isDirectory()) throw new Error(`artifacts must be a directory: ${root}`);
  async function visit(current) {
    const children = await fsp.readdir(current, { withFileTypes: true });
    const names = new Set();
    for (const child of children) {
      assertSafeComponent(child.name, path.join(current, child.name));
      const folded = child.name.toLowerCase();
      if (names.has(folded)) throw new Error(`Case-colliding artifact entries rejected: ${path.join(current, child.name)}`);
      names.add(folded);
      const full = path.join(current, child.name);
      const stat = await fsp.lstat(full);
      await assertNoReparseOrSpecial(full, stat);
      if (stat.isDirectory()) await visit(full);
      else {
        if (stat.nlink > 1) throw new Error(`Hard-linked artifact rejected: ${full}`);
        files.push(stat.size);
      }
    }
  }
  await visit(root);
  return { exists: true, totals: { files: files.length, bytes: files.reduce((sum, size) => sum + size, 0) } };
}

async function walkDirectory(root, current, alias, entries) {
  const dirEntries = await fsp.readdir(current, { withFileTypes: true });
  dirEntries.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const siblingNames = new Set();
  for (const entry of dirEntries) {
    const full = path.join(current, entry.name);
    assertSafeComponent(entry.name, full);
    const foldedName = entry.name.toLowerCase();
    if (siblingNames.has(foldedName)) throw new Error(`Case-colliding directory entries rejected: ${full}`);
    siblingNames.add(foldedName);
    const stat = await fsp.lstat(full);
    await assertNoReparseOrSpecial(full, stat);
    if (stat.isFile() && stat.nlink > 1) throw new Error(`Hard-linked files are rejected: ${full}`);
    if (stat.isDirectory()) {
      await walkDirectory(root, full, alias, entries);
    } else {
      const data = await fsp.readFile(full);
      entries.push({
        alias,
        relativePath: normalizeRelative(path.relative(root, full)),
        fileType: "file",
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
  const result = await execFileAsync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { windowsHide: true });
  const sha = result.stdout.trim();
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(sha)) {
    throw new Error("Cannot record a valid repository commit for backup provenance.");
  }
  return sha;
}

async function removeOwnedDirectory(directory, expectedStat) {
  let currentStat;
  try {
    currentStat = await fsp.lstat(directory);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (!expectedStat || currentStat.isSymbolicLink() || !currentStat.isDirectory()
    || currentStat.dev !== expectedStat.dev || currentStat.ino !== expectedStat.ino) {
    throw new Error(`Not removing a staging path that is no longer owned by this operation: ${directory}`);
  }
  await fsp.rm(directory, { recursive: true, force: true });
}

function appendCleanupFailures(error, cleanupFailures) {
  if (cleanupFailures.length > 0) {
    error.message = `${error.message}; cleanup also failed: ${cleanupFailures.map((failure) => failure.message).join("; ")}`;
  }
  throw error;
}

async function renameWithRetry(source, destination) {
  const delays = [100, 200, 400];
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await fsp.lstat(destination);
      throw new Error(`Destination appeared during publication: ${destination}`);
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

function buildExceptions(roots, semanticSummary) {
  const exceptions = [
    ...roots.filter((root) => !root.exists).map((root) => `${root.alias}: absent optional`),
    ...semanticSummary.library.orphanPackages.map((id) => `library: orphan package ${id}`),
    ...semanticSummary.library.unreferencedVersions.map((id) => `library: unreferenced version ${id} preserved`),
    ...semanticSummary.library.legacyIndexRows.map((row) =>
      `library: legacy index row ${row.lessonId} missing ${row.missingFields.join(", ")}`),
    ...semanticSummary.library.unknownEntries.map((name) => `library: unknown root entry ${name} preserved`),
    ...semanticSummary.approvals.stale.map((entry) => `publication: stale approval ${entry.id}`),
    ...semanticSummary.approvals.orphaned.map((id) => `publication: orphan approval ${id}`)
  ];
  if (roots.some((root) => root.alias === "artifacts" && root.exists && root.excluded)) {
    exceptions.push("artifacts: TTL staging inventoried but excluded");
  }
  if (roots.some((root) => root.alias === "study-context-corrupt" && root.exists)) {
    exceptions.push("study-context-corrupt: preserved for manual recovery");
  }
  return exceptions;
}

async function inventory({
  libraryRoot,
  publicationRoot,
  studyContextPath,
  studyContextBackupPath,
  studyContextCorruptPath,
  artifactRoot,
  includeArtifacts = false,
  repoRoot
}) {
  if (!libraryRoot || !publicationRoot || !studyContextPath) {
    throw new Error("Inventory requires explicit library, publication and study-context roots.");
  }
  const resolvedLibraryRoot = assertAbsolute("libraryRoot", libraryRoot);
  const resolvedPublicationRoot = assertAbsolute("publicationRoot", publicationRoot);
  const resolvedStudyContextPath = assertAbsolute("studyContextPath", studyContextPath);
  const resolvedStudyContextBackupPath = studyContextBackupPath
    ? assertAbsolute("studyContextBackupPath", studyContextBackupPath)
    : path.join(path.dirname(resolvedStudyContextPath), "study-context.v1.backup.json");
  const resolvedStudyContextCorruptPath = studyContextCorruptPath
    ? assertAbsolute("studyContextCorruptPath", studyContextCorruptPath)
    : path.join(path.dirname(resolvedStudyContextPath), "study-context.corrupt.json");
  const resolvedArtifactRoot = artifactRoot ? assertAbsolute("artifactRoot", artifactRoot) : null;
  const resolvedRepoRoot = assertAbsolute("repoRoot", repoRoot || path.resolve(__dirname, ".."));
  await assertSourcesOutsideRepository([
    resolvedLibraryRoot,
    resolvedPublicationRoot,
    resolvedStudyContextPath,
    resolvedStudyContextBackupPath,
    resolvedStudyContextCorruptPath,
    resolvedArtifactRoot
  ], resolvedRepoRoot);

  const roots = [];
  roots.push(await inventoryRoot(resolvedLibraryRoot, "library", "directory"));
  roots.push(await inventoryRoot(resolvedPublicationRoot, "publication", "directory", true));
  roots.push(await inventoryRoot(resolvedStudyContextPath, "study-context", "file", true));
  roots.push(await inventoryRoot(resolvedStudyContextBackupPath, "study-context-v1-backup", "file", true));
  roots.push(await inventoryRoot(resolvedStudyContextCorruptPath, "study-context-corrupt", "file", true));
  if (resolvedArtifactRoot) {
    roots.push(includeArtifacts
      ? await inventoryRoot(resolvedArtifactRoot, "artifacts", "directory")
      : await inventoryArtifactsOnly(resolvedArtifactRoot));
  }

  const entries = roots.flatMap((root) => root.entries);
  assertCaseCollisions(entries);
  const bytes = roots.reduce((sum, root) => sum + (root.totals ? root.totals.bytes : root.entries.reduce((subtotal, entry) => subtotal + entry.size, 0)), 0);
  const files = roots.reduce((sum, root) => sum + (root.totals ? root.totals.files : root.entries.length), 0);
  return { roots, entries, totals: { files, bytes } };
}

async function copyInventoryToSnapshot(inventoryResult, payloadRoot) {
  for (const root of inventoryResult.roots) {
    if (root.exists && !root.excluded) await fsp.mkdir(path.join(payloadRoot, root.alias), { recursive: false });
  }
  const sourceByAlias = new Map([
    ["library", { root: inventoryResult.libraryRoot, kind: "directory" }],
    ["publication", { root: inventoryResult.publicationRoot, kind: "directory" }],
    ["study-context", { root: inventoryResult.studyContextPath, kind: "file" }],
    ["study-context-v1-backup", { root: inventoryResult.studyContextBackupPath, kind: "file" }],
    ["study-context-corrupt", { root: inventoryResult.studyContextCorruptPath, kind: "file" }],
    ["artifacts", { root: inventoryResult.artifactRoot, kind: "directory" }]
  ]);
  for (const entry of inventoryResult.entries) {
    const source = sourceByAlias.get(entry.alias);
    if (!source || !source.root) continue;
    const sourcePath = entry.alias.startsWith("study-context")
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

async function inspectLibraryIntegrity(payloadRoot) {
  const libraryRoot = payloadRoot;
  const store = createLibraryStore({ libraryRoot });
  const integrity = await store.inspectLibraryForBackup();
  return {
    ...integrity,
    libraryStore: store,
    problems: []
  };
}

async function inspectApprovals(publicationRoot, integrity) {
  const filePath = path.join(publicationRoot, "approvals.json");
  const approvalStore = createApprovalStore({ filePath });
  const { approvals, schemaVersion } = await approvalStore.read();
  const rawDocument = JSON.parse(await fsp.readFile(filePath, "utf8").catch((error) => {
    if (error.code === "ENOENT") return JSON.stringify({ schemaVersion: APPROVALS_SCHEMA_VERSION });
    throw error;
  }));
  const activeEntries = integrity.indexEntries.filter((entry) => !entry.deletedAt);
  const rows = await inspectEpisodes({
    libraryStore: {
      listLessons: async () => activeEntries,
      getLessonAudioFile: (lessonId) => integrity.libraryStore.getLessonAudioFile(lessonId)
    },
    approvalStore
  });
  const stale = rows
    .filter((row) => row.status === STATUS.NEEDS_REAPPROVAL)
    .map((row) => ({ id: row.id, changes: row.changes }));
  const libraryIds = new Set(integrity.indexEntries.map((entry) => entry.lessonId));
  const orphaned = Object.keys(approvals).filter((id) => !libraryIds.has(id)).sort();
  return {
    stale,
    orphaned,
    count: Object.keys(approvals).length,
    schemaVersion: rawDocument.schemaVersion || schemaVersion
  };
}

async function inspectRootSetSemantics({ libraryRoot, publicationRoot, studyContextPath, studyContextBackupPath }) {
  const integrity = await inspectLibraryIntegrity(libraryRoot);
  const approvals = await inspectApprovals(publicationRoot, integrity);
  let studyContext = { status: "absent optional", schemaVersion: null };
  if (studyContextPath) {
    const savedContext = JSON.parse(await fsp.readFile(studyContextPath, "utf8"));
    await createStudyContextStore({ filePath: studyContextPath }).read();
    studyContext = { status: "valid", schemaVersion: savedContext.schemaVersion };
  }
  if (studyContextBackupPath) {
    await createStudyContextStore({ filePath: studyContextBackupPath }).read();
  }
  return {
    library: {
      indexPresent: integrity.indexPresent,
      episodes: integrity.lessonCount,
      activePackages: integrity.lessons.length,
      previousPackages: integrity.lessons.reduce((sum, lesson) => sum + (lesson.previousVersionId === null ? 0 : 1), 0),
      orphanPackages: integrity.orphanPackages,
      unreferencedVersions: integrity.unreferencedVersions,
      legacyIndexRows: integrity.legacyIndexRows,
      unknownEntries: integrity.unknownEntries,
      versions: integrity.lessons.map((lesson) => ({
        lessonId: lesson.lessonId,
        activeVersionId: lesson.activeVersionId,
        previousVersionId: lesson.previousVersionId
      }))
    },
    approvals,
    studyContext
  };
}

async function inspectPayloadSemantics(payloadRoot, roots) {
  const libraryRootSummary = roots.find((root) => root.alias === "library");
  if (!libraryRootSummary || !libraryRootSummary.exists) throw new Error("Required library root is absent.");
  const getFilePath = (alias) => {
    const rootInfo = roots.find((root) => root.alias === alias);
    if (!rootInfo || !rootInfo.exists) return null;
    const dir = path.join(payloadRoot, alias);
    return fsp.readdir(dir, { withFileTypes: true }).then((children) => {
      if (children.length !== 1 || !children[0].isFile()) throw new Error(`${alias} root must contain exactly one file.`);
      return path.join(dir, children[0].name);
    });
  };
  return inspectRootSetSemantics({
    libraryRoot: path.join(payloadRoot, "library"),
    publicationRoot: path.join(payloadRoot, "publication"),
    studyContextPath: await getFilePath("study-context"),
    studyContextBackupPath: await getFilePath("study-context-v1-backup")
  });
}

async function createBackup(options) {
  const cfg = options || {};
  if (cfg.confirmedWritersStopped !== true) {
    throw new Error("Backup refused: explicitly confirm that all writers are stopped.");
  }
  const libraryRoot = assertAbsolute("libraryRoot", cfg.libraryRoot);
  const publicationRoot = cfg.publicationRoot ? assertAbsolute("publicationRoot", cfg.publicationRoot) : null;
  const studyContextPath = cfg.studyContextPath ? assertAbsolute("studyContextPath", cfg.studyContextPath) : null;
  const studyContextBackupPath = cfg.studyContextBackupPath
    ? assertAbsolute("studyContextBackupPath", cfg.studyContextBackupPath)
    : (studyContextPath ? path.join(path.dirname(studyContextPath), "study-context.v1.backup.json") : null);
  const studyContextCorruptPath = cfg.studyContextCorruptPath
    ? assertAbsolute("studyContextCorruptPath", cfg.studyContextCorruptPath)
    : (studyContextPath ? path.join(path.dirname(studyContextPath), "study-context.corrupt.json") : null);
  const artifactRoot = cfg.artifactRoot ? assertAbsolute("artifactRoot", cfg.artifactRoot) : null;
  const destination = assertAbsolute("destination", cfg.destination);
  if (!publicationRoot || !studyContextPath) {
    throw new Error("publicationRoot and studyContextPath must be explicitly supplied; use their intended paths even when the optional data is absent.");
  }
  const repoRoot = assertAbsolute("repoRoot", cfg.repoRoot || path.resolve(__dirname, ".."));
  const sources = [libraryRoot, publicationRoot, studyContextPath, studyContextBackupPath, studyContextCorruptPath, artifactRoot].filter(Boolean);
  await assertSourcesOutsideRepository(sources, repoRoot);
  await assertSafeDestination(destination, [...sources, repoRoot]);
  for (let i = 0; i < sources.length; i += 1) {
    for (let j = i + 1; j < sources.length; j += 1) {
      const realA = await realLocation(sources[i]);
      const realB = await realLocation(sources[j]);
      if (overlaps(sources[i], sources[j]) || isNested(sources[i], sources[j]) || isNested(sources[j], sources[i])
        || overlaps(realA, realB) || isNested(realA, realB) || isNested(realB, realA)) {
        throw new Error("Source roots overlap; provide distinct library, publication, study-context and optional artifact roots.");
      }
    }
  }

  const inventoryOptions = {
    libraryRoot,
    publicationRoot,
    studyContextPath,
    studyContextBackupPath,
    studyContextCorruptPath,
    artifactRoot,
    includeArtifacts: cfg.includeArtifacts === true,
    repoRoot
  };
  const before = await inventory(inventoryOptions);
  const sourceSemanticOptions = {
    libraryRoot,
    publicationRoot,
    studyContextPath: before.roots.find((root) => root.alias === "study-context").exists ? studyContextPath : null,
    studyContextBackupPath: before.roots.find((root) => root.alias === "study-context-v1-backup").exists
      ? studyContextBackupPath
      : null
  };
  const semanticBefore = await inspectRootSetSemantics(sourceSemanticOptions);
  const beforeAgain = await inventory(inventoryOptions);
  const semanticAgain = await inspectRootSetSemantics(sourceSemanticOptions);
  if (JSON.stringify(before.entries) !== JSON.stringify(beforeAgain.entries)
    || JSON.stringify(before.roots.map(({ entries, ...root }) => root)) !== JSON.stringify(beforeAgain.roots.map(({ entries, ...root }) => root))
    || JSON.stringify(semanticBefore) !== JSON.stringify(semanticAgain)) {
    throw new Error("Source changed during two-pass inventory; backup aborted.");
  }

  const parent = path.dirname(destination);
  await fsp.mkdir(parent, { recursive: true });
  const stage = path.join(parent, `.${path.basename(destination)}.tmp-${randomUUID()}`);
  await fsp.mkdir(stage, { recursive: false });
  const stageStat = await fsp.lstat(stage);
  const payloadRoot = path.join(stage, "payload");

  try {
    await fsp.mkdir(payloadRoot, { recursive: false });
    await copyInventoryToSnapshot({
      ...inventoryOptions,
      roots: before.roots,
      entries: before.entries
    }, payloadRoot);

    const after = await inventory(inventoryOptions);
    const semanticAfter = await inspectRootSetSemantics(sourceSemanticOptions);
    if (JSON.stringify(before.entries) !== JSON.stringify(after.entries)
      || JSON.stringify(before.roots.map(({ entries, ...root }) => root)) !== JSON.stringify(after.roots.map(({ entries, ...root }) => root))
      || JSON.stringify(semanticBefore) !== JSON.stringify(semanticAfter)) {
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

    const rootSummaries = before.roots.map((root) => ({
      alias: root.alias,
      kind: root.kind,
      exists: root.exists,
      excluded: root.excluded === true,
      totals: root.totals || { files: root.entries.length, bytes: root.entries.reduce((sum, entry) => sum + entry.size, 0) }
    }));
    const semanticSummary = await inspectPayloadSemantics(payloadRoot, rootSummaries);
    const exceptions = buildExceptions(rootSummaries, semanticSummary);
    const manifest = {
      manifestVersion: SNAPSHOT_FORMAT_VERSION,
      snapshotId: randomUUID(),
      createdAtUtc: new Date().toISOString(),
      repoSha: await getRepoSha(repoRoot),
      catalogSha256: await hashPath(path.join(repoRoot, "server", "data", "minna-catalog.json")),
      catalogVersion: await readCatalogVersion(repoRoot),
      formatVersions: {
        snapshot: SNAPSHOT_FORMAT_VERSION,
        packageVersions: PACKAGE_VERSIONS_SCHEMA_VERSION,
        publicationApprovals: semanticSummary.approvals.schemaVersion,
        studyContext: semanticSummary.studyContext.schemaVersion || STUDY_CONTEXT_SCHEMA_VERSION,
        sourceInputs: SOURCE_INPUTS_SCHEMA_VERSION
      },
      roots: rootSummaries,
      totals: {
        files: before.entries.length,
        bytes: before.entries.reduce((sum, entry) => sum + entry.size, 0)
      },
      inventoryTotals: before.totals,
      exceptions,
      semanticSummary,
      entries: before.entries
    };
    await fsp.writeFile(path.join(stage, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const verified = await verifySnapshot(stage);
    if (!verified.ok) throw new Error(`Completed snapshot failed verification: ${verified.problems.join("; ")}`);

    await renameWithRetry(stage, destination);
    return { destination, manifest, verified };
  } catch (error) {
    const cleanupFailures = [];
    try {
      await removeOwnedDirectory(stage, stageStat);
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError);
    }
    appendCleanupFailures(error, cleanupFailures);
  }
}

async function readManifest(snapshotRoot) {
  const manifestPath = path.join(snapshotRoot, MANIFEST_FILE);
  const stat = await lstatIfPresent(manifestPath);
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) throw new Error("Snapshot manifest is missing or unsafe.");
  let manifest;
  let raw;
  try {
    raw = await fsp.readFile(manifestPath, "utf8");
    manifest = JSON.parse(raw);
  } catch (_error) {
    throw new Error("Snapshot manifest is corrupt.");
  }
  return { manifest, raw };
}

function safeRelative(relativePath) {
  if (typeof relativePath !== "string" || !relativePath || path.isAbsolute(relativePath)
    || relativePath.includes("\\") || relativePath.startsWith("/")
    || relativePath.split("/").some((component) => {
      try {
        assertSafeComponent(component, relativePath);
        return false;
      } catch (_error) {
        return true;
      }
    })) {
    throw new Error(`Unsafe snapshot relative path: ${relativePath}`);
  }
  return relativePath;
}

async function verifySnapshot(snapshotRoot) {
  const problems = [];
  let root;
  try {
    root = assertAbsolute("snapshotRoot", snapshotRoot);
    await assertNoReparseAncestors(root);
    const rootStat = await fsp.lstat(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("Snapshot root is missing or unsafe.");
    const rootEntries = await fsp.readdir(root);
    if (rootEntries.length !== 2 || !rootEntries.includes(MANIFEST_FILE) || !rootEntries.includes("payload")) {
      throw new Error("Snapshot root must contain exactly manifest.json and payload.");
    }
  } catch (error) {
    return { ok: false, problems: [error.message], manifest: null, totals: { files: 0, bytes: 0 } };
  }

  let manifest;
  let rawManifest;
  try {
    const loaded = await readManifest(root);
    manifest = loaded.manifest;
    rawManifest = loaded.raw;
  } catch (error) {
    return { ok: false, problems: [error.message], manifest: null, totals: { files: 0, bytes: 0 } };
  }

  const allowedAliases = new Set([
    "library", "publication", "study-context", "study-context-v1-backup",
    "study-context-corrupt", "artifacts"
  ]);
  const manifestKeys = [
    "manifestVersion", "snapshotId", "createdAtUtc", "repoSha", "catalogSha256", "catalogVersion", "formatVersions",
    "roots", "totals", "inventoryTotals", "exceptions", "semanticSummary", "entries"
  ];
  const exactKeys = (value, expected) => value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === expected.length && expected.every((key) => Object.prototype.hasOwnProperty.call(value, key));
  const nonNegativeInteger = (value) => Number.isSafeInteger(value) && value >= 0;
  if (!exactKeys(manifest, manifestKeys)
    || manifest.manifestVersion !== SNAPSHOT_FORMAT_VERSION
    || typeof manifest.snapshotId !== "string" || !manifest.snapshotId
    || typeof manifest.createdAtUtc !== "string" || Number.isNaN(Date.parse(manifest.createdAtUtc))
    || !manifest.createdAtUtc.endsWith("Z")
    || typeof manifest.repoSha !== "string" || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(manifest.repoSha)
    || typeof manifest.catalogSha256 !== "string" || !/^[0-9a-f]{64}$/.test(manifest.catalogSha256)
    || typeof manifest.catalogVersion !== "string" || !manifest.catalogVersion.trim() || manifest.catalogVersion.length > 40
    || !Array.isArray(manifest.roots) || !Array.isArray(manifest.entries) || !Array.isArray(manifest.exceptions)
    || manifest.exceptions.some((exception) => typeof exception !== "string")
    || !exactKeys(manifest.formatVersions, ["snapshot", "packageVersions", "publicationApprovals", "studyContext", "sourceInputs"])
    || manifest.formatVersions.snapshot !== SNAPSHOT_FORMAT_VERSION
    || manifest.formatVersions.packageVersions !== PACKAGE_VERSIONS_SCHEMA_VERSION
    || ![1, APPROVALS_SCHEMA_VERSION].includes(manifest.formatVersions.publicationApprovals)
    || ![1, STUDY_CONTEXT_SCHEMA_VERSION].includes(manifest.formatVersions.studyContext)
    || manifest.formatVersions.sourceInputs !== SOURCE_INPUTS_SCHEMA_VERSION
    || !exactKeys(manifest.totals, ["files", "bytes"])
    || !exactKeys(manifest.inventoryTotals, ["files", "bytes"])
    || !nonNegativeInteger(manifest.totals.files) || !nonNegativeInteger(manifest.totals.bytes)
    || !nonNegativeInteger(manifest.inventoryTotals.files) || !nonNegativeInteger(manifest.inventoryTotals.bytes)) {
    return { ok: false, problems: ["Snapshot manifest has an invalid or unsupported schema."], manifest, totals: { files: 0, bytes: 0 } };
  }

  const rootByAlias = new Map();
  for (const rootInfo of manifest.roots) {
    if (!exactKeys(rootInfo, ["alias", "kind", "exists", "excluded", "totals"])
      || !allowedAliases.has(rootInfo.alias) || !["directory", "file"].includes(rootInfo.kind)
      || typeof rootInfo.exists !== "boolean" || typeof rootInfo.excluded !== "boolean"
      || !exactKeys(rootInfo.totals, ["files", "bytes"])
      || !nonNegativeInteger(rootInfo.totals.files) || !nonNegativeInteger(rootInfo.totals.bytes)
      || rootByAlias.has(rootInfo.alias)) {
      problems.push("Snapshot manifest contains an invalid or duplicate root declaration.");
      break;
    }
    const expectedKind = rootInfo.alias === "library" || rootInfo.alias === "publication" || rootInfo.alias === "artifacts"
      ? "directory"
      : "file";
    if (rootInfo.kind !== expectedKind
      || (rootInfo.alias === "library" && (!rootInfo.exists || rootInfo.excluded))
      || (rootInfo.alias !== "artifacts" && rootInfo.excluded)
      || (!rootInfo.exists && (rootInfo.totals.files !== 0 || rootInfo.totals.bytes !== 0))) {
      problems.push(`Snapshot manifest root declaration is inconsistent: ${rootInfo.alias}`);
    }
    rootByAlias.set(rootInfo.alias, rootInfo);
  }
  if (!rootByAlias.has("library") || !rootByAlias.get("library").exists || rootByAlias.get("library").excluded
    || !rootByAlias.has("publication") || !rootByAlias.has("study-context")
    || !rootByAlias.has("study-context-v1-backup") || !rootByAlias.has("study-context-corrupt")) {
    problems.push("Snapshot manifest is missing a required root declaration.");
  }
  const expectedAliases = new Set([...rootByAlias.values()]
    .filter((rootInfo) => rootInfo.exists && !rootInfo.excluded)
    .map((rootInfo) => rootInfo.alias));
  const seen = new Set();
  const entryDirs = new Set();
  let expectedBytes = 0;
  for (const entry of manifest.entries) {
    try {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        problems.push("Snapshot manifest contains a non-object file entry.");
        continue;
      }
      const relativePath = safeRelative(entry.relativePath);
      if (!exactKeys(entry, ["alias", "relativePath", "fileType", "size", "sha256"])
        || !rootByAlias.has(entry.alias) || !rootByAlias.get(entry.alias).exists
        || rootByAlias.get(entry.alias).excluded || entry.fileType !== "file"
        || !nonNegativeInteger(entry.size)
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
      const components = relativePath.split("/");
      if (rootByAlias.get(entry.alias).kind === "file" && components.length !== 1) {
        problems.push(`File root has nested path: ${key}`);
      }
      if (["study-context", "study-context-v1-backup", "study-context-corrupt"].includes(entry.alias)
        && components.length !== 1) {
        problems.push(`Study-context file root has nested path: ${key}`);
      }
      if (!expectedAliases.has(entry.alias)) problems.push(`Payload is not allowed for root: ${entry.alias}`);
      for (let i = 1; i < components.length; i += 1) {
        entryDirs.add(`${entry.alias}/${components.slice(0, i).join("/")}`);
      }
      expectedBytes += entry.size;
    } catch (error) {
      problems.push(error.message);
    }
  }

  const payloadRoot = path.join(root, "payload");
  const payloadStat = await lstatIfPresent(payloadRoot);
  if (!payloadStat || payloadStat.isSymbolicLink() || !payloadStat.isDirectory()) {
    problems.push("Snapshot payload root is missing or unsafe.");
  } else {
    const payloadAliases = await fsp.readdir(payloadRoot);
    for (const alias of payloadAliases) {
      if (!expectedAliases.has(alias)) problems.push(`Unexpected payload alias: ${alias}`);
    }
    for (const alias of expectedAliases) {
      const aliasDir = path.join(payloadRoot, alias);
      const aliasStat = await lstatIfPresent(aliasDir);
      if (!aliasStat || aliasStat.isSymbolicLink() || !aliasStat.isDirectory()) {
        problems.push(`Unsafe payload alias directory: ${alias}`);
      }
    }
  }
  const actualFiles = new Set();
  const actualDirs = new Set();
  const safeAliasDirs = new Set();
  if (payloadStat && !payloadStat.isSymbolicLink() && payloadStat.isDirectory()) {
    for (const alias of expectedAliases) {
      const aliasStat = await lstatIfPresent(path.join(payloadRoot, alias));
      if (aliasStat && !aliasStat.isSymbolicLink() && aliasStat.isDirectory()) safeAliasDirs.add(alias);
    }
  }
  async function findActualFiles(current, alias, relativeDir) {
    let dirEntries;
    try {
      dirEntries = await fsp.readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    const siblings = new Set();
    for (const dirent of dirEntries) {
      try {
        assertSafeComponent(dirent.name, path.join(current, dirent.name));
      } catch (error) {
        problems.push(error.message);
      }
      const folded = dirent.name.toLowerCase();
      if (siblings.has(folded)) problems.push(`Case-colliding payload entries: ${path.join(current, dirent.name)}`);
      siblings.add(folded);
      const full = path.join(current, dirent.name);
      if (dirent.isSymbolicLink()) problems.push(`Unsafe reparse point in payload: ${full}`);
      else if (dirent.isDirectory()) {
        const stat = await lstatIfPresent(full);
        if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
          problems.push(`Unsafe payload directory: ${full}`);
        } else {
          const rel = relativeDir ? `${relativeDir}/${dirent.name}` : dirent.name;
          actualDirs.add(`${alias}/${rel}`);
          await findActualFiles(full, alias, rel);
        }
      } else if (dirent.isFile()) {
        const stat = await lstatIfPresent(full);
        if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
          problems.push(`Unsafe payload file: ${full}`);
        } else {
          const rel = relativeDir ? `${relativeDir}/${dirent.name}` : dirent.name;
          actualFiles.add(`${alias}/${rel}`);
        }
      } else {
        problems.push(`Special payload entry rejected: ${full}`);
      }
    }
  }
  for (const alias of safeAliasDirs) await findActualFiles(path.join(payloadRoot, alias), alias, "");
  for (const key of actualFiles) {
    if (!seen.has(key)) problems.push(`Extra payload file: ${key}`);
  }
  for (const key of seen) {
    if (!actualFiles.has(key)) problems.push(`Missing payload file: ${key}`);
  }
  for (const key of actualDirs) {
    if (!entryDirs.has(key)) problems.push(`Extra payload directory: ${key}`);
  }
  for (const key of entryDirs) {
    if (!actualDirs.has(key)) problems.push(`Missing payload directory: ${key}`);
  }
  if (manifest.totals.files !== manifest.entries.length || manifest.totals.bytes !== expectedBytes) {
    problems.push("Snapshot manifest totals do not match its file entries.");
  }
  if (manifest.entries.filter((entry) => entry.alias === "study-context").length > 1
    || manifest.entries.filter((entry) => entry.alias === "study-context-v1-backup").length > 1
    || manifest.entries.filter((entry) => entry.alias === "study-context-corrupt").length > 1) {
    problems.push("Snapshot contains more than one file for a study-context root.");
  }
  for (const [alias, rootInfo] of rootByAlias) {
    const aliasEntries = manifest.entries.filter((entry) => entry.alias === alias);
    if (rootInfo.excluded && aliasEntries.length > 0) problems.push(`Excluded root has payload entries: ${alias}`);
    if (!rootInfo.excluded && rootInfo.exists
      && rootInfo.kind === "file" && aliasEntries.length !== 1) {
      problems.push(`Present file root must contain exactly one entry: ${alias}`);
    }
    if (rootInfo.excluded && rootInfo.exists && alias !== "artifacts") {
      problems.push(`Only artifacts may be excluded from a present root: ${alias}`);
    }
    if (!rootInfo.excluded && rootInfo.exists
      && (aliasEntries.length !== rootInfo.totals.files
        || aliasEntries.reduce((sum, entry) => sum + entry.size, 0) !== rootInfo.totals.bytes)) {
      problems.push(`Root totals do not match entries: ${alias}`);
    }
  }
  const inventoryFiles = [...rootByAlias.values()].reduce((sum, rootInfo) => sum + rootInfo.totals.files, 0);
  const inventoryBytes = [...rootByAlias.values()].reduce((sum, rootInfo) => sum + rootInfo.totals.bytes, 0);
  if (manifest.inventoryTotals.files !== inventoryFiles || manifest.inventoryTotals.bytes !== inventoryBytes) {
    problems.push("Inventory totals do not match declared roots.");
  }
  try {
    assertCaseCollisions(manifest.entries);
  } catch (error) {
    problems.push(error.message);
  }

  if (problems.length > 0) {
    return { ok: false, problems, manifest, totals: { files: manifest.entries.length, bytes: 0 } };
  }
  let semanticSummary;
  let bytes = 0;
  for (const entry of manifest.entries) {
    const filePath = path.join(payloadRoot, entry.alias, ...entry.relativePath.split("/"));
    const data = await fsp.readFile(filePath);
    if (data.length !== entry.size) problems.push(`Size mismatch: ${entry.alias}/${entry.relativePath}`);
    if (sha256(data) !== entry.sha256) problems.push(`SHA-256 mismatch: ${entry.alias}/${entry.relativePath}`);
    bytes += data.length;
  }
  if (problems.length === 0) {
    try {
      semanticSummary = await inspectPayloadSemantics(payloadRoot, manifest.roots);
      if (JSON.stringify(semanticSummary) !== JSON.stringify(manifest.semanticSummary)) {
        problems.push("Semantic integrity summary does not match the snapshot manifest.");
      }
      const expectedStudyContextVersion = semanticSummary.studyContext.schemaVersion || STUDY_CONTEXT_SCHEMA_VERSION;
      if (manifest.formatVersions.publicationApprovals !== semanticSummary.approvals.schemaVersion
        || manifest.formatVersions.studyContext !== expectedStudyContextVersion) {
        problems.push("Snapshot schema provenance does not match its stored approval and study-context data.");
      }
      if (JSON.stringify(buildExceptions(manifest.roots, semanticSummary)) !== JSON.stringify(manifest.exceptions)) {
        problems.push("Snapshot exception inventory does not match its verified contents.");
      }
    } catch (error) {
      problems.push(error.message);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    manifest,
    totals: { files: manifest.entries.length, bytes },
    exceptions: manifest.exceptions || [],
    manifestSha256: sha256(Buffer.from(rawManifest, "utf8")),
    semanticSummary,
    staleApprovals: semanticSummary ? semanticSummary.approvals.stale : [],
    orphanedApprovals: semanticSummary ? semanticSummary.approvals.orphaned : []
  };
}

async function ensureSafeDirectory(root, directory) {
  const resolvedRoot = path.resolve(root);
  const resolvedDirectory = path.resolve(directory);
  if (!overlaps(resolvedRoot, resolvedDirectory)) throw new Error("Restore path escaped the target root.");
  const relative = path.relative(resolvedRoot, resolvedDirectory);
  let current = resolvedRoot;
  for (const component of relative ? relative.split(path.sep) : []) {
    assertSafeComponent(component, path.join(current, component));
    current = path.join(current, component);
    try {
      await fsp.mkdir(current, { recursive: false });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const stat = await fsp.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe restore directory: ${current}`);
  }
}

async function assertPathAbsent(target, label) {
  try {
    await fsp.lstat(target);
    throw new Error(`${label} already exists: ${target}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function verifyRestoredLayout(targetRoot, roots, expectedEntries, expectedSemanticSummary) {
  const actualEntries = [];
  for (const rootInfo of roots) {
    if (!rootInfo.exists || rootInfo.excluded) continue;
    const aliasDir = path.join(targetRoot, rootInfo.alias);
    const scanned = await inventoryRoot(aliasDir, rootInfo.alias, "directory");
    actualEntries.push(...scanned.entries);
  }
  const stableSort = (entries) => entries.slice().sort((a, b) => `${a.alias}/${a.relativePath}`.localeCompare(`${b.alias}/${b.relativePath}`));
  if (JSON.stringify(stableSort(actualEntries)) !== JSON.stringify(stableSort(expectedEntries))) {
    throw new Error("Restored file set does not match the verified snapshot.");
  }
  const restoredSemantics = await inspectPayloadSemantics(targetRoot, roots);
  if (JSON.stringify(restoredSemantics) !== JSON.stringify(expectedSemanticSummary)) {
    throw new Error("Restored semantic integrity does not match the verified snapshot.");
  }
}

async function restoreSnapshot(options) {
  const cfg = options || {};
  const snapshotRoot = assertAbsolute("snapshotRoot", cfg.snapshotRoot);
  const targetRoot = assertAbsolute("targetRoot", cfg.targetRoot);
  if (!cfg.libraryRoot || !cfg.publicationRoot || !cfg.studyContextPath) {
    throw new Error("Restore requires the original library, publication and study-context roots for overlap protection.");
  }
  const originalRoots = [];
  for (const field of ["libraryRoot", "publicationRoot", "studyContextPath", "studyContextBackupPath", "studyContextCorruptPath", "artifactRoot"]) {
    if (cfg[field]) originalRoots.push(assertAbsolute(field, cfg[field]));
  }
  const repoRoot = assertAbsolute("repoRoot", cfg.repoRoot || path.resolve(__dirname, ".."));
  await assertSourcesOutsideRepository([snapshotRoot, ...originalRoots], repoRoot);
  await assertSafeDestination(targetRoot, [snapshotRoot, ...originalRoots, repoRoot]);
  const verification = await verifySnapshot(snapshotRoot);
  if (!verification.ok) throw new Error(`Restore refused: snapshot verification failed: ${verification.problems.join("; ")}`);
  await fsp.mkdir(path.dirname(targetRoot), { recursive: true });
  await assertNoReparseAncestors(path.dirname(targetRoot));
  await assertPathAbsent(targetRoot, "Restore target");
  const stageRoot = path.join(path.dirname(targetRoot), `.${path.basename(targetRoot)}.restore-${randomUUID()}`);
  await fsp.mkdir(stageRoot, { recursive: false });
  let stageStat;
  const mapping = [];
  let published = false;
  try {
    stageStat = await fsp.lstat(stageRoot);
    for (const rootInfo of verification.manifest.roots) {
      if (rootInfo.exists && !rootInfo.excluded) {
        await ensureSafeDirectory(stageRoot, path.join(stageRoot, rootInfo.alias));
      }
    }
    for (const entry of verification.manifest.entries) {
      const source = path.join(snapshotRoot, "payload", entry.alias, ...entry.relativePath.split("/"));
      const targetAliasDir = path.join(stageRoot, entry.alias);
      const destination = path.join(targetAliasDir, ...entry.relativePath.split("/"));
      await ensureSafeDirectory(stageRoot, path.dirname(destination));
      await assertNoReparseAncestors(path.dirname(destination));
      const data = await fsp.readFile(source);
      await assertPathAbsent(destination, `Restore file ${entry.alias}/${entry.relativePath}`);
      await fsp.writeFile(destination, data, { flag: "wx" });
      const restoredStat = await fsp.lstat(destination);
      if (restoredStat.isSymbolicLink() || !restoredStat.isFile() || restoredStat.nlink > 1) {
        throw new Error(`Restored file is unsafe: ${entry.alias}/${entry.relativePath}`);
      }
      const restoredData = await fsp.readFile(destination);
      if (restoredData.length !== entry.size || sha256(restoredData) !== entry.sha256) {
        throw new Error(`Restored file failed hash verification: ${entry.alias}/${entry.relativePath}`);
      }
      mapping.push({
        alias: entry.alias,
        relativePath: entry.relativePath,
        restoredPath: path.join(targetRoot, entry.alias, ...entry.relativePath.split("/"))
      });
    }
    await verifyRestoredLayout(
      stageRoot,
      verification.manifest.roots,
      verification.manifest.entries,
      verification.manifest.semanticSummary
    );
    await assertNoReparseAncestors(path.dirname(targetRoot));
    const currentStageStat = await fsp.lstat(stageRoot);
    if (currentStageStat.isSymbolicLink() || !currentStageStat.isDirectory()
      || currentStageStat.dev !== stageStat.dev || currentStageStat.ino !== stageStat.ino) {
      throw new Error("Restore staging directory changed before publication.");
    }
    await assertPathAbsent(targetRoot, "Restore target");
    await renameWithRetry(stageRoot, targetRoot);
    published = true;
    const publishedStat = await fsp.lstat(targetRoot);
    if (publishedStat.isSymbolicLink() || !publishedStat.isDirectory()
      || publishedStat.dev !== stageStat.dev || publishedStat.ino !== stageStat.ino) {
      throw new Error("Published restore target changed before final verification.");
    }
    await verifyRestoredLayout(
      targetRoot,
      verification.manifest.roots,
      verification.manifest.entries,
      verification.manifest.semanticSummary
    );
  } catch (error) {
    const cleanupFailures = [];
    try {
      await removeOwnedDirectory(stageRoot, stageStat);
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError);
    }
    if (published) {
      try {
        await removeOwnedDirectory(targetRoot, stageStat);
      } catch (cleanupError) {
        cleanupFailures.push(cleanupError);
      }
    }
    appendCleanupFailures(error, cleanupFailures);
  }
  return { targetRoot, verification, mapping };
}

module.exports = {
  SNAPSHOT_FORMAT_VERSION,
  inventory,
  inspectRootSetSemantics,
  createBackup,
  verifySnapshot,
  restoreSnapshot,
  assertAbsolute,
  assertSafeDestination,
  assertSourcesOutsideRepository,
  assertNoReparseAncestors,
  assertSafeComponent
};
