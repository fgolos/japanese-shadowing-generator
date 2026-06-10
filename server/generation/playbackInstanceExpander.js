"use strict";

const { ERROR_CODES, SYNTHESIS_SPEED_BOUNDS } = require("./constants");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isValidRepeatCount(value) {
  return Number.isInteger(value) && value >= 1;
}

function isValidSynthesisSpeed(value) {
  return Number.isFinite(value)
    && value >= SYNTHESIS_SPEED_BOUNDS.MIN
    && value <= SYNTHESIS_SPEED_BOUNDS.MAX;
}

function expandPlaybackInstances(lesson) {
  const sections = lesson && lesson.sections;
  if (!Array.isArray(sections) || sections.length === 0) {
    throw createError(
      ERROR_CODES.MISSING_LESSON_SECTIONS,
      "Lesson must include a non-empty sections array."
    );
  }

  const playbackInstances = [];
  const seenSegmentIds = new Set();
  let playbackIndex = 0;

  for (const section of sections) {
    const sectionId = String((section && section.id) || "").trim();
    const sectionType = section && section.type;
    const segments = (section && section.segments) || [];

    for (const segment of segments) {
      const sourceSegmentId = String((segment && segment.id) || "").trim();
      if (!sourceSegmentId) {
        throw createError(ERROR_CODES.MISSING_SEGMENT_ID, "Segment id is required for playback expansion.");
      }

      if (seenSegmentIds.has(sourceSegmentId)) {
        throw createError(
          ERROR_CODES.DUPLICATE_SOURCE_SEGMENT_ID,
          `Duplicate segment id found: ${sourceSegmentId}`
        );
      }
      seenSegmentIds.add(sourceSegmentId);

      const repeatCount = segment.repeatCount;
      if (!isValidRepeatCount(repeatCount)) {
        throw createError(
          ERROR_CODES.INVALID_REPEAT_COUNT,
          `Segment ${sourceSegmentId} has invalid repeatCount: ${segment.repeatCount}`
        );
      }

      const text = String(segment.text || "").trim();
      if (!text) {
        throw createError(
          ERROR_CODES.EMPTY_SEGMENT_TEXT,
          `Segment ${sourceSegmentId} has empty text.`
        );
      }

      const synthesisSpeed = segment.synthesisSpeed;
      if (!isValidSynthesisSpeed(synthesisSpeed)) {
        throw createError(
          ERROR_CODES.INVALID_SYNTHESIS_SPEED,
          `Segment ${sourceSegmentId} has invalid synthesisSpeed: ${segment.synthesisSpeed}`
        );
      }

      for (let i = 1; i <= repeatCount; i += 1) {
        playbackInstances.push({
          instanceId: `${sourceSegmentId}__${i}`,
          sourceSegmentId,
          sectionId,
          sectionType,
          playbackIndex,
          occurrence: i,
          text,
          repeatCount,
          pauseAfterMs: Number(segment.pauseAfterMs || 0),
          synthesisSpeed,
          practiceMode: segment.practiceMode,
          chunkType: segment.chunkType
        });
        playbackIndex += 1;
      }
    }
  }

  return playbackInstances;
}

module.exports = {
  expandPlaybackInstances
};