"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const { spawn } = require("node:child_process");
const { ERROR_CODES } = require("./constants");
const { parsePcmWavBuffer } = require("./wavUtils");
const { createTempWorkdir, cleanupTempWorkdir } = require("./tempWorkdir");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function limitText(text, maxChars) {
  const max = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 1000;
  const value = String(text || "");
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max)}...(truncated)`;
}

function runProcess(executablePath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executablePath, args, {
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      reject({ processError: error, stdout, stderr });
    });

    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

async function encodeWavBufferToMp3(wavBuffer, options) {
  const cfg = options || {};
  const ffmpegPath = String(cfg.ffmpegPath || "ffmpeg").trim();
  const mp3Bitrate = String(cfg.mp3Bitrate || "96k").trim();
  const deferCleanup = Boolean(cfg.deferCleanup);

  if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length === 0) {
    throw createError(ERROR_CODES.INVALID_WAV, "Input WAV buffer must be a non-empty Buffer.");
  }

  parsePcmWavBuffer(wavBuffer);

  const workdir = await createTempWorkdir();
  const inputPath = path.join(workdir, "input.wav");
  const outputPath = path.join(workdir, "output.mp3");

  let cleanup;
  try {
    await fs.writeFile(inputPath, wavBuffer);

    const args = [
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-y",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-hide_banner",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-loglevel",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "error",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-i",
      inputPath,
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-codec:a",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "libmp3lame",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-b:a",
      mp3Bitrate,
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-ar",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "24000",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "-ac",
      // genericity-check: allow -- infrastructure literal per genericity policy
      "1",
      outputPath
    ];

    let runResult;
    try {
      runResult = await runProcess(ffmpegPath, args);
    } catch (_wrappedError) {
      throw createError(ERROR_CODES.FFMPEG_NOT_AVAILABLE, `Unable to execute ffmpeg at path: ${ffmpegPath}`);
    }

    if (runResult.code !== 0) {
      throw createError(
        ERROR_CODES.MP3_ENCODING_FAILED,
        `ffmpeg failed with exit code ${runResult.code}. ${limitText(runResult.stderr, 1200)}`
      );
    }

    const outputStat = await fs.stat(outputPath).catch(() => null);
    if (!outputStat) {
      throw createError(ERROR_CODES.MP3_ENCODING_FAILED, "MP3 output file was not created.");
    }
    if (outputStat.size <= 0) {
      throw createError(ERROR_CODES.MP3_OUTPUT_EMPTY, "Encoded MP3 output is empty.");
    }

    const mp3Buffer = await fs.readFile(outputPath);
    if (!Buffer.isBuffer(mp3Buffer) || mp3Buffer.length === 0) {
      throw createError(ERROR_CODES.MP3_OUTPUT_EMPTY, "Encoded MP3 output is empty.");
    }

    if (!deferCleanup) {
      cleanup = await cleanupTempWorkdir(workdir, { keepTemp: Boolean(cfg.keepTemp) });
    } else {
      cleanup = {
        skipped: true,
        deferred: true,
        keepTemp: Boolean(cfg.keepTemp),
        removed: false,
        path: workdir
      };
    }

    return {
      mp3Buffer,
      outputPath,
      tempWorkdir: workdir,
      diagnostics: {
        encoderPath: ffmpegPath,
        bitrate: mp3Bitrate,
        inputBytes: wavBuffer.length,
        outputBytes: mp3Buffer.length,
        stderr: limitText(runResult.stderr, 600),
        tempCleanup: cleanup
      }
    };
  } catch (error) {
    const fallbackCleanup = await cleanupTempWorkdir(workdir, { keepTemp: Boolean(cfg.keepTemp) }).catch(
      () => ({
        skipped: false,
        keepTemp: Boolean(cfg.keepTemp),
        removed: false
      })
    );

    if (!error.diagnostics) {
      error.diagnostics = {};
    }
    error.diagnostics.tempCleanup = fallbackCleanup;
    throw error;
  }
}

module.exports = {
  encodeWavBufferToMp3
};
