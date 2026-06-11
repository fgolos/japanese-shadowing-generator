"use strict";

const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs/promises");

const TEMP_DIR_PREFIX = "shadowing-phase3-";

async function createTempWorkdir(prefix) {
  const safePrefix = String(prefix || TEMP_DIR_PREFIX).replace(/[^a-zA-Z0-9_-]/g, "");
  const basePrefix = safePrefix || TEMP_DIR_PREFIX;
  const tempBase = path.join(os.tmpdir(), basePrefix);
  return fs.mkdtemp(tempBase);
}

async function cleanupTempWorkdir(workdirPath, options) {
  const keepTemp = Boolean(options && options.keepTemp);
  if (!workdirPath) {
    return { skipped: true, keepTemp, removed: false };
  }

  if (keepTemp) {
    return { skipped: true, keepTemp, removed: false, path: workdirPath };
  }

  await fs.rm(workdirPath, { recursive: true, force: true });
  return { skipped: false, keepTemp, removed: true };
}

module.exports = {
  TEMP_DIR_PREFIX,
  createTempWorkdir,
  cleanupTempWorkdir
};
