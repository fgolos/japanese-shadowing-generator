"use strict";

const fs = require("node:fs/promises");
const { spawn } = require("node:child_process");
const { ERROR_CODES } = require("./constants");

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

function parseProbeJson(stdoutText) {
  try {
    return JSON.parse(stdoutText);
  } catch (_error) {
    throw createError(ERROR_CODES.MP3_PROBE_FAILED, "ffprobe returned invalid JSON.");
  }
}

function parseDurationMs(metadata) {
  const durationText = metadata
    && metadata.format
    && typeof metadata.format.duration !== "undefined"
    ? metadata.format.duration
    : null;

  const durationSec = Number(durationText);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw createError(ERROR_CODES.MP3_PROBE_FAILED, "ffprobe metadata is missing a valid duration.");
  }
  return durationSec * 1000;
}

function buildProbeSummary(metadata, durationMs) {
  const streams = Array.isArray(metadata && metadata.streams) ? metadata.streams : [];
  // genericity-check: allow -- infrastructure literal per genericity policy
  const audioStream = streams.find((stream) => stream && stream.codec_type === "audio") || streams[0] || null;
  const format = metadata && metadata.format ? metadata.format : {};

  return {
    durationMs,
    formatName: format.format_name || null,
    codecName: audioStream && audioStream.codec_name ? audioStream.codec_name : null,
    sampleRate: audioStream && audioStream.sample_rate ? Number(audioStream.sample_rate) : null,
    channels: Number.isFinite(audioStream && audioStream.channels) ? audioStream.channels : null,
    bitrate: format.bit_rate ? Number(format.bit_rate) : null,
    raw: {
      format_name: format.format_name || null,
      duration: format.duration || null,
      bit_rate: format.bit_rate || null
    }
  };
}

async function probeAudioFile(filePath, options) {
  const cfg = options || {};
  const ffprobePath = String(cfg.ffprobePath || "ffprobe").trim();

  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || stat.size <= 0) {
    throw createError(ERROR_CODES.MP3_PROBE_FAILED, "Cannot probe empty or missing audio file.");
  }

  const args = [
    // genericity-check: allow -- infrastructure literal per genericity policy
    "-v",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "error",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "-print_format",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "json",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "-show_format",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "-show_streams",
    filePath
  ];

  let runResult;
  try {
    runResult = await runProcess(ffprobePath, args);
  } catch (wrappedError) {
    throw createError(
      ERROR_CODES.FFPROBE_NOT_AVAILABLE,
      `Unable to execute ffprobe at path: ${ffprobePath}`
    );
  }

  if (runResult.code !== 0) {
    const stderr = limitText(runResult.stderr, 1200);
    throw createError(
      ERROR_CODES.MP3_PROBE_FAILED,
      `ffprobe failed with exit code ${runResult.code}. ${stderr}`
    );
  }

  const metadata = parseProbeJson(runResult.stdout);
  const durationMs = parseDurationMs(metadata);

  return {
    ...buildProbeSummary(metadata, durationMs),
    diagnostics: {
      ffprobePath,
      stderr: limitText(runResult.stderr, 600)
    }
  };
}

module.exports = {
  probeAudioFile
};
