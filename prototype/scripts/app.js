"use strict";

(function (globalScope) {
  const PRACTICE_FORMATS = Object.freeze({
    AUTO: "auto",
    TRANSFORMATION_DRILL: "transformation_drill",
    PROGRESSIVE_SENTENCE_DRILL: "progressive_sentence_drill",
    DIALOGUE_PRACTICE: "dialogue_practice",
    VOCABULARY_DRILL: "vocabulary_drill",
    GUIDED_GRAMMAR_LESSON: "guided_grammar_lesson",
    ACTIVE_PRODUCTION_DRILL: "active_production_drill"
  });

  const REFERENCE_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
  const REFERENCE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
  // How many images the create form holds and how large they may be together.
  // These match the AI planner's default input limits (6 images, 20 MiB), which
  // reject a larger request outright. Anything that does not fit is reported to
  // the user, never dropped silently.
  const REFERENCE_IMAGE_MAX_COUNT = 6;
  const REFERENCE_IMAGE_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
  const PRACTICE_LENGTHS = Object.freeze(["short", "normal", "long"]);
  const DEFAULT_PRACTICE_LENGTH = "normal";
  const AUTOPLAY_STORAGE_KEY = "jsg.playback.autoplayOnOpen";

  function resolveResponseKind(normalizedResponse) {
    const kind = normalizedResponse && typeof normalizedResponse.responseKind === "string"
      ? normalizedResponse.responseKind.trim()
      : "";
    return kind || "legacy_lesson";
  }

  // Universal episode request builder for POST /api/generate-episode.
  // Produces the canonical universal request: free-form text plus the browser's
  // images in the order shown, an explicit-or-Auto practice format, and a
  // content-volume practice length (short/normal/long). Practice length selects
  // HOW MUCH unique content is generated; episode runtime is an observational
  // consequence, not a target. No content-source category and no client-side Auto
  // resolution are involved.
  function buildUniversalEpisodeRequestPayload(options) {
    const cfg = options && typeof options === "object" ? options : {};
    const trimmedText = String(cfg.text || "").trim();
    const practiceFormat = String(cfg.practiceFormat || PRACTICE_FORMATS.AUTO).trim() || PRACTICE_FORMATS.AUTO;

    const images = [];
    for (const image of Array.isArray(cfg.images) ? cfg.images : []) {
      if (!image || typeof image !== "object") {
        continue;
      }
      const mimeType = String(image.mimeType || "").trim().toLowerCase();
      const dataUrl = String(image.dataUrl || "").trim();
      if (mimeType && dataUrl) {
        images.push({ mimeType, dataUrl });
      }
    }

    const payload = {
      input: {
        text: trimmedText,
        images
      },
      practiceFormat
    };

    if (typeof cfg.practiceLength === "string" && cfg.practiceLength.trim()) {
      payload.practiceLength = cfg.practiceLength.trim();
    }

    // The explicit Mixed Review intent (catalog topic ids only). It only applies to an
    // Active Production Drill, so it is never sent with any other format.
    const mixed = cfg.mixedReview && typeof cfg.mixedReview === "object" ? cfg.mixedReview : null;
    if (mixed && practiceFormat === PRACTICE_FORMATS.ACTIVE_PRODUCTION_DRILL
      && Array.isArray(mixed.currentTopicIds) && Array.isArray(mixed.reviewTopicIds)) {
      payload.mixedReview = {
        currentTopicIds: mixed.currentTopicIds.slice(),
        reviewTopicIds: mixed.reviewTopicIds.slice()
      };
    }

    // The explicit library tags of an ordinary current-lesson request (catalog ids). A
    // Mixed Review carries its own ids, so the two are never sent together.
    const study = cfg.studySelection && typeof cfg.studySelection === "object" ? cfg.studySelection : null;
    if (study && !payload.mixedReview && Number.isInteger(study.lessonNumber) && Array.isArray(study.topicIds)) {
      payload.studySelection = {
        lessonNumber: study.lessonNumber,
        topicIds: study.topicIds.slice()
      };
    }

    return payload;
  }

  // Browser readiness for the universal request: at least non-empty trimmed text
  // OR at least one valid image. No source category and no format inference.
  function isUniversalEpisodeRequestReady(input) {
    const source = input && typeof input === "object" ? input : {};
    if (Boolean(source.isGenerating)) {
      return false;
    }
    const hasText = Boolean(String(source.text || "").trim());
    const hasImage = Boolean(source.hasImage);
    return hasText || hasImage;
  }

  // Map an episode's saved source inputs onto what the create form can hold.
  // Anything the form cannot represent is described in `limitations` for the
  // caller to display; nothing is left out without a message. The practice format
  // is restored exactly as requested, so a saved "auto" stays Auto.
  function buildReusedInputsFormModel(sourceInputs, options) {
    const source = sourceInputs && typeof sourceInputs === "object" ? sourceInputs : {};
    const input = source.input && typeof source.input === "object" ? source.input : {};
    const cfg = options && typeof options === "object" ? options : {};
    const availablePracticeFormats = Array.isArray(cfg.availablePracticeFormats) && cfg.availablePracticeFormats.length > 0
      ? cfg.availablePracticeFormats
      : Object.values(PRACTICE_FORMATS);
    const limitations = [];

    const savedImages = Array.isArray(input.images) ? input.images : [];
    const savedImageCount = savedImages.length;
    // Images are loaded in their saved order for as long as they fit the form's
    // limits. Loading stops at the first one that does not, so the form always
    // holds an unbroken leading run and the notice can name exactly what is left.
    const images = [];
    let totalBytes = 0;
    let stopReason = "";
    for (const savedImage of savedImages) {
      const candidate = savedImage && typeof savedImage === "object" ? savedImage : {};
      const mimeType = String(candidate.mimeType || "").trim().toLowerCase();
      const dataUrl = String(candidate.dataUrl || "").trim();
      const byteLength = estimateDataUrlByteLength(dataUrl);
      if (!mimeType || !dataUrl) {
        stopReason = "it could not be read";
        break;
      }
      if (images.length >= REFERENCE_IMAGE_MAX_COUNT) {
        stopReason = "this form holds at most " + REFERENCE_IMAGE_MAX_COUNT + " images";
        break;
      }
      if (totalBytes + byteLength > REFERENCE_IMAGE_MAX_TOTAL_BYTES) {
        stopReason = "this form holds at most " + formatByteCount(REFERENCE_IMAGE_MAX_TOTAL_BYTES) + " of images in total";
        break;
      }
      images.push({ mimeType, dataUrl, byteLength });
      totalBytes += byteLength;
    }

    if (images.length < savedImageCount) {
      const firstOmitted = images.length + 1;
      const omittedLabel = firstOmitted === savedImageCount
        ? "Image " + savedImageCount + " is"
        : "Images " + firstOmitted + "\u2013" + savedImageCount + " are";
      const loadedLabel = images.length === 0
        ? "No images are loaded."
        : (images.length === 1 ? "Only image 1 is loaded." : "Only images 1\u2013" + images.length + " are loaded.");
      limitations.push(
        "This episode was saved with " + savedImageCount + (savedImageCount === 1 ? " image" : " images")
        + ", but " + stopReason + ". " + loadedLabel + " " + omittedLabel
        + " not included here and will not be used if you generate from this form. "
        + "Every saved image stays with the original episode unless you regenerate it."
      );
    }

    const savedPracticeFormat = String(source.practiceFormat || "").trim();
    let practiceFormat = PRACTICE_FORMATS.AUTO;
    if (availablePracticeFormats.includes(savedPracticeFormat)) {
      practiceFormat = savedPracticeFormat;
    } else if (savedPracticeFormat) {
      limitations.push(
        "The saved practice format \"" + savedPracticeFormat + "\" is not available in this form, so Auto is selected instead."
      );
    }

    const savedPracticeLength = String(source.practiceLength || "").trim();
    let practiceLength = DEFAULT_PRACTICE_LENGTH;
    if (PRACTICE_LENGTHS.includes(savedPracticeLength)) {
      practiceLength = savedPracticeLength;
    } else if (savedPracticeLength) {
      limitations.push(
        "The saved practice length \"" + savedPracticeLength + "\" is not available in this form, so Normal is selected instead."
      );
    }

    return {
      text: typeof input.text === "string" ? input.text : "",
      images,
      practiceFormat,
      practiceLength,
      savedImageCount,
      // Saved Mixed Review topic ids (only meaningful with Active Production Drill);
      // the key is absent for every other episode.
      ...(source.mixedReview && typeof source.mixedReview === "object"
        && Array.isArray(source.mixedReview.currentTopicIds) && Array.isArray(source.mixedReview.reviewTopicIds)
        && practiceFormat === PRACTICE_FORMATS.ACTIVE_PRODUCTION_DRILL
        ? { mixedReview: { currentTopicIds: source.mixedReview.currentTopicIds.slice(), reviewTopicIds: source.mixedReview.reviewTopicIds.slice() } }
        : {}),
      // The saved library tags of an ordinary current-lesson request, restored as is.
      ...(source.studySelection && typeof source.studySelection === "object"
        && Number.isInteger(source.studySelection.lessonNumber) && Array.isArray(source.studySelection.topicIds)
        && !source.mixedReview
        ? { studySelection: { lessonNumber: source.studySelection.lessonNumber, topicIds: source.studySelection.topicIds.slice() } }
        : {}),
      limitations
    };
  }

  // Decoded size of a base64 data URL, from its length alone (nothing is decoded).
  function estimateDataUrlByteLength(dataUrl) {
    const text = String(dataUrl || "");
    const markerIndex = text.toLowerCase().indexOf("base64,");
    if (markerIndex < 0) {
      return 0;
    }
    const encoded = text.slice(markerIndex + "base64,".length);
    if (!encoded) {
      return 0;
    }
    const padding = encoded.endsWith("==") ? 2 : (encoded.endsWith("=") ? 1 : 0);
    return Math.max(0, Math.floor((encoded.length * 3) / 4) - padding);
  }

  function formatByteCount(bytes) {
    const megabytes = Number(bytes) / (1024 * 1024);
    return (Number.isInteger(megabytes) ? String(megabytes) : megabytes.toFixed(1)) + " MB";
  }

  function describeReferenceImageLimits() {
    return "Optional. Upload, paste, or drop up to " + REFERENCE_IMAGE_MAX_COUNT
      + " PNG, JPEG, or WebP images (" + formatByteCount(REFERENCE_IMAGE_MAX_BYTES) + " each, "
      + formatByteCount(REFERENCE_IMAGE_MAX_TOTAL_BYTES) + " in total). They are sent in the order shown.";
  }

  // Plain-language explanations for generation failures the user can act on.
  function describeKnownGenerationFailures(errorCodes) {
    const codes = Array.isArray(errorCodes) ? errorCodes : [];
    const explanations = [];
    if (codes.includes("EPISODE_PLANNER_PROVIDER_INPUT_TOO_LARGE")) {
      explanations.push(
        "The text and images together are larger than the planner accepts. Remove an image or shorten the text, then try again."
      );
    }
    return explanations;
  }

  // Decide which newly offered image files can join the images already attached.
  // Each candidate is judged in turn against the per-file rules and the form's
  // count and total-size limits. Returns the indexes to add and, for every file
  // that cannot be added, a message saying which file and why.
  function planReferenceImageAdditions(existingImages, candidateFiles) {
    const existing = Array.isArray(existingImages) ? existingImages : [];
    const candidates = Array.isArray(candidateFiles) ? candidateFiles : [];
    let count = existing.length;
    let totalBytes = existing.reduce(function (sum, image) {
      return sum + (Number(image && image.byteLength) || 0);
    }, 0);
    const acceptedIndexes = [];
    const rejections = [];

    candidates.forEach(function (file, index) {
      const label = file && typeof file.name === "string" && file.name.trim()
        ? "\u201c" + file.name.trim() + "\u201d"
        : "Image " + (index + 1);
      const validation = validateReferenceImageFile(file);
      if (!validation.valid) {
        rejections.push(label + " was not added. " + validation.message);
        return;
      }
      if (count >= REFERENCE_IMAGE_MAX_COUNT) {
        rejections.push(label + " was not added. At most " + REFERENCE_IMAGE_MAX_COUNT + " images can be attached.");
        return;
      }
      const size = Number(file.size) || 0;
      if (totalBytes + size > REFERENCE_IMAGE_MAX_TOTAL_BYTES) {
        rejections.push(
          label + " was not added. Attached images can total at most "
          + formatByteCount(REFERENCE_IMAGE_MAX_TOTAL_BYTES) + "."
        );
        return;
      }
      acceptedIndexes.push(index);
      count += 1;
      totalBytes += size;
    });

    return { acceptedIndexes, rejections };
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
            text: "⬇ MP3"
          }
        : {
            visible: false,
            href: "",
            downloadName: "",
            text: "⬇ MP3"
          },
      script: hasScriptLink
        ? {
            visible: true,
            href: scriptMeta.src,
            downloadName: scriptMeta.downloadName || "lesson.txt",
            text: "⬇ TXT"
          }
        : {
            visible: false,
            href: "",
            downloadName: "",
            text: "⬇ TXT"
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

  function summarizeArtifactSource(src, options) {
    const cfg = options || {};
    const trimmed = String(src || "").trim();
    const sourceLabel = String(cfg.sourceLabel || "Artifact").trim() || "Artifact";
    const maxLength = Number.isFinite(cfg.maxLength) && cfg.maxLength > 20 ? Math.floor(cfg.maxLength) : 120;
    const byteLength = Number.isFinite(cfg.byteLength) ? cfg.byteLength : null;

    if (!trimmed) {
      return "";
    }

    const dataUrlMatch = /^data:([^;,]+)(;base64)?,/i.exec(trimmed);
    if (dataUrlMatch) {
      const mime = dataUrlMatch[1] || "application/octet-stream";
      const encodingSuffix = dataUrlMatch[2] ? ", base64" : "";
      const sizeSuffix = byteLength !== null ? `, ${byteLength} bytes` : "";
      return `${sourceLabel} embedded in data URL (${mime}${encodingSuffix}${sizeSuffix})`;
    }

    if (/^blob:/i.test(trimmed)) {
      const sizeSuffix = byteLength !== null ? `, ${byteLength} bytes` : "";
      return `${sourceLabel} blob URL (${sizeSuffix ? sizeSuffix.slice(2) : "in-memory"})`;
    }

    if (trimmed.length <= maxLength) {
      return trimmed;
    }

    return `${trimmed.slice(0, maxLength - 3)}...`;
  }

  function formatPauseSeconds(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) {
      return "";
    }

    return (value / 1000).toFixed(2).replace(/\.00$/, "") + "s";
  }

  function toFriendlyTranscriptRole(role) {
    const normalized = String(role || "").trim();
    if (!normalized) {
      return "";
    }

    const roleMap = {
      speaker_female_ja: "Female speaker",
      speaker_male_ja: "Male speaker",
      narrator_en: "Narrator",
      narrator_ru: "Narrator",
      narrator_ja: "Narrator"
    };

    if (Object.prototype.hasOwnProperty.call(roleMap, normalized)) {
      return roleMap[normalized];
    }

    return normalized
      .split("_")
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  function buildTranscriptRoleBadge(line) {
    const rawRole = String(line && line.role || "").trim();
    const role = toFriendlyTranscriptRole(rawRole);
    if (role) {
      const iconMap = {
        speaker_female_ja: "F",
        speaker_male_ja: "M",
        narrator_en: "EN",
        narrator_ru: "RU",
        narrator_ja: "日"
      };

      return {
        icon: iconMap[rawRole] || "◉",
        label: role,
        roleClass: rawRole || "unknown"
      };
    }

    return {
      icon: "◉",
      label: "Speaker",
      roleClass: "unknown"
    };
  }

  function buildTranscriptRepeatBadge(line) {
    const interaction = String(line && line.interaction || "").trim();
    const repeatCount = Number(line && line.repeatCount);
    const pauseAfterMs = Number(line && line.pauseAfterMs);
    const requestedPauseAfterMs = Number(line && line.requestedPauseAfterMs);
    const actualPauseAfterMs = Number(line && line.actualPauseAfterMs);
    const hasLearnerPause = (Number.isFinite(pauseAfterMs) && pauseAfterMs > 0)
      || (Number.isFinite(requestedPauseAfterMs) && requestedPauseAfterMs > 0)
      || (Number.isFinite(actualPauseAfterMs) && actualPauseAfterMs > 0);
    const interactionTokens = interaction
      .split(/[\s/,|]+/)
      .map(function (token) { return String(token || "").trim(); })
      .filter(Boolean);
    const isLearnerResponseInteraction = interactionTokens.includes("repeat")
      || interactionTokens.includes("shadow")
      || interactionTokens.includes("answer");

    if (isLearnerResponseInteraction && hasLearnerPause) {
      return {
        count: Math.max(1, Number.isFinite(repeatCount) && repeatCount > 0 ? Math.floor(repeatCount) : 1),
        visible: true
      };
    }

    return {
      count: 0,
      visible: false
    };
  }

  function appendSanitizedRubyNodes(targetParent, sourceParent, inRubyContext, state, ownerDocument) {
    const nodes = sourceParent && sourceParent.childNodes ? sourceParent.childNodes : [];

    for (const node of nodes) {
      if (!node) {
        continue;
      }

      if (node.nodeType === 3) {
        targetParent.appendChild(ownerDocument.createTextNode(node.nodeValue || ""));
        continue;
      }

      if (node.nodeType !== 1) {
        continue;
      }

      const tagName = String(node.tagName || "").toLowerCase();

      if (tagName === "ruby") {
        const rubyElement = ownerDocument.createElement("ruby");
        appendSanitizedRubyNodes(rubyElement, node, true, state, ownerDocument);
        targetParent.appendChild(rubyElement);
        state.hasRubyMarkup = true;
        continue;
      }

      if (tagName === "rt" || tagName === "rp") {
        if (!inRubyContext) {
          targetParent.appendChild(ownerDocument.createTextNode(node.textContent || ""));
          continue;
        }

        const rubyChild = ownerDocument.createElement(tagName);
        appendSanitizedRubyNodes(rubyChild, node, true, state, ownerDocument);
        if (!rubyChild.childNodes.length) {
          rubyChild.textContent = node.textContent || "";
        }
        targetParent.appendChild(rubyChild);
        continue;
      }

      targetParent.appendChild(ownerDocument.createTextNode(node.textContent || ""));
    }
  }

  function renderSafeRubyText(container, value) {
    if (!container) {
      return;
    }

    const text = String(value || "");
    const ownerDocument = container.ownerDocument || (typeof document !== "undefined" ? document : null);

    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }

    if (!ownerDocument || typeof ownerDocument.createElement !== "function") {
      container.textContent = text;
      return;
    }

    const maybeRuby = /<\/?(?:ruby|rt|rp)\b/i.test(text);
    if (!maybeRuby) {
      container.textContent = text;
      return;
    }

    const template = ownerDocument.createElement("template");
    template.innerHTML = text;

    const fragment = ownerDocument.createDocumentFragment();
    const state = { hasRubyMarkup: false };
    appendSanitizedRubyNodes(fragment, template.content || template, false, state, ownerDocument);

    if (!state.hasRubyMarkup) {
      container.textContent = text;
      return;
    }

    container.appendChild(fragment);
  }

  function buildRepeatProgressBySource(syncInstances, currentMs) {
    const progress = new Map();
    if (!Array.isArray(syncInstances) || !Number.isFinite(currentMs)) {
      return progress;
    }

    for (const instance of syncInstances) {
      const sourceId = String(
        (instance && (instance.sourceSegmentId || instance.sourceStepId)) || ""
      ).trim();
      if (!sourceId) {
        continue;
      }

      const startMs = Number(instance && instance.startMs);
      const speechEndMs = Number(instance && instance.speechEndMs);
      const endMs = Number(instance && instance.endMs);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        continue;
      }

      if (!progress.has(sourceId)) {
        progress.set(sourceId, {
          total: 0,
          completed: 0,
          activeIndex: -1,
          activeInPause: false
        });
      }

      const sourceProgress = progress.get(sourceId);
      const occurrenceIndex = sourceProgress.total;
      sourceProgress.total += 1;

      if (currentMs >= endMs) {
        sourceProgress.completed += 1;
        continue;
      }

      if (sourceProgress.activeIndex < 0 && currentMs >= startMs && currentMs < endMs) {
        sourceProgress.activeIndex = occurrenceIndex;
        sourceProgress.activeInPause = Number.isFinite(speechEndMs) && currentMs >= speechEndMs;
      }
    }

    return progress;
  }

  function parseSegmentIds(value) {
    if (typeof value !== "string") {
      return [];
    }

    return value
      .split(",")
      .map(function (part) { return String(part || "").trim(); })
      .filter(Boolean);
  }

  function getFirstInstanceForAnySources(syncInstances, sourceIds) {
    if (!Array.isArray(sourceIds) || sourceIds.length === 0) {
      return null;
    }

    let best = null;
    for (const sourceId of sourceIds) {
      const instance = ShadowingSync.getFirstInstanceForSource(syncInstances, sourceId);
      if (!instance || !Number.isFinite(instance.startMs)) {
        continue;
      }
      if (!best || Number(instance.startMs) < Number(best.startMs)) {
        best = instance;
      }
    }

    return best;
  }

  function isSegmentIdActive(activeSegmentId, segmentIds) {
    const normalizedActive = String(activeSegmentId || "").trim();
    if (!normalizedActive) {
      return false;
    }
    return Array.isArray(segmentIds) && segmentIds.includes(normalizedActive);
  }

  function buildRepeatProgressForSources(syncInstances, currentMs, sourceIds, repeatCount) {
    const total = Number(repeatCount) > 0 ? Number(repeatCount) : 0;
    if (!Array.isArray(sourceIds) || sourceIds.length === 0 || !Array.isArray(syncInstances) || total <= 0 || !Number.isFinite(currentMs)) {
      return { completed: 0, activeIndex: -1, activeInPause: false };
    }

    const allowed = new Set(sourceIds);
    const matched = [];
    for (const instance of syncInstances) {
      const sourceId = String((instance && (instance.sourceSegmentId || instance.sourceStepId)) || "").trim();
      if (!sourceId || !allowed.has(sourceId)) {
        continue;
      }
      matched.push(instance);
    }

    let completed = 0;
    let activeIndex = -1;
    let activeInPause = false;
    for (let index = 0; index < matched.length; index += 1) {
      const instance = matched[index] || {};
      const startMs = Number(instance.startMs);
      const speechEndMs = Number(instance.speechEndMs);
      const endMs = Number(instance.endMs);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        continue;
      }

      if (currentMs >= endMs) {
        completed += 1;
        continue;
      }

      if (activeIndex < 0 && currentMs >= startMs && currentMs < endMs) {
        activeIndex = index;
        activeInPause = Number.isFinite(speechEndMs) && currentMs >= speechEndMs;
      }
    }

    return {
      completed: Math.min(completed, total),
      activeIndex,
      activeInPause
    };
  }

  function buildTranscriptDebugEntries(line) {
    const entries = [];
    const role = String(line && line.role || "").trim();
    const friendlyRole = toFriendlyTranscriptRole(role);
    const interaction = String(line && line.interaction || "").trim();
    const repeatCount = Number(line && line.repeatCount);
    const requestedPauseAfterMs = Number(line && line.requestedPauseAfterMs);
    const actualPauseAfterMs = Number(line && line.actualPauseAfterMs);
    const pauseAfterMs = Number(line && line.pauseAfterMs);

    if (role) {
      entries.push("Role: " + role + (friendlyRole ? " (" + friendlyRole + ")" : ""));
    }
    if (interaction) {
      entries.push("Interaction: " + interaction);
    }
    if (Number.isFinite(repeatCount) && repeatCount > 1) {
      entries.push("Repeat count: x" + repeatCount);
    }

    const pauseEntries = [];
    if (Number.isFinite(requestedPauseAfterMs) && requestedPauseAfterMs > 0) {
      pauseEntries.push("requested " + requestedPauseAfterMs + "ms");
    }
    if (Number.isFinite(actualPauseAfterMs) && actualPauseAfterMs > 0) {
      pauseEntries.push("actual " + actualPauseAfterMs + "ms");
    }
    if (!pauseEntries.length && Number.isFinite(pauseAfterMs) && pauseAfterMs > 0) {
      pauseEntries.push("pause " + pauseAfterMs + "ms");
    }
    if (pauseEntries.length > 0) {
      entries.push("Pause: " + pauseEntries.join(", "));
    }

    if (line && line.metaLabel) {
      entries.push("Raw: " + line.metaLabel);
    }

    return entries;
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

  function resolveLibraryLessonIdForRequestId(libraryLessons, requestId) {
    const normalizedRequestId = String(requestId || "").trim();
    if (!normalizedRequestId || !Array.isArray(libraryLessons)) {
      return null;
    }

    for (const lesson of libraryLessons) {
      const lessonId = String(lesson && lesson.lessonId || "").trim();
      if (!lessonId) {
        continue;
      }

      const generationRequestId = String(lesson && lesson.generationRequestId || "").trim();
      const lessonRequestId = String(lesson && lesson.requestId || "").trim();
      if (generationRequestId === normalizedRequestId || lessonRequestId === normalizedRequestId) {
        return lessonId;
      }
    }

    return null;
  }

  function isLibraryLessonActive(currentLoadedLibraryLessonId, lessonId) {
    const currentId = String(currentLoadedLibraryLessonId || "").trim();
    const candidateId = String(lessonId || "").trim();
    return Boolean(currentId) && Boolean(candidateId) && currentId === candidateId;
  }

  function isLibraryRowInteractiveTarget(target) {
    return Boolean(target && typeof target.closest === "function" && target.closest("input, button, label, select, a"));
  }

  function listFromArrayLike(value) {
    if (!value || typeof value.length !== "number") {
      return [];
    }
    try {
      return Array.from(value);
    } catch (_error) {
      const result = [];
      for (let index = 0; index < value.length; index += 1) {
        result.push(value[index]);
      }
      return result;
    }
  }

  // Every image file in a drop or paste, in the order supplied. When nothing in
  // it is an image, the first file is returned on its own so the caller can
  // explain why it was not accepted.
  function extractReferenceImageFilesFromDataTransfer(dataTransfer) {
    if (!dataTransfer || typeof dataTransfer !== "object") {
      return [];
    }

    const isImageFile = function (file) {
      return Boolean(file) && typeof file.type === "string" && file.type.toLowerCase().startsWith("image/");
    };

    const files = listFromArrayLike(dataTransfer.files).filter(Boolean);
    if (files.length > 0) {
      const imageFiles = files.filter(isImageFile);
      return imageFiles.length > 0 ? imageFiles : [files[0]];
    }

    const itemFiles = [];
    for (const item of listFromArrayLike(dataTransfer.items)) {
      if (!item || typeof item.getAsFile !== "function") {
        continue;
      }
      const file = item.getAsFile();
      if (file) {
        itemFiles.push(file);
      }
    }
    const imageItemFiles = itemFiles.filter(isImageFile);
    if (imageItemFiles.length > 0) {
      return imageItemFiles;
    }
    return itemFiles.length > 0 ? [itemFiles[0]] : [];
  }

  const appApi = {
    PRACTICE_FORMATS,
    REFERENCE_IMAGE_MAX_COUNT,
    REFERENCE_IMAGE_MAX_TOTAL_BYTES,
    buildUniversalEpisodeRequestPayload,
    isUniversalEpisodeRequestReady,
    buildReusedInputsFormModel,
    planReferenceImageAdditions,
    describeReferenceImageLimits,
    describeKnownGenerationFailures,
    resolveResponseKind,
    resolveDownloadState,
    sanitizeMp3DownloadNameBase,
    resolveBulkDownloadTitle,
    buildBase64AudioDataUrl,
    buildScriptDataUrl,
    summarizeArtifactSource,
    buildTranscriptRoleBadge,
    buildTranscriptRepeatBadge,
    renderSafeRubyText,
    buildTranscriptDebugEntries,
    buildRepeatProgressBySource,
    resolveLibraryLessonDisplayName,
    normalizeLibraryLessonResponse,
    resolveLibraryLessonIdForRequestId,
    isLibraryLessonActive,
    isLibraryRowInteractiveTarget,
    validateReferenceImageFile,
    extractReferenceImageFilesFromDataTransfer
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
    librarySelectedLessonIds: new Set(),
    libraryLastClickedLessonId: null,
    librarySortKey: "created",
    librarySortDirection: "desc",
    libraryEditingLessonId: null,
    currentLoadedLibraryLessonId: null,
    isGenerating: false,
    route: {
      view: "library",
      episodeId: null
    },
    autoScrollEnabled: false,
    manualScrollSuspendedByUser: false,
    isProgrammaticScroll: false,
    manualScrollIntent: false,
    activeSegmentInPause: false,
    autoplayOnOpen: false,
    requestAutoPlay: false,
    pendingDeleteEpisodeId: null,
    pendingDeleteEpisodeIds: [],
    pendingDeleteEpisodeCount: 1,
    isRenamingEpisode: false,
    // Images attached to the create form, in the order they will be sent:
    // { mimeType, dataUrl, byteLength, name }.
    referenceImages: [],
    // Whether the loaded episode has saved source inputs (fetched only on demand)
    // and a previous version kept for restore.
    sourceInputsAvailable: false,
    previousVersionAvailable: false,
    isLoadingSourceInputs: false,
    isRestoringPreviousVersion: false,
    // Set while the create form holds inputs reused from a saved episode:
    // { lessonId, displayName, limitations, previousVersionAvailable }.
    reuseSource: null,
    // Explicit Mixed Review intent prepared by the Study Context card (or restored
    // from a saved episode): { currentTopicIds, reviewTopicIds, summary } or null.
    mixedReview: null,
    studySelection: null,
    progressStartedAtMs: null,
    progressTimerId: null
  };

  const PROGRESS_STAGE_LABELS = {
    input_validation: "Validating request",
    planning: "AI planning episode",
    plan_validation: "Validating plan",
    adaptation: "Preparing practice",
    planned_input_validation: "Checking generator input",
    execution: "Starting generation",
    validate_input: "Input validated",
    generating_script: "Generating script",
    composing_episode: "Composing episode",
    generating_audio: "Generating audio",
    saving_artifacts: "Saving artifacts"
  };
  const PROGRESS_STAGE_CANONICAL = {
    script_generated: "generating_script",
    episode_composed: "composing_episode",
    audio_generated: "generating_audio"
  };
  const PROGRESS_STAGE_SEQUENCE = Object.keys(PROGRESS_STAGE_LABELS);

  const dom = {
    page: document.querySelector(".page"),
    libraryView: document.getElementById("libraryView"),
    generateView: document.getElementById("generateView"),
    playView: document.getElementById("playView"),
    lessonView: document.getElementById("playView"),
    libraryPanel: document.getElementById("libraryView"),
    libraryHeaderTitle: document.getElementById("libraryHeaderTitle"),
    runtimeModeBadge: document.getElementById("runtimeModeBadge"),
    libraryFooterSummary: document.getElementById("libraryFooterSummary"),
    librarySearch: document.getElementById("librarySearch"),
    librarySortHeaders: document.querySelectorAll(".library-sort-btn"),
    generateNewBtn: document.getElementById("generateNewBtn"),
    backToLibraryFromGenBtn: document.getElementById("backToLibraryFromGenBtn"),
    backToLibraryFromPlayBtn: document.getElementById("backToLibraryFromPlayBtn"),
    playNewBtn: document.getElementById("playNewBtn"),
    universalTextInput: document.getElementById("universalTextInput"),
    universalTextHelp: document.getElementById("universalTextHelp"),
    universalImageDropZone: document.getElementById("universalImageDropZone"),
    universalImageInput: document.getElementById("universalImageInput"),
    universalImageHelp: document.getElementById("universalImageHelp"),
    universalImageList: document.getElementById("universalImageList"),
    universalImageSelectBtn: document.getElementById("universalImageSelectBtn"),
    universalImageRemoveBtn: document.getElementById("universalImageRemoveBtn"),
    practiceFormatSelect: document.getElementById("practiceFormatSelect"),
    practiceFormatHelp: document.getElementById("practiceFormatHelp"),
    practiceFormatStatus: document.getElementById("practiceFormatStatus"),
    practiceLengthSelect: document.getElementById("practiceLengthSelect"),
    generateBtn: document.getElementById("generateBtn"),
    reuseInputsNotice: document.getElementById("reuseInputsNotice"),
    mixedReviewNotice: document.getElementById("mixedReviewNotice"),
    mixedReviewSummary: document.getElementById("mixedReviewSummary"),
    mixedReviewRemoveBtn: document.getElementById("mixedReviewRemoveBtn"),
    studySelectionNotice: document.getElementById("studySelectionNotice"),
    studySelectionSummary: document.getElementById("studySelectionSummary"),
    studySelectionRemoveBtn: document.getElementById("studySelectionRemoveBtn"),
    reuseInputsSummary: document.getElementById("reuseInputsSummary"),
    reuseInputsLimitations: document.getElementById("reuseInputsLimitations"),
    librarySelectAllVisible: document.getElementById("librarySelectAllVisible"),
    bulkDeleteBtn: document.getElementById("bulkDeleteBtn"),
    bulkDownloadMp3Btn: document.getElementById("bulkDownloadMp3Btn"),
    libraryList: document.getElementById("libraryList"),
    sampleModeNote: document.getElementById("sampleModeNote"),
    progressPanel: document.getElementById("progressPanel"),
    progressElapsedTimer: document.getElementById("progressElapsedTimer"),
    progressMilestoneLog: document.getElementById("progressMilestoneLog"),
    lessonTitle: document.getElementById("lessonTitle"),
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
    speedBtn: document.getElementById("speedBtn"),
    autoplayToggle: document.getElementById("autoplayToggle"),
    transcriptList: document.getElementById("transcriptList"),
    transcriptPanel: document.getElementById("transcriptPanel"),
    autoScrollStatus: document.getElementById("autoScrollStatus"),
    returnToCurrentBtn: document.getElementById("returnToCurrentBtn"),
    audioDownload: document.getElementById("audioDownload"),
    scriptDownload: document.getElementById("scriptDownload"),
    developerReviewPanel: document.getElementById("developerReviewPanel"),
    developerReviewGrid: document.getElementById("developerReviewGrid"),
    errorPanel: document.getElementById("errorPanel"),
    errorList: document.getElementById("errorList"),
    episodeRenameBtn: document.getElementById("episodeRenameBtn"),
    episodeReuseInputsBtn: document.getElementById("episodeReuseInputsBtn"),
    episodeRestorePreviousBtn: document.getElementById("episodeRestorePreviousBtn"),
    episodeActionStatus: document.getElementById("episodeActionStatus"),
    regenerateBtn: document.getElementById("regenerateBtn"),
    regenerateConfirmModal: document.getElementById("regenerateConfirmModal"),
    regenerateConfirmMessage: document.getElementById("regenerateConfirmMessage"),
    regenerateConfirmCancel: document.getElementById("regenerateConfirmCancel"),
    regenerateConfirmOk: document.getElementById("regenerateConfirmOk"),
    episodeFavoriteBtn: document.getElementById("episodeFavoriteBtn"),
    episodeDeleteBtn: document.getElementById("episodeDeleteBtn"),
    deleteConfirmModal: document.getElementById("deleteConfirmModal"),
    deleteConfirmMessage: document.getElementById("deleteConfirmMessage"),
    deleteConfirmCancel: document.getElementById("deleteConfirmCancel"),
    deleteConfirmOk: document.getElementById("deleteConfirmOk")
  };

  // View management for single-page Library -> Generate -> Play flow.
  const viewManager = {
    currentView: "library",
    views: ["library", "generate", "play"],

    getViewElement(viewName) {
      if (viewName === "library") {
        return dom.libraryView;
      }
      if (viewName === "generate") {
        return dom.generateView;
      }
      if (viewName === "play") {
        return dom.playView;
      }
      return null;
    },

    prefersReducedMotion() {
      return Boolean(globalScope.matchMedia && globalScope.matchMedia("(prefers-reduced-motion: reduce)").matches);
    },

    setCurrentView(viewName) {
      if (!this.views.includes(viewName)) {
        return;
      }

      if (this.currentView === viewName) {
        return;
      }

      this.currentView = viewName;
      if (dom.page) {
        dom.page.setAttribute("data-view", viewName);
      }

      this.updateVisibility();
    },

    updateVisibility() {
      for (const name of this.views) {
        const element = this.getViewElement(name);
        if (!element) {
          continue;
        }
        const isActive = this.currentView === name;
        element.hidden = !isActive;
        element.classList.toggle("is-active", isActive);

        if (!isActive) {
          element.classList.remove("is-enter");
          continue;
        }

        if (!this.prefersReducedMotion()) {
          element.classList.remove("is-enter");
          // Restart enter animation each time view changes.
          void element.offsetWidth;
          element.classList.add("is-enter");
        }
      }
    },

    showLibrary() {
      this.setCurrentView("library");
    },

    showGenerate() {
      this.setCurrentView("generate");
    },

    showPlay() {
      this.setCurrentView("play");
    }
  };

  viewManager.updateVisibility();

  const REVIEW_PLACEHOLDER = "—";
  const PLAYBACK_SPEEDS = [0.8, 1, 1.2, 1.5];

  function normalizeRoute(routeLike) {
    if (!routeLike || typeof routeLike !== "object") {
      return {
        view: "library",
        episodeId: null
      };
    }

    const view = String(routeLike.view || "").trim().toLowerCase();
    const normalizedView = (view === "library" || view === "create" || view === "episode")
      ? view
      : "library";
    const episodeId = String(routeLike.episodeId || "").trim() || null;

    return {
      view: normalizedView,
      episodeId
    };
  }

  // Convert a normalised route object to a URL path string.
  function routeToPath(route) {
    if (!route || route.view === "library") {
      return "/";
    }
    if (route.view === "create") {
      return "/create";
    }
    if (route.view === "episode" && route.episodeId) {
      return "/episodes/" + encodeURIComponent(route.episodeId);
    }
    return "/";
  }

  // Parse a URL pathname back into a route object.
  function pathToRoute(pathname) {
    if (!pathname || pathname === "/" || pathname === "/library") {
      return { view: "library", episodeId: null };
    }
    if (pathname === "/create") {
      return { view: "create", episodeId: null };
    }
    const episodeMatch = /^\/episodes\/([^/]+)$/.exec(pathname);
    if (episodeMatch) {
      let episodeId = null;
      try {
        episodeId = decodeURIComponent(episodeMatch[1]);
      } catch (_e) {
        episodeId = episodeMatch[1];
      }
      return { view: "episode", episodeId };
    }
    return { view: "library", episodeId: null };
  }

  function applyDocumentRouteClass(route) {
    if (!globalScope.document || !globalScope.document.documentElement) {
      return;
    }

    const root = globalScope.document.documentElement;
    root.classList.remove("route-library", "route-create", "route-episode");

    if (!route || route.view === "library") {
      root.classList.add("route-library");
      return;
    }

    if (route.view === "create") {
      root.classList.add("route-create");
      return;
    }

    root.classList.add("route-episode");
  }

  // options.skipHistoryPush = true  → don't touch history at all
  // options.historyMode = "replace" → use replaceState instead of pushState
  function applyRoute(routeLike, options) {
    const nextRoute = normalizeRoute(routeLike);
    state.route = nextRoute;
    applyDocumentRouteClass(nextRoute);

    const skipHistoryPush = options && options.skipHistoryPush;
    if (!skipHistoryPush && typeof globalScope.history !== "undefined") {
      const targetPath = routeToPath(nextRoute);
      const historyState = { view: nextRoute.view, episodeId: nextRoute.episodeId };
      if (options && options.historyMode === "replace") {
        globalScope.history.replaceState(historyState, "", targetPath);
      } else {
        globalScope.history.pushState(historyState, "", targetPath);
      }
    }

    if (nextRoute.view === "library") {
      viewManager.setCurrentView("library");
      renderLibraryLessons();
      return;
    }

    if (nextRoute.view === "create") {
      viewManager.setCurrentView("generate");
      return;
    }

    viewManager.setCurrentView("play");
  }

  function openLibrary(options) {
    const shouldPauseAudio = !(options && options.pauseAudio === false);
    if (shouldPauseAudio && dom.audio && !dom.audio.paused) {
      dom.audio.pause();
    }

    applyRoute({
      view: "library",
      episodeId: state.route && state.route.episodeId ? state.route.episodeId : null
    }, options);
  }

  function resolveCreateEpisodeTopic(options) {
    if (options && typeof options.topic === "string") {
      return options.topic.trim();
    }
    return String(state.enteredTopic || "").trim();
  }

  function openCreateEpisode(options) {
    // "New" starts a fresh request. An in-flight generation keeps its form so a
    // failure still leaves the edited inputs available to retry.
    if (!state.isGenerating) {
      endReuseInputsMode();
    }
    const nextTopic = resolveCreateEpisodeTopic(options);

    resetLoadedLessonState();
    state.enteredTopic = nextTopic;
    if (dom.universalTextInput && nextTopic) {
      dom.universalTextInput.value = nextTopic;
    }

    applyRoute({
      view: "create",
      episodeId: state.route && state.route.episodeId ? state.route.episodeId : null
    });

    updateGenerationFormState();
  }

  async function openEpisodeById(lessonId, options) {
    await loadLibraryLesson(lessonId, options);
  }

  const NO_SAVED_INPUTS_MESSAGE = "This episode has no saved inputs, so there is nothing to reuse. "
    + "Episodes created before inputs were saved still play as normal.";
  const SOURCE_INPUTS_LOAD_FAILED_MESSAGE = "Could not load this episode's saved inputs.";

  function showEpisodeActionStatus(message) {
    if (!dom.episodeActionStatus) {
      return;
    }
    const text = String(message || "").trim();
    dom.episodeActionStatus.textContent = text;
    dom.episodeActionStatus.hidden = !text;
  }

  // The button stays clickable when nothing is saved so that it can explain why,
  // instead of being a disabled control with no visible reason.
  function setSourceInputsAvailability(available) {
    state.sourceInputsAvailable = Boolean(available);
    if (!dom.episodeReuseInputsBtn) {
      return;
    }
    dom.episodeReuseInputsBtn.classList.toggle("is-unavailable", !state.sourceInputsAvailable);
    dom.episodeReuseInputsBtn.setAttribute("aria-disabled", state.sourceInputsAvailable ? "false" : "true");
    dom.episodeReuseInputsBtn.title = state.sourceInputsAvailable
      ? "Open the create form with this episode's saved inputs"
      : "This episode has no saved inputs to reuse";
  }

  // A previous version exists only after an episode has been regenerated, so the
  // button is hidden until there is something to restore.
  function setPreviousVersionAvailability(available) {
    state.previousVersionAvailable = Boolean(available);
    if (dom.episodeRestorePreviousBtn) {
      dom.episodeRestorePreviousBtn.hidden = !state.previousVersionAvailable;
    }
  }

  // Switch the loaded episode back to its retained previous version. The server
  // restores content and saved inputs from disk; nothing is generated again.
  async function restorePreviousVersionOfCurrentEpisode() {
    if (state.isRestoringPreviousVersion) {
      return;
    }

    if (state.isGenerating) {
      showEpisodeActionStatus("An episode is being generated. Wait for it to finish before restoring a version.");
      return;
    }

    const lessonId = String(state.currentLoadedLibraryLessonId || "").trim();
    if (!lessonId || !state.previousVersionAvailable) {
      return;
    }

    state.isRestoringPreviousVersion = true;
    showEpisodeActionStatus("Restoring the previous version...");

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(lessonId) + "/restore-previous", {
        method: "POST"
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok") {
        const errorCodes = payload && Array.isArray(payload.errorCodes) ? payload.errorCodes : [];
        if (errorCodes.includes("LIBRARY_PREVIOUS_VERSION_NOT_FOUND")) {
          setPreviousVersionAvailability(false);
        }
        showEpisodeActionStatus(
          "Could not restore the previous version. "
          + (payload && payload.userMessage ? payload.userMessage : "Please try again.")
          + " The episode is unchanged."
        );
        return;
      }

      // Show the restored content. Reloading resets the status line, so the
      // confirmation is written afterwards.
      await loadLibraryLesson(lessonId, { skipHistoryPush: true, autoplay: false, skipPlayCount: true });
      if (state.currentLoadedLibraryLessonId === lessonId) {
        showEpisodeActionStatus(
          "Restored the previous version. The version you just left is kept: "
          + "use \u201cRestore previous version\u201d again to switch back."
        );
      }
      refreshLibraryLessons().catch(function () {
        return null;
      });
    } catch (_error) {
      showEpisodeActionStatus("Could not restore the previous version. Please try again. The episode is unchanged.");
    } finally {
      state.isRestoringPreviousVersion = false;
    }
  }

  function listPracticeFormatOptionValues() {
    const options = dom.practiceFormatSelect ? listFromArrayLike(dom.practiceFormatSelect.options) : [];
    return options
      .map(function (option) {
        return String(option && option.value || "").trim();
      })
      .filter(Boolean);
  }

  function renderReuseInputsNotice() {
    const reuse = state.reuseSource;
    if (dom.reuseInputsNotice) {
      dom.reuseInputsNotice.hidden = !reuse;
    }
    if (dom.reuseInputsSummary) {
      // The episode name goes last so its own punctuation never runs into ours.
      dom.reuseInputsSummary.textContent = reuse
        ? "Reusing inputs from a saved episode. \u201cGenerate as new\u201d creates a separate episode and leaves the original unchanged. "
          + "\u201cRegenerate this episode\u201d replaces the original\u2019s content and keeps the version it replaces for one restore."
          + (reuse.displayName ? " Source episode: \u201c" + reuse.displayName + "\u201d" : "")
        : "";
    }
    if (dom.reuseInputsLimitations) {
      const limitations = reuse && Array.isArray(reuse.limitations) ? reuse.limitations : [];
      dom.reuseInputsLimitations.innerHTML = "";
      for (const limitation of limitations) {
        const item = document.createElement("li");
        item.textContent = limitation;
        dom.reuseInputsLimitations.appendChild(item);
      }
      dom.reuseInputsLimitations.hidden = limitations.length === 0;
    }
  }

  // The Mixed Review intent is shown under the form so the learner knows which topics
  // will be requested. It is dropped with the request it belongs to: a new request,
  // leaving reuse mode, removing it, or choosing another practice format.
  function renderMixedReviewNotice() {
    const intent = state.mixedReview;
    if (dom.mixedReviewNotice) {
      dom.mixedReviewNotice.hidden = !intent;
    }
    if (dom.mixedReviewSummary) {
      dom.mixedReviewSummary.textContent = intent ? intent.summary : "";
    }
  }

  function setMixedReviewIntent(intent) {
    state.mixedReview = intent && Array.isArray(intent.currentTopicIds) && Array.isArray(intent.reviewTopicIds)
      ? {
        currentTopicIds: intent.currentTopicIds.slice(),
        reviewTopicIds: intent.reviewTopicIds.slice(),
        summary: String(intent.summary || "")
      }
      : null;
    renderMixedReviewNotice();
  }

  // The explicit library tags (lesson and catalog topic ids) of an ordinary current-lesson
  // request are shown under the form so the learner knows what will be saved with the
  // episode. They are independent of the request text: editing the text does not change
  // them, and Remove drops them. A Mixed Review carries its own ids instead.
  function renderStudySelectionNotice() {
    const selection = state.studySelection;
    if (dom.studySelectionNotice) {
      dom.studySelectionNotice.hidden = !selection;
    }
    if (dom.studySelectionSummary) {
      dom.studySelectionSummary.textContent = selection ? selection.summary : "";
    }
  }

  function setStudySelection(selection) {
    state.studySelection = selection && Number.isInteger(selection.lessonNumber) && Array.isArray(selection.topicIds)
      ? {
        lessonNumber: selection.lessonNumber,
        topicIds: selection.topicIds.slice(),
        summary: String(selection.summary || "")
      }
      : null;
    renderStudySelectionNotice();
  }

  // Leaving reuse mode also clears the reused values, so the form never keeps
  // another episode's inputs without the notice that explains them.
  function endReuseInputsMode() {
    if (!state.reuseSource) {
      return;
    }
    state.reuseSource = null;
    setMixedReviewIntent(null);
    setStudySelection(null);
    state.enteredTopic = "";
    if (dom.universalTextInput) {
      dom.universalTextInput.value = "";
    }
    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.value = PRACTICE_FORMATS.AUTO;
    }
    if (dom.practiceLengthSelect) {
      dom.practiceLengthSelect.value = DEFAULT_PRACTICE_LENGTH;
    }
    clearReferenceImageState();
    renderReuseInputsNotice();
  }

  // Open the existing create form prefilled with an episode's saved inputs. The
  // source episode is only read here. From the form, "Generate as new" creates a
  // separate episode; "Regenerate this episode" replaces the source episode's
  // content, which is why reuseSource keeps its lessonId.
  function openCreateEpisodeWithReusedInputs(sourceInputs, source) {
    const model = buildReusedInputsFormModel(sourceInputs, {
      availablePracticeFormats: listPracticeFormatOptionValues()
    });

    resetLoadedLessonState();
    clearErrors();

    state.enteredTopic = model.text;
    if (dom.universalTextInput) {
      dom.universalTextInput.value = model.text;
    }
    state.referenceImages = model.images.map(function (image) {
      return { mimeType: image.mimeType, dataUrl: image.dataUrl, byteLength: image.byteLength, name: "" };
    });
    if (dom.universalImageInput) {
      dom.universalImageInput.value = "";
    }
    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.value = model.practiceFormat;
    }
    if (dom.practiceLengthSelect) {
      dom.practiceLengthSelect.value = model.practiceLength;
    }
    state.reuseSource = {
      lessonId: source.lessonId,
      displayName: source.displayName,
      limitations: model.limitations,
      previousVersionAvailable: Boolean(source.previousVersionAvailable)
    };

    // A Mixed Review episode reuses its topics too, so the new request stays a Mixed
    // Review. If the catalog cannot describe the saved ids, say so and fall back to
    // the saved text as an ordinary Active Production request.
    setMixedReviewIntent(null);
    setStudySelection(null);
    if (model.mixedReview) {
      const summary = studyContextController && studyContextController.describeMixedReview
        ? studyContextController.describeMixedReview(model.mixedReview)
        : null;
      if (summary) {
        setMixedReviewIntent({
          currentTopicIds: model.mixedReview.currentTopicIds,
          reviewTopicIds: model.mixedReview.reviewTopicIds,
          summary: summary
        });
      } else {
        state.reuseSource.limitations = state.reuseSource.limitations.concat(
          "This episode was a Mixed Review, but its saved topics could not be matched to the catalog. The text is reused as an ordinary Active Production request."
        );
      }
    }

    // The saved library tags of an ordinary lesson request are restored too, so a new
    // version keeps being found by the same topics unless the learner removes them.
    if (model.studySelection) {
      const tagSummary = studyContextController && studyContextController.describeStudySelection
        ? studyContextController.describeStudySelection(model.studySelection)
        : null;
      if (tagSummary) {
        setStudySelection({
          lessonNumber: model.studySelection.lessonNumber,
          topicIds: model.studySelection.topicIds,
          summary: tagSummary
        });
      } else {
        state.reuseSource.limitations = state.reuseSource.limitations.concat(
          "У этого занятия были сохранены темы, но их не удалось сопоставить с каталогом, поэтому новая версия сохранится без тем."
        );
      }
    }

    applyRoute({
      view: "create",
      episodeId: state.route && state.route.episodeId ? state.route.episodeId : null
    });

    updateGenerationFormState();
  }

  // Fetch the loaded episode's saved inputs (only now, on demand) and open them
  // in the create form.
  async function reuseInputsFromCurrentEpisode() {
    if (state.isLoadingSourceInputs) {
      return;
    }

    if (state.isGenerating) {
      showEpisodeActionStatus("An episode is being generated. Wait for it to finish before reusing inputs.");
      return;
    }

    const lessonId = String(state.currentLoadedLibraryLessonId || "").trim();
    if (!lessonId || !state.sourceInputsAvailable) {
      showEpisodeActionStatus(NO_SAVED_INPUTS_MESSAGE);
      return;
    }

    const displayName = String(dom.lessonTitle && dom.lessonTitle.textContent || "").trim();
    // Captured now: opening the form resets what is known about the loaded episode.
    const previousVersionAvailable = state.previousVersionAvailable;
    state.isLoadingSourceInputs = true;
    showEpisodeActionStatus("Loading saved inputs...");

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(lessonId) + "/source-inputs");
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      // The user moved on while the inputs were loading; leave their view alone.
      const stillOnEpisode = state.currentLoadedLibraryLessonId === lessonId
        && state.route && state.route.view === "episode";
      if (!stillOnEpisode) {
        showEpisodeActionStatus("");
        return;
      }

      if (!response.ok || !payload || payload.status !== "ok" || !payload.sourceInputs) {
        const errorCodes = payload && Array.isArray(payload.errorCodes) ? payload.errorCodes : [];
        if (errorCodes.includes("LIBRARY_SOURCE_INPUTS_NOT_FOUND")) {
          setSourceInputsAvailability(false);
          showEpisodeActionStatus(NO_SAVED_INPUTS_MESSAGE);
          return;
        }
        showEpisodeActionStatus(
          SOURCE_INPUTS_LOAD_FAILED_MESSAGE + " "
          + (payload && payload.userMessage ? payload.userMessage : "Please try again.")
        );
        return;
      }

      openCreateEpisodeWithReusedInputs(payload.sourceInputs, { lessonId, displayName, previousVersionAvailable });
    } catch (_error) {
      showEpisodeActionStatus(SOURCE_INPUTS_LOAD_FAILED_MESSAGE + " Please try again.");
    } finally {
      state.isLoadingSourceInputs = false;
    }
  }

  function openGeneratedEpisode(normalizedResponse) {
    const generatedLessonId = String(normalizedResponse && normalizedResponse.lessonId || "").trim() || null;
    state.currentLoadedLibraryLessonId = generatedLessonId;
    applyRoute({
      view: "episode",
      episodeId: generatedLessonId
    });
  }

  async function refreshLibraryAfterGeneration(normalizedResponse) {
    const generatedRequestId = String(normalizedResponse && normalizedResponse.requestId || "").trim() || null;
    await refreshLibraryLessons();

    const resolvedLessonId = resolveLibraryLessonIdForRequestId(state.libraryLessons, generatedRequestId);
    if (!resolvedLessonId) {
      return null;
    }

    state.currentLoadedLibraryLessonId = resolvedLessonId;

    // When the late-resolved library ID differs from the route we are already on,
    // replace history with the canonical /episodes/{lessonId} URL so a reload (or
    // back/forward) lands on the saved episode rather than a stale or empty route.
    const onEpisodeView = state.route && state.route.view === "episode";
    const alreadyCanonical = onEpisodeView && state.route.episodeId === resolvedLessonId;
    if (onEpisodeView && !alreadyCanonical) {
      applyRoute({ view: "episode", episodeId: resolvedLessonId }, { historyMode: "replace" });
    } else if (state.route) {
      state.route.episodeId = resolvedLessonId;
    }

    if (state.route && state.route.view === "library") {
      renderLibraryLessons();
    }

    return resolvedLessonId;
  }

  function formatPlaybackRate(rate) {
    return Number(rate).toFixed(1) + "x";
  }

  function readAutoplayPreference() {
    try {
      if (!globalScope.localStorage) {
        return false;
      }
      const raw = String(globalScope.localStorage.getItem(AUTOPLAY_STORAGE_KEY) || "").trim().toLowerCase();
      return raw === "1" || raw === "true" || raw === "on";
    } catch (_error) {
      return false;
    }
  }

  function writeAutoplayPreference(value) {
    try {
      if (!globalScope.localStorage) {
        return;
      }
      globalScope.localStorage.setItem(AUTOPLAY_STORAGE_KEY, value ? "1" : "0");
    } catch (_error) {
      // Best-effort persistence; continue with in-memory state.
    }
  }

  function applyAutoplayPreference(value) {
    const enabled = Boolean(value);
    state.autoplayOnOpen = enabled;
    if (dom.autoplayToggle) {
      dom.autoplayToggle.checked = enabled;
      dom.autoplayToggle.setAttribute("aria-label", enabled ? "Autoplay on" : "Autoplay off");
      dom.autoplayToggle.title = enabled ? "Autoplay is on" : "Autoplay is off";
    }
  }

  function setPlaybackRate(rate) {
    const numeric = Number(rate);
    const safeRate = PLAYBACK_SPEEDS.includes(numeric) ? numeric : 1;
    dom.audio.playbackRate = safeRate;
    if (dom.speedBtn) {
      const text = formatPlaybackRate(safeRate);
      dom.speedBtn.textContent = text;
      dom.speedBtn.title = "Playback speed: " + text + " (click to change)";
      dom.speedBtn.setAttribute("aria-label", "Playback speed " + text + ". Click to change");
    }
  }

  function cyclePlaybackRate() {
    const current = Number(dom.audio.playbackRate || 1);
    const index = PLAYBACK_SPEEDS.indexOf(current);
    const nextRate = index >= 0 ? PLAYBACK_SPEEDS[(index + 1) % PLAYBACK_SPEEDS.length] : 1;
    setPlaybackRate(nextRate);
  }

  function getConsolidatedLessonHeading(lesson) {
    const displayName = lesson && typeof lesson.displayName === "string" ? lesson.displayName.trim() : "";
    if (displayName) {
      return displayName;
    }

    const title = lesson && typeof lesson.title === "string" ? lesson.title.trim() : "";
    const topic = lesson && typeof lesson.topic === "string" ? lesson.topic.trim() : "";

    if (!title && !topic) {
      return "Episode";
    }
    if (!title) {
      return topic;
    }
    if (!topic) {
      return title;
    }
    if (title.toLowerCase().includes(topic.toLowerCase())) {
      return title;
    }
    return title + " - " + topic;
  }

  async function tryAutoPlayAfterLoad() {
    if (!state.requestAutoPlay) {
      return;
    }

    state.requestAutoPlay = false;
    if (!hasLoadedAudio()) {
      return;
    }

    try {
      await dom.audio.play();
    } catch (_error) {
      // Autoplay can be blocked by browser policy; manual Play remains available.
    }
  }

  // Study Context card (scripts/study-context.js). It only prepares this form;
  // generation still starts from the Generate button.
  let studyContextController = null;
  let studyContextLoadPromise = null;

  // "/create?lesson=25&topics=a,b" or "/create?current=a,b&review=c" is the hand-over from the
  // learning app (/app/). Only the shape is read here; the Study Context controller validates
  // the ids against the catalog.
  function readCreateHandoff(search) {
    const params = new URLSearchParams(String(search || ""));
    const list = function (name) { return String(params.get(name) || "").split(",").map(function (id) { return id.trim(); }).filter(Boolean); };
    if (params.has("current")) {
      return { currentTopicIds: list("current"), reviewTopicIds: list("review") };
    }
    if (params.has("topics")) {
      return { lessonNumber: Number(params.get("lesson")), topicIds: list("topics") };
    }
    return null;
  }

  function initializeStudyContext() {
    if (!globalScope.StudyContext || !dom.generateBtn) {
      return;
    }
    const controller = globalScope.StudyContext.createStudyContextController({
      document: document,
      fetchImpl: globalScope.fetch ? globalScope.fetch.bind(globalScope) : null,
      form: {
        getText: function () { return dom.universalTextInput ? dom.universalTextInput.value : ""; },
        setText: function (text) {
          state.enteredTopic = text;
          if (dom.universalTextInput) {
            dom.universalTextInput.value = text;
          }
          updateGenerationFormState();
        },
        getFormat: function () { return dom.practiceFormatSelect ? dom.practiceFormatSelect.value : PRACTICE_FORMATS.AUTO; },
        setFormat: function (format) {
          if (dom.practiceFormatSelect) {
            dom.practiceFormatSelect.value = format;
          }
          updateGenerationFormState();
        },
        setLength: function (length) {
          if (dom.practiceLengthSelect) {
            dom.practiceLengthSelect.value = length;
          }
        },
        isBusy: function () { return state.isGenerating; },
        isReusing: function () { return Boolean(state.reuseSource); },
        setMixedReview: setMixedReviewIntent,
        setStudySelection: setStudySelection
      }
    });
    studyContextController = controller;
    studyContextLoadPromise = controller.load();
  }

  async function initialize() {
    applyAutoplayPreference(readAutoplayPreference());
    bindEvents();
    initializeStudyContext();
    setPlaybackRate(1);

    // Determine the target view from the URL before touching the DOM.
    const createHandoff = readCreateHandoff(globalScope.location ? globalScope.location.search : "");
    const initialRoute = pathToRoute(globalScope.location ? globalScope.location.pathname : "/");
    const isEpisodeReload = initialRoute.view === "episode" && Boolean(initialRoute.episodeId);

    // Record initial route in state/UI without creating a duplicate history entry.
    applyRoute(initialRoute, { skipHistoryPush: true });

    if (isEpisodeReload) {
      // Set up state/controls without switching the visible view to library,
      // so the user never sees the library list before the episode appears.
      await applyMode({ skipViewSwitch: true, suppressEpisodePlaceholder: true });
      // Fetch runtime badge and library data in the background — don't block episode load.
      refreshRuntimeModeBadge();
      refreshLibraryLessons();
      // Load the episode directly without pushing a new history entry.
      await openEpisodeById(initialRoute.episodeId, { skipHistoryPush: true });
    } else {
      await applyMode({ skipViewSwitch: true });
      await refreshRuntimeModeBadge();
      await refreshLibraryLessons();
      // Replace the current history entry so the initial state is properly recorded.
      applyRoute(initialRoute, { historyMode: "replace" });
    }

    if (createHandoff && initialRoute.view === "create" && studyContextController && studyContextLoadPromise) {
      await studyContextLoadPromise;
      studyContextController.prepareFromHandoff(createHandoff);
    }
  }

  async function refreshRuntimeModeBadge() {
    if (!dom.runtimeModeBadge) {
      return;
    }

    try {
      const response = await fetch("/api/runtime-modes");
      if (!response.ok) {
        dom.runtimeModeBadge.hidden = true;
        return;
      }

      const payload = await response.json();
      if (!payload || payload.status !== "ok") {
        dom.runtimeModeBadge.hidden = true;
        return;
      }

      // Derive the planner label from plannerMode directly. AI is NEVER inferred
      // from isPlannerMock === false, so an invalid configuration is surfaced
      // honestly rather than mislabelled as "AI planner".
      const plannerMode = String(payload.plannerMode || "").trim().toLowerCase();
      let plannerLabel;
      if (plannerMode === "mock") {
        plannerLabel = "Mock planner";
      } else if (plannerMode === "ai") {
        plannerLabel = "AI planner";
      } else {
        plannerLabel = "Invalid planner configuration";
      }
      const generationLabel = payload.isGenerationMock
        ? "Mock generation"
        : "Real generation";

      let speechLabel;
      if (payload.isSpeechMock) {
        speechLabel = "Mock speech";
      } else if (String(payload.speechProvider || "").trim().toLowerCase() === "azure") {
        speechLabel = "Azure speech";
      } else {
        speechLabel = "Real speech";
      }

      dom.runtimeModeBadge.textContent = plannerLabel + " \u00b7 " + generationLabel + " \u00b7 " + speechLabel;
      dom.runtimeModeBadge.hidden = false;
    } catch (_error) {
      dom.runtimeModeBadge.hidden = true;
    }
  }

  function bindEvents() {
    // Restore view when the user navigates with browser Back / Forward.
    globalScope.addEventListener("popstate", function (event) {
      const routeFromState = event.state && (event.state.view === "library" || event.state.view === "create" || event.state.view === "episode")
        ? event.state
        : pathToRoute(globalScope.location ? globalScope.location.pathname : "/");
      const normalized = normalizeRoute(routeFromState);

      applyRoute(normalized, { skipHistoryPush: true });

      if (normalized.view === "episode" && normalized.episodeId) {
        openEpisodeById(normalized.episodeId, { skipHistoryPush: true });
      }
    });

    dom.generateBtn.addEventListener("click", onGenerateClicked);

    if (dom.universalTextInput) {
      dom.universalTextInput.addEventListener("input", function () {
        updateGenerateButtonState();
      });
    }

    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.addEventListener("change", function () {
        // A Mixed Review only exists as an Active Production Drill.
        if (state.mixedReview && getSelectedPracticeFormatFromDom() !== PRACTICE_FORMATS.ACTIVE_PRODUCTION_DRILL) {
          setMixedReviewIntent(null);
        }
        updateGenerateButtonState();
      });
    }

    if (dom.mixedReviewRemoveBtn) {
      dom.mixedReviewRemoveBtn.addEventListener("click", function () {
        setMixedReviewIntent(null);
      });
    }

    if (dom.studySelectionRemoveBtn) {
      dom.studySelectionRemoveBtn.addEventListener("click", function () {
        setStudySelection(null);
      });
    }

    if (dom.universalImageSelectBtn && dom.universalImageInput) {
      dom.universalImageSelectBtn.addEventListener("click", function () {
        dom.universalImageInput.click();
      });
    }

    if (dom.universalImageRemoveBtn) {
      dom.universalImageRemoveBtn.addEventListener("click", function () {
        clearReferenceImageState();
        updateGenerateButtonState();
      });
    }

    if (dom.universalImageDropZone && dom.universalImageInput) {
      dom.universalImageDropZone.addEventListener("click", function () {
        dom.universalImageInput.click();
      });

      dom.universalImageDropZone.addEventListener("keydown", function (event) {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          dom.universalImageInput.click();
        }
      });

      dom.universalImageDropZone.addEventListener("dragenter", function (event) {
        event.preventDefault();
        dom.universalImageDropZone.classList.add("is-drag-over");
      });

      dom.universalImageDropZone.addEventListener("dragover", function (event) {
        event.preventDefault();
        dom.universalImageDropZone.classList.add("is-drag-over");
      });

      dom.universalImageDropZone.addEventListener("dragleave", function (event) {
        if (!dom.universalImageDropZone.contains(event.relatedTarget)) {
          dom.universalImageDropZone.classList.remove("is-drag-over");
        }
      });

      dom.universalImageDropZone.addEventListener("drop", async function (event) {
        event.preventDefault();
        dom.universalImageDropZone.classList.remove("is-drag-over");
        await ingestReferenceImageFiles(extractReferenceImageFilesFromDataTransfer(event.dataTransfer), {
          missingMessage: "Drop one or more image files onto the image area.",
          invalidReadMessage: "A dropped image could not be read. Try another file."
        });
      });
    }

    if (dom.universalImageInput) {
      dom.universalImageInput.addEventListener("change", async function () {
        const files = listFromArrayLike(dom.universalImageInput.files).filter(Boolean);
        await ingestReferenceImageFiles(files, {
          missingMessage: "Please choose an image.",
          invalidReadMessage: "An image could not be read. Try selecting another file."
        });
        // Let the same file be chosen again after it has been removed.
        dom.universalImageInput.value = "";
      });
    }

    if (dom.generateView) {
      dom.generateView.addEventListener("paste", async function (event) {
        if (!canIngestReferenceImage()) {
          return;
        }
        const files = extractReferenceImageFilesFromDataTransfer(event.clipboardData);
        if (files.length === 0) {
          return;
        }
        event.preventDefault();
        await ingestReferenceImageFiles(files, {
          missingMessage: "Paste an image from your clipboard into the Generate Episode view.",
          invalidReadMessage: "A pasted image could not be read. Try copying it again."
        });
      });
    }

    if (dom.generateNewBtn) {
      dom.generateNewBtn.addEventListener("click", function () {
        openCreateEpisode();
      });
    }

    if (dom.backToLibraryFromGenBtn) {
      dom.backToLibraryFromGenBtn.addEventListener("click", function () {
        openLibrary();
      });
    }

    if (dom.backToLibraryFromPlayBtn) {
      dom.backToLibraryFromPlayBtn.addEventListener("click", function () {
        openLibrary();
      });
    }

    if (dom.playNewBtn) {
      dom.playNewBtn.addEventListener("click", function () {
        const currentEpisodeTopic = state.lesson ? resolveLibraryLessonRequestedTopic(state.lesson) : state.enteredTopic;
        openCreateEpisode({ topic: currentEpisodeTopic });
      });
    }

    if (dom.librarySearch) {
      dom.librarySearch.addEventListener("input", function () {
        renderLibraryLessons();
      });
    }

    if (dom.librarySortHeaders && dom.librarySortHeaders.length) {
      for (const sortHeader of dom.librarySortHeaders) {
        sortHeader.addEventListener("click", function () {
          const key = String(sortHeader.getAttribute("data-sort-key") || "").trim().toLowerCase();
          if (!key) {
            return;
          }

          if (state.librarySortKey === key) {
            state.librarySortDirection = state.librarySortDirection === "asc" ? "desc" : "asc";
          } else {
            state.librarySortKey = key;
            state.librarySortDirection = key === "created" ? "desc" : "asc";
          }

          renderLibraryLessons();
        });
      }
    }

    if (dom.librarySelectAllVisible) {
      dom.librarySelectAllVisible.addEventListener("change", function () {
        const visibleLessons = getVisibleLibraryLessons();
        const shouldSelectAll = Boolean(dom.librarySelectAllVisible.checked);

        for (const lesson of visibleLessons) {
          const id = String(lesson && lesson.lessonId || "").trim();
          if (!id) {
            continue;
          }
          if (shouldSelectAll) {
            state.librarySelectedLessonIds.add(id);
          } else {
            state.librarySelectedLessonIds.delete(id);
          }
        }

        renderLibraryLessons();
      });
    }

    if (dom.bulkDeleteBtn) {
      dom.bulkDeleteBtn.addEventListener("click", async function () {
        await bulkDeleteSelectedLessons();
      });
    }

    if (dom.bulkDownloadMp3Btn) {
      dom.bulkDownloadMp3Btn.addEventListener("click", async function () {
        await bulkDownloadSelectedLessonMp3s();
      });
    }

    if (dom.episodeRenameBtn) {
      dom.episodeRenameBtn.addEventListener("click", function () {
        startEpisodeRenameEdit();
      });
    }

    if (dom.episodeReuseInputsBtn) {
      dom.episodeReuseInputsBtn.addEventListener("click", async function () {
        await reuseInputsFromCurrentEpisode();
      });
    }

    if (dom.episodeRestorePreviousBtn) {
      dom.episodeRestorePreviousBtn.addEventListener("click", async function () {
        await restorePreviousVersionOfCurrentEpisode();
      });
    }

    if (dom.regenerateBtn) {
      dom.regenerateBtn.addEventListener("click", function () {
        showRegenerateConfirmModal();
      });
    }

    if (dom.regenerateConfirmCancel) {
      dom.regenerateConfirmCancel.addEventListener("click", function () {
        hideRegenerateConfirmModal();
      });
    }

    if (dom.regenerateConfirmOk) {
      dom.regenerateConfirmOk.addEventListener("click", async function () {
        const lessonId = state.reuseSource ? state.reuseSource.lessonId : null;
        hideRegenerateConfirmModal();
        if (lessonId) {
          await startGeneration({ regenerateLessonId: lessonId });
        }
      });
    }

    if (dom.episodeFavoriteBtn) {
      dom.episodeFavoriteBtn.addEventListener("click", async function () {
        await toggleEpisodeFavorite();
      });
    }

    if (dom.episodeDeleteBtn) {
      dom.episodeDeleteBtn.addEventListener("click", function () {
        showEpisodeDeleteConfirm();
      });
    }

    if (dom.deleteConfirmCancel) {
      dom.deleteConfirmCancel.addEventListener("click", function () {
        hideDeleteConfirmModal();
      });
    }

    if (dom.deleteConfirmOk) {
      dom.deleteConfirmOk.addEventListener("click", async function () {
        await confirmEpisodeDelete();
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

    if (dom.speedBtn) {
      dom.speedBtn.addEventListener("click", function () {
        cyclePlaybackRate();
      });
    }

    if (dom.autoplayToggle) {
      dom.autoplayToggle.addEventListener("change", function () {
        const enabled = Boolean(dom.autoplayToggle.checked);
        applyAutoplayPreference(enabled);
        writeAutoplayPreference(enabled);
      });
    }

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
      dom.playPauseBtn.textContent = "⏸";
      dom.playPauseBtn.setAttribute("aria-label", "Pause audio");
      dom.playPauseBtn.title = "Pause";
      dom.playPauseBtn.classList.remove("is-paused");
      dom.playPauseBtn.classList.add("is-playing");
    });

    dom.audio.addEventListener("pause", function () {
      dom.playPauseBtn.textContent = "▶";
      dom.playPauseBtn.setAttribute("aria-label", "Play audio");
      dom.playPauseBtn.title = "Play";
      dom.playPauseBtn.classList.remove("is-playing");
      dom.playPauseBtn.classList.add("is-paused");
    });

    dom.audio.addEventListener("loadedmetadata", function () {
      state.audioReady = Number.isFinite(dom.audio.duration) && dom.audio.duration > 0;
      dom.totalTime.textContent = ShadowingSync.formatTime(dom.audio.duration);
      updateTranscriptButtonInteractivity();
      syncNow();
      void tryAutoPlayAfterLoad();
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

    document.addEventListener("keydown", onGlobalKeyDown);
  }

  async function applyMode(options) {
    const skipViewSwitch = options && options.skipViewSwitch;
    const suppressEpisodePlaceholder = options && options.suppressEpisodePlaceholder;
    clearErrors();
    dom.progressPanel.hidden = true;
    dom.lessonView.hidden = suppressEpisodePlaceholder ? false : true;
    dom.repairStatus.hidden = true;
    if (!skipViewSwitch) {
      openLibrary({ pauseAudio: false, skipHistoryPush: true });
    }

    setGenerationControlsEnabled(true);
    if (dom.sampleModeNote) {
      dom.sampleModeNote.textContent =
        "Generate or load an episode to start shadowing.";
    }

    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.value = PRACTICE_FORMATS.AUTO;
    }

    if (dom.universalTextInput) {
      dom.universalTextInput.value = "";
    }
    clearReferenceImageState();

    resetLoadedLessonState();
    state.assetsReady = true;
    dom.playerWrap.hidden = true;
    dom.audioNotice.hidden = suppressEpisodePlaceholder ? true : false;
    if (!suppressEpisodePlaceholder) {
      dom.audioNotice.textContent = "Generate an episode to load audio and transcript sync.";
    }
    dom.audioDownload.hidden = true;
    dom.scriptDownload.hidden = true;
    dom.transcriptList.innerHTML = "";
    hideDeveloperReviewPanel();
    if (dom.libraryPanel) {
      dom.libraryPanel.hidden = false;
    }
    updateGenerationFormState();
  }

  function setLibraryStatus(message) {
    if (!dom.libraryStatus) {
      return;
    }
    dom.libraryStatus.textContent = String(message || "");
  }

  function updateLibraryFooterSummary() {
    if (!dom.libraryFooterSummary) {
      return;
    }

    const totalCount = Array.isArray(state.libraryLessons) ? state.libraryLessons.length : 0;
    const selectedCount = state.librarySelectedLessonIds ? state.librarySelectedLessonIds.size : 0;

    if (selectedCount > 0) {
      dom.libraryFooterSummary.textContent = selectedCount + "/" + totalCount;
      return;
    }

    dom.libraryFooterSummary.textContent = String(totalCount);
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

  function formatLibraryDate(value) {
    const normalized = String(value || "").trim();
    if (!normalized) {
      return "unknown";
    }
    const date = new Date(normalized);
    if (!Number.isFinite(date.getTime())) {
      return normalized;
    }
    return date.toLocaleString();
  }

  function formatDurationSeconds(seconds) {
    const numeric = Number(seconds);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return "n/a";
    }
    const totalSeconds = Math.round(numeric);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    if (mins <= 0) {
      return `${secs}s`;
    }
    return `${mins}m ${secs.toString().padStart(2, "0")}s`;
  }

  function formatByteSize(bytes) {
    const numeric = Number(bytes);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return "n/a";
    }
    const units = ["B", "KB", "MB", "GB"];
    let value = numeric;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    const decimals = value >= 10 || unitIndex === 0 ? 0 : 1;
    return `${value.toFixed(decimals)} ${units[unitIndex]}`;
  }

  function resolveLibraryDuration(lesson) {
    const stats = lesson && lesson.episodeStats && typeof lesson.episodeStats === "object"
      ? lesson.episodeStats
      : null;
    if (stats && Number.isFinite(Number(stats.actualAudioDurationSec))) {
      return Number(stats.actualAudioDurationSec);
    }
    if (stats && Number.isFinite(Number(stats.estimatedDurationSec))) {
      return Number(stats.estimatedDurationSec);
    }
    return null;
  }

  function resolveLibraryLessonDisplayName(lesson) {
    const displayName = String(lesson && lesson.displayName || "").trim();
    if (displayName) {
      return displayName;
    }

    const title = String(lesson && lesson.title || "").trim();
    const topic = String(lesson && lesson.topic || "").trim();
    if (!title && !topic) {
      return "Untitled episode";
    }
    if (!title) {
      return topic;
    }
    if (!topic) {
      return title;
    }
    if (title.toLowerCase().includes(topic.toLowerCase())) {
      return title;
    }
    return title + " - " + topic;
  }

  function resolveLibraryLessonTypeLabel(lesson) {
    const canonicalType = String(lesson && lesson.canonicalEpisodeType || "").trim();
    if (!canonicalType) {
      return "Unknown";
    }

    const normalized = canonicalType.toLowerCase();
    if (normalized === "progressive_grammar_drill") {
      return "Grammar drill";
    }
    if (normalized === "textbook_exercise_drill") {
      return "Textbook drill";
    }
    if (normalized === "transformation_drill") {
      return "Transformation drill";
    }
    if (normalized === "shadowing_marathon") {
      return "Shadowing marathon";
    }

    return canonicalType
      .split("_")
      .filter(Boolean)
      .map(function (part) {
        return part.charAt(0).toUpperCase() + part.slice(1);
      })
      .join(" ");
  }

  function resolveLibraryLessonRequestedTopic(lesson) {
    const requestedTopic = String(lesson && lesson.requestedTopic || "").trim();
    if (requestedTopic) {
      return requestedTopic;
    }
    const topic = String(lesson && lesson.topic || "").trim();
    return topic || "unknown";
  }

  function getVisibleLibraryLessons() {
    const allLessons = Array.isArray(state.libraryLessons) ? state.libraryLessons.slice() : [];
    const searchTerm = String(dom.librarySearch && dom.librarySearch.value || "").trim().toLowerCase();
    const sortKey = String(state.librarySortKey || "created").trim().toLowerCase();
    const sortDirection = String(state.librarySortDirection || "desc").trim().toLowerCase();

    let lessons = allLessons;

    if (searchTerm) {
      lessons = lessons.filter(function (lesson) {
        const displayName = resolveLibraryLessonDisplayName(lesson).toLowerCase();
        return displayName.includes(searchTerm);
      });
    }

    lessons.sort(function (a, b) {
      let compareValue = 0;

      if (sortKey === "type") {
        compareValue = resolveLibraryLessonTypeLabel(a).localeCompare(resolveLibraryLessonTypeLabel(b));
      } else if (sortKey === "topic") {
        compareValue = resolveLibraryLessonRequestedTopic(a).localeCompare(resolveLibraryLessonRequestedTopic(b));
      } else if (sortKey === "transcript") {
        const aStats = a && a.episodeStats && typeof a.episodeStats === "object" ? a.episodeStats : {};
        const bStats = b && b.episodeStats && typeof b.episodeStats === "object" ? b.episodeStats : {};
        compareValue = Number(aStats.transcriptSizeBytes || 0) - Number(bStats.transcriptSizeBytes || 0);
      } else if (sortKey === "audio") {
        compareValue = Number(resolveLibraryDuration(a) || 0) - Number(resolveLibraryDuration(b) || 0);
      } else if (sortKey === "plays") {
        const aStats = a && a.episodeStats && typeof a.episodeStats === "object" ? a.episodeStats : {};
        const bStats = b && b.episodeStats && typeof b.episodeStats === "object" ? b.episodeStats : {};
        compareValue = Number(aStats.playCount || 0) - Number(bStats.playCount || 0);
      } else if (sortKey === "favorite") {
        compareValue = Number(Boolean(a && a.isFavorite)) - Number(Boolean(b && b.isFavorite));
      } else {
        const aTime = new Date(a && (a.savedAt || a.createdAt) || 0).getTime();
        const bTime = new Date(b && (b.savedAt || b.createdAt) || 0).getTime();
        compareValue = aTime - bTime;
      }

      return sortDirection === "asc" ? compareValue : -compareValue;
    });

    return lessons;
  }

  function updateLibrarySortIndicators() {
    if (!dom.librarySortHeaders || !dom.librarySortHeaders.length) {
      return;
    }

    for (const header of dom.librarySortHeaders) {
      const key = String(header.getAttribute("data-sort-key") || "").trim().toLowerCase();
      const isActive = key === state.librarySortKey;
      const baseLabel = String(header.getAttribute("data-label") || header.textContent || "").replace(/\s[▲▼]$/, "");
      if (!header.getAttribute("data-label")) {
        header.setAttribute("data-label", baseLabel);
      }
      header.classList.toggle("is-active", isActive);
      header.textContent = baseLabel + (isActive ? (state.librarySortDirection === "asc" ? " ▲" : " ▼") : "");
    }
  }

  function renderLibraryLessons() {
    if (!dom.libraryList) {
      return;
    }

    dom.libraryList.innerHTML = "";
    const lessons = getVisibleLibraryLessons();

    syncLibraryBulkActions(lessons);

    if (lessons.length === 0) {
      setLibraryStatus("No episodes match current search/filter.");
      updateLibrarySortIndicators();
      updateLibraryFooterSummary();
      return;
    }

    setLibraryStatus("Saved episodes: " + lessons.length);
    updateLibrarySortIndicators();

    const visibleLessonIds = lessons.map(function (lesson) {
      return String(lesson && lesson.lessonId || "").trim();
    }).filter(Boolean);

    for (const lesson of lessons) {
      const lessonId = String(lesson && lesson.lessonId || "").trim();
      const isFavorite = Boolean(lesson && lesson.isFavorite);
      const isSelected = state.librarySelectedLessonIds.has(lessonId);
      const isActive = isLibraryLessonActive(state.currentLoadedLibraryLessonId, lessonId);
      const row = document.createElement("tr");
      row.className = "library-row" + (isActive ? " is-active" : "");
      if (isActive) {
        row.setAttribute("aria-current", "true");
      }

      const selectCell = document.createElement("td");
      selectCell.className = "library-cell library-cell-select";

      const selectWrap = document.createElement("label");
      selectWrap.className = "library-table-select";
      const selectCheckbox = document.createElement("input");
      selectCheckbox.type = "checkbox";
      selectCheckbox.checked = isSelected;
      selectCheckbox.setAttribute("aria-label", "Select episode " + resolveLibraryLessonDisplayName(lesson));
      selectCheckbox.addEventListener("click", function (event) {
        event.preventDefault();

        const currentlySelected = state.librarySelectedLessonIds.has(lessonId);
        const nextSelected = !currentlySelected;
        const anchorId = String(state.libraryLastClickedLessonId || "").trim();

        if (event.shiftKey && anchorId && anchorId !== lessonId) {
          const anchorIndex = visibleLessonIds.indexOf(anchorId);
          const currentIndex = visibleLessonIds.indexOf(lessonId);

          if (anchorIndex >= 0 && currentIndex >= 0) {
            const fromIndex = Math.min(anchorIndex, currentIndex);
            const toIndex = Math.max(anchorIndex, currentIndex);
            for (let index = fromIndex; index <= toIndex; index += 1) {
              const rangeId = visibleLessonIds[index];
              if (!rangeId) {
                continue;
              }
              if (nextSelected) {
                state.librarySelectedLessonIds.add(rangeId);
              } else {
                state.librarySelectedLessonIds.delete(rangeId);
              }
            }
          } else if (nextSelected) {
            state.librarySelectedLessonIds.add(lessonId);
          } else {
            state.librarySelectedLessonIds.delete(lessonId);
          }
        } else if (nextSelected) {
          state.librarySelectedLessonIds.add(lessonId);
        } else {
          state.librarySelectedLessonIds.delete(lessonId);
        }

        state.libraryLastClickedLessonId = lessonId;
        renderLibraryLessons();
      });
      selectWrap.appendChild(selectCheckbox);
      selectCell.appendChild(selectWrap);

      const typeCell = document.createElement("td");
      typeCell.className = "library-cell";
      typeCell.textContent = resolveLibraryLessonTypeLabel(lesson);

      const titleCell = document.createElement("td");
      titleCell.className = "library-cell library-cell-title";
      const title = document.createElement("div");
      title.className = "library-table-title";
      const displayName = resolveLibraryLessonDisplayName(lesson);
      if (lessonId) {
        const topicLink = document.createElement("a");
        topicLink.className = "library-table-topic-link";
        topicLink.href = routeToPath({
          view: "episode",
          episodeId: lessonId
        });
        topicLink.addEventListener("click", async function (event) {
          if (event.defaultPrevented) {
            return;
          }
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
          }
          const target = String(topicLink.getAttribute("target") || "").trim().toLowerCase();
          if (target && target !== "_self") {
            return;
          }

          event.preventDefault();
          await openEpisodeById(lessonId);
        });
        topicLink.textContent = displayName;
        topicLink.setAttribute("aria-label", "Open episode " + displayName);
        title.appendChild(topicLink);
      } else {
        title.textContent = displayName;
      }
      titleCell.appendChild(title);

      const createdCell = document.createElement("td");
      createdCell.className = "library-cell";
      createdCell.textContent = formatLibraryDate(lesson && lesson.createdAt);

      const stats = lesson && lesson.episodeStats && typeof lesson.episodeStats === "object"
        ? lesson.episodeStats
        : {};

      const generationMode = String(stats.generationMode || "").toLowerCase();
      const speechMode = String(stats.speechMode || "").toLowerCase();
      const isTranscriptMock = generationMode === "mock";
      const isAudioMock = speechMode === "mock";

      const transcriptCell = document.createElement("td");
      transcriptCell.className = "library-cell" + (isTranscriptMock ? " library-cell-mock" : "");
      const transcriptSize = Number(stats.transcriptSizeBytes || 0);
      transcriptCell.textContent = transcriptSize > 0 ? formatByteSize(transcriptSize) : "n/a";

      const audioCell = document.createElement("td");
      audioCell.className = "library-cell" + (isAudioMock ? " library-cell-mock" : "");
      audioCell.textContent = formatDurationSeconds(resolveLibraryDuration(lesson));

      const playsCell = document.createElement("td");
      playsCell.className = "library-cell";
      playsCell.textContent = Number.isFinite(Number(stats.playCount)) ? String(Number(stats.playCount)) : "0";

      const favoriteCell = document.createElement("td");
      favoriteCell.className = "library-cell";
      const favoriteBtn = document.createElement("button");
      favoriteBtn.type = "button";
      favoriteBtn.className = "library-favorite-toggle star-toggle-btn" + (isFavorite ? " is-favorite" : "");
      favoriteBtn.textContent = isFavorite ? "★" : "☆";
      favoriteBtn.setAttribute("aria-label", (isFavorite ? "Unstar" : "Star") + " episode " + resolveLibraryLessonDisplayName(lesson));
      favoriteBtn.setAttribute("title", isFavorite ? "Unstar" : "Star");
      favoriteBtn.addEventListener("click", async function (event) {
        event.stopPropagation();
        const updated = await updateLibraryLesson(lessonId, {
          isFavorite: !isFavorite
        });
        if (updated) {
          renderLibraryLessons();
        }
      });
      favoriteCell.appendChild(favoriteBtn);

      row.appendChild(selectCell);
      row.appendChild(typeCell);
      row.appendChild(titleCell);
      row.appendChild(createdCell);
      row.appendChild(transcriptCell);
      row.appendChild(audioCell);
      row.appendChild(playsCell);
      row.appendChild(favoriteCell);

      dom.libraryList.appendChild(row);
    }
  }

  function syncLibraryBulkActions(visibleLessons) {
    const visibleIds = new Set((visibleLessons || []).map(function (lesson) {
      return String(lesson && lesson.lessonId || "").trim();
    }).filter(Boolean));

    // Keep only selections that still exist in the loaded library list
    const existingIds = new Set((state.libraryLessons || []).map(function (lesson) {
      return String(lesson && lesson.lessonId || "").trim();
    }).filter(Boolean));

    for (const selectedId of state.librarySelectedLessonIds) {
      if (!existingIds.has(selectedId)) {
        state.librarySelectedLessonIds.delete(selectedId);
      }
    }

    const selectedCount = state.librarySelectedLessonIds.size;

    if (dom.bulkDeleteBtn) {
      dom.bulkDeleteBtn.disabled = selectedCount === 0;
    }

    if (dom.bulkDownloadMp3Btn) {
      dom.bulkDownloadMp3Btn.disabled = selectedCount === 0;
    }

    if (dom.librarySelectAllVisible) {
      const visibleCount = visibleIds.size;
      let selectedVisibleCount = 0;
      for (const id of visibleIds) {
        if (state.librarySelectedLessonIds.has(id)) {
          selectedVisibleCount += 1;
        }
      }
      dom.librarySelectAllVisible.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleCount;
      dom.librarySelectAllVisible.checked = visibleCount > 0 && selectedVisibleCount === visibleCount;
      dom.librarySelectAllVisible.disabled = visibleCount === 0;
    }

    updateLibraryFooterSummary();
  }

  async function updateLibraryLesson(lessonId, updates) {
    const normalizedId = String(lessonId || "").trim();
    if (!normalizedId) {
      return false;
    }

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedId), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(updates || {})
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok") {
        const errorLines = [
          payload && payload.userMessage ? payload.userMessage : "Could not update saved episode."
        ];
        if (payload && payload.errorMessage) {
          errorLines.push("Details: " + payload.errorMessage);
        }
        errorLines.push("Error codes: " + String((payload && payload.errorCodes ? payload.errorCodes : []).join(", ") || "none"));
        showErrors(errorLines);
        setLibraryStatus("Could not update saved episode.");
        return false;
      }

      state.libraryLessons = (state.libraryLessons || []).map(function (entry) {
        if (String(entry && entry.lessonId || "").trim() !== normalizedId) {
          return entry;
        }
        return Object.assign({}, entry, updates || {});
      });

      return true;
    } catch (_error) {
      showErrors(["Could not update saved episode."]);
      setLibraryStatus("Could not update saved episode.");
      return false;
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
      syncLibraryBulkActions(getVisibleLibraryLessons());
      renderLibraryLessons();
    } catch (_error) {
      setLibraryStatus("Could not load saved episodes.");
      state.libraryLessons = [];
      syncLibraryBulkActions([]);
      renderLibraryLessons();
    }
  }

  async function bulkDeleteSelectedLessons() {
    const selectedIds = Array.from(state.librarySelectedLessonIds || []);
    if (selectedIds.length === 0) {
      return;
    }

    state.pendingDeleteEpisodeIds = selectedIds;
    state.pendingDeleteEpisodeId = null;
    showDeleteConfirmModal(selectedIds.length, null);
  }

  function sanitizeMp3DownloadNameBase(input, fallback) {
    const raw = String(input || "").trim();
    const candidate = raw || String(fallback || "episode").trim() || "episode";

    // Replace reserved filesystem characters to keep downloads portable.
    const withoutInvalidChars = candidate.replace(/[\\/:*?"<>|]/g, " ");
    const collapsed = withoutInvalidChars.replace(/\s+/g, " ").trim();
    const withoutTrailingDots = collapsed.replace(/[.\s]+$/g, "");
    return withoutTrailingDots || "episode";
  }

  function triggerFileDownload(href, downloadName) {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = downloadName;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  function resolveBulkDownloadTitle(lessonEntry, normalizedResponse, lessonId) {
    const libraryTitle = String(lessonEntry && lessonEntry.title || "").trim();
    if (libraryTitle) {
      return libraryTitle;
    }

    const displayName = String(lessonEntry && lessonEntry.displayName || "").trim();
    if (displayName) {
      return displayName;
    }

    const responseLesson = normalizedResponse && normalizedResponse.lesson;
    const responseTitle = String(responseLesson && responseLesson.title || "").trim();
    if (responseTitle) {
      return responseTitle;
    }

    const requestedTopic = String(lessonEntry && lessonEntry.requestedTopic || "").trim();
    if (requestedTopic) {
      return requestedTopic;
    }

    const lessonTopic = String(lessonEntry && lessonEntry.topic || "").trim();
    if (lessonTopic) {
      return lessonTopic;
    }

    const responseTopic = String(responseLesson && responseLesson.topic || "").trim();
    if (responseTopic) {
      return responseTopic;
    }

    return "episode-" + String(lessonId || "").trim();
  }

  async function bulkDownloadSelectedLessonMp3s() {
    const selectedIds = Array.from(state.librarySelectedLessonIds || []);
    if (selectedIds.length === 0) {
      return;
    }

    setLibraryStatus("Preparing MP3 downloads for " + selectedIds.length + " episode(s)...");

    const lessonsById = new Map((state.libraryLessons || []).map(function (lesson) {
      return [String(lesson && lesson.lessonId || "").trim(), lesson];
    }));

    let downloadedCount = 0;
    const skippedMissingAudio = [];
    const failedIds = [];

    for (const lessonId of selectedIds) {
      const normalizedId = String(lessonId || "").trim();
      if (!normalizedId) {
        continue;
      }

      try {
        const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedId));

        let payload = null;
        try {
          payload = await response.json();
        } catch (_error) {
          payload = null;
        }

        if (!response.ok || !payload || payload.status !== "ok") {
          failedIds.push(normalizedId);
          continue;
        }

        const normalizedResponse = LessonViewModel.normalizeGeneratedResponse(
          normalizeLibraryLessonResponse(payload)
        );
        const audioSrc = String(normalizedResponse && normalizedResponse.audio && normalizedResponse.audio.src || "").trim();
        if (!audioSrc) {
          skippedMissingAudio.push(normalizedId);
          continue;
        }

        const lessonEntry = lessonsById.get(normalizedId) || null;
        const title = resolveBulkDownloadTitle(lessonEntry, normalizedResponse, normalizedId);
        const fileNameBase = sanitizeMp3DownloadNameBase(title, "episode-" + normalizedId);
        triggerFileDownload(audioSrc, fileNameBase + ".mp3");
        downloadedCount += 1;
      } catch (_error) {
        failedIds.push(normalizedId);
      }
    }

    if (failedIds.length > 0 || skippedMissingAudio.length > 0) {
      const errorLines = [];
      if (failedIds.length > 0) {
        errorLines.push("Could not prepare MP3 downloads for: " + failedIds.join(", "));
      }
      if (skippedMissingAudio.length > 0) {
        errorLines.push("Episodes without downloadable MP3: " + skippedMissingAudio.join(", "));
      }
      showErrors(errorLines);
    }

    if (downloadedCount === 0) {
      setLibraryStatus("No MP3 files were downloaded.");
      return;
    }

    if (failedIds.length > 0 || skippedMissingAudio.length > 0) {
      setLibraryStatus("Downloaded " + downloadedCount + " MP3 file(s). Some episodes were skipped.");
      return;
    }

    setLibraryStatus("Downloaded " + downloadedCount + " MP3 file(s).");
  }

  async function incrementLibraryLessonPlayCount(lessonId) {
    const normalizedId = String(lessonId || "").trim();
    if (!normalizedId) {
      return;
    }

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedId) + "/play", {
        method: "POST"
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok") {
        return;
      }

      const nextPlayCount = Number(payload.playCount || 0);
      state.libraryLessons = (state.libraryLessons || []).map(function (entry) {
        const entryId = String(entry && entry.lessonId || "").trim();
        if (entryId !== normalizedId) {
          return entry;
        }
        const stats = Object.assign({}, entry.episodeStats || {});
        stats.playCount = nextPlayCount;
        return Object.assign({}, entry, { episodeStats: stats });
      });
    } catch (_error) {
      // best effort; do not block episode loading
    }
  }

  async function loadLibraryLesson(lessonId, options) {
    const normalizedId = String(lessonId || "").trim();
    if (!normalizedId) {
      return;
    }

    const shouldAutoplay = options && typeof options === "object" && typeof options.autoplay === "boolean"
      ? options.autoplay
      : state.autoplayOnOpen;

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
      // A name the user gave the episode takes the place of the generated title.
      state.lesson.displayName = String(payload.customDisplayName || "").trim();
      const loadedLessonId = String(normalizedId || "").trim();
      const libraryEntry = (state.libraryLessons || []).find(function (entry) {
        return String(entry && entry.lessonId || "").trim() === loadedLessonId;
      });
      state.lesson.isFavorite = Boolean(libraryEntry && libraryEntry.isFavorite);
      state.sync = normalizedResponse.sync;
      state.syncInstances = buildSyncInstancesForCurrentLesson();
      state.audioMeta = normalizedResponse.audio;
      state.scriptMeta = normalizedResponse.script;
      state.diagnostics = normalizedResponse.diagnostics;
      state.currentLoadedLibraryLessonId = normalizedId;
      setSourceInputsAvailability(payload.sourceInputsAvailable === true);
      setPreviousVersionAvailability(payload.previousVersionAvailable === true);
      // Reloading an episode after switching its version is not another play.
      if (!(options && options.skipPlayCount === true)) {
        void incrementLibraryLessonPlayCount(normalizedId);
      }

      const transcriptModel = LessonViewModel.buildTranscriptRenderModel(state.lesson, state.syncInstances);
      state.transcriptSections = transcriptModel.sections;
      state.transcriptTrailingLines = transcriptModel.trailingLines;

      dom.lessonTitle.textContent = getConsolidatedLessonHeading(state.lesson);
      updateEpisodeFavoriteBtnState();
      state.enteredTopic = (normalizedResponse.validationMeta && normalizedResponse.validationMeta.requestedTopic)
        ? normalizedResponse.validationMeta.requestedTopic
        : state.lesson.topic;
      dom.lessonView.hidden = false;
      applyRoute({
        view: "episode",
        episodeId: normalizedId
      }, options);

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
        setLibraryStatus("Loaded episode preview: " + getConsolidatedLessonHeading(state.lesson));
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
      state.requestAutoPlay = shouldAutoplay;
      dom.audio.src = normalizedResponse.audio.src;
      dom.audio.load();

      setLibraryStatus("Loaded episode: " + getConsolidatedLessonHeading(state.lesson));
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

      state.librarySelectedLessonIds.delete(normalizedId);
      await refreshLibraryLessons();
      if (state.currentLoadedLibraryLessonId === normalizedId) {
        setLibraryStatus("Deleted episode from library. The currently loaded episode remains open until you switch.");
      }
    } catch (_error) {
      showErrors(["Could not delete saved episode."]);
      setLibraryStatus("Could not delete saved episode.");
    }
  }

  function showDeleteConfirmModal(episodeCount, episodeId) {
    const count = Number(episodeCount) || 1;
    if (dom.deleteConfirmMessage) {
      if (count === 1) {
        dom.deleteConfirmMessage.textContent = "Are you sure you want to delete this episode? This cannot be undone.";
      } else {
        dom.deleteConfirmMessage.textContent = "Are you sure you want to delete " + count + " selected episodes? This cannot be undone.";
      }
    }
    state.pendingDeleteEpisodeId = episodeId;
    state.pendingDeleteEpisodeCount = count;
    if (dom.deleteConfirmModal) {
      dom.deleteConfirmModal.hidden = false;
    }
  }

  function hideDeleteConfirmModal() {
    state.pendingDeleteEpisodeId = null;
    state.pendingDeleteEpisodeIds = [];
    state.pendingDeleteEpisodeCount = 1;
    if (dom.deleteConfirmModal) {
      dom.deleteConfirmModal.hidden = true;
    }
  }

  async function confirmEpisodeDelete() {
    // Capture state before clearing modal
    const bulkIds = state.pendingDeleteEpisodeIds && state.pendingDeleteEpisodeIds.length > 0 ? state.pendingDeleteEpisodeIds.slice() : null;
    const singleId = state.pendingDeleteEpisodeId;
    hideDeleteConfirmModal();
    
    if (bulkIds) {
      // Bulk delete
      setLibraryStatus("Deleting " + bulkIds.length + " episodes...");

      let deletedCount = 0;
      const failedIds = [];

      for (const lessonId of bulkIds) {
        try {
          const response = await fetch("/api/library/lessons/" + encodeURIComponent(lessonId), {
            method: "DELETE"
          });

          let payload = null;
          try {
            payload = await response.json();
          } catch (_error) {
            payload = null;
          }

          if (!response.ok || !payload || payload.status !== "ok") {
            failedIds.push(lessonId);
            continue;
          }

          deletedCount += 1;
          state.librarySelectedLessonIds.delete(lessonId);
        } catch (_error) {
          failedIds.push(lessonId);
        }
      }

      await refreshLibraryLessons();

      if (failedIds.length > 0) {
        showErrors([
          "Some selected episodes could not be deleted.",
          "Failed IDs: " + failedIds.join(", ")
        ]);
      }

      if (deletedCount > 0 && failedIds.length === 0) {
        setLibraryStatus("Deleted " + deletedCount + " episodes.");
        return;
      }

      if (deletedCount > 0) {
        setLibraryStatus("Deleted " + deletedCount + " episodes. " + failedIds.length + " failed.");
        return;
      }

      setLibraryStatus("Could not delete selected episodes.");
      return;
    }
    
    if (singleId) {
      // Single delete from episode view
      await deleteLibraryLesson(singleId);
      if (state.currentLoadedLibraryLessonId === singleId) {
        applyRoute({ view: "library", episodeId: null });
        setLibraryStatus("Episode deleted. Returning to saved episodes.");
      }
    }
  }

  function startEpisodeRenameEdit() {
    if (!dom.lessonTitle || state.isRenamingEpisode) {
      return;
    }

    const currentTitle = dom.lessonTitle.textContent;
    state.isRenamingEpisode = true;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "episode-title-input";
    input.value = currentTitle;
    input.maxLength = "200";

    function finishEdit(save) {
      state.isRenamingEpisode = false;
      dom.lessonTitle.style.display = "";
      if (input.parentNode) {
        input.parentNode.removeChild(input);
      }

      if (!save || input.value.trim() === currentTitle) {
        return;
      }

      const newName = input.value.trim();
      if (!newName) {
        setLibraryStatus("Episode name cannot be empty.");
        return;
      }

      saveEpisodeRename(newName);
    }

    input.addEventListener("blur", function () {
      finishEdit(true);
    });

    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        finishEdit(true);
      } else if (event.key === "Escape") {
        finishEdit(false);
      }
    });

    dom.lessonTitle.style.display = "none";
    dom.lessonTitle.parentNode.insertBefore(input, dom.lessonTitle);
    input.focus();
    input.select();
  }

  async function saveEpisodeRename(newName) {
    const episodeId = state.currentLoadedLibraryLessonId;
    if (!episodeId) {
      return;
    }

    setLibraryStatus("Renaming episode...");

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(episodeId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: newName })
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok") {
        const errorLines = [
          payload && payload.userMessage ? payload.userMessage : "Could not rename episode."
        ];
        if (payload && payload.errorMessage) {
          errorLines.push("Details: " + payload.errorMessage);
        }
        showErrors(errorLines);
        setLibraryStatus("Could not rename episode.");
        dom.lessonTitle.style.display = "";
        return;
      }

      dom.lessonTitle.textContent = newName;
      dom.lessonTitle.style.display = "";
      await refreshLibraryLessons();
      setLibraryStatus("Episode renamed to: " + newName);
    } catch (_error) {
      showErrors(["Could not rename episode."]);
      setLibraryStatus("Could not rename episode.");
      dom.lessonTitle.style.display = "";
    }
  }

  async function toggleEpisodeFavorite() {
    const episodeId = state.currentLoadedLibraryLessonId;
    const lesson = state.lesson;
    if (!episodeId || !lesson) {
      return;
    }

    const isFavorite = Boolean(lesson && lesson.isFavorite);
    const newFavoriteState = !isFavorite;

    const ok = await updateLibraryLesson(episodeId, { isFavorite: newFavoriteState });
    if (!ok) {
      return;
    }

    if (lesson) {
      lesson.isFavorite = newFavoriteState;
    }
    updateEpisodeFavoriteBtnState();
    await refreshLibraryLessons();
    setLibraryStatus(newFavoriteState ? "Episode starred." : "Episode unstarred.");
  }

  function updateEpisodeFavoriteBtnState() {
    if (!dom.episodeFavoriteBtn || !state.lesson) {
      return;
    }
    const isFavorite = Boolean(state.lesson.isFavorite);
    dom.episodeFavoriteBtn.textContent = isFavorite ? "★" : "☆";
    dom.episodeFavoriteBtn.title = isFavorite ? "Unstar" : "Star";
    dom.episodeFavoriteBtn.setAttribute("aria-label", isFavorite ? "Unstar episode" : "Star episode");
    if (isFavorite) {
      dom.episodeFavoriteBtn.classList.add("is-favorite");
    } else {
      dom.episodeFavoriteBtn.classList.remove("is-favorite");
    }
  }

  function showEpisodeDeleteConfirm() {
    const episodeId = state.currentLoadedLibraryLessonId;
    if (!episodeId) {
      return;
    }
    showDeleteConfirmModal(1, episodeId);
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

    const keys = ["practiceLength", "targetDurationSec", "learnerLevel", "lessonFocus", "repetitionIntensity", "pauseStyle"];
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

    const orchestrationReviewMeta = normalizedResponse && normalizedResponse.validationMeta
      && typeof normalizedResponse.validationMeta === "object"
      ? normalizedResponse.validationMeta
      : {};
    if (orchestrationReviewMeta.plannerMode) {
      appendReviewRow("Planner mode", orchestrationReviewMeta.plannerMode);
    }
    if (orchestrationReviewMeta.requestedPracticeFormat) {
      appendReviewRow("Requested practice format", orchestrationReviewMeta.requestedPracticeFormat);
    }
    if (orchestrationReviewMeta.selectedPracticeFormat) {
      appendReviewRow("Selected practice format", orchestrationReviewMeta.selectedPracticeFormat);
    }
    if (orchestrationReviewMeta.groundingMode) {
      appendReviewRow("Grounding mode", orchestrationReviewMeta.groundingMode);
    }
    if (Number.isFinite(Number(orchestrationReviewMeta.plannerConfidence))) {
      appendReviewRow("Planner confidence", Number(orchestrationReviewMeta.plannerConfidence));
    }

    appendReviewRow("Generation mode", review.generationMode);
    appendReviewRow("Speech provider", review.speechProvider);
    appendReviewRow("Requested topic", review.requestedTopic);
    appendReviewRow("Settings used", buildSettingsSummary(review.settings));
    appendReviewRow("Repair applied", review.repairApplied);
    appendReviewRow("Calculated estimated duration", review.calculatedEstimatedDurationSec, { unit: "sec" });
    appendReviewRow("Duration band", review.durationBand);
    appendReviewRow("Warning codes", review.warningCodes);
    appendReviewRow("Error codes", review.errorCodes);
    appendReviewRow("Generation milestones", formatGenerationMilestonesSummary(normalizedResponse && normalizedResponse.generationLog));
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

    appendReviewRow("Duration review basis", durationReview.basis || "observational");
    appendReviewRow("Duration review practice length", durationReview.practiceLength);
    appendReviewRow("Duration review estimated", durationReview.estimatedDurationSec, { unit: "sec" });
    appendReviewRow("Duration review actual audio", durationReview.actualAudioDurationSec, { unit: "sec" });
    appendReviewRow("Duration review sync", durationReview.syncDurationSec, { unit: "sec" });
    appendReviewRow("Duration calibration ran", durationReview.calibrationApplied);
    appendReviewRow("Duration calibration status", durationReview.calibrationStatus);
    appendReviewRow("Estimate-to-actual delta", durationReview.estimateToActualDeltaSec, { unit: "sec" });

    appendReviewRow("Playback instance count", review.playbackInstanceCount);
    appendReviewRow("Unique synthesis request count", review.uniqueSynthesisRequestCount);
    appendReviewRow("MP3/audio duration", review.audioDurationMs, { unit: "ms" });
    appendReviewRow("Sync duration", review.syncDurationMs, { unit: "ms" });
    appendReviewRow("Audio/sync duration delta", review.audioSyncDurationDeltaMs, { unit: "ms" });
    appendReviewRow(
      "MP3 source",
      summarizeArtifactSource(review.artifacts && review.artifacts.audioSrc, {
        sourceLabel: "MP3",
        byteLength: review.artifacts && review.artifacts.audioByteLength
      })
    );
    appendReviewRow("MP3 byte length", review.artifacts && review.artifacts.audioByteLength);
    appendReviewRow(
      "Script source",
      summarizeArtifactSource(review.artifacts && review.artifacts.scriptSrc, {
        sourceLabel: "Script",
        byteLength: review.artifacts && review.artifacts.scriptByteLength
      })
    );
    appendReviewRow("Script byte length", review.artifacts && review.artifacts.scriptByteLength);

    dom.developerReviewPanel.hidden = false;
    dom.developerReviewPanel.open = false;
  }

  function formatGenerationMilestonesSummary(generationLog) {
    if (!Array.isArray(generationLog) || generationLog.length === 0) {
      return REVIEW_PLACEHOLDER;
    }

    const collapsedMilestones = generationLog.reduce(function (acc, entry) {
      const stage = normalizeProgressStage(entry && entry.stage);
      if (!stage) {
        return acc;
      }

      const previous = acc.length > 0 ? acc[acc.length - 1] : null;
      if (previous && previous.stage === stage) {
        return acc;
      }

      acc.push({
        stage,
        elapsedMs: entry && entry.elapsedMs
      });
      return acc;
    }, []);

    return collapsedMilestones
      .map(function (entry) {
        const label = getProgressStageLabel(entry && entry.stage);
        const elapsed = formatProgressElapsedMs(entry && entry.elapsedMs);
        return "[+" + elapsed + "] " + label;
      })
      .join(" | ");
  }

  function setGenerationControlsEnabled(enabled) {
    const controls = [
      dom.practiceFormatSelect,
      dom.practiceLengthSelect,
      dom.universalTextInput,
      dom.universalImageSelectBtn,
      dom.universalImageRemoveBtn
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

  function findCurrentPlaybackInstanceIncludingPause(syncInstances, currentMs) {
    if (!Array.isArray(syncInstances) || syncInstances.length === 0 || !Number.isFinite(currentMs)) {
      return null;
    }

    let left = 0;
    let right = syncInstances.length - 1;

    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      const instance = syncInstances[mid] || {};
      const startMs = Number(instance.startMs);
      const endMs = Number(instance.endMs);

      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        return null;
      }

      if (currentMs < startMs) {
        right = mid - 1;
      } else if (currentMs >= endMs) {
        left = mid + 1;
      } else {
        const sourceSegmentId = String((instance.sourceSegmentId || instance.sourceStepId) || "").trim();
        return {
          ...instance,
          sourceSegmentId: sourceSegmentId || null
        };
      }
    }

    return null;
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
    setSourceInputsAvailability(false);
    setPreviousVersionAvailability(false);
    showEpisodeActionStatus("");
    state.manualScrollSuspendedByUser = false;
    state.isProgrammaticScroll = false;
    state.manualScrollIntent = false;
    state.activeSegmentInPause = false;
    state.requestAutoPlay = false;

    dom.currentTime.textContent = "0:00";
    dom.totalTime.textContent = "0:00";
    dom.seekBar.value = "0";
    dom.transcriptList.innerHTML = "";
    if (dom.autoScrollStatus) {
      dom.autoScrollStatus.hidden = true;
    }
    if (dom.returnToCurrentBtn) {
      dom.returnToCurrentBtn.hidden = true;
    }
    dom.audioDownload.hidden = true;
    dom.scriptDownload.hidden = true;
    hideDeveloperReviewPanel();
  }

  function applyDownloadState() {
    const view = resolveDownloadState(state.audioMeta, state.scriptMeta);

    dom.audioDownload.hidden = !view.audio.visible;
    dom.audioDownload.textContent = view.audio.text;
    dom.audioDownload.setAttribute("aria-label", "Download MP3");
    dom.audioDownload.title = "Download MP3";
    if (view.audio.visible) {
      dom.audioDownload.href = view.audio.href;
      dom.audioDownload.download = view.audio.downloadName;
    } else {
      dom.audioDownload.removeAttribute("href");
      dom.audioDownload.removeAttribute("download");
    }

    dom.scriptDownload.hidden = !view.script.visible;
    dom.scriptDownload.textContent = view.script.text;
    dom.scriptDownload.setAttribute("aria-label", "Download script");
    dom.scriptDownload.title = "Download script";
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
      button.dataset.segmentIds = (Array.isArray(line.sourceSegmentIds) && line.sourceSegmentIds.length > 0)
        ? line.sourceSegmentIds.join(",")
        : String(line.sourceSegmentId || "");
      button.dataset.interaction = String(line.interaction || "").trim();
      const label = line.text || "";
      const roleBadge = buildTranscriptRoleBadge(line);
      const repeatBadge = buildTranscriptRepeatBadge(line);

      const leftRail = document.createElement("span");
      leftRail.className = "segment-left-rail";

      const icon = document.createElement("span");
      icon.className = "segment-role-icon segment-role-" + roleBadge.roleClass;
      icon.textContent = roleBadge.icon;
      icon.setAttribute("aria-hidden", "true");
      leftRail.appendChild(icon);

      const ariaLabelParts = ["Segment: ", label || ""];
      if (roleBadge.label) {
        ariaLabelParts.push(". ", roleBadge.label);
      }
      if (repeatBadge.visible) {
        ariaLabelParts.push(". Repeats: ", String(repeatBadge.count));
      }
      const debugEntries = buildTranscriptDebugEntries(line);
      if (debugEntries.length > 0) {
        const debugId = "segment-debug-" + String(line.sourceSegmentId || "segment").replace(/[^a-zA-Z0-9_-]/g, "-");
        const debugText = debugEntries.join(" • ");

        const debugDescription = document.createElement("span");
        debugDescription.className = "sr-only";
        debugDescription.id = debugId;
        debugDescription.textContent = debugText;
        button.appendChild(debugDescription);
        button.setAttribute("aria-describedby", debugId);
        icon.dataset.debug = debugText;
        icon.title = debugText;
      }

      const textWrap = document.createElement("span");
      textWrap.className = "segment-text-wrap";

      const textSpan = document.createElement("span");
      textSpan.className = "segment-text";
      renderSafeRubyText(textSpan, label);
      textWrap.appendChild(textSpan);

      if (repeatBadge.visible) {
        const repeatWrap = document.createElement("span");
        repeatWrap.className = "segment-repeat-dots";
        repeatWrap.dataset.segmentId = line.sourceSegmentId;
        repeatWrap.dataset.segmentIds = (Array.isArray(line.sourceSegmentIds) && line.sourceSegmentIds.length > 0)
          ? line.sourceSegmentIds.join(",")
          : String(line.sourceSegmentId || "");
        repeatWrap.dataset.repeatCount = String(repeatBadge.count);
        repeatWrap.setAttribute("aria-hidden", "true");

        for (let dotIndex = 0; dotIndex < repeatBadge.count; dotIndex += 1) {
          const dot = document.createElement("span");
          dot.className = "segment-repeat-dot is-pending";
          dot.dataset.repeatIndex = String(dotIndex);
          repeatWrap.appendChild(dot);
        }

        textWrap.appendChild(repeatWrap);
      }

      leftRail.appendChild(textWrap);
      button.appendChild(leftRail);

      button.setAttribute("aria-label", ariaLabelParts.join(""));

      button.addEventListener("click", async function () {
        if (!hasLoadedAudio()) {
          return;
        }

        const targetInstance = getFirstInstanceForAnySources(
          state.syncInstances,
          Array.isArray(line.sourceSegmentIds) && line.sourceSegmentIds.length > 0
            ? line.sourceSegmentIds
            : [line.sourceSegmentId]
        );
        if (!targetInstance || !Number.isFinite(targetInstance.startMs)) {
          return;
        }

        // Seek slightly inside the target segment to avoid boundary rounding selecting the previous row.
        const targetMs = Math.max(0, Number(targetInstance.startMs) + 1);
        dom.audio.currentTime = targetMs / 1000;
        state.activeSegmentId = line.sourceSegmentId;
        state.activeSegmentInPause = false;
        updateTranscriptHighlight();
        syncNow();

        if (dom.audio.paused) {
          try {
            await dom.audio.play();
          } catch (_error) {
            // Playback can be blocked by browser policy; user can press Play manually.
          }
        }
      });

      item.appendChild(button);

      list.appendChild(item);
    };

    for (const section of state.transcriptSections) {
      // Render section heading
      const heading = document.createElement("h4");
      heading.className = "section-heading";
      heading.textContent = section.label || section.derivedLabel || LessonViewModel.deriveSectionLabel(section.type);
      dom.transcriptList.appendChild(heading);

      // Create per-section list without line numbering
      const list = document.createElement("ul");
      list.className = "transcript-list";

      for (const line of section.transcriptLines || []) {
        appendSegmentItem(list, line);
      }

      dom.transcriptList.appendChild(list);
    }

    // Render trailing lines (if any) in their own list without numbering
    if (state.transcriptTrailingLines.length > 0) {
      const trailingList = document.createElement("ul");
      trailingList.className = "transcript-list";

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
      const sourceSegmentIds = parseSegmentIds(button.dataset.segmentIds || button.dataset.segmentId);
      const hasMapping = Boolean(getFirstInstanceForAnySources(state.syncInstances, sourceSegmentIds));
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

  function getSelectedPracticeFormatFromDom() {
    const value = dom.practiceFormatSelect ? String(dom.practiceFormatSelect.value || "").trim() : "";
    if (!value) {
      return PRACTICE_FORMATS.AUTO;
    }
    return value;
  }

  function canIngestReferenceImage() {
    return viewManager.currentView === "generate";
  }

  function clearReferenceImageState() {
    state.referenceImages = [];
    if (dom.universalImageInput) {
      dom.universalImageInput.value = "";
    }
    renderReferenceImageState();
  }

  function buildReferenceImageItemButton(label, ariaLabel, disabled, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button compact";
    button.textContent = label;
    button.setAttribute("aria-label", ariaLabel);
    button.disabled = Boolean(disabled);
    button.addEventListener("click", onClick);
    return button;
  }

  // One numbered thumbnail per attached image, in sending order, each with its
  // own controls to move it earlier or later or to remove it.
  function renderReferenceImageState() {
    const images = state.referenceImages;
    const total = images.length;
    if (dom.universalImageDropZone) {
      dom.universalImageDropZone.classList.remove("is-drag-over");
    }
    if (dom.universalImageList) {
      dom.universalImageList.innerHTML = "";
      images.forEach(function (image, index) {
        const position = index + 1;
        const item = document.createElement("li");
        item.className = "reference-image-item";

        const thumbnail = document.createElement("img");
        thumbnail.className = "reference-image-thumb";
        thumbnail.src = image.dataUrl;
        thumbnail.alt = "Reference image " + position + " of " + total;
        item.appendChild(thumbnail);

        const label = document.createElement("span");
        label.className = "reference-image-item-label";
        label.textContent = "Image " + position + " of " + total;
        item.appendChild(label);

        const actions = document.createElement("div");
        actions.className = "reference-image-item-actions";
        actions.appendChild(buildReferenceImageItemButton(
          "Earlier", "Move image " + position + " earlier", index === 0,
          function () { moveReferenceImage(index, -1); }
        ));
        actions.appendChild(buildReferenceImageItemButton(
          "Later", "Move image " + position + " later", index === total - 1,
          function () { moveReferenceImage(index, 1); }
        ));
        actions.appendChild(buildReferenceImageItemButton(
          "Remove", "Remove image " + position, false,
          function () { removeReferenceImage(index); }
        ));
        item.appendChild(actions);

        dom.universalImageList.appendChild(item);
      });
      dom.universalImageList.hidden = total === 0;
    }
    if (dom.universalImageHelp) {
      dom.universalImageHelp.textContent = describeReferenceImageLimits();
    }
    if (dom.universalImageRemoveBtn) {
      dom.universalImageRemoveBtn.disabled = total === 0;
    }
    if (dom.universalImageSelectBtn) {
      dom.universalImageSelectBtn.disabled = false;
    }
  }

  function removeReferenceImage(index) {
    if (index < 0 || index >= state.referenceImages.length) {
      return;
    }
    state.referenceImages.splice(index, 1);
    updateGenerationFormState();
  }

  function moveReferenceImage(index, offset) {
    const target = index + offset;
    if (index < 0 || index >= state.referenceImages.length || target < 0 || target >= state.referenceImages.length) {
      return;
    }
    const moved = state.referenceImages.splice(index, 1)[0];
    state.referenceImages.splice(target, 0, moved);
    updateGenerationFormState();
  }

  function updateGenerateButtonState() {
    if (!dom.generateBtn) {
      return;
    }

    const text = String(dom.universalTextInput && dom.universalTextInput.value || "");
    const ready = isUniversalEpisodeRequestReady({
      text,
      hasImage: state.referenceImages.length > 0,
      isGenerating: state.isGenerating
    });
    dom.generateBtn.disabled = !ready;
    dom.generateBtn.textContent = state.reuseSource ? "Generate as new" : "Generate Episode";
    // Replacing an episode is offered only while its inputs are being reused.
    if (dom.regenerateBtn) {
      dom.regenerateBtn.hidden = !state.reuseSource;
      dom.regenerateBtn.disabled = !ready || !state.reuseSource;
    }
  }

  function updateGenerationFormState() {
    renderReferenceImageState();
    renderReuseInputsNotice();
    updateGenerateButtonState();
  }

  function validateReferenceImageFile(file) {
    if (!file) {
      return { valid: false, errorCode: "REFERENCE_IMAGE_REQUIRED", message: "Please choose an image." };
    }

    const mimeType = String(file.type || "").trim().toLowerCase();
    if (!REFERENCE_IMAGE_MIME_TYPES.has(mimeType)) {
      return { valid: false, errorCode: "REFERENCE_IMAGE_TYPE_UNSUPPORTED", message: "Only PNG, JPEG, or WebP images are supported." };
    }

    if (Number(file.size) > REFERENCE_IMAGE_MAX_BYTES) {
      return { valid: false, errorCode: "REFERENCE_IMAGE_TOO_LARGE", message: "Image is too large. Choose a smaller file." };
    }

    return { valid: true, mimeType };
  }

  // Add image files to the ones already attached. Images already in the form are
  // never touched by a failed addition. Every file that is not added is named in
  // the error list with the reason.
  async function ingestReferenceImageFiles(files, messages) {
    if (!canIngestReferenceImage()) {
      return false;
    }

    const messageConfig = messages && typeof messages === "object" ? messages : {};
    const candidates = Array.isArray(files) ? files.filter(Boolean) : [];
    if (candidates.length === 0) {
      showErrors([messageConfig.missingMessage || "Please choose an image."]);
      return false;
    }

    const plan = planReferenceImageAdditions(state.referenceImages, candidates);
    const problems = plan.rejections.slice();

    for (const index of plan.acceptedIndexes) {
      const file = candidates[index];
      try {
        const dataUrl = await readFileAsDataUrl(file);
        // Re-check at the moment of adding: another drop or paste may have
        // filled the form while this file was being read.
        if (state.referenceImages.length >= REFERENCE_IMAGE_MAX_COUNT) {
          problems.push("At most " + REFERENCE_IMAGE_MAX_COUNT + " images can be attached.");
          break;
        }
        state.referenceImages.push({
          mimeType: String(file.type || "").trim().toLowerCase(),
          dataUrl,
          byteLength: Number(file.size) || estimateDataUrlByteLength(dataUrl),
          name: typeof file.name === "string" ? file.name : ""
        });
      } catch (_error) {
        problems.push(messageConfig.invalidReadMessage || "An image could not be read. Try selecting another file.");
      }
    }

    updateGenerationFormState();
    if (problems.length > 0) {
      showErrors(problems);
      return false;
    }
    clearErrors();
    return true;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = function () {
        resolve(String(reader.result || ""));
      };
      reader.onerror = function () {
        reject(new Error("Failed to read image"));
      };
      reader.readAsDataURL(file);
    });
  }

  function getReferenceImagesPayloadFromState() {
    return state.referenceImages
      .filter(function (image) {
        return image && image.dataUrl;
      })
      .map(function (image) {
        return {
          mimeType: String(image.mimeType || "").trim().toLowerCase(),
          dataUrl: String(image.dataUrl || "").trim()
        };
      });
  }

  function getSelectedPracticeLengthFromDom() {
    const raw = dom.practiceLengthSelect ? String(dom.practiceLengthSelect.value || "").trim() : "";
    return PRACTICE_LENGTHS.includes(raw) ? raw : DEFAULT_PRACTICE_LENGTH;
  }

  function getProgressStageLabel(stage) {
    const key = normalizeProgressStage(stage);
    if (Object.prototype.hasOwnProperty.call(PROGRESS_STAGE_LABELS, key)) {
      return PROGRESS_STAGE_LABELS[key];
    }
    return key || "Processing";
  }

  function normalizeProgressStage(stage) {
    const key = String(stage || "").trim();
    if (!key) {
      return "";
    }
    if (Object.prototype.hasOwnProperty.call(PROGRESS_STAGE_CANONICAL, key)) {
      return PROGRESS_STAGE_CANONICAL[key];
    }
    return key;
  }

  function formatProgressElapsedMs(elapsedMs) {
    const ms = Number(elapsedMs);
    if (!Number.isFinite(ms) || ms < 0) {
      return "00:00.0";
    }
    const totalSec = ms / 1000;
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec - minutes * 60;
    const secText = seconds.toFixed(1).padStart(4, "0");
    return String(minutes).padStart(2, "0") + ":" + secText;
  }

  function formatProgressElapsedClock(elapsedMs) {
    const ms = Number(elapsedMs);
    if (!Number.isFinite(ms) || ms < 0) {
      return "00:00";
    }

    const totalSec = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec - minutes * 60;
    return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
  }

  function updateProgressElapsedTimer() {
    if (!dom.progressElapsedTimer) {
      return;
    }

    if (!Number.isFinite(state.progressStartedAtMs)) {
      dom.progressElapsedTimer.textContent = "00:00";
      return;
    }

    dom.progressElapsedTimer.textContent = formatProgressElapsedClock(Date.now() - state.progressStartedAtMs);
  }

  function stopProgressElapsedTimer() {
    if (state.progressTimerId !== null) {
      globalScope.clearInterval(state.progressTimerId);
      state.progressTimerId = null;
    }
  }

  function startProgressElapsedTimer() {
    stopProgressElapsedTimer();
    state.progressStartedAtMs = Date.now();
    updateProgressElapsedTimer();
    state.progressTimerId = globalScope.setInterval(updateProgressElapsedTimer, 250);
  }

  function resetProgressDisplay() {
    startProgressElapsedTimer();
    if (dom.progressElapsedTimer) {
      dom.progressElapsedTimer.textContent = "00:00";
    }
    if (dom.progressMilestoneLog) {
      dom.progressMilestoneLog.hidden = false;
      dom.progressMilestoneLog.innerHTML = "";

      for (const stage of PROGRESS_STAGE_SEQUENCE) {
        const item = document.createElement("li");
        item.className = "progress-milestone is-not-started";
        item.dataset.stage = stage;

        const marker = document.createElement("span");
        marker.className = "progress-milestone-marker";
        marker.setAttribute("aria-hidden", "true");

        const label = document.createElement("span");
        label.className = "progress-milestone-label";
        label.textContent = getProgressStageLabel(stage);

        item.appendChild(marker);
        item.appendChild(label);
        dom.progressMilestoneLog.appendChild(item);
      }
    }
  }

  function updateProgressMilestoneVisuals(activeStage) {
    if (!dom.progressMilestoneLog) {
      return;
    }

    const activeIndex = PROGRESS_STAGE_SEQUENCE.indexOf(activeStage);
    if (activeIndex < 0) {
      return;
    }

    const items = dom.progressMilestoneLog.querySelectorAll(".progress-milestone");
    for (const item of items) {
      const stage = String(item.dataset.stage || "");
      const stageIndex = PROGRESS_STAGE_SEQUENCE.indexOf(stage);
      if (stageIndex < 0) {
        continue;
      }

      item.classList.remove("is-not-started", "is-active", "is-completed");
      if (stageIndex < activeIndex) {
        item.classList.add("is-completed");
      } else if (stageIndex === activeIndex) {
        item.classList.add("is-active");
      } else {
        item.classList.add("is-not-started");
      }

    }
  }

  function renderProgressMilestone(entry) {
    if (!entry || !dom.progressMilestoneLog) {
      return;
    }

    const stage = normalizeProgressStage(entry.stage);
    if (!stage) {
      return;
    }

    updateProgressMilestoneVisuals(stage);
  }

  function markProgressMilestonesCompleted() {
    if (!dom.progressMilestoneLog) {
      return;
    }

    const items = dom.progressMilestoneLog.querySelectorAll(".progress-milestone");
    for (const item of items) {
      item.classList.remove("is-not-started", "is-active");
      item.classList.add("is-completed");
    }
  }

  function renderProgressMilestonesFromLog(generationLog) {
    if (!Array.isArray(generationLog) || generationLog.length === 0) {
      return;
    }

    if (dom.progressMilestoneLog && dom.progressMilestoneLog.childElementCount === 0) {
      resetProgressDisplay();
    }

    for (const entry of generationLog) {
      renderProgressMilestone(entry);
    }
  }

  // With regenerateLessonId the same request goes to that episode's regenerate
  // route, which replaces its content instead of creating a new episode.
  async function requestGenerationWithProgress(requestPayload, options) {
    const regenerateLessonId = options && options.regenerateLessonId ? String(options.regenerateLessonId) : "";
    const requestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(requestPayload)
    };
    const response = regenerateLessonId
      ? await fetch(
        "/api/library/lessons/" + encodeURIComponent(regenerateLessonId) + "/regenerate?streamProgress=1",
        requestInit
      )
      : await fetch("/api/generate-episode?streamProgress=1", requestInit);

    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    if (!response.body || contentType.includes("application/json")) {
      return response.json();
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let resultPayload = null;

    while (true) {
      const chunkResult = await reader.read();
      if (chunkResult.done) {
        break;
      }

      buffer += decoder.decode(chunkResult.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }

        let event;
        try {
          event = JSON.parse(line);
        } catch (_error) {
          continue;
        }

        if (event.type === "milestone") {
          renderProgressMilestone(event);
          continue;
        }

        if (event.type === "result") {
          resultPayload = event.payload || null;
        }
      }
    }

    if (!resultPayload && buffer.trim()) {
      try {
        const trailingEvent = JSON.parse(buffer.trim());
        if (trailingEvent.type === "result") {
          resultPayload = trailingEvent.payload || null;
        }
      } catch (_error) {
        // Ignore malformed trailing chunk.
      }
    }

    return resultPayload;
  }

  async function onGenerateClicked() {
    await startGeneration({});
  }

  function showRegenerateConfirmModal() {
    const reuse = state.reuseSource;
    if (!reuse || state.isGenerating) {
      return;
    }
    if (dom.regenerateConfirmMessage) {
      dom.regenerateConfirmMessage.textContent = "This replaces the content of "
        + (reuse.displayName ? "\u201c" + reuse.displayName + "\u201d" : "the original episode")
        + " with a new version generated from this form. Its link, name, favorite status and creation date stay the same. "
        + "The current version is kept so you can restore it once."
        + (reuse.previousVersionAvailable
          ? " The previous version saved for it earlier will be permanently removed."
          : "");
    }
    if (dom.regenerateConfirmModal) {
      dom.regenerateConfirmModal.hidden = false;
    }
  }

  function hideRegenerateConfirmModal() {
    if (dom.regenerateConfirmModal) {
      dom.regenerateConfirmModal.hidden = true;
    }
  }

  // Start generating from the form. With options.regenerateLessonId the result
  // replaces that episode's content in place; otherwise it becomes a new episode.
  async function startGeneration(options) {
    if (state.isGenerating) {
      return;
    }

    const regenerateLessonId = options && options.regenerateLessonId ? String(options.regenerateLessonId) : "";
    const text = String(dom.universalTextInput && dom.universalTextInput.value || "").trim();
    if (!text && state.referenceImages.length === 0) {
      showErrors(["Enter some text or add an image before generating."]);
      return;
    }

    // Build the immutable universal request payload BEFORE mutating state or
    // navigating. This guarantees image-only input keeps input.text === "" and
    // that no synthetic topic is ever written into the textarea and read back.
    const requestPayload = buildUniversalEpisodeRequestPayload({
      text: String(dom.universalTextInput && dom.universalTextInput.value || ""),
      images: getReferenceImagesPayloadFromState(),
      practiceFormat: getSelectedPracticeFormatFromDom(),
      practiceLength: getSelectedPracticeLengthFromDom(),
      mixedReview: state.mixedReview,
      studySelection: state.studySelection
    });

    state.enteredTopic = text;
    state.isGenerating = true;
    updateGenerateButtonState();
    dom.progressPanel.hidden = false;
    dom.lessonView.hidden = true;
    resetProgressDisplay();
    dom.repairStatus.hidden = true;
    clearErrors();

    await generateMilestone2Lesson(requestPayload, { regenerateLessonId });
  }

  async function generateMilestone2Lesson(requestPayload, options) {
    const regenerateLessonId = options && options.regenerateLessonId ? String(options.regenerateLessonId) : "";
    try {
      resetLoadedLessonState();

      const payload = await requestGenerationWithProgress(requestPayload, { regenerateLessonId });
      renderProgressMilestonesFromLog(payload && payload.generationLog);

      if (!payload || payload.status !== "ok") {
        const errorLines = [
          (payload && payload.userMessage) || "Could not generate a valid episode. Your input was preserved. Please retry."
        ];
        if (regenerateLessonId) {
          errorLines.push("The existing episode was not changed. Your edits are still in this form.");
        }
        for (const explanation of describeKnownGenerationFailures(payload && payload.errorCodes)) {
          errorLines.push(explanation);
        }
        if (payload && payload.orchestrationStage) {
          errorLines.push("Stage: " + String(payload.orchestrationStage));
        }
        if (payload && payload.errorMessage) {
          errorLines.push("Details: " + payload.errorMessage);
        }
        const validationDiagnostics = payload && payload.validationMeta
          && Array.isArray(payload.validationMeta.diagnostics)
          ? payload.validationMeta.diagnostics
          : [];
        const generationDiagnostics = payload
          && payload.generationResult
          && payload.generationResult.diagnostics
          && Array.isArray(payload.generationResult.diagnostics.details)
          ? payload.generationResult.diagnostics.details
          : [];
        const plannedFailureDiagnostics = payload
          && payload.diagnostics
          && Array.isArray(payload.diagnostics.validationErrors)
          ? payload.diagnostics.validationErrors
          : [];
        const combinedDiagnostics = plannedFailureDiagnostics
          .concat(validationDiagnostics, generationDiagnostics)
          .map(function (item) {
            return String(item || "").trim();
          })
          .filter(Boolean);
        if (combinedDiagnostics.length > 0) {
          for (const line of combinedDiagnostics.slice(0, 4)) {
            errorLines.push("Diagnostic: " + line);
          }
        }
        errorLines.push("Error codes: " + String(((payload && payload.errorCodes) || []).join(", ") || "none"));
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
      state.lesson.displayName = String(payload.customDisplayName || "").trim();
      if (regenerateLessonId) {
        // The regenerated episode keeps its favorite status.
        const regeneratedEntry = (state.libraryLessons || []).find(function (entry) {
          return String(entry && entry.lessonId || "").trim() === regenerateLessonId;
        });
        state.lesson.isFavorite = Boolean(regeneratedEntry && regeneratedEntry.isFavorite);
      }
      state.sync = normalizedResponse.sync;
      state.syncInstances = buildSyncInstancesForCurrentLesson();
      state.audioMeta = normalizedResponse.audio;
      state.scriptMeta = normalizedResponse.script;
      state.diagnostics = normalizedResponse.diagnostics;

      const transcriptModel = LessonViewModel.buildTranscriptRenderModel(state.lesson, state.syncInstances);
      state.transcriptSections = transcriptModel.sections;
      state.transcriptTrailingLines = transcriptModel.trailingLines;

      dom.lessonTitle.textContent = getConsolidatedLessonHeading(state.lesson);
      updateEpisodeFavoriteBtnState();
      dom.lessonView.hidden = false;
      openGeneratedEpisode(normalizedResponse);
      setSourceInputsAvailability(payload.sourceInputsAvailable === true);
      setPreviousVersionAvailability(payload.previousVersionAvailable === true);
      if (regenerateLessonId) {
        if (state.reuseSource && state.reuseSource.lessonId === regenerateLessonId) {
          state.reuseSource.previousVersionAvailable = payload.previousVersionAvailable === true;
        }
        showEpisodeActionStatus(
          "Episode regenerated. The version it replaced is kept: use \u201cRestore previous version\u201d to switch back."
        );
      }

      showRepairStatus(normalizedResponse.validationMeta, normalizedResponse.diagnostics);
      renderDeveloperReviewPanel(normalizedResponse);

      renderTranscript();
      markProgressMilestonesCompleted();

      if (state.responseKind === "episode_preview") {
        state.audioMeta = null;
        state.scriptMeta = null;
        applyDownloadState();
        dom.playerWrap.hidden = true;
        dom.audioNotice.hidden = false;
        dom.audioNotice.textContent = "Transcript-only episode: audio, sync, and downloads are not attached.";
        refreshLibraryAfterGeneration(normalizedResponse).catch(() => null);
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
        refreshLibraryAfterGeneration(normalizedResponse).catch(() => null);
        return;
      }

      dom.playerWrap.hidden = false;
      dom.audioNotice.hidden = true;

      state.audioReady = false;
      state.requestAutoPlay = state.autoplayOnOpen;
      dom.audio.src = normalizedResponse.audio.src;
      dom.audio.load();

      refreshLibraryAfterGeneration(normalizedResponse).catch(() => null);
    } catch (_error) {
      showErrors([
        "Could not generate a valid episode. Your input was preserved. Please retry.",
        "Network or server error occurred while contacting /api/generate-episode."
      ]);
    } finally {
      stopProgressElapsedTimer();
      dom.progressPanel.hidden = true;
      state.isGenerating = false;
      updateGenerateButtonState();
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
    const activeInstance = findCurrentPlaybackInstanceIncludingPause(state.syncInstances, currentMs);
    const activeId = activeInstance ? activeInstance.sourceSegmentId : null;
    const activeInPause = Boolean(
      activeInstance
      && Number.isFinite(activeInstance.speechEndMs)
      && currentMs >= Number(activeInstance.speechEndMs)
    );

    if (activeId !== state.activeSegmentId || activeInPause !== state.activeSegmentInPause) {
      state.activeSegmentId = activeId;
      state.activeSegmentInPause = activeInPause;
      updateTranscriptHighlight();

      if (state.autoScrollEnabled && !state.manualScrollSuspendedByUser) {
        scrollToActiveSegment();
      }
    }
  }

  function updateTranscriptHighlight() {
    const buttons = dom.transcriptList.querySelectorAll(".segment-button");
    buttons.forEach(function (button) {
      const segmentIds = parseSegmentIds(button.dataset.segmentIds || button.dataset.segmentId);
      const isActive = isSegmentIdActive(state.activeSegmentId, segmentIds);
      const isCallToAction = isActive
        && state.activeSegmentInPause
        && /repeat/.test(String(button.dataset.interaction || ""));
      button.classList.toggle("active", isActive);
      button.classList.toggle("active-call", isCallToAction);
      if (isActive) {
        button.setAttribute("aria-current", "true");
      } else {
        button.removeAttribute("aria-current");
      }
    });

    const currentMs = Number(dom.audio && dom.audio.currentTime) * 1000;
    const repeatGroups = dom.transcriptList.querySelectorAll(".segment-repeat-dots");
    repeatGroups.forEach(function (group) {
      const segmentIds = parseSegmentIds(group.dataset.segmentIds || group.dataset.segmentId);
      const repeatCount = Number(group.dataset.repeatCount || 0);
      const sourceProgress = buildRepeatProgressForSources(state.syncInstances, currentMs, segmentIds, repeatCount);
      const activeIndex = sourceProgress.activeIndex;
      const activeInPause = sourceProgress.activeInPause;
      const completed = sourceProgress.completed;

      const dots = group.querySelectorAll(".segment-repeat-dot");
      dots.forEach(function (dot) {
        const dotIndex = Number(dot.dataset.repeatIndex || -1);
        const isActiveDot = dotIndex === activeIndex;
        const isDoneDot = dotIndex >= 0 && dotIndex < completed;

        dot.classList.toggle("is-active", isActiveDot && !activeInPause);
        dot.classList.toggle("is-active-pause", isActiveDot && activeInPause);
        dot.classList.toggle("is-done", !isActiveDot && isDoneDot);
        dot.classList.toggle("is-pending", !isActiveDot && !isDoneDot);
      });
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
