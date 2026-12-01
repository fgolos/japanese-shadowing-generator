"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");

function overlaps(a, b) {
  const inside = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`));
  };
  return inside(a, b) || inside(b, a);
}

// Reject links even in an existing ancestor of a not-yet-created configured root.
function noLinks(target) {
  const full = path.resolve(target);
  const root = path.parse(full).root;
  let current = root;
  for (const part of full.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try { stat = fs.lstatSync(current); } catch (e) { if (e.code === "ENOENT") break; throw e; }
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) throw new Error("Unsafe linked cloud library path.");
  }
  return full;
}

function canonical(value) {
  let full = path.resolve(value);
  if (process.platform !== "win32") return full;
  // Expand existing legacy short-name components without traversing protected data.
  while (true) {
    const short = /^(.*?\\[\w$-]+~\d+(?:\.[^\\]+)?)(?=\\|$)/i.exec(full);
    if (!short) return full;
    const expanded = fs.realpathSync.native(short[1]);
    if (expanded.toLowerCase() === short[1].toLowerCase()) throw new Error("Ambiguous cloud library short path.");
    full = expanded + full.slice(short[1].length);
  }
}

function validateIsolatedRoot(root, protectedRoots) {
  if (!root || !path.isAbsolute(root) || path.resolve(root) === path.parse(root).root ||
      (process.platform === "win32" && (!/^[a-z]:[\\/]/i.test(root) ||
        root.slice(3).split(/[\\/]/).some(part => /:|[ .]$/.test(part))))) {
    throw new Error("Explicit absolute cloud library roots are required.");
  }
  if (protectedRoots.filter(Boolean).some(value => overlaps(canonical(root), canonical(noLinks(value))))) {
    throw new Error("Cloud library storage overlaps a protected root.");
  }
  return noLinks(root);
}

function validateRoots({ spoolRoot, cacheRoot, consentPath, protectedRoots }) {
  for (const root of [spoolRoot, cacheRoot, consentPath]) validateIsolatedRoot(root, protectedRoots);
  if (overlaps(canonical(spoolRoot), canonical(cacheRoot)) || overlaps(canonical(cacheRoot), canonical(consentPath)) ||
      overlaps(canonical(spoolRoot), canonical(consentPath))) {
    throw new Error("Cloud library roots must be disjoint.");
  }
}

async function atomicWrite(file, bytes) {
  noLinks(file);
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fsp.open(tmp, "wx", 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await fsp.rename(tmp, file);
  } finally { await fsp.rm(tmp, { force: true }); }
}

// Each claimant removes only its own ticket. Dead-process tickets never block
// restart, and a slow live upload is never stolen because of a wall-clock timeout.
async function withDiskLock(root, key, work) {
  const dir = noLinks(path.join(root, "locks", key));
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const ticket = `${process.pid}-${crypto.randomUUID()}`;
  await fsp.writeFile(path.join(dir, ticket), "", { flag: "wx", mode: 0o600 });
  try {
    for (const other of await fsp.readdir(dir)) {
      if (other === ticket) continue;
      const m = /^([1-9]\d*)-[\da-f-]{36}$/.exec(other);
      if (m) {
        try { process.kill(Number(m[1]), 0); } catch (e) { if (e.code === "ESRCH") continue; }
      }
      throw Object.assign(new Error("Cloud library operation already in progress."), { code: "CLOUD_LIBRARY_BUSY" });
    }
    return await work();
  } finally { await fsp.rm(path.join(dir, ticket), { force: true }); }
}

module.exports = { noLinks, validateIsolatedRoot, validateRoots, atomicWrite, withDiskLock };
