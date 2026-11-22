(function (globalScope) {
  "use strict";

  // The synchronized Japanese transcript, shared by every page that shows one: the local episode page
  // (/episodes/:id, scripts/app.js) and the Learning App's player (app/transcript-player.js).
  //
  // What lives here, none of it tied to a particular player:
  //  - safe furigana: only <ruby>, <rt> and <rp> ever become elements; anything else is shown as text;
  //  - the badges of a line (who speaks, how many repetitions) and its debug details;
  //  - the timing lookups: which line is being spoken, whether it is the learner's pause, repetition progress;
  //  - the DOM of the transcript (one button per line) and its highlight;
  //  - sanitizing a transcript payload (text and timings) from the server before anything is drawn.
  //
  // The functions between the two markers below were moved verbatim from the local episode page, so that page
  // and the Learning App run the same code. Nothing here reads a player, an audio element or browser storage.

  // The line lookups use ShadowingSync (scripts/sync.js): a plain script in the page, a module under Node.
  function getSync() {
    return globalScope.ShadowingSync || (typeof require === "function" ? require("./sync.js") : null);
  }

  // ---- moved verbatim from scripts/app.js: begin ----
  function toFriendlyTranscriptRole(role) {
    const normalized = String(role || "").trim();
    if (!normalized) {
      return "";
    }

    const roleMap = {
      speaker_female_ja: "Женский голос",
      speaker_male_ja: "Мужской голос",
      narrator_en: "Диктор",
      narrator_ru: "Диктор",
      narrator_ja: "Диктор"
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
      label: "Голос",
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
      const instance = getSync().getFirstInstanceForSource(syncInstances, sourceId);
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
      entries.push("Роль: " + role + (friendlyRole ? " (" + friendlyRole + ")" : ""));
    }
    if (interaction) {
      entries.push("Тип реплики: " + interaction);
    }
    if (Number.isFinite(repeatCount) && repeatCount > 1) {
      entries.push("Повторов: x" + repeatCount);
    }

    const pauseEntries = [];
    if (Number.isFinite(requestedPauseAfterMs) && requestedPauseAfterMs > 0) {
      pauseEntries.push("запрошено " + requestedPauseAfterMs + " мс");
    }
    if (Number.isFinite(actualPauseAfterMs) && actualPauseAfterMs > 0) {
      pauseEntries.push("фактически " + actualPauseAfterMs + " мс");
    }
    if (!pauseEntries.length && Number.isFinite(pauseAfterMs) && pauseAfterMs > 0) {
      pauseEntries.push("пауза " + pauseAfterMs + " мс");
    }
    if (pauseEntries.length > 0) {
      entries.push("Пауза: " + pauseEntries.join(", "));
    }

    if (line && line.metaLabel) {
      entries.push("Исходная метка: " + line.metaLabel);
    }

    return entries;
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
  // ---- moved verbatim from scripts/app.js: end ----

  // -------------------------------------------------------------------------------------------------
  // The DOM of a transcript
  // -------------------------------------------------------------------------------------------------

  // Draws the transcript into `container`: a heading per section and one button per line, with the speaker badge,
  // the safe-ruby text and, for lines the learner repeats, one dot per repetition.
  //   model    = LessonViewModel.buildTranscriptRenderModel(...)  ({ sections, trailingLines })
  //   options.onSelect(line, button)  called when a line is pressed
  //   options.deriveSectionLabel(type) fallback for a section without a label
  // Every button is created disabled-neutral: call setLinesEnabled() once the timings are known to be usable.
  function renderTranscript(container, model, options) {
    const settings = options || {};
    const doc = container.ownerDocument;
    container.innerHTML = "";

    const appendSegmentItem = function (list, line) {
      if (!line || !line.sourceSegmentId) {
        return;
      }

      const item = doc.createElement("li");
      item.className = "segment-item";

      const button = doc.createElement("button");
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

      const leftRail = doc.createElement("span");
      leftRail.className = "segment-left-rail";

      const icon = doc.createElement("span");
      icon.className = "segment-role-icon segment-role-" + roleBadge.roleClass;
      icon.textContent = roleBadge.icon;
      icon.setAttribute("aria-hidden", "true");
      leftRail.appendChild(icon);

      const ariaLabelParts = ["Фраза: ", label || ""];
      if (roleBadge.label) {
        ariaLabelParts.push(". ", roleBadge.label);
      }
      if (repeatBadge.visible) {
        ariaLabelParts.push(". Повторов: ", String(repeatBadge.count));
      }
      const debugEntries = buildTranscriptDebugEntries(line);
      if (debugEntries.length > 0) {
        const debugId = "segment-debug-" + String(line.sourceSegmentId || "segment").replace(/[^a-zA-Z0-9_-]/g, "-");
        const debugText = debugEntries.join(" • ");

        const debugDescription = doc.createElement("span");
        debugDescription.className = "sr-only";
        debugDescription.id = debugId;
        debugDescription.textContent = debugText;
        button.appendChild(debugDescription);
        button.setAttribute("aria-describedby", debugId);
        icon.dataset.debug = debugText;
        icon.title = debugText;
      }

      const textWrap = doc.createElement("span");
      textWrap.className = "segment-text-wrap";

      const textSpan = doc.createElement("span");
      textSpan.className = "segment-text";
      renderSafeRubyText(textSpan, label);
      textWrap.appendChild(textSpan);

      if (repeatBadge.visible) {
        const repeatWrap = doc.createElement("span");
        repeatWrap.className = "segment-repeat-dots";
        repeatWrap.dataset.segmentId = line.sourceSegmentId;
        repeatWrap.dataset.segmentIds = button.dataset.segmentIds;
        repeatWrap.dataset.repeatCount = String(repeatBadge.count);
        repeatWrap.setAttribute("aria-hidden", "true");

        for (let dotIndex = 0; dotIndex < repeatBadge.count; dotIndex += 1) {
          const dot = doc.createElement("span");
          dot.className = "segment-repeat-dot is-pending";
          dot.dataset.repeatIndex = String(dotIndex);
          repeatWrap.appendChild(dot);
        }

        textWrap.appendChild(repeatWrap);
      }

      leftRail.appendChild(textWrap);
      button.appendChild(leftRail);

      button.setAttribute("aria-label", ariaLabelParts.join(""));

      button.addEventListener("click", function () {
        if (typeof settings.onSelect === "function") {
          settings.onSelect(line, button);
        }
      });

      item.appendChild(button);
      list.appendChild(item);
    };

    const sectionLabel = typeof settings.deriveSectionLabel === "function"
      ? settings.deriveSectionLabel
      : function (type) { return String(type || ""); };

    for (const section of (model && model.sections) || []) {
      const heading = doc.createElement("h4");
      heading.className = "section-heading";
      heading.textContent = section.label || section.derivedLabel || sectionLabel(section.type);
      container.appendChild(heading);

      // One list per section, without line numbering.
      const list = doc.createElement("ul");
      list.className = "transcript-list";
      for (const line of section.transcriptLines || []) {
        appendSegmentItem(list, line);
      }
      container.appendChild(list);
    }

    // Lines that belong to no section get a list of their own.
    const trailing = (model && model.trailingLines) || [];
    if (trailing.length > 0) {
      const trailingList = doc.createElement("ul");
      trailingList.className = "transcript-list";
      for (const line of trailing) {
        appendSegmentItem(trailingList, line);
      }
      container.appendChild(trailingList);
    }
  }

  // A line can be pressed only when the audio is ready and the timings know the line.
  function setLinesEnabled(container, syncInstances, enabled) {
    container.querySelectorAll(".segment-button").forEach(function (button) {
      const sourceSegmentIds = parseSegmentIds(button.dataset.segmentIds || button.dataset.segmentId);
      const hasMapping = Boolean(getFirstInstanceForAnySources(syncInstances, sourceSegmentIds));
      button.disabled = !(enabled && hasMapping);
    });
  }

  // Where the audio is, as the transcript sees it: the line being spoken (or waited for), and whether it is the
  // learner's pause after it. `index` identifies the exact repetition, so a repeated line changes state between
  // its repetitions too.
  function computeActive(syncInstances, currentMs) {
    const instance = findCurrentPlaybackInstanceIncludingPause(syncInstances, currentMs);
    if (!instance) {
      return { id: null, inPause: false, index: -1 };
    }
    const index = syncInstances.findIndex(function (candidate) {
      return Number(candidate && candidate.startMs) === Number(instance.startMs) && Number(candidate && candidate.endMs) === Number(instance.endMs);
    });
    return {
      id: instance.sourceSegmentId,
      inPause: Number.isFinite(instance.speechEndMs) && currentMs >= Number(instance.speechEndMs),
      index
    };
  }

  // Marks the active line, the call to repeat, and the repetition dots for the position `currentMs`.
  function updateHighlight(container, syncInstances, currentMs, active) {
    container.querySelectorAll(".segment-button").forEach(function (button) {
      const segmentIds = parseSegmentIds(button.dataset.segmentIds || button.dataset.segmentId);
      const isActive = isSegmentIdActive(active && active.id, segmentIds);
      const isCallToAction = isActive
        && Boolean(active && active.inPause)
        && /repeat/.test(String(button.dataset.interaction || ""));
      button.classList.toggle("active", isActive);
      button.classList.toggle("active-call", isCallToAction);
      if (isActive) {
        button.setAttribute("aria-current", "true");
      } else {
        button.removeAttribute("aria-current");
      }
    });

    container.querySelectorAll(".segment-repeat-dots").forEach(function (group) {
      const segmentIds = parseSegmentIds(group.dataset.segmentIds || group.dataset.segmentId);
      const repeatCount = Number(group.dataset.repeatCount || 0);
      const sourceProgress = buildRepeatProgressForSources(syncInstances, currentMs, segmentIds, repeatCount);

      group.querySelectorAll(".segment-repeat-dot").forEach(function (dot) {
        const dotIndex = Number(dot.dataset.repeatIndex || -1);
        const isActiveDot = dotIndex === sourceProgress.activeIndex;
        const isDoneDot = dotIndex >= 0 && dotIndex < sourceProgress.completed;

        dot.classList.toggle("is-active", isActiveDot && !sourceProgress.activeInPause);
        dot.classList.toggle("is-active-pause", isActiveDot && sourceProgress.activeInPause);
        dot.classList.toggle("is-done", !isActiveDot && isDoneDot);
        dot.classList.toggle("is-pending", !isActiveDot && !isDoneDot);
      });
    });
  }

  // -------------------------------------------------------------------------------------------------
  // A transcript payload from the server: text and timings only
  // -------------------------------------------------------------------------------------------------

  const LIMITS = Object.freeze({
    sections: 60,
    stepsPerSection: 400,
    steps: 1500,
    instances: 4000,
    textLength: 2000,
    idLength: 120
  });

  const ROLE_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
  const INTERACTION_PATTERN = /^[a-z][a-z0-9_]{0,39}(?:[/,|][a-z][a-z0-9_]{0,39}){0,5}$/;

  function cleanId(value) {
    const text = typeof value === "string" ? value.trim() : "";
    return text && text.length <= LIMITS.idLength && !/[\s<>"'`&\\\u0000-\u001f]/.test(text) ? text : "";
  }

  function cleanMs(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 24 * 3600 * 1000 ? value : null;
  }

  function cleanPause(value) {
    const ms = cleanMs(value);
    return ms === null ? null : ms;
  }

  // Timing records of the episode, checked one by one. A record is kept only if it names a line, its numbers are
  // finite and in order (start <= end of speech <= end) and it begins no earlier than the one before it.
  // -> { instances, dropped } ; `dropped` counts what was refused, so a caller can tell damaged data from none.
  function sanitizeSyncInstances(raw) {
    const instances = [];
    let dropped = 0;
    if (!Array.isArray(raw)) {
      return { instances, dropped: 0, valid: false };
    }
    let previousStart = -1;
    for (const entry of raw.slice(0, LIMITS.instances)) {
      const sourceStepId = cleanId(entry && (entry.sourceStepId || entry.sourceSegmentId));
      const startMs = cleanMs(entry && entry.startMs);
      const endMs = cleanMs(entry && entry.endMs);
      const speechRaw = entry && entry.speechEndMs;
      const speechEndMs = speechRaw === undefined || speechRaw === null ? endMs : cleanMs(speechRaw);
      if (!sourceStepId || startMs === null || endMs === null || speechEndMs === null
        || speechEndMs < startMs || speechEndMs > endMs || endMs <= startMs || startMs < previousStart) {
        dropped += 1;
        continue;
      }
      previousStart = startMs;
      instances.push({ instanceId: cleanId(entry.instanceId) || null, sourceStepId, startMs, speechEndMs, endMs });
    }
    dropped += Math.max(0, raw.length - LIMITS.instances);
    return { instances, dropped, valid: dropped === 0 && instances.length > 0 };
  }

  // The steps of an episode (its transcript lines), reduced to what the page may draw. Text keeps its furigana
  // markup (it is made safe when drawn, by renderSafeRubyText); roles and interactions are plain identifiers.
  function sanitizeEpisodeText(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const sections = [];
    let stepCount = 0;
    let problems = 0;
    for (const section of (Array.isArray(source.sections) ? source.sections : []).slice(0, LIMITS.sections)) {
      const steps = [];
      for (const step of (section && Array.isArray(section.steps) ? section.steps : []).slice(0, LIMITS.stepsPerSection)) {
        const id = cleanId(step && step.id);
        if (!id || typeof step.text !== "string" || stepCount >= LIMITS.steps) {
          problems += 1;
          continue;
        }
        stepCount += 1;
        const role = typeof step.role === "string" && ROLE_PATTERN.test(step.role) ? step.role : null;
        const interaction = typeof step.interaction === "string" && INTERACTION_PATTERN.test(step.interaction) ? step.interaction : null;
        const repeatCount = Number.isInteger(step.repeatCount) && step.repeatCount >= 1 && step.repeatCount <= 20 ? step.repeatCount : 1;
        steps.push({
          id,
          role,
          interaction,
          text: step.text.slice(0, LIMITS.textLength),
          repeatCount,
          pauseAfterMs: cleanPause(step.pauseAfterMs),
          requestedPauseAfterMs: cleanPause(step.requestedPauseAfterMs),
          actualPauseAfterMs: cleanPause(step.actualPauseAfterMs)
        });
      }
      if (steps.length > 0) {
        const type = typeof (section && section.type) === "string" && ROLE_PATTERN.test(section.type) ? section.type : "section";
        sections.push({ id: cleanId(section.id) || "section-" + (sections.length + 1), type, steps });
      }
    }
    return { sections, stepCount, problems };
  }

  // The whole answer of GET /api/library/lessons/:id/transcript, made safe for drawing.
  // -> { ok, reason, title, episode, instances, syncDamaged, durationMs, hasText }
  function sanitizeTranscriptPayload(raw) {
    const payload = raw && typeof raw === "object" ? raw : null;
    if (!payload || payload.status !== "ok" || !payload.episode || typeof payload.episode !== "object") {
      return { ok: false, reason: "malformed" };
    }
    const episode = sanitizeEpisodeText(payload.episode);
    if (episode.stepCount === 0) {
      return { ok: false, reason: "no_text" };
    }
    const sync = sanitizeSyncInstances(payload.sync && payload.sync.instances);
    // Timings may only point at lines that exist; a record for an unknown line is a sign of mixed-up data.
    const known = new Set();
    episode.sections.forEach(function (section) { section.steps.forEach(function (step) { known.add(step.id); }); });
    const instances = sync.instances.filter(function (instance) { return known.has(instance.sourceStepId); });
    const unknown = sync.instances.length - instances.length;
    const durationMs = cleanMs(payload.sync && payload.sync.durationMs);
    return {
      ok: true,
      title: typeof payload.title === "string" ? payload.title.slice(0, 300) : "",
      episode: { sections: episode.sections },
      instances,
      hasSync: Boolean(payload.sync) && payload.hasSync !== false,
      // Timings that are there but cannot be trusted: some records refused or pointing at nothing.
      syncDamaged: sync.dropped > 0 || unknown > 0 || (Boolean(payload.sync && Array.isArray(payload.sync.instances) && payload.sync.instances.length) && instances.length === 0),
      durationMs
    };
  }

  // Do the timings fit this audio? A recording whose length differs much from the last timing record belongs to
  // another version of the episode (the text was regenerated, or the file replaced): drawing highlights from it
  // would point at the wrong lines. -> true when they fit (or there is nothing to compare).
  const STALE_TOLERANCE_MS = 5000;
  function timingsFitAudio(syncInstances, audioDurationSeconds) {
    if (!Array.isArray(syncInstances) || syncInstances.length === 0 || !Number.isFinite(audioDurationSeconds) || audioDurationSeconds <= 0) {
      return true;
    }
    const lastEnd = syncInstances.reduce(function (max, instance) { return Math.max(max, Number(instance.endMs) || 0); }, 0);
    return Math.abs(audioDurationSeconds * 1000 - lastEnd) <= STALE_TOLERANCE_MS;
  }

  const api = {
    toFriendlyTranscriptRole,
    buildTranscriptRoleBadge,
    buildTranscriptRepeatBadge,
    renderSafeRubyText,
    buildRepeatProgressBySource,
    buildRepeatProgressForSources,
    buildTranscriptDebugEntries,
    parseSegmentIds,
    getFirstInstanceForAnySources,
    isSegmentIdActive,
    findCurrentPlaybackInstanceIncludingPause,
    renderTranscript,
    setLinesEnabled,
    computeActive,
    updateHighlight,
    sanitizeSyncInstances,
    sanitizeEpisodeText,
    sanitizeTranscriptPayload,
    timingsFitAudio,
    LIMITS,
    STALE_TOLERANCE_MS
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  globalScope.TranscriptCore = api;
})(typeof window !== "undefined" ? window : globalThis);
