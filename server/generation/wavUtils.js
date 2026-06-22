"use strict";

const { ERROR_CODES } = require("./constants");
const { FIXED_WAV_PCM_FORMAT } = require("./audioFormat");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function assertBuffer(value, message) {
  if (!Buffer.isBuffer(value)) {
    throw createError(ERROR_CODES.INVALID_WAV, message);
  }
}

function createPcmWavBuffer(pcmBuffer, format) {
  assertBuffer(pcmBuffer, "PCM input must be a Buffer.");

  const fmt = {
    ...FIXED_WAV_PCM_FORMAT,
    ...(format || {})
  };

  if (fmt.audioFormat !== 1) {
    throw createError(ERROR_CODES.UNSUPPORTED_WAV_FORMAT, "Only PCM audioFormat=1 is supported.");
  }
  if (pcmBuffer.length <= 0) {
    throw createError(ERROR_CODES.INVALID_WAV, "PCM input must not be empty.");
  }
  if (pcmBuffer.length % fmt.blockAlign !== 0) {
    throw createError(ERROR_CODES.INVALID_WAV, "PCM byte length must be aligned to blockAlign.");
  }

  const fmtChunkSize = 16;
  const dataChunkSize = pcmBuffer.length;
  const riffSize = 4 + (8 + fmtChunkSize) + (8 + dataChunkSize);
  const wav = Buffer.alloc(8 + riffSize);

  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(riffSize, 4);
  wav.write("WAVE", 8, "ascii");

  let offset = 12;
  wav.write("fmt ", offset, "ascii");
  wav.writeUInt32LE(fmtChunkSize, offset + 4);
  wav.writeUInt16LE(fmt.audioFormat, offset + 8);
  wav.writeUInt16LE(fmt.channels, offset + 10);
  wav.writeUInt32LE(fmt.sampleRate, offset + 12);
  wav.writeUInt32LE(fmt.byteRate, offset + 16);
  wav.writeUInt16LE(fmt.blockAlign, offset + 20);
  wav.writeUInt16LE(fmt.bitsPerSample, offset + 22);

  offset += 8 + fmtChunkSize;
  wav.write("data", offset, "ascii");
  wav.writeUInt32LE(dataChunkSize, offset + 4);
  pcmBuffer.copy(wav, offset + 8);

  return wav;
}

function parsePcmWavBuffer(wavBuffer) {
  assertBuffer(wavBuffer, "WAV input must be a Buffer.");

  if (wavBuffer.length < 12) {
    throw createError(ERROR_CODES.INVALID_WAV, "WAV is truncated before RIFF header.");
  }

  const riffId = wavBuffer.toString("ascii", 0, 4);
  const waveId = wavBuffer.toString("ascii", 8, 12);
  // genericity-check: allow -- infrastructure literal per genericity policy
  // genericity-check: allow -- infrastructure literal per genericity policy
  if (riffId !== "RIFF" || waveId !== "WAVE") {
    throw createError(ERROR_CODES.INVALID_WAV, "Invalid RIFF/WAVE container.");
  }

  let offset = 12;
  let fmtChunk = null;
  let dataChunk = null;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    const chunkDataEnd = chunkDataStart + chunkSize;

    if (chunkDataEnd > wavBuffer.length) {
      throw createError(ERROR_CODES.INVALID_WAV, `Chunk ${chunkId} is truncated.`);
    }

    // genericity-check: allow -- infrastructure literal per genericity policy
    if (chunkId === "fmt " && !fmtChunk) {
      fmtChunk = {
        start: chunkDataStart,
        size: chunkSize
      };
    // genericity-check: allow -- infrastructure literal per genericity policy
    } else if (chunkId === "data" && !dataChunk) {
      dataChunk = {
        start: chunkDataStart,
        size: chunkSize
      };
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    offset = chunkDataStart + paddedSize;
  }

  if (!fmtChunk) {
    throw createError(ERROR_CODES.INVALID_WAV, "Missing fmt chunk.");
  }
  if (!dataChunk) {
    throw createError(ERROR_CODES.INVALID_WAV, "Missing data chunk.");
  }
  if (fmtChunk.size < 16) {
    throw createError(ERROR_CODES.INVALID_WAV, "fmt chunk is too small.");
  }

  const fmtStart = fmtChunk.start;
  const audioFormat = wavBuffer.readUInt16LE(fmtStart);
  const channels = wavBuffer.readUInt16LE(fmtStart + 2);
  const sampleRate = wavBuffer.readUInt32LE(fmtStart + 4);
  const byteRate = wavBuffer.readUInt32LE(fmtStart + 8);
  const blockAlign = wavBuffer.readUInt16LE(fmtStart + 12);
  const bitsPerSample = wavBuffer.readUInt16LE(fmtStart + 14);

  const bytesPerSample = Math.floor(bitsPerSample / 8);
  if (audioFormat !== FIXED_WAV_PCM_FORMAT.audioFormat) {
    throw createError(ERROR_CODES.UNSUPPORTED_WAV_FORMAT, "Only PCM WAV is supported.");
  }
  if (channels !== FIXED_WAV_PCM_FORMAT.channels) {
    throw createError(ERROR_CODES.UNSUPPORTED_WAV_FORMAT, "Only mono WAV is supported.");
  }
  if (sampleRate !== FIXED_WAV_PCM_FORMAT.sampleRate) {
    throw createError(ERROR_CODES.UNSUPPORTED_WAV_FORMAT, "Unexpected sample rate.");
  }
  if (bitsPerSample !== FIXED_WAV_PCM_FORMAT.bitsPerSample) {
    throw createError(ERROR_CODES.UNSUPPORTED_WAV_FORMAT, "Unexpected bit depth.");
  }
  if (blockAlign !== channels * bytesPerSample) {
    throw createError(ERROR_CODES.INVALID_WAV, "Invalid block alignment.");
  }
  if (byteRate !== sampleRate * blockAlign) {
    throw createError(ERROR_CODES.INVALID_WAV, "Invalid byte rate.");
  }
  if (dataChunk.size <= 0) {
    throw createError(ERROR_CODES.INVALID_WAV, "WAV data chunk is empty.");
  }
  if (dataChunk.size % blockAlign !== 0) {
    throw createError(ERROR_CODES.INVALID_WAV, "WAV data size is not aligned to sample blocks.");
  }

  const pcmBuffer = wavBuffer.subarray(dataChunk.start, dataChunk.start + dataChunk.size);
  const sampleCount = Math.floor(pcmBuffer.length / blockAlign);
  const durationMs = (sampleCount * 1000) / sampleRate;

  return {
    pcmBuffer,
    sampleRate,
    channels,
    bitsPerSample,
    bytesPerSample,
    sampleCount,
    durationMs
  };
}

module.exports = {
  createPcmWavBuffer,
  parsePcmWavBuffer
};