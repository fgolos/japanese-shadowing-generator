"use strict";

const fsp = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { CODES, CloudLibraryError } = require("./cloudLibraryCommon");

const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

function protectJson(filePath, value, { spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      reject(new Error("Protected session storage is available only on Windows."));
      return;
    }
    const script = [
      "Add-Type -AssemblyName System.Security",
      "$bytes=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd())",
      "$protected=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "[Console]::Out.Write([Convert]::ToBase64String($protected))"
    ].join("; ");
    const child = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { err += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", async (code) => {
      if (code !== 0) {
        reject(new Error(err.trim().slice(0, 300) || "Windows protected storage failed."));
        return;
      }
      try {
        await fsp.mkdir(path.dirname(filePath), { recursive: true });
        const temporaryPath = `${filePath}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
        try {
          await fsp.writeFile(temporaryPath, out.trim(), { encoding: "utf8", flag: "wx", mode: 0o600 });
          await fsp.rename(temporaryPath, filePath);
        } catch (error) {
          await fsp.unlink(temporaryPath).catch(() => null);
          throw error;
        }
        resolve();
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(value));
  });
}

function unprotectJson(filePath, { spawnImpl = spawn } = {}) {
  return (async () => {
    if (process.platform !== "win32") return null;
    try {
      await fsp.access(filePath);
    } catch (error) {
      if (error && error.code === "ENOENT") return null;
      throw new CloudLibraryError(CODES.STORAGE, "The remembered sign-in could not be read from protected storage.");
    }
    return new Promise((resolve, reject) => {
      const script = [
        "Add-Type -AssemblyName System.Security",
        "$encoded=[IO.File]::ReadAllText(" + JSON.stringify(filePath) + ")",
        "$protected=[Convert]::FromBase64String($encoded)",
        "$bytes=[Security.Cryptography.ProtectedData]::Unprotect($protected,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
        "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))"
      ].join("; ");
      const child = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (chunk) => { out += chunk.toString("utf8"); });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new CloudLibraryError(CODES.STORAGE, "The remembered sign-in could not be read from protected storage."));
          return;
        }
        try { resolve(JSON.parse(out)); }
        catch { reject(new CloudLibraryError(CODES.STORAGE, "The remembered sign-in could not be read from protected storage.")); }
      });
    });
  })();
}

function createPersistentSessionStore({ filePath, projectUrl, ownerEmail, now, spawnImpl, protect = protectJson, unprotect = unprotectJson }) {
  const clock = typeof now === "function" ? now : () => Date.now();
  let memory = null;
  let rememberUntil = null;
  let expired = false;
  let suspended = false;
  let generation = 0;
  let writes = Promise.resolve();

  const serialize = (operation) => {
    const result = writes.then(operation);
    writes = result.catch(() => null);
    return result;
  };
  const removeFile = async () => {
    try {
      await fsp.unlink(filePath);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
  };

  const get = async () => {
    if (expired || suspended) return null;
    const capturedGeneration = generation;
    if (memory && Number.isFinite(rememberUntil) && rememberUntil > clock()) return memory;
    return serialize(async () => {
      if (capturedGeneration !== generation || suspended || expired) return null;
      let record;
      try {
        record = await unprotect(filePath, { spawnImpl });
      } catch (error) {
        if (capturedGeneration !== generation || suspended || expired) return null;
        if (error && error.code === CODES.STORAGE) throw error;
        throw new CloudLibraryError(CODES.STORAGE, "The remembered sign-in could not be read from protected storage.");
      }
      if (capturedGeneration !== generation || suspended || expired) return null;
      if (!record || typeof record !== "object") return null;
      if (record.projectUrl !== projectUrl || record.ownerEmail !== ownerEmail) return null;
      if (!Number.isFinite(record.rememberUntil) || record.rememberUntil <= clock()) {
        memory = null;
        rememberUntil = null;
        expired = true;
        await removeFile();
        return null;
      }
      if (!record.session || typeof record.session !== "object") return null;
      memory = record.session;
      rememberUntil = record.rememberUntil;
      return memory;
    });
  };

  const set = (session, { explicitSignIn = false } = {}) => {
    const capturedGeneration = generation;
    return serialize(async () => {
      if (capturedGeneration !== generation || suspended || !session || typeof session !== "object") return false;
      if (explicitSignIn) {
        expired = false;
        rememberUntil = clock() + REMEMBER_MS;
      } else if (expired || !Number.isFinite(rememberUntil) || rememberUntil <= clock()) {
        memory = null;
        rememberUntil = null;
        expired = true;
        await removeFile();
        return false;
      }
      const record = { projectUrl, ownerEmail, rememberUntil, session };
      await protect(filePath, record, { spawnImpl });
      if (capturedGeneration !== generation || suspended) {
        await removeFile();
        return false;
      }
      memory = session;
      return true;
    });
  };

  const clear = () => {
    generation += 1;
    memory = null;
    rememberUntil = null;
    expired = false;
    suspended = true;
    return serialize(removeFile);
  };

  const enable = () => {
    generation += 1;
    memory = null;
    rememberUntil = null;
    suspended = false;
    expired = false;
  };

  return {
    get,
    set,
    clear,
    enable,
    rememberMs: REMEMBER_MS,
    getRememberUntil: () => Number.isFinite(rememberUntil) && rememberUntil > clock() ? rememberUntil : null
  };
}

module.exports = { REMEMBER_MS, createPersistentSessionStore, protectJson, unprotectJson };
