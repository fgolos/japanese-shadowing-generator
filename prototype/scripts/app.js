"use strict";

(function () {
  const state = {
    lesson: null,
    sync: null,
    assetsReady: false,
    enteredTopic: "",
    activeSegmentId: null,
    isSimulating: false,
    autoScrollEnabled: true,
    manualScrollSuspendedByUser: false,
    isProgrammaticScroll: false,
    manualScrollIntent: false
  };

  const progressStages = [
    "Creating the lesson script",
    "Preparing the audio",
    "Synchronizing the transcript",
    "Finalizing your lesson"
  ];

  const dom = {
    topicInput: document.getElementById("topicInput"),
    generateBtn: document.getElementById("generateBtn"),
    sampleModeNote: document.getElementById("sampleModeNote"),
    progressPanel: document.getElementById("progressPanel"),
    progressText: document.getElementById("progressText"),
    lessonView: document.getElementById("lessonView"),
    lessonTitle: document.getElementById("lessonTitle"),
    lessonTopic: document.getElementById("lessonTopic"),
    enteredTopicLabel: document.getElementById("enteredTopicLabel"),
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
    errorPanel: document.getElementById("errorPanel"),
    errorList: document.getElementById("errorList")
  };

  async function initialize() {
    bindEvents();
    await loadMockAssets();
  }

  function bindEvents() {
    dom.generateBtn.addEventListener("click", onGenerateClicked);

    dom.playPauseBtn.addEventListener("click", function () {
      if (dom.audio.paused) {
        dom.audio.play();
      } else {
        dom.audio.pause();
      }
    });

    dom.jumpBackBtn.addEventListener("click", function () {
      dom.audio.currentTime = Math.max(0, dom.audio.currentTime - 5);
      syncNow();
    });

    dom.jumpForwardBtn.addEventListener("click", function () {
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
      if (!state.lesson || !state.sync) {
        return;
      }

      dom.totalTime.textContent = ShadowingSync.formatTime(dom.audio.duration);
      validateAndFinalizeAssets();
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
      if (!state.manualScrollIntent || state.isProgrammaticScroll) {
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

  async function loadMockAssets() {
    try {
      const responses = await Promise.all([
        fetch("data/lesson.mock.json"),
        fetch("data/sync.mock.json")
      ]);

      if (!responses[0].ok || !responses[1].ok) {
        throw new Error("Could not load local mock JSON files.");
      }

      state.lesson = await responses[0].json();
      state.sync = await responses[1].json();

      dom.lessonTitle.textContent = state.lesson.title;
      dom.lessonTopic.textContent = state.lesson.topic;
      dom.audio.src = state.lesson.audio.src;
      dom.audioDownload.href = state.lesson.audio.src;
      dom.scriptDownload.href = "assets/downloads/lesson-script.txt";

      renderTranscript();
      dom.audio.load();
    } catch (error) {
      showErrors(["Failed to load local mock assets.", String(error.message || error)]);
    }
  }

  function validateAndFinalizeAssets() {
    const validation = ShadowingSync.validateSyncData(state.lesson, state.sync, dom.audio.duration);
    if (!validation.valid) {
      state.assetsReady = false;
      dom.generateBtn.disabled = true;
      showErrors(validation.errors);
      return;
    }

    state.assetsReady = true;
    dom.generateBtn.disabled = false;
    clearErrors();
  }

  function renderTranscript() {
    dom.transcriptList.innerHTML = "";

    const segmentById = new Map();
    for (const segment of state.lesson.segments) {
      segmentById.set(segment.id, segment);
    }

    const renderedIds = new Set();

    const appendSegmentItem = function (segment) {
      if (!segment || renderedIds.has(segment.id)) {
        return;
      }

      const item = document.createElement("li");
      item.className = "segment-item";

      const button = document.createElement("button");
      button.type = "button";
      button.className = "segment-button";
      button.dataset.segmentId = segment.id;
      button.textContent = segment.text;
      button.setAttribute("aria-label", "Seek to segment: " + segment.text);
      button.addEventListener("click", function () {
        const syncItem = state.sync.segments.find(function (entry) {
          return entry.id === segment.id;
        });
        if (!syncItem) {
          return;
        }

        dom.audio.currentTime = syncItem.startMs / 1000;
        syncNow();
      });

      item.appendChild(button);
      dom.transcriptList.appendChild(item);
      renderedIds.add(segment.id);
    };

    if (Array.isArray(state.lesson.sections)) {
      for (const section of state.lesson.sections) {
        const headingItem = document.createElement("li");
        headingItem.className = "section-heading-item";

        const heading = document.createElement("h4");
        heading.className = "section-heading";
        heading.textContent = section.label || "Section";
        headingItem.appendChild(heading);
        dom.transcriptList.appendChild(headingItem);

        if (Array.isArray(section.segments)) {
          for (const segmentId of section.segments) {
            appendSegmentItem(segmentById.get(segmentId));
          }
        }
      }
    }

    for (const segment of state.lesson.segments) {
      appendSegmentItem(segment);
    }
  }

  async function onGenerateClicked() {
    if (state.isSimulating || !state.assetsReady) {
      return;
    }

    state.enteredTopic = dom.topicInput.value.trim();
    state.isSimulating = true;
    dom.generateBtn.disabled = true;
    dom.progressPanel.hidden = false;
    dom.lessonView.hidden = true;

    dom.sampleModeNote.textContent =
      "Sample mode: any topic returns the same static lesson."
      + (state.enteredTopic ? " Entered topic: " + state.enteredTopic : "");

    for (const stage of progressStages) {
      dom.progressText.textContent = stage;
      // Simulate milestone-1 local generation progress without any backend.
      // eslint-disable-next-line no-await-in-loop
      await new Promise(function (resolve) {
        setTimeout(resolve, 700);
      });
    }

    dom.progressPanel.hidden = true;
    dom.lessonView.hidden = false;
    dom.enteredTopicLabel.textContent = state.enteredTopic || "(no topic entered)";
    dom.generateBtn.disabled = false;
    state.isSimulating = false;

    syncNow();
  }

  function syncNow() {
    if (!state.sync || !Array.isArray(state.sync.segments)) {
      return;
    }

    const currentMs = dom.audio.currentTime * 1000;
    const activeId = ShadowingSync.findActiveSegmentId(state.sync.segments, currentMs);

    dom.currentTime.textContent = ShadowingSync.formatTime(dom.audio.currentTime);
    if (Number.isFinite(dom.audio.duration) && dom.audio.duration > 0) {
      dom.totalTime.textContent = ShadowingSync.formatTime(dom.audio.duration);
      dom.seekBar.value = String((dom.audio.currentTime / dom.audio.duration) * 100);
    }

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
})();
