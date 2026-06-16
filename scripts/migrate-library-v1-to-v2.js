#!/usr/bin/env node
"use strict";

/**
 * Migration script: Convert library episodes from v1 (separate title/topic) to v2 (consolidated displayName, with favorites)
 * 
 * Usage: node scripts/migrate-library-v1-to-v2.js [--libraryRoot <path>]
 * 
 * This script:
 * 1. Reads the library index.json
 * 2. For each episode with separate title/topic fields, consolidates them into displayName
 * 3. Adds isFavorite field (default: false)
 * 4. Adds episodeStats object with type field
 * 5. Backs up the original index.json to index.json.backup-<timestamp>
 * 6. Writes the updated index.json
 */

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

function getLibraryRoot(options) {
  if (options && options.libraryRoot) {
    return path.resolve(options.libraryRoot);
  }
  // Default to <repo-root>/runtime/library
  const repoRoot = path.resolve(__dirname, "..");
  return path.join(repoRoot, "runtime", "library");
}

async function migrate(options) {
  const libraryRoot = getLibraryRoot(options);
  const indexPath = path.join(libraryRoot, "index.json");
  
  console.log(`[Migration] Starting library v1→v2 migration`);
  console.log(`[Migration] Library root: ${libraryRoot}`);
  console.log(`[Migration] Index path: ${indexPath}`);
  
  // Check if index exists
  try {
    await fsp.stat(indexPath);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      console.log(`[Migration] Index file does not exist. Nothing to migrate.`);
      return { migratedCount: 0, skippedCount: 0 };
    }
    throw error;
  }

  // Read existing index
  let index;
  try {
    const content = await fsp.readFile(indexPath, "utf8");
    index = JSON.parse(content);
  } catch (error) {
    console.error(`[Error] Failed to read/parse index.json: ${error && error.message}`);
    throw error;
  }

  if (!index || typeof index !== "object" || !Array.isArray(index.lessons)) {
    console.error(`[Error] Invalid index format (missing lessons array)`);
    throw new Error("Invalid index format");
  }

  console.log(`[Migration] Found ${index.lessons.length} episodes to process`);

  let migratedCount = 0;
  let skippedCount = 0;

  // Process each lesson
  for (const lesson of index.lessons) {
    // Check if already migrated (has displayName field)
    if ("displayName" in lesson && "isFavorite" in lesson) {
      console.log(`[Skipped] ${lesson.lessonId} already has new schema`);
      skippedCount += 1;
      continue;
    }

    // Consolidate title and topic into displayName
    const topic = lesson.topic || "";
    const title = lesson.title || "";
    const displayName = [title, topic].filter(s => s && s.trim()).join(" - ") || "Episode";

    // Determine episode type from storageKind
    const episodeType = lesson.storageKind === "episode_scaffold_preview" ? "transcript_only" : "playback_ready";

    // Add new fields
    lesson.displayName = displayName;
    lesson.isFavorite = false;
    lesson.episodeStats = {
      type: episodeType,
      estimatedDurationSec: lesson.estimatedDurationSec || null,
      actualAudioDurationSec: lesson.actualAudioDurationSec || null,
      actualBand: lesson.actualBand || null,
      approxSizeBytes: null,
      playCount: 0
    };

    // Remove old fields (keep for backward compatibility during transition, can remove later)
    // Keeping them for now to maintain backward compatibility
    // delete lesson.title;
    // delete lesson.topic;
    // delete lesson.estimatedDurationSec;
    // delete lesson.actualAudioDurationSec;
    // delete lesson.actualBand;

    console.log(`[Migrated] ${lesson.lessonId}: "${displayName}"`);
    migratedCount += 1;
  }

  // Backup original index
  const backupPath = `${indexPath}.backup-${Date.now()}`;
  try {
    await fsp.copyFile(indexPath, backupPath);
    console.log(`[Backup] Created: ${backupPath}`);
  } catch (error) {
    console.warn(`[Warning] Failed to create backup: ${error && error.message}`);
  }

  // Write updated index
  try {
    const content = JSON.stringify(index, null, 2);
    await fsp.writeFile(indexPath, content, "utf8");
    console.log(`[Success] Updated index.json`);
  } catch (error) {
    console.error(`[Error] Failed to write updated index.json: ${error && error.message}`);
    throw error;
  }

  console.log(`[Migration] Complete: ${migratedCount} migrated, ${skippedCount} skipped`);
  return { migratedCount, skippedCount };
}

// CLI execution
async function main() {
  const args = process.argv.slice(2);
  const options = {};

  // Parse --libraryRoot argument
  const libraryRootIndex = args.indexOf("--libraryRoot");
  if (libraryRootIndex >= 0 && libraryRootIndex + 1 < args.length) {
    options.libraryRoot = args[libraryRootIndex + 1];
  }

  try {
    const result = await migrate(options);
    process.exit(0);
  } catch (error) {
    console.error(`[Fatal Error] ${error && error.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { migrate };
