(function (globalScope) {
  "use strict";

  const SECTION_LABELS = {
    introduction: "Introduction",
    short_practice: "Short practice",
    expanded_practice: "Expanded practice",
    repeat_after: "Repeat-after practice",
    shadowing: "Shadowing",
    natural_speed: "Natural speed"
  };

  function deriveSectionLabel(sectionType) {
    return SECTION_LABELS[sectionType] || "Section";
  }

  function normalizeSegmentId(segment) {
    if (!segment || typeof segment !== "object") {
      return "";
    }

    if (typeof segment.id === "string" && segment.id.trim()) {
      return segment.id.trim();
    }

    if (typeof segment.segmentId === "string" && segment.segmentId.trim()) {
      return segment.segmentId.trim();
    }

    if (typeof segment.sourceSegmentId === "string" && segment.sourceSegmentId.trim()) {
      return segment.sourceSegmentId.trim();
    }

    return "";
  }

  function normalizeSegmentText(segment) {
    if (!segment || typeof segment !== "object") {
      return "";
    }

    if (typeof segment.text === "string") {
      return segment.text;
    }

    if (typeof segment.textJapanese === "string") {
      return segment.textJapanese;
    }

    if (typeof segment.text_japanese === "string") {
      return segment.text_japanese;
    }

    return "";
  }

  function countInstancesBySource(syncInstances) {
    const counts = new Map();
    if (!Array.isArray(syncInstances)) {
      return counts;
    }

    for (const instance of syncInstances) {
      const sourceSegmentId = String((instance && instance.sourceSegmentId) || "").trim();
      if (!sourceSegmentId) {
        continue;
      }

      counts.set(sourceSegmentId, (counts.get(sourceSegmentId) || 0) + 1);
    }

    return counts;
  }

  function buildTranscriptLine(segment, instanceCounts, fallbackIndex) {
    const sourceSegmentId = normalizeSegmentId(segment) || `segment-${fallbackIndex}`;
    const text = normalizeSegmentText(segment);

    const repeatFromSegment = Number(segment && segment.repeatCount);
    const repeatFromInstances = Number(instanceCounts.get(sourceSegmentId) || 1);
    const repeatCount = Math.max(
      1,
      Number.isFinite(repeatFromSegment) && repeatFromSegment > 0 ? repeatFromSegment : 1,
      Number.isFinite(repeatFromInstances) && repeatFromInstances > 0 ? repeatFromInstances : 1
    );

    return {
      sourceSegmentId,
      text,
      repeatCount,
      repeatMarker: repeatCount > 1 ? `x${repeatCount}` : ""
    };
  }

  function toSectionSegmentObjects(section, segmentById) {
    const output = [];
    for (const segmentOrId of section && Array.isArray(section.segments) ? section.segments : []) {
      if (typeof segmentOrId === "string") {
        const normalizedId = segmentOrId.trim();
        if (normalizedId && segmentById.has(normalizedId)) {
          output.push(segmentById.get(normalizedId));
        }
        continue;
      }

      if (segmentOrId && typeof segmentOrId === "object") {
        output.push(segmentOrId);
      }
    }

    return output;
  }

  function buildTranscriptRenderModel(lesson, syncInstances) {
    const normalizedLesson = lesson && typeof lesson === "object" ? lesson : {};
    const instanceCounts = countInstancesBySource(syncInstances);

    const segmentById = new Map();
    for (const segment of Array.isArray(normalizedLesson.segments) ? normalizedLesson.segments : []) {
      const segmentId = normalizeSegmentId(segment);
      if (segmentId) {
        segmentById.set(segmentId, segment);
      }
    }

    const rendered = new Set();
    let fallbackIndex = 0;

    const sections = [];
    for (const section of Array.isArray(normalizedLesson.sections) ? normalizedLesson.sections : []) {
      const sectionLines = [];
      const segmentObjects = toSectionSegmentObjects(section, segmentById);

      for (const segment of segmentObjects) {
        const segmentId = normalizeSegmentId(segment);
        if (segmentId && rendered.has(segmentId)) {
          continue;
        }

        const line = buildTranscriptLine(segment, instanceCounts, fallbackIndex);
        fallbackIndex += 1;

        if (segmentId) {
          rendered.add(segmentId);
        }

        sectionLines.push(line);
      }

      sections.push({
        ...section,
        derivedLabel: section.derivedLabel || deriveSectionLabel(section.type),
        transcriptLines: sectionLines
      });
    }

    const trailingLines = [];
    for (const segment of Array.isArray(normalizedLesson.segments) ? normalizedLesson.segments : []) {
      const segmentId = normalizeSegmentId(segment);
      if (segmentId && rendered.has(segmentId)) {
        continue;
      }

      const line = buildTranscriptLine(segment, instanceCounts, fallbackIndex);
      fallbackIndex += 1;

      if (segmentId) {
        rendered.add(segmentId);
      }

      trailingLines.push(line);
    }

    return {
      sections,
      trailingLines,
      allLines: sections.flatMap((section) => section.transcriptLines).concat(trailingLines)
    };
  }

  function normalizeGeneratedResponse(payload) {
    const missingAudioFields = [];
    const missingSyncFields = [];

    const audio = payload && payload.audio ? payload.audio : null;
    if (!audio || typeof audio.src !== "string" || !audio.src.trim()) {
      missingAudioFields.push("audio.src");
    }

    const sync = payload && payload.sync ? payload.sync : null;
    if (!sync || !Array.isArray(sync.instances)) {
      missingSyncFields.push("sync.instances");
    }

    return {
      lesson: payload && payload.lesson ? payload.lesson : null,
      validationMeta: payload && payload.validationMeta ? payload.validationMeta : null,
      requestId: payload ? payload.requestId : null,
      diagnostics: payload && payload.diagnostics ? payload.diagnostics : null,
      audio: audio,
      script: payload && payload.script ? payload.script : null,
      sync: sync,
      syncInstances: sync && Array.isArray(sync.instances) ? sync.instances : [],
      missingAudioFields,
      missingSyncFields,
      hasRequiredAudioAndSync: missingAudioFields.length === 0 && missingSyncFields.length === 0
    };
  }

  function normalizeFiniteNumber(value) {
    if (!Number.isFinite(value)) {
      return null;
    }
    return value;
  }

  function normalizeNonEmptyString(value) {
    if (typeof value !== "string") {
      return null;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }

  function normalizeStringArray(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((item) => normalizeNonEmptyString(item))
      .filter(Boolean);
  }

  function summarizeExperimentalDiagnostics(experimentalDiagnostics) {
    if (!experimentalDiagnostics || typeof experimentalDiagnostics !== "object") {
      return null;
    }

    const kind = normalizeNonEmptyString(experimentalDiagnostics.kind) || "diagnostics";
    const warnings = Array.isArray(experimentalDiagnostics.warningCodes)
      ? experimentalDiagnostics.warningCodes.length
      : 0;

    return `${kind} (${warnings} warning code${warnings === 1 ? "" : "s"})`;
  }

  function summarizeNaturalnessReview(naturalnessReview) {
    if (!naturalnessReview || typeof naturalnessReview !== "object") {
      return null;
    }

    const warningCodes = Array.isArray(naturalnessReview.warningCodes)
      ? naturalnessReview.warningCodes
      : [];

    if (warningCodes.length === 0) {
      return null;
    }

    return {
      warningCodeCount: warningCodes.length,
      warningCodes: warningCodes,
      findings: Array.isArray(naturalnessReview.findings) ? naturalnessReview.findings : [],
      caveat: normalizeNonEmptyString(naturalnessReview.caveat) || ""
    };
  }

  function buildDeveloperReviewModel(normalizedResponse) {
    const response = normalizedResponse && typeof normalizedResponse === "object" ? normalizedResponse : {};
    const validationMeta = response.validationMeta && typeof response.validationMeta === "object"
      ? response.validationMeta
      : {};
    const diagnostics = response.diagnostics && typeof response.diagnostics === "object"
      ? response.diagnostics
      : {};
    const durationReview = validationMeta.durationReview && typeof validationMeta.durationReview === "object"
      ? validationMeta.durationReview
      : {};

    const audio = response.audio && typeof response.audio === "object" ? response.audio : {};
    const script = response.script && typeof response.script === "object" ? response.script : {};
    const sync = response.sync && typeof response.sync === "object" ? response.sync : {};

    const diagnosticsAudioDurationMs = normalizeFiniteNumber(diagnostics.mp3DurationMs);
    const audioDurationMs = normalizeFiniteNumber(audio.durationMs);
    const diagnosticsSyncDurationMs = normalizeFiniteNumber(diagnostics.syncDurationMs);
    const syncDurationMs = normalizeFiniteNumber(sync.durationMs);

    return {
      requestId: normalizeNonEmptyString(response.requestId),
      generationMode: normalizeNonEmptyString(diagnostics.generationMode),
      speechMode: normalizeNonEmptyString(diagnostics.speechMode),
      speechProvider: normalizeNonEmptyString(diagnostics.provider),
      requestedTopic: normalizeNonEmptyString(validationMeta.requestedTopic),
      settings: validationMeta.settings && typeof validationMeta.settings === "object" ? validationMeta.settings : null,
      repairApplied: typeof validationMeta.repairApplied === "boolean" ? validationMeta.repairApplied : null,
      calculatedEstimatedDurationSec: normalizeFiniteNumber(validationMeta.calculatedEstimatedDurationSec),
      durationBand: normalizeNonEmptyString(validationMeta.durationBand),
      warningCodes: normalizeStringArray(validationMeta.warningCodes),
      errorCodes: normalizeStringArray(validationMeta.errorCodes),
      experimentalDiagnosticsSummary: summarizeExperimentalDiagnostics(validationMeta.experimentalDiagnostics),
      naturalnessReviewSummary: summarizeNaturalnessReview(validationMeta.naturalnessReview),
      durationReview: {
        targetDurationSec: normalizeFiniteNumber(durationReview.targetDurationSec),
        targetMinSec: normalizeFiniteNumber(durationReview.targetMinSec),
        targetMaxSec: normalizeFiniteNumber(durationReview.targetMaxSec),
        estimatedDurationSec: normalizeFiniteNumber(durationReview.estimatedDurationSec),
        actualAudioDurationSec: normalizeFiniteNumber(durationReview.actualAudioDurationSec),
        syncDurationSec: normalizeFiniteNumber(durationReview.syncDurationSec),
        actualDeltaSec: normalizeFiniteNumber(durationReview.actualDeltaSec),
        actualBand: normalizeNonEmptyString(durationReview.actualBand)
      },
      playbackInstanceCount: normalizeFiniteNumber(diagnostics.playbackInstanceCount),
      uniqueSynthesisRequestCount: normalizeFiniteNumber(diagnostics.uniqueSynthesisRequestCount),
      audioDurationMs: diagnosticsAudioDurationMs !== null ? diagnosticsAudioDurationMs : audioDurationMs,
      syncDurationMs: diagnosticsSyncDurationMs !== null ? diagnosticsSyncDurationMs : syncDurationMs,
      audioSyncDurationDeltaMs: normalizeFiniteNumber(diagnostics.durationDeltaMs),
      artifacts: {
        audioSrc: normalizeNonEmptyString(audio.src),
        audioByteLength: normalizeFiniteNumber(audio.byteLength),
        scriptSrc: normalizeNonEmptyString(script.src),
        scriptByteLength: normalizeFiniteNumber(script.byteLength)
      }
    };
  }

  function buildLessonRenderModel(lesson, options) {
    const generated = Boolean(options && options.generated);
    return {
      generated,
      audioEnabled: !generated,
      audioNotice: generated ? "Audio is provided in Milestone 3 generated responses." : "",
      sections: (lesson.sections || []).map((section) => ({
        ...section,
        derivedLabel: deriveSectionLabel(section.type)
      }))
    };
  }

  const api = {
    deriveSectionLabel,
    buildLessonRenderModel,
    buildTranscriptRenderModel,
    normalizeGeneratedResponse,
    buildDeveloperReviewModel,
    SECTION_LABELS
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  globalScope.LessonViewModel = api;
})(typeof window !== "undefined" ? window : globalThis);
