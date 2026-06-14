"use strict";

(function (globalScope) {
  const GENERATION_FORMATS = {
    PODCAST_DRILL_REAL: "podcast_drill_real",
    PODCAST_DRILL_DETERMINISTIC: "podcast_drill_deterministic",
    PROGRESSIVE_GRAMMAR_DRILL_REAL: "progressive_grammar_drill_real"
  };

  function resolveResponseKind(normalizedResponse) {
    const kind = normalizedResponse && typeof normalizedResponse.responseKind === "string"
      ? normalizedResponse.responseKind.trim()
      : "";
    return kind || "legacy_lesson";
  }

  function buildGenerationRequestPayload(topic, generationFormat, options) {
    const format = generationFormat === GENERATION_FORMATS.PODCAST_DRILL_DETERMINISTIC
      ? GENERATION_FORMATS.PODCAST_DRILL_DETERMINISTIC
      : generationFormat === GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL
        ? GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL
        : GENERATION_FORMATS.PODCAST_DRILL_REAL;

    const payload = {
      topic: String(topic || "").trim(),
      formatVersion: "episode_v1",
      episodeType: "podcast_drill",
      episodeGenerationMode: format === GENERATION_FORMATS.PODCAST_DRILL_DETERMINISTIC
        ? "deterministic"
        : "real"
    };

    if (format === GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL) {
      const input = options && typeof options === "object" ? options : {};
      const grammarTarget = String(input.grammarTarget || topic || "").trim();
      if (grammarTarget) {
        payload.grammarTarget = grammarTarget;
      }
      if (typeof input.learnerLevel === "string" && input.learnerLevel.trim()) {
        payload.learnerLevel = input.learnerLevel.trim();
      }
      if (Number.isFinite(Number(input.targetDurationSec))) {
        payload.targetDurationSec = Number(input.targetDurationSec);
      }
      if (Array.isArray(input.topicPreferences)) {
        payload.topicPreferences = input.topicPreferences;
      }
      payload.canonicalEpisodeType = "progressive_grammar_drill";
    }

    return payload;
  }

  function resolveDownloadState(audioMeta, scriptMeta) {
    const hasAudioLink = audioMeta && typeof audioMeta.src === "string" && audioMeta.src.trim();
    const hasScriptLink = scriptMeta && typeof scriptMeta.src === "string" && scriptMeta.src.trim();

    return {
      audio: hasAudioLink
        ? {
            visible: true,
            href: audioMeta.src,
            downloadName: audioMeta.downloadName || "lesson.mp3",
            text: "Download MP3"
          }
        : {
            visible: false,
            href: "",
            downloadName: "",
            text: "Download MP3"
          },
      script: hasScriptLink
        ? {
            visible: true,
            href: scriptMeta.src,
            downloadName: scriptMeta.downloadName || "lesson.txt",
            text: "Download script"
          }
        : {
            visible: false,
            href: "",
            downloadName: "",
            text: "Download script"
          }
    };
  }

  function utf8ByteLength(text) {
    const value = String(text || "");
    if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
      return Buffer.byteLength(value, "utf8");
    }
    return new TextEncoder().encode(value).length;
  }

  function buildBase64AudioDataUrl(base64Audio, contentType) {
    const base64 = String(base64Audio || "").trim();
    if (!base64) {
      return "";
    }
    const mime = String(contentType || "audio/mpeg").trim() || "audio/mpeg";
    return "data:" + mime + ";base64," + base64;
  }

  function buildScriptDataUrl(scriptText) {
    const text = String(scriptText || "");
    return "data:text/plain;charset=utf-8," + encodeURIComponent(text);
  }

  function normalizeLibraryLessonResponse(payload) {
    const input = payload && typeof payload === "object" ? payload : {};
    // Wrapper metadata ONLY - no fallback to canonical fields
    const formatVersion = String(input.formatVersion || "").trim();
    const episodeType = String(input.episodeType || "").trim();

    if (
      formatVersion === "episode_v1"
      && episodeType === "podcast_drill"
      && input.generationResult
      && input.generationResult.episode
    ) {
      const metadataForEpisode = input.metadata && typeof input.metadata === "object" ? input.metadata : {};
      const validationMetaForEpisode = input.validationMeta && typeof input.validationMeta === "object"
        ? Object.assign({}, input.validationMeta)
        : {};
      const explicitEpisodeMode = String(
        input.episodeGenerationMode
        || validationMetaForEpisode.episodeGenerationMode
        || ""
      ).trim();
      const normalizedEpisodeMode = explicitEpisodeMode || null;
      const episodeDiagnostics = input.diagnostics && typeof input.diagnostics === "object"
        ? Object.assign({}, input.diagnostics)
        : {};

      if (!episodeDiagnostics.generationMode && normalizedEpisodeMode) {
        episodeDiagnostics.generationMode = normalizedEpisodeMode;
      }
      if (!episodeDiagnostics.speechMode) {
        episodeDiagnostics.speechMode = "transcript_only";
      }
      if (!episodeDiagnostics.provider) {
        episodeDiagnostics.provider = "transcript_only";
      }

      const episodeRequestId = String(input.requestId || metadataForEpisode.generationRequestId || input.lessonId || "").trim() || null;

      const hasEmbeddedAudio = Boolean(input.audio && typeof input.audio === "object" && typeof input.audio.base64 === "string" && input.audio.base64.trim());
      const hasEmbeddedSync = Boolean(input.sync && typeof input.sync === "object" && Array.isArray(input.sync.instances));
      const hasEmbeddedScript = typeof input.scriptText === "string" && input.scriptText.length > 0;

      if (hasEmbeddedAudio || hasEmbeddedSync || hasEmbeddedScript) {
        const syncForEpisode = input.sync && typeof input.sync === "object" ? input.sync : { instances: [] };
        const audioForEpisode = input.audio && typeof input.audio === "object" ? input.audio : {};
        const durationCandidateForEpisode = Number.isFinite(episodeDiagnostics.mp3DurationMs)
          ? episodeDiagnostics.mp3DurationMs
          : Number.isFinite(syncForEpisode.durationMs)
            ? syncForEpisode.durationMs
            : null;

        return {
          status: "ok",
          requestId: episodeRequestId,
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          episodeGenerationMode: normalizedEpisodeMode,
          generationResult: input.generationResult,
          validationMeta: validationMetaForEpisode,
          diagnostics: episodeDiagnostics,
          audio: {
            src: buildBase64AudioDataUrl(audioForEpisode.base64, audioForEpisode.contentType),
            durationMs: durationCandidateForEpisode,
            byteLength: Number.isFinite(audioForEpisode.byteLength) ? audioForEpisode.byteLength : null,
            contentType: String(audioForEpisode.contentType || "audio/mpeg").trim() || "audio/mpeg",
            downloadName: "lesson.mp3"
          },
          script: {
            src: buildScriptDataUrl(String(input.scriptText || "")),
            byteLength: utf8ByteLength(String(input.scriptText || "")),
            contentType: "text/plain; charset=utf-8",
            downloadName: "lesson.txt"
          },
          sync: syncForEpisode
        };
      }

      return {
        status: "ok",
        requestId: episodeRequestId,
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: normalizedEpisodeMode,
        generationResult: input.generationResult,
        validationMeta: validationMetaForEpisode,
        diagnostics: episodeDiagnostics
      };
    }

    const metadata = input.metadata && typeof input.metadata === "object" ? input.metadata : {};
    const sync = input.sync && typeof input.sync === "object" ? input.sync : { instances: [] };
    const diagnostics = input.diagnostics && typeof input.diagnostics === "object" ? input.diagnostics : {};
    const validationMeta = input.validationMeta && typeof input.validationMeta === "object"
      ? Object.assign({}, input.validationMeta)
      : {};
    const settings = input.settings && typeof input.settings === "object" ? input.settings : null;
    if (settings) {
      validationMeta.settings = Object.assign({}, settings);
    }

    const audio = input.audio && typeof input.audio === "object" ? input.audio : {};
    const scriptText = String(input.scriptText || "");
    const lessonId = String(input.lessonId || "").trim();
    const requestId = String(metadata.generationRequestId || lessonId || "").trim() || null;

    const durationCandidate = Number.isFinite(diagnostics.mp3DurationMs)
      ? diagnostics.mp3DurationMs
      : Number.isFinite(sync.durationMs)
        ? sync.durationMs
        : null;

    return {
      status: "ok",
      requestId,
      lesson: input.lesson || null,
      validationMeta,
      diagnostics,
      audio: {
        src: buildBase64AudioDataUrl(audio.base64, audio.contentType),
        durationMs: durationCandidate,
        byteLength: Number.isFinite(audio.byteLength) ? audio.byteLength : null,
        contentType: String(audio.contentType || "audio/mpeg").trim() || "audio/mpeg",
        downloadName: "lesson.mp3"
      },
      script: {
        src: buildScriptDataUrl(scriptText),
        byteLength: utf8ByteLength(scriptText),
        contentType: "text/plain; charset=utf-8",
        downloadName: "lesson.txt"
      },
      sync
    };
  }

  const appApi = {
    GENERATION_FORMATS,
    buildGenerationRequestPayload,
    resolveResponseKind,
    resolveDownloadState,
    buildBase64AudioDataUrl,
    buildScriptDataUrl,
    normalizeLibraryLessonResponse
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = appApi;
  }

  globalScope.PrototypeApp = appApi;

  if (typeof document === "undefined") {
    return;
  }

  const state = {
    lesson: null,
    sync: null,
    syncInstances: [],
    transcriptSections: [],
    transcriptTrailingLines: [],
    assetsReady: false,
    enteredTopic: "",
    activeSegmentId: null,
    audioReady: false,
    audioMeta: null,
    scriptMeta: null,
    responseKind: "legacy_lesson",
    diagnostics: null,
    libraryLessons: [],
    currentLoadedLibraryLessonId: null,
    isGenerating: false,
    autoScrollEnabled: true,
    manualScrollSuspendedByUser: false,
    isProgrammaticScroll: false,
    manualScrollIntent: false
  };

  const progressStages = [
    "Generating episode transcript",
    "Validating episode contract",
    "Preparing transcript view",
    "Finalizing your episode"
  ];

  const dom = {
    topicInput: document.getElementById("topicInput"),
    topicHelp: document.getElementById("topicHelp"),
    generationFormatSelect: document.getElementById("generationFormatSelect"),
    generateBtn: document.getElementById("generateBtn"),
    libraryPanel: document.getElementById("libraryPanel"),
    refreshLibraryBtn: document.getElementById("refreshLibraryBtn"),
    libraryStatus: document.getElementById("libraryStatus"),
    libraryList: document.getElementById("libraryList"),
    sampleModeNote: document.getElementById("sampleModeNote"),
    progressPanel: document.getElementById("progressPanel"),
    progressText: document.getElementById("progressText"),
    lessonView: document.getElementById("lessonView"),
    lessonTitle: document.getElementById("lessonTitle"),
    lessonTopic: document.getElementById("lessonTopic"),
    enteredTopicLabel: document.getElementById("enteredTopicLabel"),
    repairStatus: document.getElementById("repairStatus"),
    audioNotice: document.getElementById("audioNotice"),
    playerWrap: document.getElementById("playerWrap"),
    audio: document.getElementById("lessonAudio"),
    playPauseBtn: document.getElementById("playPauseBtn"),
    seekBar: document.getElementById("seekBar"),
    currentTime: document.getElementById("currentTime"),
    totalTime: document.getElementById("totalTime"),
    jumpBackBtn: document.getElementById("jumpBackBtn"),
    jumpForwardBtn: document.getElementById("jumpForwardBtn"),
    speedSelect: document.getElementById("speedSelect"),
    transcriptList: document.getElementById("transcriptList"),
    transcriptPanel: document.getElementById("transcriptPanel"),
    autoScrollStatus: document.getElementById("autoScrollStatus"),
    returnToCurrentBtn: document.getElementById("returnToCurrentBtn"),
    audioDownload: document.getElementById("audioDownload"),
    scriptDownload: document.getElementById("scriptDownload"),
    developerReviewPanel: document.getElementById("developerReviewPanel"),
    developerReviewGrid: document.getElementById("developerReviewGrid"),
    errorPanel: document.getElementById("errorPanel"),
    errorList: document.getElementById("errorList")
  };

  const REVIEW_PLACEHOLDER = "—";

  async function initialize() {
    bindEvents();
    await applyMode();
    await refreshLibraryLessons();
  }

  function bindEvents() {
    dom.generateBtn.addEventListener("click", onGenerateClicked);

    if (dom.refreshLibraryBtn) {
      dom.refreshLibraryBtn.addEventListener("click", async function () {
        await refreshLibraryLessons();
      });
    }

    dom.playPauseBtn.addEventListener("click", function () {
      if (!hasLoadedAudio()) {
        return;
      }

      if (dom.audio.paused) {
        dom.audio.play();
      } else {
        dom.audio.pause();
      }
    });

    dom.jumpBackBtn.addEventListener("click", function () {
      if (!hasLoadedAudio()) {
        return;
      }
      dom.audio.currentTime = Math.max(0, dom.audio.currentTime - 5);
      syncNow();
    });

    dom.jumpForwardBtn.addEventListener("click", function () {
      if (!hasLoadedAudio()) {
        return;
      }
      dom.audio.currentTime = Math.min(dom.audio.duration || 0, dom.audio.currentTime + 5);
      syncNow();
    });

    dom.speedSelect.addEventListener("change", function () {
      dom.audio.playbackRate = Number(dom.speedSelect.value);
    });

    dom.seekBar.addEventListener("input", function () {
      if (!Number.isFinite(dom.audio.duration) || dom.audio.duration <= 0) {
        return;
      }
      const seekPercent = Number(dom.seekBar.value);
      const seekSeconds = (seekPercent / 100) * dom.audio.duration;
      dom.audio.currentTime = seekSeconds;
      syncNow();
    });

    dom.audio.addEventListener("timeupdate", syncNow);
    dom.audio.addEventListener("seeked", syncNow);

    dom.audio.addEventListener("play", function () {
      dom.playPauseBtn.textContent = "Pause";
      dom.playPauseBtn.setAttribute("aria-label", "Pause audio");
    });

    dom.audio.addEventListener("pause", function () {
      dom.playPauseBtn.textContent = "Play";
      dom.playPauseBtn.setAttribute("aria-label", "Play audio");
    });

    dom.audio.addEventListener("loadedmetadata", function () {
      state.audioReady = Number.isFinite(dom.audio.duration) && dom.audio.duration > 0;
      dom.totalTime.textContent = ShadowingSync.formatTime(dom.audio.duration);
      updateTranscriptButtonInteractivity();
      syncNow();
    });

    dom.audio.addEventListener("error", function () {
      state.audioReady = false;
      updateTranscriptButtonInteractivity();
      showErrors([
        "Audio could not be loaded for this playback-ready episode.",
        "Please generate again to refresh audio and playback metadata."
      ]);
    });

    dom.audio.addEventListener("ended", function () {
      if (state.activeSegmentId !== null) {
        state.activeSegmentId = null;
        updateTranscriptHighlight();
      }
    });

    const markManualScrollIntent = function () {
      state.manualScrollIntent = true;
    };

    dom.transcriptPanel.addEventListener("wheel", markManualScrollIntent, { passive: true });
    dom.transcriptPanel.addEventListener("touchstart", markManualScrollIntent, { passive: true });
    dom.transcriptPanel.addEventListener("pointerdown", markManualScrollIntent, { passive: true });
    dom.transcriptPanel.addEventListener("keydown", function (event) {
      const keys = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Space"];
      if (keys.includes(event.code)) {
        markManualScrollIntent();
      }
    });

    dom.transcriptPanel.addEventListener("scroll", function () {
      // Show pause message for any non-programmatic scroll (user manual scrolling)
      if (state.isProgrammaticScroll) {
        return;
      }

      state.manualScrollIntent = false;
      state.manualScrollSuspendedByUser = true;
      dom.autoScrollStatus.hidden = false;
      dom.returnToCurrentBtn.hidden = false;
    }, { passive: true });

    dom.returnToCurrentBtn.addEventListener("click", function () {
      state.manualScrollSuspendedByUser = false;
      dom.autoScrollStatus.hidden = true;
      dom.returnToCurrentBtn.hidden = true;
      scrollToActiveSegment();
    });

    document.addEventListener("keydown", onGlobalKeyDown);
  }

  async function applyMode() {
    clearErrors();
    dom.progressPanel.hidden = true;
    dom.lessonView.hidden = true;
    dom.repairStatus.hidden = true;

    setGenerationControlsEnabled(true);
    dom.sampleModeNote.textContent =
      "Playback-ready episode mode: requests use same-origin POST /api/generate-lesson for real podcast-drill generation.";
    dom.topicHelp.textContent =
      "Enter a Japanese, English, or Russian topic to generate a structured podcast-drill transcript.";

    if (dom.generationFormatSelect) {
      dom.generationFormatSelect.value = GENERATION_FORMATS.PODCAST_DRILL_REAL;
    }

    resetLoadedLessonState();
    state.assetsReady = true;
    dom.playerWrap.hidden = true;
    dom.audioNotice.hidden = false;
    dom.audioNotice.textContent = "Generate an episode to load audio and transcript sync.";
    dom.audioDownload.hidden = true;
    dom.scriptDownload.hidden = true;
    dom.transcriptList.innerHTML = "";
    hideDeveloperReviewPanel();
    if (dom.libraryPanel) {
      dom.libraryPanel.hidden = false;
    }
    dom.generateBtn.disabled = false;
  }

  function setLibraryStatus(message) {
    if (!dom.libraryStatus) {
      return;
    }
    dom.libraryStatus.textContent = String(message || "");
  }

  function formatLibrarySavedAt(savedAt) {
    const value = String(savedAt || "").trim();
    if (!value) {
      return "unknown save date";
    }
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      return value;
    }
    return date.toLocaleString();
  }

  function renderLibraryLessons() {
    if (!dom.libraryList) {
      return;
    }

    dom.libraryList.innerHTML = "";
    const lessons = Array.isArray(state.libraryLessons) ? state.libraryLessons : [];

    if (lessons.length === 0) {
      setLibraryStatus("No saved episodes yet.");
      return;
    }

    setLibraryStatus("Saved episodes: " + lessons.length);

    for (const lesson of lessons) {
      const item = document.createElement("li");
      item.className = "library-item";

      const info = document.createElement("div");
      const title = document.createElement("div");
      title.className = "library-item-title";
      title.textContent = String(lesson.title || "Untitled episode");

      const meta = document.createElement("div");
      meta.className = "library-item-meta";
      const formatVersion = String(lesson.formatVersion || "").trim().toLowerCase();
      const episodeType = String(lesson.episodeType || "").trim().toLowerCase();
      const isEpisodePreview = formatVersion === "episode_v1" && episodeType === "podcast_drill";
      const lessonKindLabel = isEpisodePreview ? "Transcript-only episode" : "Playback-ready episode";
      meta.textContent = "Type: " + lessonKindLabel
        + " | Topic: " + String(lesson.topic || "(none)")
        + " | Saved: " + formatLibrarySavedAt(lesson.savedAt);

      info.appendChild(title);
      info.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "library-item-actions";

      const loadBtn = document.createElement("button");
      loadBtn.type = "button";
      loadBtn.className = "button";
      loadBtn.textContent = "Load";
      loadBtn.addEventListener("click", async function () {
        await loadLibraryLesson(String(lesson.lessonId || ""));
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "button";
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", async function () {
        await deleteLibraryLesson(String(lesson.lessonId || ""));
      });

      actions.appendChild(loadBtn);
      actions.appendChild(deleteBtn);

      item.appendChild(info);
      item.appendChild(actions);
      dom.libraryList.appendChild(item);
    }
  }

  async function refreshLibraryLessons() {
    if (!dom.libraryList) {
      return;
    }

    setLibraryStatus("Loading saved episodes...");
    try {
      const response = await fetch("/api/library/lessons");
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok" || !Array.isArray(payload.lessons)) {
        setLibraryStatus("Could not load saved episodes.");
        state.libraryLessons = [];
        renderLibraryLessons();
        return;
      }

      state.libraryLessons = payload.lessons;
      renderLibraryLessons();
    } catch (_error) {
      setLibraryStatus("Could not load saved episodes.");
      state.libraryLessons = [];
      renderLibraryLessons();
    }
  }

  async function loadLibraryLesson(lessonId) {
    const normalizedId = String(lessonId || "").trim();
    if (!normalizedId) {
      return;
    }

    setLibraryStatus("Loading episode...");
    clearErrors();

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedId));
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok") {
        const errorLines = [
          payload && payload.userMessage ? payload.userMessage : "Could not load saved episode."
        ];
        if (payload && payload.errorMessage) {
          errorLines.push("Details: " + payload.errorMessage);
        }
        errorLines.push("Error codes: " + String((payload && payload.errorCodes ? payload.errorCodes : []).join(", ") || "none"));
        showErrors(errorLines);
        setLibraryStatus("Could not load saved episode.");
        return;
      }

      const normalizedResponse = LessonViewModel.normalizeGeneratedResponse(
        normalizeLibraryLessonResponse(payload)
      );

      if (!normalizedResponse.lesson) {
        showErrors(["Saved episode is missing required episode payload."]);
        setLibraryStatus("Could not load saved episode.");
        return;
      }

      resetLoadedLessonState();
      state.responseKind = resolveResponseKind(normalizedResponse);
      state.lesson = mapApiLessonToUiLesson(normalizedResponse.lesson);
      state.sync = normalizedResponse.sync;
      state.syncInstances = buildSyncInstancesForCurrentLesson();
      state.audioMeta = normalizedResponse.audio;
      state.scriptMeta = normalizedResponse.script;
      state.diagnostics = normalizedResponse.diagnostics;
      state.currentLoadedLibraryLessonId = normalizedId;

      const transcriptModel = LessonViewModel.buildTranscriptRenderModel(state.lesson, state.syncInstances);
      state.transcriptSections = transcriptModel.sections;
      state.transcriptTrailingLines = transcriptModel.trailingLines;

      dom.lessonTitle.textContent = state.lesson.title;
      dom.lessonTopic.textContent = state.lesson.topic;
      state.enteredTopic = (normalizedResponse.validationMeta && normalizedResponse.validationMeta.requestedTopic)
        ? normalizedResponse.validationMeta.requestedTopic
        : state.lesson.topic;
      dom.enteredTopicLabel.textContent = state.enteredTopic || "(loaded from library)";
      dom.lessonView.hidden = false;

      showRepairStatus(normalizedResponse.validationMeta, normalizedResponse.diagnostics);
      renderDeveloperReviewPanel(normalizedResponse);
      renderTranscript();
      applyDownloadState();

      if (state.responseKind === "episode_preview") {
        state.audioMeta = null;
        state.scriptMeta = null;
        applyDownloadState();
        dom.playerWrap.hidden = true;
        dom.audioNotice.hidden = false;
        dom.audioNotice.textContent = "Transcript-only episode: audio, sync, and downloads are not attached.";
        setLibraryStatus("Loaded episode preview: " + state.lesson.title);
        return;
      }

      if (!normalizedResponse.hasRequiredAudioAndSync || state.syncInstances.length === 0) {
        dom.playerWrap.hidden = true;
        dom.audioNotice.hidden = false;
        dom.audioNotice.textContent = "Saved episode text is available, but audio playback metadata was incomplete.";
        if (state.syncInstances.length === 0) {
          normalizedResponse.missingSyncFields.push("sync.instances (empty)");
        }
        showPhase6MissingFieldsError(normalizedResponse);
        setLibraryStatus("Loaded episode with incomplete playback metadata.");
        return;
      }

      dom.playerWrap.hidden = false;
      dom.audioNotice.hidden = true;

      state.audioReady = false;
      dom.audio.src = normalizedResponse.audio.src;
      dom.audio.load();

      setLibraryStatus("Loaded episode: " + state.lesson.title);
    } catch (_error) {
      showErrors(["Could not load saved episode."]);
      setLibraryStatus("Could not load saved episode.");
    }
  }

  async function deleteLibraryLesson(lessonId) {
    const normalizedId = String(lessonId || "").trim();
    if (!normalizedId) {
      return;
    }

    setLibraryStatus("Deleting episode...");

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedId), {
        method: "DELETE"
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok") {
        const errorLines = [
          payload && payload.userMessage ? payload.userMessage : "Could not delete saved episode."
        ];
        if (payload && payload.errorMessage) {
          errorLines.push("Details: " + payload.errorMessage);
        }
        errorLines.push("Error codes: " + String((payload && payload.errorCodes ? payload.errorCodes : []).join(", ") || "none"));
        showErrors(errorLines);
        setLibraryStatus("Could not delete saved episode.");
        return;
      }

      await refreshLibraryLessons();
      if (state.currentLoadedLibraryLessonId === normalizedId) {
        setLibraryStatus("Deleted episode from library. The currently loaded episode remains open until you switch.");
      }
    } catch (_error) {
      showErrors(["Could not delete saved episode."]);
      setLibraryStatus("Could not delete saved episode.");
    }
  }

  function formatReviewValue(value, options) {
    const cfg = options || {};

    if (Array.isArray(value)) {
      return value.length > 0 ? value.join(", ") : REVIEW_PLACEHOLDER;
    }

    if (typeof value === "boolean") {
      return value ? "true" : "false";
    }

    if (Number.isFinite(value)) {
      return cfg.unit ? `${value} ${cfg.unit}` : String(value);
    }

    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed || REVIEW_PLACEHOLDER;
    }

    if (!value || typeof value !== "object") {
      return REVIEW_PLACEHOLDER;
    }

    try {
      return JSON.stringify(value);
    } catch (_error) {
      return REVIEW_PLACEHOLDER;
    }
  }

  function buildSettingsSummary(settings) {
    if (!settings || typeof settings !== "object") {
      return REVIEW_PLACEHOLDER;
    }

    const keys = ["targetDurationSec", "learnerLevel", "lessonFocus", "repetitionIntensity", "pauseStyle"];
    const pairs = keys
      .filter((key) => Object.prototype.hasOwnProperty.call(settings, key))
      .map((key) => `${key}=${String(settings[key])}`);

    return pairs.length > 0 ? pairs.join(", ") : REVIEW_PLACEHOLDER;
  }

  function appendReviewRow(label, value, options) {
    const term = document.createElement("dt");
    term.textContent = label;

    const definition = document.createElement("dd");
    definition.textContent = formatReviewValue(value, options);

    dom.developerReviewGrid.appendChild(term);
    dom.developerReviewGrid.appendChild(definition);
  }

  function hideDeveloperReviewPanel() {
    if (!dom.developerReviewPanel || !dom.developerReviewGrid) {
      return;
    }

    dom.developerReviewPanel.hidden = true;
    dom.developerReviewPanel.open = false;
    dom.developerReviewGrid.innerHTML = "";
  }

  function renderDeveloperReviewPanel(normalizedResponse) {
    if (!dom.developerReviewPanel || !dom.developerReviewGrid) {
      return;
    }

    const review = LessonViewModel.buildDeveloperReviewModel(normalizedResponse);
    const durationReview = review.durationReview || {};
    const naturalnessReviewSummary = review.naturalnessReviewSummary || {};

    dom.developerReviewGrid.innerHTML = "";

    appendReviewRow("Request ID", review.requestId);
    appendReviewRow("Format version", review.formatVersion);
    appendReviewRow("Episode type", review.episodeType);
    appendReviewRow("Canonical format", review.format);
    appendReviewRow("Canonical episode type", review.episode_type);
    appendReviewRow("Generation mode", review.generationMode);
    appendReviewRow("Speech mode", review.speechMode);
    appendReviewRow("Speech provider", review.speechProvider);
    appendReviewRow("Requested topic", review.requestedTopic);
    appendReviewRow("Settings used", buildSettingsSummary(review.settings));
    appendReviewRow("Repair applied", review.repairApplied);
    appendReviewRow("Calculated estimated duration", review.calculatedEstimatedDurationSec, { unit: "sec" });
    appendReviewRow("Duration band", review.durationBand);
    appendReviewRow("Warning codes", review.warningCodes);
    appendReviewRow("Error codes", review.errorCodes);
    appendReviewRow("Experimental diagnostics", review.experimentalDiagnosticsSummary);

    if (naturalnessReviewSummary.warningCodeCount && naturalnessReviewSummary.warningCodeCount > 0) {
      appendReviewRow("Naturalness warnings", naturalnessReviewSummary.warningCodeCount);
      appendReviewRow("Naturalness warning codes", naturalnessReviewSummary.warningCodes);
      if (naturalnessReviewSummary.findings && naturalnessReviewSummary.findings.length > 0) {
        const findingMessages = naturalnessReviewSummary.findings
          .map(f => `${f.code}: ${f.message}`)
          .join(" | ");
        appendReviewRow("Naturalness findings", findingMessages);
      }
    }

    appendReviewRow("Duration review target", durationReview.targetDurationSec, { unit: "sec" });
    appendReviewRow("Duration review band", Number.isFinite(durationReview.targetMinSec) && Number.isFinite(durationReview.targetMaxSec)
      ? `${durationReview.targetMinSec}..${durationReview.targetMaxSec} sec`
      : REVIEW_PLACEHOLDER);
    appendReviewRow("Duration review estimated", durationReview.estimatedDurationSec, { unit: "sec" });
    appendReviewRow("Duration review actual audio", durationReview.actualAudioDurationSec, { unit: "sec" });
    appendReviewRow("Duration review sync", durationReview.syncDurationSec, { unit: "sec" });
    appendReviewRow("Duration review delta", durationReview.actualDeltaSec, { unit: "sec" });
    appendReviewRow("Duration review band result", durationReview.actualBand);

    appendReviewRow("Playback instance count", review.playbackInstanceCount);
    appendReviewRow("Unique synthesis request count", review.uniqueSynthesisRequestCount);
    appendReviewRow("MP3/audio duration", review.audioDurationMs, { unit: "ms" });
    appendReviewRow("Sync duration", review.syncDurationMs, { unit: "ms" });
    appendReviewRow("Audio/sync duration delta", review.audioSyncDurationDeltaMs, { unit: "ms" });
    appendReviewRow("MP3 URL", review.artifacts && review.artifacts.audioSrc);
    appendReviewRow("MP3 byte length", review.artifacts && review.artifacts.audioByteLength);
    appendReviewRow("Script URL", review.artifacts && review.artifacts.scriptSrc);
    appendReviewRow("Script byte length", review.artifacts && review.artifacts.scriptByteLength);

    dom.developerReviewPanel.hidden = false;
    dom.developerReviewPanel.open = false;
  }

  function setGenerationControlsEnabled(enabled) {
    const controls = [
      dom.generationFormatSelect
    ];

    for (const control of controls) {
      if (control) {
        control.disabled = !enabled;
      }
    }
  }

  function flattenSections(sections) {
    const output = [];
    for (const section of sections || []) {
      for (const segment of section.segments || []) {
        if (typeof segment === "string") {
          continue;
        }
        output.push(segment);
      }
    }
    return output;
  }

  function hasLoadedAudio() {
    return Boolean(state.audioReady && Number.isFinite(dom.audio.duration) && dom.audio.duration > 0);
  }

  function buildSyncInstancesForCurrentLesson() {
    if (state.sync && Array.isArray(state.sync.instances)) {
      return state.sync.instances;
    }

    if (state.sync && Array.isArray(state.sync.segments)) {
      return state.sync.segments.map(function (segment, index) {
        return {
          instanceId: "m1-" + index,
          sourceSegmentId: segment.id,
          playbackIndex: index,
          startMs: segment.startMs,
          speechEndMs: segment.endMs,
          endMs: segment.endMs
        };
      });
    }

    return [];
  }

  function resetLoadedLessonState() {
    dom.audio.pause();
    dom.audio.removeAttribute("src");
    dom.audio.load();

    state.lesson = null;
    state.sync = null;
    state.syncInstances = [];
    state.transcriptSections = [];
    state.transcriptTrailingLines = [];
    state.activeSegmentId = null;
    state.audioReady = false;
    state.audioMeta = null;
    state.scriptMeta = null;
    state.responseKind = "legacy_lesson";
    state.diagnostics = null;
    state.currentLoadedLibraryLessonId = null;
    state.manualScrollSuspendedByUser = false;
    state.isProgrammaticScroll = false;
    state.manualScrollIntent = false;

    dom.currentTime.textContent = "0:00";
    dom.totalTime.textContent = "0:00";
    dom.seekBar.value = "0";
    dom.transcriptList.innerHTML = "";
    dom.autoScrollStatus.hidden = true;
    dom.returnToCurrentBtn.hidden = true;
    dom.audioDownload.hidden = true;
    dom.scriptDownload.hidden = true;
    hideDeveloperReviewPanel();
  }

  function applyDownloadState() {
    const view = resolveDownloadState(state.audioMeta, state.scriptMeta);

    dom.audioDownload.hidden = !view.audio.visible;
    dom.audioDownload.textContent = view.audio.text;
    if (view.audio.visible) {
      dom.audioDownload.href = view.audio.href;
      dom.audioDownload.download = view.audio.downloadName;
    } else {
      dom.audioDownload.removeAttribute("href");
      dom.audioDownload.removeAttribute("download");
    }

    dom.scriptDownload.hidden = !view.script.visible;
    dom.scriptDownload.textContent = view.script.text;
    if (view.script.visible) {
      dom.scriptDownload.href = view.script.href;
      dom.scriptDownload.download = view.script.downloadName;
    } else {
      dom.scriptDownload.removeAttribute("href");
      dom.scriptDownload.removeAttribute("download");
    }
  }

  function renderTranscript() {
    dom.transcriptList.innerHTML = "";

    const appendSegmentItem = function (list, line) {
      if (!line || !line.sourceSegmentId) {
        return;
      }

      const item = document.createElement("li");
      item.className = "segment-item";

      const button = document.createElement("button");
      button.type = "button";
      button.className = "segment-button";
      button.dataset.segmentId = line.sourceSegmentId;
      const labelParts = [line.text];
      if (line.metaLabel) {
        labelParts.push("[" + line.metaLabel + "]");
      }
      const label = labelParts.join(" ");
      button.textContent = line.repeatMarker ? label + " (" + line.repeatMarker + ")" : label;
      button.setAttribute("aria-label", "Segment: " + label);

      button.addEventListener("click", function () {
        if (!hasLoadedAudio()) {
          return;
        }

        const targetInstance = ShadowingSync.getFirstInstanceForSource(state.syncInstances, line.sourceSegmentId);
        if (!targetInstance || !Number.isFinite(targetInstance.startMs)) {
          return;
        }

        dom.audio.currentTime = targetInstance.startMs / 1000;
        syncNow();
      });

      item.appendChild(button);
      list.appendChild(item);
    };

    // Track global item number for continuing numbering across sections
    let itemNumber = 1;

    for (const section of state.transcriptSections) {
      // Render section heading
      const heading = document.createElement("h4");
      heading.className = "section-heading";
      heading.textContent = section.label || section.derivedLabel || LessonViewModel.deriveSectionLabel(section.type);
      dom.transcriptList.appendChild(heading);

      // Create per-section list with continuing start value
      const list = document.createElement("ol");
      list.className = "transcript-list";
      if (itemNumber > 1) {
        list.setAttribute("start", itemNumber);
      }

      for (const line of section.transcriptLines || []) {
        appendSegmentItem(list, line);
        itemNumber++;
      }

      dom.transcriptList.appendChild(list);
    }

    // Render trailing lines (if any) in their own list with continuing numbering
    if (state.transcriptTrailingLines.length > 0) {
      const trailingList = document.createElement("ol");
      trailingList.className = "transcript-list";
      if (itemNumber > 1) {
        trailingList.setAttribute("start", itemNumber);
      }

      for (const line of state.transcriptTrailingLines) {
        appendSegmentItem(trailingList, line);
      }

      dom.transcriptList.appendChild(trailingList);
    }

    updateTranscriptButtonInteractivity();
    updateTranscriptHighlight();
  }

  function updateTranscriptButtonInteractivity() {
    const buttons = dom.transcriptList.querySelectorAll(".segment-button");
    const clickable = hasLoadedAudio() && state.syncInstances.length > 0;
    buttons.forEach(function (button) {
      const sourceSegmentId = button.dataset.segmentId;
      const hasMapping = Boolean(ShadowingSync.getFirstInstanceForSource(state.syncInstances, sourceSegmentId));
      button.disabled = !(clickable && hasMapping);
    });
  }

  function buildGeneratedScriptFallback(lessonModel) {
    const exportLines = [];
    exportLines.push("Title: " + (lessonModel.title || "Episode"));
    exportLines.push("Topic: " + (lessonModel.topic || ""));
    exportLines.push("");

    for (const section of lessonModel.sections || []) {
      const label = section.label || section.derivedLabel || LessonViewModel.deriveSectionLabel(section.type);
      exportLines.push("# " + label);
      for (const segment of section.segments || []) {
        if (typeof segment === "string") {
          continue;
        }
        exportLines.push(segment.text || segment.textJapanese || segment.text_japanese || "");
      }
      exportLines.push("");
    }

    return {
      src: "data:text/plain;charset=utf-8," + encodeURIComponent(exportLines.join("\n")),
      downloadName: "generated-lesson-script.txt"
    };
  }

  function mapApiLessonToUiLesson(lessonPayload) {
    const renderModel = LessonViewModel.buildLessonRenderModel(lessonPayload, { generated: true });
    
    // Wrapper metadata
    const wrapperFormatVersion = String((lessonPayload && lessonPayload.formatVersion) || "").trim() || null;
    const wrapperEpisodeType = String((lessonPayload && lessonPayload.episodeType) || "").trim() || null;
    
    // Canonical episode metadata
    const canonicalFormat = String((lessonPayload && lessonPayload.format) || "").trim() || null;
    const canonicalEpisodeType = String((lessonPayload && lessonPayload.episode_type) || "").trim() || null;

    return {
      title: lessonPayload.title,
      topic: lessonPayload.topic,
      formatVersion: wrapperFormatVersion,
      episodeType: wrapperEpisodeType,
      format: canonicalFormat,
      episode_type: canonicalEpisodeType,
      sections: renderModel.sections,
      segments: flattenSections(renderModel.sections)
    };
  }

  function showRepairStatus(validationMeta, diagnostics) {
    const details = [];
    if (validationMeta && validationMeta.repairApplied) {
      details.push("Repair was applied once before finalizing this episode.");
    }
    if (diagnostics && diagnostics.speechMode) {
      details.push("Speech mode: " + diagnostics.speechMode + ".");
    }

    if (details.length === 0) {
      dom.repairStatus.hidden = true;
      dom.repairStatus.textContent = "";
      return;
    }

    dom.repairStatus.hidden = false;
    dom.repairStatus.textContent = details.join(" ");
  }

  function showPhase6MissingFieldsError(normalizedResponse) {
    const fields = normalizedResponse.missingAudioFields.concat(normalizedResponse.missingSyncFields);
    showErrors([
      "Episode script was generated, but required audio playback metadata is incomplete.",
      "Missing fields: " + fields.join(", "),
      "Try generating again."
    ]);
  }

  function getSelectedGenerationFormatFromDom() {
    const value = dom.generationFormatSelect ? String(dom.generationFormatSelect.value || "").trim() : "";
    if (value === GENERATION_FORMATS.PODCAST_DRILL_DETERMINISTIC) {
      return GENERATION_FORMATS.PODCAST_DRILL_DETERMINISTIC;
    }
    if (value === GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL) {
      return GENERATION_FORMATS.PROGRESSIVE_GRAMMAR_DRILL_REAL;
    }
    return GENERATION_FORMATS.PODCAST_DRILL_REAL;
  }

  async function onGenerateClicked() {
    if (state.isGenerating) {
      return;
    }

    state.enteredTopic = dom.topicInput.value.trim();
    state.isGenerating = true;
    dom.generateBtn.disabled = true;
    dom.progressPanel.hidden = false;
    dom.lessonView.hidden = true;
    dom.progressText.textContent = "Generating podcast-drill episode.";
    dom.repairStatus.hidden = true;
    clearErrors();

    await generateMilestone2Lesson();
  }

  async function generateMilestone2Lesson() {
    try {
      resetLoadedLessonState();
      const requestPayload = buildGenerationRequestPayload(
        state.enteredTopic,
        getSelectedGenerationFormatFromDom()
      );

      const response = await fetch("/api/generate-lesson", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(requestPayload)
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        showErrors([
          "Generation failed because the server returned an unreadable response.",
          "Please retry."
        ]);
        return;
      }

      if (!response.ok || payload.status !== "ok") {
        const errorLines = [
          payload.userMessage || "Could not generate a valid episode. Your topic was preserved. Please retry."
        ];
        if (payload.errorMessage) {
          errorLines.push("Details: " + payload.errorMessage);
        }
        errorLines.push("Error codes: " + String((payload.errorCodes || []).join(", ") || "none"));
        showErrors(errorLines);
        return;
      }

      const normalizedResponse = LessonViewModel.normalizeGeneratedResponse(payload);
      if (!normalizedResponse.lesson) {
        showErrors(["Generation succeeded but episode payload is missing."]);
        return;
      }

      state.responseKind = resolveResponseKind(normalizedResponse);
      state.lesson = mapApiLessonToUiLesson(normalizedResponse.lesson);
      state.sync = normalizedResponse.sync;
      state.syncInstances = buildSyncInstancesForCurrentLesson();
      state.audioMeta = normalizedResponse.audio;
      state.scriptMeta = normalizedResponse.script;
      state.diagnostics = normalizedResponse.diagnostics;

      const transcriptModel = LessonViewModel.buildTranscriptRenderModel(state.lesson, state.syncInstances);
      state.transcriptSections = transcriptModel.sections;
      state.transcriptTrailingLines = transcriptModel.trailingLines;

      dom.lessonTitle.textContent = state.lesson.title;
      dom.lessonTopic.textContent = state.lesson.topic;
      dom.enteredTopicLabel.textContent = state.enteredTopic || "(no topic entered)";
      dom.lessonView.hidden = false;

      showRepairStatus(normalizedResponse.validationMeta, normalizedResponse.diagnostics);
      renderDeveloperReviewPanel(normalizedResponse);

      renderTranscript();

      if (state.responseKind === "episode_preview") {
        state.audioMeta = null;
        state.scriptMeta = null;
        applyDownloadState();
        dom.playerWrap.hidden = true;
        dom.audioNotice.hidden = false;
        dom.audioNotice.textContent = "Transcript-only episode: audio, sync, and downloads are not attached.";
        refreshLibraryLessons().catch(() => null);
        return;
      }

      if (!normalizedResponse.script || !normalizedResponse.script.src) {
        state.scriptMeta = buildGeneratedScriptFallback(state.lesson);
      }

      applyDownloadState();

      if (!normalizedResponse.hasRequiredAudioAndSync || state.syncInstances.length === 0) {
        dom.playerWrap.hidden = true;
        dom.audioNotice.hidden = false;
        dom.audioNotice.textContent = "Episode text is available, but audio playback metadata was incomplete.";
        if (state.syncInstances.length === 0) {
          normalizedResponse.missingSyncFields.push("sync.instances (empty)");
        }
        showPhase6MissingFieldsError(normalizedResponse);
        return;
      }

      dom.playerWrap.hidden = false;
      dom.audioNotice.hidden = true;

      state.audioReady = false;
      dom.audio.src = normalizedResponse.audio.src;
      dom.audio.load();

      refreshLibraryLessons().catch(() => null);
    } catch (_error) {
      showErrors([
        "Could not generate a valid episode. Your topic was preserved. Please retry.",
        "Network or server error occurred while contacting /api/generate-lesson."
      ]);
    } finally {
      dom.progressPanel.hidden = true;
      dom.generateBtn.disabled = false;
      state.isGenerating = false;
    }
  }

  function syncNow() {
    dom.currentTime.textContent = ShadowingSync.formatTime(dom.audio.currentTime);
    if (Number.isFinite(dom.audio.duration) && dom.audio.duration > 0) {
      dom.totalTime.textContent = ShadowingSync.formatTime(dom.audio.duration);
      dom.seekBar.value = String((dom.audio.currentTime / dom.audio.duration) * 100);
    } else {
      dom.seekBar.value = "0";
    }

    if (!hasLoadedAudio() || state.syncInstances.length === 0) {
      if (state.activeSegmentId !== null) {
        state.activeSegmentId = null;
        updateTranscriptHighlight();
      }
      return;
    }

    const currentMs = dom.audio.currentTime * 1000;
    const activeInstance = ShadowingSync.findActivePlaybackInstance(state.syncInstances, currentMs);
    const activeId = activeInstance ? activeInstance.sourceSegmentId : null;

    if (activeId !== state.activeSegmentId) {
      state.activeSegmentId = activeId;
      updateTranscriptHighlight();

      if (state.autoScrollEnabled && !state.manualScrollSuspendedByUser) {
        scrollToActiveSegment();
      }
    }
  }

  function updateTranscriptHighlight() {
    const buttons = dom.transcriptList.querySelectorAll(".segment-button");
    buttons.forEach(function (button) {
      const isActive = button.dataset.segmentId === state.activeSegmentId;
      button.classList.toggle("active", isActive);
      if (isActive) {
        button.setAttribute("aria-current", "true");
      } else {
        button.removeAttribute("aria-current");
      }
    });
  }

  function scrollToActiveSegment() {
    if (!state.activeSegmentId) {
      return;
    }

    const buttons = dom.transcriptList.querySelectorAll(".segment-button");
    let active = null;
    buttons.forEach(function (button) {
      if (button.dataset.segmentId === state.activeSegmentId) {
        active = button;
      }
    });

    if (!active) {
      return;
    }

    state.isProgrammaticScroll = true;
    active.scrollIntoView({ block: "center", behavior: "smooth" });
    window.setTimeout(function () {
      state.isProgrammaticScroll = false;
    }, 250);
  }

  function onGlobalKeyDown(event) {
    const tag = (event.target && event.target.tagName ? event.target.tagName : "").toLowerCase();
    const editable = event.target && event.target.isContentEditable;
    if (editable || tag === "input" || tag === "textarea" || tag === "select") {
      return;
    }

    if (!hasLoadedAudio()) {
      return;
    }

    if (event.code === "Space") {
      event.preventDefault();
      if (dom.audio.paused) {
        dom.audio.play();
      } else {
        dom.audio.pause();
      }
      return;
    }

    if (event.code === "ArrowLeft") {
      event.preventDefault();
      dom.audio.currentTime = Math.max(0, dom.audio.currentTime - 5);
      syncNow();
      return;
    }

    if (event.code === "ArrowRight") {
      event.preventDefault();
      dom.audio.currentTime = Math.min(dom.audio.duration || 0, dom.audio.currentTime + 5);
      syncNow();
      return;
    }

    if (event.code === "ArrowUp") {
      event.preventDefault();
      dom.audio.volume = Math.min(1, Number((dom.audio.volume + 0.1).toFixed(2)));
      return;
    }

    if (event.code === "ArrowDown") {
      event.preventDefault();
      dom.audio.volume = Math.max(0, Number((dom.audio.volume - 0.1).toFixed(2)));
    }
  }

  function showErrors(errors) {
    dom.errorPanel.hidden = false;
    dom.errorList.innerHTML = "";

    for (const message of errors) {
      const li = document.createElement("li");
      li.textContent = message;
      dom.errorList.appendChild(li);
    }
  }

  function clearErrors() {
    dom.errorPanel.hidden = true;
    dom.errorList.innerHTML = "";
  }

  initialize();
})(typeof window !== "undefined" ? window : globalThis);
