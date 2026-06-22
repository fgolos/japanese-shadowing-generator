"use strict";

const DEFAULT_FFMPEG_PATH = "ffmpeg";
const DEFAULT_FFPROBE_PATH = "ffprobe";
const DEFAULT_MP3_BITRATE = "96k";
const DEFAULT_MP3_DURATION_TOLERANCE_MS = 100;

const MP3_OUTPUT = {
  extension: ".mp3",
  // genericity-check: allow -- infrastructure literal per genericity policy
  outputFormat: "audio-mpeg",
  contentType: "audio/mpeg"
};

function resolveExecutablePath(envValue, fallbackPath) {
  const value = String(envValue || "").trim();
  return value || fallbackPath;
}

function resolveMp3Phase3Config(options) {
  const cfg = options || {};
  const env = cfg.env || process.env;

  return {
    ffmpegPath: resolveExecutablePath(cfg.ffmpegPath || env.FFMPEG_PATH, DEFAULT_FFMPEG_PATH),
    ffprobePath: resolveExecutablePath(cfg.ffprobePath || env.FFPROBE_PATH, DEFAULT_FFPROBE_PATH),
    mp3Bitrate: String(cfg.mp3Bitrate || DEFAULT_MP3_BITRATE),
    durationToleranceMs: Number.isFinite(cfg.durationToleranceMs)
      ? cfg.durationToleranceMs
      : DEFAULT_MP3_DURATION_TOLERANCE_MS,
    output: MP3_OUTPUT
  };
}

module.exports = {
  DEFAULT_FFMPEG_PATH,
  DEFAULT_FFPROBE_PATH,
  DEFAULT_MP3_BITRATE,
  DEFAULT_MP3_DURATION_TOLERANCE_MS,
  MP3_OUTPUT,
  resolveMp3Phase3Config
};
