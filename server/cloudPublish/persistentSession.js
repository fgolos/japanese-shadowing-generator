"use strict";

const fsp = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");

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
        await fsp.writeFile(filePath, out.trim(), { encoding: "utf8", flag: "w", mode: 0o600 });
        resolve();
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(value));
  });
}

function unprotectJson(filePath, { spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      resolve(null);
      return;
    }
    const script = [
      "Add-Type -AssemblyName System.Security",
      "$encoded=[IO.File]::ReadAllText(" + JSON.stringify(filePath) + ")",
      "$protected=[Convert]::FromBase64String($encoded)",
      "$bytes=[Security.Cryptography.ProtectedData]::Unprotect($protected,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))"
    ].join("; ");
    const child = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { err += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        resolve(null);
        return;
      }
      try { resolve(JSON.parse(out)); } catch { resolve(null); }
    });
  });
}

function createPersistentSessionStore({ filePath, projectUrl, ownerEmail, now, spawnImpl }) {
  const clock = typeof now === "function" ? now : () => Date.now();
  let memory = null;
  let rememberUntil = null;
  let expired = false;
  let suspended = false;

  const get = async () => {
    if (expired || suspended) return null;
    if (memory) return memory;
    let record;
    try {
      record = await unprotectJson(filePath, { spawnImpl });
    } catch {
      return null;
    }
    if (!record || typeof record !== "object") return null;
    if (record.projectUrl !== projectUrl || record.ownerEmail !== ownerEmail) return null;
    if (!Number.isFinite(record.rememberUntil) || record.rememberUntil <= clock()) return null;
    if (!record.session || typeof record.session !== "object") return null;
    memory = record.session;
    rememberUntil = record.rememberUntil;
    return memory;
  };

  const set = async (session) => {
    if (expired || suspended) return false;
    if (Number.isFinite(rememberUntil) && rememberUntil <= clock()) {
      memory = null;
      rememberUntil = null;
      expired = true;
      await fsp.unlink(filePath).catch(() => null);
      return false;
    }
    memory = session;
    if (!session) return;
    if (!Number.isFinite(rememberUntil) || rememberUntil <= clock()) rememberUntil = clock() + REMEMBER_MS;
    await protectJson(filePath, {
      projectUrl,
      ownerEmail,
      rememberUntil,
      session
    }, { spawnImpl });
  };

  const clear = async () => {
    memory = null;
    rememberUntil = null;
    expired = false;
    suspended = true;
    try {
      await fsp.unlink(filePath);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
  };

  const enable = () => {
    suspended = false;
    expired = false;
  };

  return {
    get,
    set,
    clear,
    enable,
    rememberMs: REMEMBER_MS,
    getRememberUntil: () => rememberUntil
  };
}

module.exports = { REMEMBER_MS, createPersistentSessionStore, protectJson, unprotectJson };
