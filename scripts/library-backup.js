"use strict";

const path = require("node:path");
const {
  inventory,
  inspectRootSetSemantics,
  createBackup,
  verifySnapshot,
  restoreSnapshot,
  assertAbsolute
} = require("../server/libraryBackup");

const USAGE = [
  "Usage:",
  "  npm run library:backup -- inventory --library <absolute> --publication <absolute> --study-context <absolute-file> [--study-context-v1-backup <absolute-file>] [--study-context-corrupt <absolute-file>] [--artifact-root <absolute>] ",
  "  npm run library:backup -- backup --library <absolute> --publication <absolute> --study-context <absolute-file> --destination <new-path> [--study-context-v1-backup <absolute-file>] [--study-context-corrupt <absolute-file>] [--artifact-root <absolute> --include-artifacts] --confirmed-writers-stopped",
  "  npm run library:backup -- verify --snapshot <absolute>",
  "  npm run library:backup -- restore --snapshot <absolute> --target <new-empty-directory> --library <absolute> --publication <absolute> --study-context <absolute-file> [--study-context-v1-backup <absolute-file>] [--study-context-corrupt <absolute-file>] [--artifact-root <absolute>] ",
  "All source, destination and restore paths must be absolute. The tool performs no cloud calls.",
];

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const valueFlags = new Set([
    "library", "publication", "study-context", "study-context-v1-backup", "study-context-corrupt",
    "artifact-root", "destination", "snapshot", "target"
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--confirmed-writers-stopped" || arg === "--include-artifacts") {
      flags[arg.slice(2).replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase())] = true;
    } else if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (!valueFlags.has(name)) return { error: `Unknown option ${arg}.` };
      if (!argv[i + 1] || argv[i + 1].startsWith("--")) return { error: `Missing value for ${arg}.` };
      flags[name] = argv[i + 1];
      i += 1;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function main(argv, io) {
  const log = io && io.log ? io.log : console.log;
  const parsed = parseArgs(argv);
  const command = parsed.positional[0];
  if (parsed.error) {
    log(parsed.error);
    USAGE.forEach((line) => log(line));
    return 2;
  }
  if (!["inventory", "backup", "verify", "restore"].includes(command)) {
    USAGE.forEach((line) => log(line));
    return 2;
  }

  try {
    if (command === "inventory") {
      if (!parsed.flags.library || !parsed.flags.publication || !parsed.flags["study-context"]) {
        USAGE.forEach((line) => log(line));
        return 2;
      }
      const result = await inventory({
        libraryRoot: assertAbsolute("library", parsed.flags.library),
        publicationRoot: assertAbsolute("publication", parsed.flags.publication),
        studyContextPath: assertAbsolute("study-context", parsed.flags["study-context"]),
        studyContextBackupPath: parsed.flags["study-context-v1-backup"]
          ? assertAbsolute("study-context-v1-backup", parsed.flags["study-context-v1-backup"])
          : path.join(path.dirname(assertAbsolute("study-context", parsed.flags["study-context"])), "study-context.v1.backup.json"),
        studyContextCorruptPath: parsed.flags["study-context-corrupt"]
          ? assertAbsolute("study-context-corrupt", parsed.flags["study-context-corrupt"])
          : path.join(path.dirname(assertAbsolute("study-context", parsed.flags["study-context"])), "study-context.corrupt.json"),
        artifactRoot: parsed.flags["artifact-root"] ? assertAbsolute("artifact-root", parsed.flags["artifact-root"]) : null,
        repoRoot: path.resolve(__dirname, "..")
      });
      for (const root of result.roots) {
        const totals = root.totals || { files: root.entries.length, bytes: root.entries.reduce((sum, entry) => sum + entry.size, 0) };
        log(`  ${root.alias}: ${root.exists ? "present" : "absent optional"}, ${totals.files} file(s), ${formatBytes(totals.bytes)}${root.excluded ? " (payload excluded)" : ""}`);
      }
      const audit = await inspectRootSetSemantics({
        libraryRoot: assertAbsolute("library", parsed.flags.library),
        publicationRoot: assertAbsolute("publication", parsed.flags.publication),
        studyContextPath: result.roots.find((root) => root.alias === "study-context").exists
          ? assertAbsolute("study-context", parsed.flags["study-context"])
          : null,
        studyContextBackupPath: result.roots.find((root) => root.alias === "study-context-v1-backup").exists
          ? (parsed.flags["study-context-v1-backup"]
            ? assertAbsolute("study-context-v1-backup", parsed.flags["study-context-v1-backup"])
            : path.join(path.dirname(assertAbsolute("study-context", parsed.flags["study-context"])), "study-context.v1.backup.json"))
          : null
      });
      log(`Episodes: ${audit.library.episodes}; active packages: ${audit.library.activePackages}; retained previous: ${audit.library.previousPackages}.`);
      log(`Exceptions: ${audit.library.orphanPackages.length} orphan package(s), ${audit.library.unreferencedVersions.length} unreferenced version(s), ${audit.library.legacyIndexRows.length} legacy index row(s), ${audit.library.unknownEntries.length} unknown root entry/entries, ${audit.approvals.stale.length} stale approval(s), ${audit.approvals.orphaned.length} orphan approval(s).`);
      return 0;
    }
    if (command === "backup") {
      if (!parsed.flags.library || !parsed.flags.publication || !parsed.flags["study-context"]
        || !parsed.flags.destination || parsed.flags.confirmedWritersStopped !== true) {
        USAGE.forEach((line) => log(line));
        log("Backup refused until --confirmed-writers-stopped is present.");
        return 2;
      }
      const result = await createBackup({
        libraryRoot: parsed.flags.library,
        publicationRoot: parsed.flags.publication,
        studyContextPath: parsed.flags["study-context"],
        studyContextBackupPath: parsed.flags["study-context-v1-backup"]
          || path.join(path.dirname(parsed.flags["study-context"]), "study-context.v1.backup.json"),
        studyContextCorruptPath: parsed.flags["study-context-corrupt"]
          || path.join(path.dirname(parsed.flags["study-context"]), "study-context.corrupt.json"),
        artifactRoot: parsed.flags["artifact-root"] || null,
        includeArtifacts: parsed.flags.includeArtifacts === true,
        destination: parsed.flags.destination,
        confirmedWritersStopped: true,
        repoRoot: path.resolve(__dirname, "..")
      });
      log(`Snapshot OK: ${result.destination}`);
      log(`Files: ${result.verified.totals.files}, size: ${formatBytes(result.verified.totals.bytes)}.`);
      log(`Manifest SHA-256: ${result.verified.manifestSha256}`);
      if (result.verified.manifest.exceptions.length) log(`Exceptions recorded: ${result.verified.manifest.exceptions.length}.`);
      log("No cloud upload or deployment was performed.");
      return 0;
    }
    if (command === "verify") {
      if (!parsed.flags.snapshot) { USAGE.forEach((line) => log(line)); return 2; }
      const result = await verifySnapshot(parsed.flags.snapshot);
      if (!result.ok) {
        log("Snapshot verification FAILED:");
        result.problems.forEach((problem) => log(`  - ${problem}`));
        return 1;
      }
      log(`Snapshot OK: ${result.manifest.snapshotId}`);
      log(`Files: ${result.totals.files}, size: ${formatBytes(result.totals.bytes)}.`);
      log(`Manifest SHA-256: ${result.manifestSha256}`);
      if (result.staleApprovals.length) log(`Stale/orphaned approvals reported: ${result.staleApprovals.length}`);
      if (result.orphanedApprovals.length) log(`Orphaned approvals: ${result.orphanedApprovals.join(", ")}`);
      return 0;
    }
    if (!parsed.flags.snapshot || !parsed.flags.target || !parsed.flags.library
      || !parsed.flags.publication || !parsed.flags["study-context"]) {
      USAGE.forEach((line) => log(line));
      return 2;
    }
    const result = await restoreSnapshot({
      snapshotRoot: parsed.flags.snapshot,
      targetRoot: parsed.flags.target,
      libraryRoot: parsed.flags.library,
      publicationRoot: parsed.flags.publication,
      studyContextPath: parsed.flags["study-context"],
      studyContextBackupPath: parsed.flags["study-context-v1-backup"]
        || path.join(path.dirname(parsed.flags["study-context"]), "study-context.v1.backup.json"),
      studyContextCorruptPath: parsed.flags["study-context-corrupt"]
        || path.join(path.dirname(parsed.flags["study-context"]), "study-context.corrupt.json"),
      artifactRoot: parsed.flags["artifact-root"] || null
    });
    log(`Restore OK in isolated target: ${result.targetRoot}`);
    log(`Restored ${result.mapping.length} file(s). Original roots were not modified.`);
    return 0;
  } catch (error) {
    log(`Backup tool stopped: ${error && error.message ? error.message : String(error)}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main, parseArgs };
