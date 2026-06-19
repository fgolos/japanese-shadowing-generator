(function (globalScope) {
  "use strict";

  const MAX_TRAILING_SILENCE_MS = 2000;

  function getInstanceSourceId(instance) {
    const sourceSegmentId = String((instance && instance.sourceSegmentId) || "").trim();
    if (sourceSegmentId) {
      return sourceSegmentId;
    }

    const sourceStepId = String((instance && instance.sourceStepId) || "").trim();
    if (sourceStepId) {
      return sourceStepId;
    }

    return "";
  }

  function findActiveSegmentIndex(segments, currentMs) {
    if (!Array.isArray(segments) || segments.length === 0) {
      return -1;
    }

    let left = 0;
    let right = segments.length - 1;

    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const segment = segments[mid];

      if (currentMs < segment.startMs) {
        right = mid - 1;
      } else if (currentMs >= segment.endMs) {
        left = mid + 1;
      } else {
        return mid;
      }
    }

    return -1;
  }

  function findActiveSegmentId(segments, currentMs) {
    const idx = findActiveSegmentIndex(segments, currentMs);
    return idx >= 0 ? segments[idx].id : null;
  }

  function findTimelineIndexByStart(instances, currentMs) {
    let left = 0;
    let right = instances.length - 1;

    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const instance = instances[mid];

      if (currentMs < instance.startMs) {
        right = mid - 1;
      } else if (currentMs >= instance.endMs) {
        left = mid + 1;
      } else {
        return mid;
      }
    }

    return -1;
  }

  function findActivePlaybackInstance(syncInstances, currentMs) {
    if (!Array.isArray(syncInstances) || syncInstances.length === 0) {
      return null;
    }

    const idx = findTimelineIndexByStart(syncInstances, currentMs);
    if (idx < 0) {
      return null;
    }

    const instance = syncInstances[idx];
    if (!Number.isFinite(instance.speechEndMs)) {
      return null;
    }

    if (currentMs >= instance.speechEndMs) {
      return null;
    }

    const sourceId = getInstanceSourceId(instance);
    return {
      ...instance,
      sourceSegmentId: sourceId || null
    };
  }

  function getFirstInstanceForSource(syncInstances, sourceSegmentId) {
    const normalizedSource = String(sourceSegmentId || "").trim();
    if (!normalizedSource || !Array.isArray(syncInstances)) {
      return null;
    }

    for (const instance of syncInstances) {
      if (getInstanceSourceId(instance) === normalizedSource) {
        return {
          ...instance,
          sourceSegmentId: normalizedSource
        };
      }
    }

    return null;
  }

  function mapInstanceToTranscriptLine(instance, transcriptLines) {
    if (!instance || !Array.isArray(transcriptLines)) {
      return null;
    }

    const sourceId = getInstanceSourceId(instance);
    if (!sourceId) {
      return null;
    }

    for (const line of transcriptLines) {
      const primaryId = String((line && line.sourceSegmentId) || "").trim();
      if (primaryId === sourceId) {
        return line;
      }

      const aliasIds = Array.isArray(line && line.sourceSegmentIds)
        ? line.sourceSegmentIds.map((id) => String(id || "").trim()).filter(Boolean)
        : [];
      if (aliasIds.includes(sourceId)) {
        return line;
      }
    }

    return null;
  }

  function validateSyncData(lesson, sync, audioDurationSec) {
    const errors = [];

    if (!lesson || !Array.isArray(lesson.segments)) {
      errors.push("Lesson data is missing a valid segments array.");
      return { valid: false, errors: errors };
    }

    if (!sync || !Array.isArray(sync.segments)) {
      errors.push("Synchronization data is missing a valid segments array.");
      return { valid: false, errors: errors };
    }

    if (!Number.isFinite(audioDurationSec) || audioDurationSec <= 0) {
      errors.push("Audio duration metadata is unavailable or invalid.");
      return { valid: false, errors: errors };
    }

    const lessonSegmentIds = new Set();
    for (const segment of lesson.segments) {
      if (!segment || typeof segment.id !== "string") {
        errors.push("Lesson contains a segment with an invalid id.");
        continue;
      }
      lessonSegmentIds.add(segment.id);
    }

    const maxAllowedMs = Math.floor(audioDurationSec * 1000);
    let prevEnd = -1;
    let lastEndMs = -1;

    for (let i = 0; i < sync.segments.length; i += 1) {
      const segment = sync.segments[i];
      if (!segment || typeof segment.id !== "string") {
        errors.push("Sync segment at index " + i + " has an invalid id.");
        continue;
      }

      if (!lessonSegmentIds.has(segment.id)) {
        errors.push("Sync segment id not found in lesson data: " + segment.id);
      }

      if (!Number.isFinite(segment.startMs) || !Number.isFinite(segment.endMs)) {
        errors.push("Sync segment " + segment.id + " has invalid timestamps.");
        continue;
      }

      if (segment.startMs < 0 || segment.endMs < 0) {
        errors.push("Sync segment " + segment.id + " has negative timestamp values.");
      }

      if (segment.startMs >= segment.endMs) {
        errors.push("Sync segment " + segment.id + " must satisfy startMs < endMs.");
      }

      if (i > 0) {
        if (segment.startMs < prevEnd) {
          errors.push("Sync segment " + segment.id + " overlaps with previous segment.");
        }
        if (segment.startMs < sync.segments[i - 1].startMs) {
          errors.push("Sync timestamps are not ordered by startMs.");
        }
      }

      if (segment.endMs > maxAllowedMs) {
        errors.push(
          "Sync segment " + segment.id + " exceeds audio duration metadata (" + maxAllowedMs + " ms)."
        );
      }

      prevEnd = segment.endMs;
      lastEndMs = segment.endMs;
    }

    if (sync.segments.length === 0) {
      errors.push("Synchronization data has no segments.");
    } else {
      const trailingSilenceMs = maxAllowedMs - lastEndMs;
      if (trailingSilenceMs > MAX_TRAILING_SILENCE_MS) {
        errors.push(
          "Synchronization timeline ends too early. Trailing silence is "
          + trailingSilenceMs
          + " ms; maximum allowed is "
          + MAX_TRAILING_SILENCE_MS
          + " ms."
        );
      }
    }

    return {
      valid: errors.length === 0,
      errors: errors
    };
  }

  function formatTime(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
      return "0:00";
    }

    const seconds = Math.floor(totalSeconds % 60);
    const minutes = Math.floor(totalSeconds / 60);
    return String(minutes) + ":" + String(seconds).padStart(2, "0");
  }

  const api = {
    findActiveSegmentIndex: findActiveSegmentIndex,
    findActiveSegmentId: findActiveSegmentId,
    findActivePlaybackInstance: findActivePlaybackInstance,
    getFirstInstanceForSource: getFirstInstanceForSource,
    mapInstanceToTranscriptLine: mapInstanceToTranscriptLine,
    validateSyncData: validateSyncData,
    formatTime: formatTime,
    MAX_TRAILING_SILENCE_MS: MAX_TRAILING_SILENCE_MS
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  globalScope.ShadowingSync = api;
})(typeof window !== "undefined" ? window : globalThis);
