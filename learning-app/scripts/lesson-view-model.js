(function (globalScope) {
  "use strict";

  const EPISODE_PREVIEW_FORMAT_VERSION = "episode_v1";
  const EPISODE_PREVIEW_TYPE = "podcast_drill";
  const EPISODE_PREVIEW_KIND = "episode_v1_scaffolding";
  const EPISODE_REAL_KIND = "episode_v1_podcast_drill_real";
  // Section headings shown above the transcript, in Russian. Unknown types fall back to a readable form of the id.
  const EPISODE_SECTION_LABELS = {
    brief_intro: "Вступление",
    brief_outro: "Завершение",
    // Говорю сам
    production_practice: "Говорю сам",
    // Слушаю и повторяю
    progressive_sentences: "Предложения по нарастанию",
    // Диалоги
    natural_dialogue_first: "Диалог целиком",
    guided_dialogue: "Диалог по частям",
    natural_dialogue_final: "Диалог ещё раз",
    // Разбираю грамматику
    guided_warmup: "Разминка",
    recognition_drill: "Узнаём форму",
    production_drill: "Говорим сами",
    contrast_or_variation_drill: "Сравнение и варианты",
    dialogue_recognition: "Диалог: слушаем",
    dialogue_repeat: "Диалог: повторяем",
    dialogue_shadowing: "Диалог: говорим вместе",
    listening_quiz: "Проверка на слух",
    // Older types
    transformation_practice: "Преобразование форм",
    setup: "Подготовка",
    phrase_warmup: "Разминка по фразам",
    sentence_build: "Строим предложения",
    controlled_variation: "Варианты",
    mini_dialogue: "Мини-диалог",
    final_natural_pass: "Финальное прослушивание"
  };

  function deriveSectionLabel(sectionType) {
    const normalized = String(sectionType || "").trim();
    if (!normalized) {
      return "Раздел";
    }

    return normalized
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  function deriveEpisodeSectionLabel(sectionType) {
    const normalized = String(sectionType || "").trim();
    if (!normalized) {
      return "Раздел";
    }

    if (Object.prototype.hasOwnProperty.call(EPISODE_SECTION_LABELS, normalized)) {
      return EPISODE_SECTION_LABELS[normalized];
    }

    return normalized
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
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

    const role = typeof (segment && segment.role) === "string" ? segment.role.trim() : "";
    const interaction = typeof (segment && segment.interaction) === "string" ? segment.interaction.trim() : "";
    const metaParts = [];
    if (role) {
      metaParts.push(`role: ${role}`);
    }
    if (interaction) {
      metaParts.push(`interaction: ${interaction}`);
    }
    if (repeatCount > 1 && (role || interaction)) {
      metaParts.push(`repeat: ${repeatCount}`);
    }

    const requestedPauseAfterMs = Number(segment && segment.requestedPauseAfterMs);
    const actualPauseAfterMs = Number(segment && segment.actualPauseAfterMs);
    const pauseAfterMs = Number(segment && segment.pauseAfterMs);
    const pauseLabelParts = [];
    if (Number.isFinite(requestedPauseAfterMs) && requestedPauseAfterMs > 0) {
      pauseLabelParts.push(`requested_pause: ${requestedPauseAfterMs}ms`);
    }
    if (Number.isFinite(actualPauseAfterMs) && actualPauseAfterMs > 0) {
      pauseLabelParts.push(`actual_pause: ${actualPauseAfterMs}ms`);
    }
    if (pauseLabelParts.length === 0 && Number.isFinite(pauseAfterMs) && pauseAfterMs > 0) {
      pauseLabelParts.push(`pause: ${pauseAfterMs}ms`);
    }
    if (pauseLabelParts.length > 0) {
      metaParts.push(pauseLabelParts.join(" | "));
    }

    return {
      sourceSegmentId,
      sourceSegmentIds: [sourceSegmentId],
      text,
      role: role || null,
      interaction: interaction || null,
      pauseAfterMs: Number.isFinite(pauseAfterMs) ? pauseAfterMs : null,
      requestedPauseAfterMs: Number.isFinite(requestedPauseAfterMs) ? requestedPauseAfterMs : null,
      actualPauseAfterMs: Number.isFinite(actualPauseAfterMs) ? actualPauseAfterMs : null,
      metaLabel: metaParts.join(" | "),
      repeatCount,
      repeatMarker: repeatCount > 1 ? `x${repeatCount}` : ""
    };
  }

  function isJapaneseSpeakerRole(role) {
    const normalized = String(role || "").trim();
    return normalized === "speaker_male_ja" || normalized === "speaker_female_ja";
  }

  function shouldCollapseAdjacentRepeatLine(previousLine, nextLine) {
    if (!previousLine || !nextLine) {
      return false;
    }

    if (!isJapaneseSpeakerRole(previousLine.role) || !isJapaneseSpeakerRole(nextLine.role)) {
      return false;
    }

    const leftText = String(previousLine.text || "").trim();
    const rightText = String(nextLine.text || "").trim();
    if (!leftText || leftText !== rightText) {
      return false;
    }

    const leftSource = String(previousLine.sourceSegmentId || "").trim();
    const rightSource = String(nextLine.sourceSegmentId || "").trim();
    if (!leftSource || !rightSource || leftSource === rightSource) {
      return false;
    }

    return true;
  }

  function mergeTranscriptLines(previousLine, nextLine) {
    const mergedIds = [];
    for (const id of [].concat(previousLine.sourceSegmentIds || [], previousLine.sourceSegmentId || [])) {
      const normalized = String(id || "").trim();
      if (normalized && !mergedIds.includes(normalized)) {
        mergedIds.push(normalized);
      }
    }
    for (const id of [].concat(nextLine.sourceSegmentIds || [], nextLine.sourceSegmentId || [])) {
      const normalized = String(id || "").trim();
      if (normalized && !mergedIds.includes(normalized)) {
        mergedIds.push(normalized);
      }
    }

    const mergedRepeatCount = Math.max(1, Number(previousLine.repeatCount || 1)) + Math.max(1, Number(nextLine.repeatCount || 1));
    const mergedInteraction = [previousLine.interaction, nextLine.interaction]
      .map((value) => String(value || "").trim())
      .filter(Boolean)
      .filter((value, index, array) => array.indexOf(value) === index)
      .join("/");

    const metaParts = [];
    const role = String(previousLine.role || "").trim();
    if (role) {
      metaParts.push(`role: ${role}`);
    }
    if (mergedInteraction) {
      metaParts.push(`interaction: ${mergedInteraction}`);
    }
    if (mergedRepeatCount > 1 && (role || mergedInteraction)) {
      metaParts.push(`repeat: ${mergedRepeatCount}`);
    }

    const pauseParts = [];
    for (const pauseValue of [previousLine.pauseAfterMs, nextLine.pauseAfterMs]) {
      const numeric = Number(pauseValue);
      if (Number.isFinite(numeric) && numeric > 0) {
        pauseParts.push(numeric);
      }
    }
    if (pauseParts.length > 0) {
      metaParts.push(`pause: ${pauseParts.join("+")}ms`);
    }

    return {
      ...previousLine,
      sourceSegmentId: mergedIds[0] || previousLine.sourceSegmentId,
      sourceSegmentIds: mergedIds,
      interaction: mergedInteraction || previousLine.interaction,
      repeatCount: mergedRepeatCount,
      repeatMarker: mergedRepeatCount > 1 ? `x${mergedRepeatCount}` : "",
      metaLabel: metaParts.join(" | ")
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

        const previous = sectionLines.length > 0 ? sectionLines[sectionLines.length - 1] : null;
        if (shouldCollapseAdjacentRepeatLine(previous, line)) {
          sectionLines[sectionLines.length - 1] = mergeTranscriptLines(previous, line);
          continue;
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
    const input = payload && typeof payload === "object" ? payload : {};

    if (isEpisodePreviewPayload(input)) {
      const generationResult = input.generationResult;
      const episode = generationResult && generationResult.episode ? generationResult.episode : null;
      const lesson = episode ? normalizeEpisodePreviewLesson(episode) : null;
      return {
        responseKind: "episode_preview",
        isEpisodePreview: true,
        formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
        episodeType: EPISODE_PREVIEW_TYPE,
        lesson,
        validationMeta: input.validationMeta || null,
        requestId: input.requestId || null,
        lessonId: normalizeNonEmptyString(input.lessonId),
        generationLog: Array.isArray(input.generationLog) ? input.generationLog : [],
        episodeGenerationMode: normalizeNonEmptyString(input.episodeGenerationMode),
        diagnostics: input.diagnostics || (generationResult && generationResult.diagnostics) || null,
        audio: null,
        script: null,
        sync: { instances: [] },
        syncInstances: [],
        generationResult: generationResult || null,
        missingAudioFields: [],
        missingSyncFields: [],
        hasRequiredAudioAndSync: false,
        expectsLegacyAudioSync: false
      };
    }

    if (isEpisodeRealPayload(input)) {
      const generationResult = input.generationResult;
      const episode = generationResult && generationResult.episode ? generationResult.episode : null;
      const lesson = episode ? normalizeEpisodePreviewLesson(episode) : null;

      const missingAudioFields = [];
      const missingSyncFields = [];
      const audio = input.audio ? input.audio : null;
      if (!audio || typeof audio.src !== "string" || !audio.src.trim()) {
        missingAudioFields.push("audio.src");
      }

      const sync = input.sync ? input.sync : null;
      if (!sync || !Array.isArray(sync.instances)) {
        missingSyncFields.push("sync.instances");
      }

      // Some saved episode real records are transcript-only snapshots with no media fields.
      // Downgrade these to preview behavior so loading works without hard audio errors.
      if (missingAudioFields.length > 0 || missingSyncFields.length > 0) {
        const transcriptOnlyDiagnostics = input.diagnostics && typeof input.diagnostics === "object"
          ? Object.assign({}, input.diagnostics)
          : {};

        if (!normalizeNonEmptyString(transcriptOnlyDiagnostics.speechMode)) {
          transcriptOnlyDiagnostics.speechMode = "transcript_only";
        }
        if (!normalizeNonEmptyString(transcriptOnlyDiagnostics.provider)) {
          transcriptOnlyDiagnostics.provider = "transcript_only";
        }

        return {
          responseKind: "episode_preview",
          isEpisodePreview: true,
          formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
          episodeType: EPISODE_PREVIEW_TYPE,
          lesson,
          validationMeta: input.validationMeta || null,
          requestId: input.requestId || null,
          lessonId: normalizeNonEmptyString(input.lessonId),
          generationLog: Array.isArray(input.generationLog) ? input.generationLog : [],
          episodeGenerationMode: normalizeNonEmptyString(input.episodeGenerationMode),
          diagnostics: transcriptOnlyDiagnostics,
          audio: null,
          script: null,
          sync: { instances: [] },
          syncInstances: [],
          generationResult: generationResult || null,
          missingAudioFields: [],
          missingSyncFields: [],
          hasRequiredAudioAndSync: false,
          expectsLegacyAudioSync: false
        };
      }

      return {
        responseKind: "episode_real",
        isEpisodePreview: false,
        formatVersion: EPISODE_PREVIEW_FORMAT_VERSION,
        episodeType: EPISODE_PREVIEW_TYPE,
        lesson,
        validationMeta: input.validationMeta || null,
        requestId: input.requestId || null,
        lessonId: normalizeNonEmptyString(input.lessonId),
        generationLog: Array.isArray(input.generationLog) ? input.generationLog : [],
        episodeGenerationMode: normalizeNonEmptyString(input.episodeGenerationMode),
        diagnostics: input.diagnostics || (generationResult && generationResult.diagnostics) || null,
        audio,
        script: input.script || null,
        sync,
        syncInstances: sync && Array.isArray(sync.instances) ? sync.instances : [],
        generationResult: generationResult || null,
        missingAudioFields,
        missingSyncFields,
        hasRequiredAudioAndSync: missingAudioFields.length === 0 && missingSyncFields.length === 0,
        expectsLegacyAudioSync: false
      };
    }

    const missingAudioFields = [];
    const missingSyncFields = [];

    const audio = input.audio ? input.audio : null;
    if (!audio || typeof audio.src !== "string" || !audio.src.trim()) {
      missingAudioFields.push("audio.src");
    }

    const sync = input.sync ? input.sync : null;
    if (!sync || !Array.isArray(sync.instances)) {
      missingSyncFields.push("sync.instances");
    }

    return {
      responseKind: "legacy_lesson",
      isEpisodePreview: false,
      formatVersion: null,
      episodeType: null,
      lesson: input.lesson || null,
      validationMeta: input.validationMeta || null,
      requestId: input.requestId || null,
      lessonId: normalizeNonEmptyString(input.lessonId),
      generationLog: Array.isArray(input.generationLog) ? input.generationLog : [],
      episodeGenerationMode: normalizeNonEmptyString(input.episodeGenerationMode),
      diagnostics: input.diagnostics || null,
      audio,
      script: input.script || null,
      sync,
      syncInstances: sync && Array.isArray(sync.instances) ? sync.instances : [],
      missingAudioFields,
      missingSyncFields,
      hasRequiredAudioAndSync: missingAudioFields.length === 0 && missingSyncFields.length === 0,
      expectsLegacyAudioSync: true
    };
  }

  function isEpisodePreviewPayload(payload) {
    const generationResult = payload && payload.generationResult && typeof payload.generationResult === "object"
      ? payload.generationResult
      : null;
    const kind = generationResult && typeof generationResult.kind === "string"
      ? generationResult.kind.trim()
      : "";

    return payload
      && payload.formatVersion === EPISODE_PREVIEW_FORMAT_VERSION
      && payload.episodeType === EPISODE_PREVIEW_TYPE
      && kind === EPISODE_PREVIEW_KIND
      && generationResult
      && generationResult.episode
      && Array.isArray(generationResult.episode.sections);
  }

  function isEpisodeRealPayload(payload) {
    const generationResult = payload && payload.generationResult && typeof payload.generationResult === "object"
      ? payload.generationResult
      : null;
    const kind = generationResult && typeof generationResult.kind === "string"
      ? generationResult.kind.trim()
      : "";

    return payload
      && payload.formatVersion === EPISODE_PREVIEW_FORMAT_VERSION
      && payload.episodeType === EPISODE_PREVIEW_TYPE
      && kind === EPISODE_REAL_KIND
      && generationResult
      && generationResult.episode
      && Array.isArray(generationResult.episode.sections);
  }

  function normalizeEpisodePreviewLesson(episode) {
    const source = episode && typeof episode === "object" ? episode : {};
    const sourceSections = Array.isArray(source.sections) ? source.sections : [];
    const sections = [];
    const segments = [];

    for (let sectionIndex = 0; sectionIndex < sourceSections.length; sectionIndex += 1) {
      const section = sourceSections[sectionIndex] && typeof sourceSections[sectionIndex] === "object"
        ? sourceSections[sectionIndex]
        : {};
      const sourceSteps = Array.isArray(section.steps) ? section.steps : [];
      const normalizedSectionSegments = [];

      for (let stepIndex = 0; stepIndex < sourceSteps.length; stepIndex += 1) {
        const step = sourceSteps[stepIndex] && typeof sourceSteps[stepIndex] === "object"
          ? sourceSteps[stepIndex]
          : {};
        const id = normalizeNonEmptyString(step.id)
          || `episode-step-${sectionIndex + 1}-${stepIndex + 1}`;
        const repeatCount = Number.isFinite(step.repeatCount) && step.repeatCount > 0
          ? Math.floor(step.repeatCount)
          : 1;
        const segment = {
          id,
          text: String(step.text || ""),
          repeatCount,
          role: normalizeNonEmptyString(step.role),
          interaction: normalizeNonEmptyString(step.interaction),
          expectsLearnerResponse: typeof step.expectsLearnerResponse === "boolean"
            ? step.expectsLearnerResponse
            : null,
          pauseAfterMs: Number.isFinite(step.pauseAfterMs) ? step.pauseAfterMs : null,
          requestedPauseAfterMs: Number.isFinite(step.requestedPauseAfterMs)
            ? step.requestedPauseAfterMs
            : null,
          actualPauseAfterMs: Number.isFinite(step.actualPauseAfterMs)
            ? step.actualPauseAfterMs
            : null
        };
        normalizedSectionSegments.push(segment);
        segments.push(segment);
      }

      sections.push({
        id: normalizeNonEmptyString(section.id) || `episode-section-${sectionIndex + 1}`,
        type: normalizeNonEmptyString(section.type) || "section",
        label: deriveEpisodeSectionLabel(section.type),
        segments: normalizedSectionSegments
      });
    }

    // Wrapper metadata (API envelope)
    const wrapperFormatVersion = normalizeNonEmptyString(source.formatVersion) || EPISODE_PREVIEW_FORMAT_VERSION;
    const wrapperEpisodeType = normalizeNonEmptyString(source.episodeType) || EPISODE_PREVIEW_TYPE;

    // Canonical episode metadata (inside episode object)
    const canonicalFormat = normalizeNonEmptyString(source.format) || "podcast_drill";
    const canonicalEpisodeType = normalizeNonEmptyString(source.episode_type) || "shadowing_marathon";

    return {
      title: normalizeNonEmptyString(source.title) || "Предпросмотр занятия",
      topic: normalizeNonEmptyString(source.topic) || "",
      formatVersion: wrapperFormatVersion,
      episodeType: wrapperEpisodeType,
      format: canonicalFormat,
      episode_type: canonicalEpisodeType,
      sections,
      segments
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
    const isEpisodePreview = response.responseKind === "episode_preview" || response.isEpisodePreview === true;
    const validationMeta = response.validationMeta && typeof response.validationMeta === "object"
      ? response.validationMeta
      : {};
    const diagnostics = response.diagnostics && typeof response.diagnostics === "object"
      ? response.diagnostics
      : {};
    const generationResult = response.generationResult && typeof response.generationResult === "object"
      ? response.generationResult
      : {};
    const generationResultEpisode = generationResult.episode && typeof generationResult.episode === "object"
      ? generationResult.episode
      : {};
    const lesson = response.lesson && typeof response.lesson === "object" ? response.lesson : {};

    // Wrapper metadata from response or lesson
    const reviewFormatVersion = normalizeNonEmptyString(response.formatVersion)
      || normalizeNonEmptyString(lesson.formatVersion);
    const reviewEpisodeType = normalizeNonEmptyString(response.episodeType)
      || normalizeNonEmptyString(lesson.episodeType);

    // Canonical episode metadata from lesson, fallback to generationResult.episode
    const reviewFormat = normalizeNonEmptyString(lesson.format)
      || normalizeNonEmptyString(generationResultEpisode.format);
    const reviewEpisodeTypeCanonical = normalizeNonEmptyString(lesson.episode_type)
      || normalizeNonEmptyString(generationResultEpisode.episode_type);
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
    const generationMode = normalizeNonEmptyString(diagnostics.generationMode)
      || normalizeNonEmptyString(response.episodeGenerationMode)
      || normalizeNonEmptyString(validationMeta.episodeGenerationMode)
      || (isEpisodePreview ? "episode_preview" : null);
    const speechMode = normalizeNonEmptyString(diagnostics.speechMode)
      || (isEpisodePreview ? "transcript_only" : null);
    const speechProvider = normalizeNonEmptyString(diagnostics.provider)
      || (isEpisodePreview ? "transcript_only" : null);
    const requestedTopic = normalizeNonEmptyString(validationMeta.requestedTopic)
      || normalizeNonEmptyString(response.lesson && response.lesson.topic);
    const settings = validationMeta.settings && typeof validationMeta.settings === "object"
      ? validationMeta.settings
      : null;
    const settingsTargetDurationSec = normalizeFiniteNumber(settings && settings.targetDurationSec);
    const durationReviewTargetSec = normalizeFiniteNumber(durationReview.targetDurationSec);
    const resolvedDurationTargetSec = durationReviewTargetSec !== null
      ? durationReviewTargetSec
      : settingsTargetDurationSec;
    const resolvedDurationMinSec = normalizeFiniteNumber(durationReview.targetMinSec) !== null
      ? normalizeFiniteNumber(durationReview.targetMinSec)
      : Number.isFinite(resolvedDurationTargetSec)
        ? Math.round(resolvedDurationTargetSec * 0.9)
        : null;
    const resolvedDurationMaxSec = normalizeFiniteNumber(durationReview.targetMaxSec) !== null
      ? normalizeFiniteNumber(durationReview.targetMaxSec)
      : Number.isFinite(resolvedDurationTargetSec)
        ? Math.round(resolvedDurationTargetSec * 1.1)
        : null;
    const resolvedEstimatedDurationSec = normalizeFiniteNumber(durationReview.estimatedDurationSec);
    const resolvedActualAudioDurationSec = normalizeFiniteNumber(durationReview.actualAudioDurationSec) !== null
      ? normalizeFiniteNumber(durationReview.actualAudioDurationSec)
      : Number.isFinite(diagnosticsAudioDurationMs)
        ? Math.round(diagnosticsAudioDurationMs / 1000)
        : Number.isFinite(audioDurationMs)
          ? Math.round(audioDurationMs / 1000)
          : null;
    const resolvedSyncDurationSec = normalizeFiniteNumber(durationReview.syncDurationSec) !== null
      ? normalizeFiniteNumber(durationReview.syncDurationSec)
      : Number.isFinite(diagnosticsSyncDurationMs)
        ? Math.round(diagnosticsSyncDurationMs / 1000)
        : Number.isFinite(syncDurationMs)
          ? Math.round(syncDurationMs / 1000)
          : null;
    const resolvedActualDeltaSec = normalizeFiniteNumber(durationReview.actualDeltaSec) !== null
      ? normalizeFiniteNumber(durationReview.actualDeltaSec)
      : Number.isFinite(resolvedActualAudioDurationSec) && Number.isFinite(resolvedDurationTargetSec)
        ? Math.round(resolvedActualAudioDurationSec - resolvedDurationTargetSec)
        : null;
    const resolvedActualBand = normalizeNonEmptyString(durationReview.actualBand)
      || (Number.isFinite(resolvedActualAudioDurationSec)
        && Number.isFinite(resolvedDurationMinSec)
        && Number.isFinite(resolvedDurationMaxSec)
        ? (resolvedActualAudioDurationSec < resolvedDurationMinSec
          ? "short"
          : resolvedActualAudioDurationSec > resolvedDurationMaxSec
            ? "long"
            : "valid")
        : null);
    const warningCodes = normalizeStringArray(validationMeta.warningCodes).length > 0
      ? normalizeStringArray(validationMeta.warningCodes)
      : normalizeStringArray(generationResultEpisode.generationWarnings);

    return {
      requestId: normalizeNonEmptyString(response.requestId),
      formatVersion: reviewFormatVersion,
      episodeType: reviewEpisodeType,
      format: reviewFormat,
      episode_type: reviewEpisodeTypeCanonical,
      generationMode,
      speechMode,
      speechProvider,
      requestedTopic,
      settings,
      repairApplied: typeof validationMeta.repairApplied === "boolean" ? validationMeta.repairApplied : null,
      calculatedEstimatedDurationSec: normalizeFiniteNumber(validationMeta.calculatedEstimatedDurationSec)
        || resolvedEstimatedDurationSec,
      durationBand: normalizeNonEmptyString(validationMeta.durationBand),
      warningCodes,
      errorCodes: normalizeStringArray(validationMeta.errorCodes),
      experimentalDiagnosticsSummary: summarizeExperimentalDiagnostics(validationMeta.experimentalDiagnostics),
      naturalnessReviewSummary: summarizeNaturalnessReview(validationMeta.naturalnessReview),
      durationReview: {
        targetDurationSec: resolvedDurationTargetSec,
        targetMinSec: resolvedDurationMinSec,
        targetMaxSec: resolvedDurationMaxSec,
        estimatedDurationSec: resolvedEstimatedDurationSec,
        actualAudioDurationSec: resolvedActualAudioDurationSec,
        syncDurationSec: resolvedSyncDurationSec,
        actualDeltaSec: resolvedActualDeltaSec,
        actualBand: resolvedActualBand,
        estimatedDeltaSec: normalizeFiniteNumber(durationReview.estimatedDeltaSec),
        estimatedBand: normalizeNonEmptyString(durationReview.estimatedBand),
        estimateToActualDeltaSec: normalizeFiniteNumber(durationReview.estimateToActualDeltaSec),
        estimateToActualRatio: normalizeFiniteNumber(durationReview.estimateToActualRatio),
        syncToAudioDeltaSec: normalizeFiniteNumber(durationReview.syncToAudioDeltaSec),
        calibrationApplied: typeof durationReview.calibrationApplied === "boolean"
          ? durationReview.calibrationApplied
          : false,
        calibrationStatus: normalizeNonEmptyString(durationReview.calibrationStatus) || "not_run"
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
      audioNotice: generated ? "Звук приложен к занятиям, готовым к воспроизведению." : "",
      sections: (lesson.sections || []).map((section) => ({
        ...section,
        derivedLabel: deriveSectionLabel(section.type)
      }))
    };
  }

  const api = {
    deriveSectionLabel,
    deriveEpisodeSectionLabel,
    buildLessonRenderModel,
    buildTranscriptRenderModel,
    normalizeEpisodePreviewLesson,
    normalizeGeneratedResponse,
    buildDeveloperReviewModel
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  globalScope.LessonViewModel = api;
})(typeof window !== "undefined" ? window : globalThis);
