"use strict";

// Learning app: the synchronized Japanese text inside the player screen («Слушать с текстом»).
//
// It owns no audio and no position. The player (learning-player.js) is the single source of truth: this module
// reads the position from the player's state, and a press on a line asks the player to seek (and to play, as a
// deliberate press does). Switching between «Слушать» and «Слушать с текстом» therefore changes only what is drawn.
//
// The drawing, the safe furigana and the timing lookups are the shared scripts/transcript-core.js, the same code
// the local episode page runs. What is new here is loading the text (GET /api/library/lessons/:id/transcript),
// saying honestly what is missing, and following the text (a remembered choice, suspended by scrolling by hand).

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.TranscriptPlayer = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  // The same key as the local episode page: one choice for both.
  const FOLLOW_KEY = "jsg.playback.followTranscript";

  const MESSAGES = Object.freeze({
    loading: "Загружаю текст…",
    network: "Не удалось загрузить текст занятия. Звук продолжает играть.",
    notFound: "Текста этого занятия нет: возможно, оно удалено.",
    malformed: "Текст этого занятия повреждён или в неожиданном формате, поэтому он не показан. Звук работает как обычно.",
    noText: "В этом занятии нет текста для показа. Звук работает как обычно.",
    noSync: "У этого занятия нет данных о времени. Текст показан без подсветки, и нажатие на фразу не перематывает звук.",
    damaged: "Часть данных о времени повреждена и пропущена. Подсветка может отсутствовать у некоторых фраз.",
    stale: "Данные о времени не подходят к этому звуку (занятие могли создать заново). Текст показан без подсветки, и нажатие на фразу не перематывает звук."
  });

  function esc(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // deps: { doc, win, core (TranscriptCore), lessonModel (LessonViewModel), api, player, audio, storage }
  function create(deps) {
    const doc = deps.doc;
    const win = deps.win || doc.defaultView;
    const core = deps.core;
    const lessonModel = deps.lessonModel;

    // Only the transcript of the episode on screen is kept: nothing is fetched in advance and nothing is scanned.
    let entry = null;           // { id, status, ... }
    let mounted = null;         // { id, container, body }
    let follow = readFlag();
    let suspended = false;
    let lastKey = "";

    function readFlag() {
      try {
        const raw = deps.storage ? String(deps.storage.getItem(FOLLOW_KEY) || "").trim().toLowerCase() : "";
        return raw === "1" || raw === "true" || raw === "on";
      } catch (_error) {
        return false;
      }
    }

    function writeFlag(value) {
      try {
        if (deps.storage) {
          deps.storage.setItem(FOLLOW_KEY, value ? "1" : "0");
        }
      } catch (_error) {
        // Best effort, like the local page.
      }
    }

    function reducedMotion() {
      return Boolean(win && typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
    }

    function stillMounted(id) {
      return Boolean(mounted && mounted.id === id && mounted.container.isConnected !== false && doc.contains(mounted.container));
    }

    // --- loading ---------------------------------------------------------------------------

    function startLoad(id) {
      const current = { id, status: "loading", token: Symbol(id) };
      entry = current;
      deps.api.getTranscript(id).then(function (payload) {
        if (entry !== current) {
          return;
        }
        const clean = core.sanitizeTranscriptPayload(payload);
        if (!clean.ok) {
          current.status = "error";
          current.error = clean.reason === "no_text" ? "noText" : "malformed";
        } else {
          current.status = "ready";
          current.title = clean.title;
          current.instances = clean.instances;
          current.hasSync = clean.hasSync && clean.instances.length > 0;
          current.syncDamaged = clean.syncDamaged;
          current.stale = false;
          // The shared view model groups the lines by section and merges repeated ones, as the local page does.
          const lesson = lessonModel.normalizeEpisodePreviewLesson({ title: clean.title, sections: clean.episode.sections.map(function (section) {
            return { id: section.id, type: section.type, steps: section.steps };
          }) });
          current.model = lessonModel.buildTranscriptRenderModel(lesson, current.instances);
        }
        if (stillMounted(id)) {
          paint();
        }
      }, function (error) {
        if (entry !== current) {
          return;
        }
        current.status = "error";
        current.error = error && error.status === 404 ? "notFound" : "network";
        if (stillMounted(id)) {
          paint();
        }
      });
    }

    // --- drawing ---------------------------------------------------------------------------

    function syncUsable() {
      return Boolean(entry && entry.status === "ready" && entry.hasSync && !entry.stale);
    }

    function notice() {
      if (!entry || entry.status !== "ready") {
        return "";
      }
      if (!entry.hasSync) {
        return MESSAGES.noSync;
      }
      if (entry.stale) {
        return MESSAGES.stale;
      }
      return entry.syncDamaged ? MESSAGES.damaged : "";
    }

    function controlsHtml() {
      return "<div class=\"transcript-tools\">"
        + "<label class=\"follow-toggle\"><input type=\"checkbox\" data-transcript-follow" + (follow ? " checked" : "") + "> <span>Следить за текстом</span></label>"
        + "<button type=\"button\" class=\"btn btn-quiet btn-small\" data-transcript-return hidden>К текущей фразе</button>"
        + "</div>";
    }

    function paint() {
      if (!mounted) {
        return;
      }
      const container = mounted.container;
      lastKey = "";
      if (!entry || entry.id !== mounted.id) {
        return;
      }
      if (entry.status === "loading") {
        container.innerHTML = "<p class=\"fine\" role=\"status\">" + esc(MESSAGES.loading) + "</p>";
        mounted.body = null;
        return;
      }
      if (entry.status === "error") {
        container.innerHTML = "<p class=\"notice notice-error\" role=\"alert\">" + esc(MESSAGES[entry.error] || MESSAGES.network) + "</p>"
          + (entry.error === "network" || entry.error === "malformed"
            ? "<div class=\"actions\"><button type=\"button\" class=\"btn btn-quiet btn-small\" data-transcript-retry>Повторить</button></div>"
            : "");
        mounted.body = null;
        const retry = container.querySelector("[data-transcript-retry]");
        if (retry) {
          retry.addEventListener("click", function () {
            startLoad(mounted.id);
            paint();
          });
        }
        return;
      }

      const message = notice();
      container.innerHTML = controlsHtml()
        + (message ? "<p class=\"notice transcript-notice\" role=\"status\">" + esc(message) + "</p>" : "")
        + "<div class=\"transcript-wrapper\" data-transcript-body></div>";
      const body = container.querySelector("[data-transcript-body]");
      mounted.body = body;
      core.renderTranscript(body, entry.model, {
        deriveSectionLabel: lessonModel.deriveSectionLabel,
        onSelect: selectLine
      });
      core.setLinesEnabled(body, entry.instances, syncUsable());

      const toggle = container.querySelector("[data-transcript-follow]");
      toggle.addEventListener("change", function () {
        follow = toggle.checked;
        suspended = false;
        writeFlag(follow);
        updateReturnButton();
        if (follow) {
          scrollToActive();
        }
      });
      container.querySelector("[data-transcript-return]").addEventListener("click", function () {
        suspended = false;
        updateReturnButton();
        scrollToActive();
      });
      updateReturnButton();
      update(deps.player.getState());
    }

    function updateReturnButton() {
      const button = mounted && mounted.container.querySelector("[data-transcript-return]");
      if (button) {
        button.hidden = !(follow && suspended);
      }
    }

    // --- following -------------------------------------------------------------------------

    function scrollToActive() {
      const active = mounted && mounted.body ? mounted.body.querySelector(".segment-button.active") : null;
      if (active && typeof active.scrollIntoView === "function") {
        active.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
      }
    }

    // Scrolling by hand means the learner is reading elsewhere: following stops until «К текущей фразе» or a press on a line.
    function suspend() {
      if (!mounted || !follow || suspended) {
        return;
      }
      suspended = true;
      updateReturnButton();
    }

    if (win && typeof win.addEventListener === "function") {
      win.addEventListener("wheel", suspend, { passive: true });
      win.addEventListener("touchmove", suspend, { passive: true });
      doc.addEventListener("keydown", function (event) {
        if (["PageUp", "PageDown", "Home", "End"].includes(event.key)) {
          suspend();
        }
      });
    }

    // --- the player's side -----------------------------------------------------------------

    // Pressing a line: the player seeks to its first repetition (a millisecond inside it, so rounding at the boundary
    // cannot pick the line before) and plays, exactly as on the local page.
    function selectLine(line) {
      if (!syncUsable()) {
        return;
      }
      const ids = Array.isArray(line.sourceSegmentIds) && line.sourceSegmentIds.length > 0 ? line.sourceSegmentIds : [line.sourceSegmentId];
      const target = core.getFirstInstanceForAnySources(entry.instances, ids);
      if (!target || !Number.isFinite(target.startMs)) {
        return;
      }
      deps.player.seek(Math.max(0, Number(target.startMs) + 1) / 1000);
      suspended = false;
      updateReturnButton();
      if (!deps.player.getState().playing) {
        deps.player.play();
      }
    }

    // Called on every change of the player. Cheap: it draws only when the line or the repetition changes.
    function update(state) {
      if (!mounted || !mounted.body || !entry || entry.status !== "ready" || !state || state.currentId !== mounted.id) {
        return;
      }
      if (entry.hasSync && !entry.stale) {
        const audioSeconds = deps.audio ? Number(deps.audio.duration) : NaN;
        if (Number.isFinite(audioSeconds) && audioSeconds > 0 && !core.timingsFitAudio(entry.instances, audioSeconds)) {
          entry.stale = true;
          paint();
          return;
        }
      }
      if (!syncUsable()) {
        return;
      }
      const ms = (Number(state.position) || 0) * 1000;
      const active = core.computeActive(entry.instances, ms);
      const key = state.currentId + ":" + active.index + ":" + active.inPause;
      if (key === lastKey) {
        return;
      }
      lastKey = key;
      core.updateHighlight(mounted.body, entry.instances, ms, active);
      if (follow && !suspended && active.id) {
        scrollToActive();
      }
    }

    // --- mounting --------------------------------------------------------------------------

    // The player screen was drawn in transcript mode: show the text of episode `id` in `container`.
    function mount(container, id) {
      if (!container || !id) {
        return;
      }
      const sameEpisode = Boolean(entry && entry.id === id);
      mounted = { id, container, body: null };
      if (!sameEpisode) {
        suspended = false;
        startLoad(id);
      }
      paint();
    }

    // The text is no longer shown (another screen, or «Слушать»): forget it, so the next visit reads it afresh.
    function unmount() {
      mounted = null;
      entry = null;
      lastKey = "";
      suspended = false;
    }

    return {
      mount,
      unmount,
      update,
      isFollowing: function () { return follow; },
      isSuspended: function () { return suspended; },
      state: function () { return entry ? { id: entry.id, status: entry.status, error: entry.error || null, stale: Boolean(entry.stale), hasSync: Boolean(entry.hasSync) } : null; }
    };
  }

  return { create, MESSAGES, FOLLOW_KEY };
});
