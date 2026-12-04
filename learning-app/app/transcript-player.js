"use strict";

// Learning app: the synchronized Japanese text inside the player screen («Слушать с текстом»).
//
// It owns no audio and no position. The player (learning-player.js) is the single source of truth: this module
// reads the position from the player's state, and a press on a line asks the player to seek (and to play, as a
// deliberate press does). Switching between «Слушать» and «Слушать с текстом» therefore changes only what is drawn.
//
// The drawing, safe furigana and timing lookups live in scripts/transcript-core.js. This module loads the text
// (GET /api/library/lessons/:id/transcript), explains what is missing, and follows the text when enabled.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.TranscriptPlayer = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  // The learner's remembered text-following preference.
  const FOLLOW_KEY = "jsg.playback.followTranscript";

  const MESSAGES = Object.freeze({
    loading: "Загружаю текст…",
    network: "Не удалось загрузить текст занятия. Звук продолжает играть.",
    notFound: "Текста этого занятия нет: возможно, оно удалено.",
    malformed: "Текст этого занятия повреждён или в неожиданном формате, поэтому он не показан. Звук работает как обычно.",
    noText: "В этом занятии нет текста для показа. Звук работает как обычно.",
    noSync: "У этого занятия нет данных о времени. Текст показан без подсветки, и нажатие на фразу не перематывает звук.",
    damaged: "Часть данных о времени повреждена и пропущена. Подсветка может отсутствовать у некоторых фраз.",
    stale: "Данные о времени не подходят к этому звуку (занятие могли создать заново). Текст показан без подсветки, и нажатие на фразу не перематывает звук.",
    unproven: "Не удалось убедиться, что текст и время относятся именно к этой записи (занятие могли создать заново). Текст показан без подсветки, и нажатие на фразу не перематывает звук.",
    revisionGone: "Эта запись занятия уже заменена другой версией (его создали заново или вернули прежнюю версию), поэтому текст с подсветкой не показан. Обновите страницу, чтобы слушать актуальную версию."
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

    // The revision of the recording the player has really loaded (read from the URL it gave the audio element).
    function loadedRevision(id) {
      const state = deps.player.getState();
      if (id && state && state.currentId !== id) {
        return null;
      }
      return state && typeof state.audioRevision === "string" && state.audioRevision ? state.audioRevision : null;
    }

    // --- loading ---------------------------------------------------------------------------

    // The text and timings are asked for by the revision of the recording that is loaded, not for "whatever is active
    // now": a regeneration or a restore in another tab can change the active version while this audio keeps playing.
    function startLoad(id, revision) {
      const current = { id, rev: revision || null, status: "loading", token: Symbol(id) };
      entry = current;
      deps.api.getTranscript(id, current.rev).then(function (payload) {
        if (entry !== current) {
          return;
        }
        // The recording may have been replaced while the request was out: ask again for the one that is loaded now.
        if (loadedRevision(id) !== current.rev && deps.player.getState().currentId === id) {
          startLoad(id, loadedRevision(id));
          if (stillMounted(id)) {
            paint();
          }
          return;
        }
        const clean = core.sanitizeTranscriptPayload(payload);
        if (!clean.ok) {
          current.status = "error";
          current.error = clean.reason === "no_text" ? "noText" : "malformed";
        } else if (current.rev && payload.revision !== current.rev) {
          // Asked for one revision, answered with another: never use its timings.
          current.status = "error";
          current.error = "revisionGone";
        } else {
          current.status = "ready";
          current.title = clean.title;
          current.instances = clean.instances;
          current.hasSync = clean.hasSync && clean.instances.length > 0;
          current.syncDamaged = clean.syncDamaged;
          current.stale = false;
          // Timings are trusted only for the exact recording they were made with. Without a revision on the loaded
          // audio there is nothing to compare, so the text is shown, but never as cues.
          current.unproven = !current.rev || payload.revision !== current.rev;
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
        current.error = error && [409, 410].includes(error.status) ? "revisionGone" : (error && error.status === 404 ? "notFound" : "network");
        if (stillMounted(id)) {
          paint();
        }
      });
    }

    // --- drawing ---------------------------------------------------------------------------

    function syncUsable() {
      return Boolean(entry && entry.status === "ready" && entry.hasSync && !entry.stale && !entry.unproven);
    }

    function notice() {
      if (!entry || entry.status !== "ready") {
        return "";
      }
      if (entry.unproven && entry.hasSync) {
        return MESSAGES.unproven;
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
            : (entry.error === "revisionGone"
              ? "<div class=\"actions\"><button type=\"button\" class=\"btn btn-quiet btn-small\" data-transcript-reload>Обновить страницу</button></div>"
              : ""));
        mounted.body = null;
        const retry = container.querySelector("[data-transcript-retry]");
        if (retry) {
          retry.addEventListener("click", function () {
            startLoad(mounted.id, loadedRevision(mounted.id));
            paint();
          });
        }
        const reload = container.querySelector("[data-transcript-reload]");
        if (reload) {
          reload.addEventListener("click", function () {
            win.location.reload();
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
      if (!mounted || !entry || !state || state.currentId !== mounted.id) {
        return;
      }
      // The recording given to the audio element changed under the same episode (another version was loaded):
      // what is shown belongs to the old one, so it is read again for the new one before any cue is drawn.
      const liveRevision = typeof state.audioRevision === "string" && state.audioRevision ? state.audioRevision : null;
      if (entry.rev !== liveRevision) {
        startLoad(mounted.id, liveRevision);
        paint();
        return;
      }
      if (!mounted.body || entry.status !== "ready") {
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
      const revision = loadedRevision(id);
      const sameEpisode = Boolean(entry && entry.id === id && entry.rev === revision);
      mounted = { id, container, body: null };
      if (!sameEpisode) {
        suspended = false;
        startLoad(id, revision);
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
      state: function () { return entry ? { id: entry.id, revision: entry.rev, status: entry.status, error: entry.error || null, stale: Boolean(entry.stale), unproven: Boolean(entry.unproven), hasSync: Boolean(entry.hasSync) } : null; }
    };
  }

  return { create, MESSAGES, FOLLOW_KEY };
});
