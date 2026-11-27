"use strict";

// The private iPhone listener: the Japanese text of the episode on screen, with furigana, following the recording.
//
// It owns no audio and no position. The player (player.js) is the single source of truth: this module reads the
// position from the player's state and asks the player to seek when a line is pressed. What it adds is loading the
// text of exactly the recording that is loaded (by its revision), saying honestly what is missing, and drawing it.
//
// The text is private. It is fetched with the owner's session only when the text view is open, kept in memory for the
// one episode on screen, and removed from the page (not merely hidden) on sign-out. Text and furigana markup are made
// safe by the shared transcript-core (only <ruby>, <rt>, <rp> ever become elements). Timings are used only when they
// are valid, belong to the loaded revision and fit the recording; otherwise the text is shown without highlighting or
// jumping, and the audio is never affected.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ListenerTranscript = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const FURIGANA_KEY = "listener-furigana";
  const VIEW_KEY = "listener-view";
  // After a finger or wheel moved the text by hand, it is not scrolled again for this long.
  const MANUAL_SCROLL_PAUSE_MS = 5000;

  const MESSAGES = Object.freeze({
    loading: "Загружаю текст…",
    missing: "Для этой записи текст не опубликован. Опубликуйте занятие заново с компьютера. Звук работает как обычно.",
    network: "Не удалось получить текст: нет связи. Звук продолжает играть.",
    failed: "Не удалось получить текст. Звук продолжает играть.",
    malformed: "Текст этого занятия повреждён или в неожиданном формате, поэтому он не показан. Звук работает как обычно.",
    noText: "В этом занятии нет текста для показа. Звук работает как обычно.",
    revision: "Текст относится к другой версии записи, поэтому он не показан. Обновите список и откройте актуальную версию. Звук работает как обычно.",
    noSync: "Для этой записи нет проверенных данных о времени. Текст показан без подсветки, и нажатие на фразу не перематывает звук.",
    damaged: "Данные о времени повреждены, поэтому текст показан без подсветки, и нажатие на фразу не перематывает звук.",
    stale: "Данные о времени не подходят к этому звуку (запись могли создать заново). Текст показан без подсветки, и нажатие на фразу не перематывает звук."
  });

  // deps: { doc, win, core (TranscriptCore), fetchTranscript(id, revision) -> Promise<row|null>, seekTo(seconds), onAuthLost(),
  //         els: { panel, lines, notice, noticeText, retry, furigana }, storage (localStorage-like, optional), now? }
  function create(deps) {
    const doc = deps.doc;
    const win = deps.win || doc.defaultView;
    const core = deps.core;
    const els = deps.els;
    const now = deps.now || function () { return Date.now(); };

    let entry = null;          // the one episode whose text is held: { key, status, error?, instances, hasSync, stale, token }
    let seq = 0;               // a newer request, a clear or another episode overtakes everything still on its way
    let activeId = null;
    let furigana = readBoolean(FURIGANA_KEY, true);
    let pausedUntil = 0;       // no automatic scrolling until then (the reader is scrolling by hand)
    let lastEpisode = null;

    function readBoolean(key, fallback) {
      try {
        const raw = deps.storage ? deps.storage.getItem(key) : null;
        return raw === null || raw === undefined ? fallback : raw === "1";
      } catch (_error) {
        return fallback;
      }
    }

    function writeBoolean(key, value) {
      try {
        if (deps.storage) deps.storage.setItem(key, value ? "1" : "0");
      } catch (_error) {
        // Best effort: the choice only lasts for this visit.
      }
    }

    const keyOf = (episode) => `${episode.id}:${episode.revision}`;

    function reducedMotion() {
      return Boolean(win && typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
    }

    function setNotice(message, retry) {
      els.notice.hidden = !message;
      els.noticeText.textContent = message || "";
      els.retry.hidden = !retry;
    }

    // Everything of the text leaves the page: not hidden, gone.
    function wipe() {
      els.lines.replaceChildren();
      els.furigana.hidden = true;
      setNotice("", false);
      activeId = null;
    }

    function clear() {
      seq += 1;
      entry = null;
      lastEpisode = null;
      wipe();
    }

    function setFurigana(on) {
      furigana = Boolean(on);
      els.lines.classList.toggle("no-furigana", !furigana);
      els.furigana.setAttribute("aria-pressed", furigana ? "true" : "false");
      els.furigana.textContent = furigana ? "Фуригана: вкл." : "Фуригана: выкл.";
    }

    // ---- drawing --------------------------------------------------------------------------------

    function languageOf(role) {
      if (role === "narrator_ru") return "ru";
      if (role === "narrator_en") return "en";
      return "ja";
    }

    function draw(clean) {
      els.lines.replaceChildren();
      for (const section of clean.episode.sections) {
        for (const step of section.steps) {
          const item = doc.createElement("li");
          const button = doc.createElement("button");
          button.type = "button";
          button.className = "line";
          button.dataset.step = step.id;
          const badge = core.buildTranscriptRoleBadge(step);
          const role = doc.createElement("span");
          role.className = "line-role";
          role.setAttribute("aria-hidden", "true");
          role.textContent = badge.icon;
          const label = doc.createElement("span");
          label.className = "sr-only";
          label.textContent = badge.label + ": ";
          const text = doc.createElement("span");
          text.className = "line-text";
          text.setAttribute("lang", languageOf(step.role));
          core.renderSafeRubyText(text, step.text);
          button.append(role, label, text);
          button.addEventListener("click", () => select(step.id));
          item.append(button);
          els.lines.append(item);
        }
      }
      els.furigana.hidden = !els.lines.querySelector("rt");
      setFurigana(furigana);
    }

    // Lines can be pressed, and the current one is marked, only while the timings are trusted.
    function followable() {
      return Boolean(entry && entry.status === "ready" && entry.hasSync && !entry.stale);
    }

    function applyMode() {
      const on = followable();
      els.lines.querySelectorAll(".line").forEach(function (button) {
        button.disabled = !on || !core.getFirstInstanceForAnySources(entry.instances, [button.dataset.step]);
      });
      els.lines.classList.toggle("is-static", !on);
      if (!on) markActive(null);
      if (entry && entry.status === "ready") {
        const message = entry.stale ? MESSAGES.stale : (entry.syncProblem ? MESSAGES[entry.syncProblem] : "");
        setNotice(message, false);
      }
    }

    function markActive(id) {
      if (id === activeId) return false;
      activeId = id;
      els.lines.querySelectorAll(".line").forEach(function (button) {
        const on = id !== null && button.dataset.step === id;
        button.classList.toggle("active", on);
        if (on) button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
      });
      return true;
    }

    function keepVisible() {
      if (now() < pausedUntil) return;
      const current = els.lines.querySelector(".line.active");
      if (!current) return;
      const panel = els.panel;
      const lineRect = current.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const top = panel.scrollTop + lineRect.top - panelRect.top - (panel.clientHeight - lineRect.height) / 2;
      if (typeof panel.scrollTo === "function") panel.scrollTo({ top, behavior: reducedMotion() ? "auto" : "smooth" });
      else panel.scrollTop = top;
    }

    function select(stepId) {
      if (!followable()) return;
      const instance = core.getFirstInstanceForAnySources(entry.instances, [stepId]);
      if (instance) deps.seekTo(Number(instance.startMs) / 1000);
    }

    // ---- loading -----------------------------------------------------------------------------------

    function fail(current, error) {
      current.status = "error";
      current.error = error;
      wipe();
      setNotice(MESSAGES[error] || MESSAGES.failed, error === "network" || error === "failed");
    }

    function accept(current, episode, row) {
      if (!row || typeof row.body !== "string") return fail(current, "missing");
      let payload;
      try {
        payload = JSON.parse(row.body);
      } catch (_error) {
        return fail(current, "malformed");
      }
      // The text names the audio revision it was made for. Anything else is never shown, let alone followed.
      if (!payload || payload.revision !== episode.revision || row.revision !== episode.revision) return fail(current, "revision");
      const clean = core.sanitizeTranscriptPayload(payload);
      if (!clean.ok) return fail(current, clean.reason === "no_text" ? "noText" : "malformed");
      current.status = "ready";
      current.instances = clean.instances;
      current.hasSync = Boolean(payload.sync) && payload.hasSync !== false && row.has_sync !== false && clean.instances.length > 0 && !clean.syncDamaged;
      current.syncProblem = current.hasSync ? null : (payload.sync && (clean.syncDamaged || clean.instances.length === 0) ? "damaged" : "noSync");
      current.stale = false;
      draw(clean);
      applyMode();
    }

    function start(episode) {
      const token = (seq += 1);
      const current = { key: keyOf(episode), status: "loading", token, instances: [], hasSync: false, stale: false };
      entry = current;
      wipe();
      setNotice(MESSAGES.loading, false);
      deps.fetchTranscript(episode.id, episode.revision).then(function (row) {
        if (token !== seq) return;
        accept(current, episode, row);
      }, function (error) {
        if (token !== seq) return;
        const status = error && error.status;
        if (status === 401 || (error && error.code === "not_signed_in")) {
          clear();
          deps.onAuthLost();
        } else if (status === 404 || (error && error.code === "PGRST205")) {
          fail(current, "missing");
        } else {
          fail(current, error && error.code === "network" ? "network" : "failed");
        }
      });
    }

    // ---- what the page calls ----------------------------------------------------------------------------

    // The text view is on screen for this episode: load its text if that is not done yet.
    function show(episode) {
      if (!episode) {
        clear();
        return;
      }
      lastEpisode = episode;
      if (entry && entry.key === keyOf(episode)) return;
      start(episode);
    }

    function retry() {
      if (lastEpisode && entry && entry.status === "error") start(lastEpisode);
    }

    // The player's state changed: follow the recording.
    function update(state) {
      if (!entry || entry.status !== "ready") return;
      if (!state || !state.episode || keyOf(state.episode) !== entry.key) return;
      if (entry.hasSync && !entry.stale && state.duration > 0 && !core.timingsFitAudio(entry.instances, state.duration)) {
        entry.stale = true;
        applyMode();
      }
      if (!followable()) return;
      const hasPosition = Number.isFinite(state.position) && state.position >= 0 && !state.ended;
      const active = hasPosition ? core.computeActive(entry.instances, state.position * 1000) : { id: null };
      if (markActive(active.id || null) && active.id) keepVisible();
    }

    els.furigana.addEventListener("click", function () {
      setFurigana(!furigana);
      writeBoolean(FURIGANA_KEY, furigana);
    });
    els.retry.addEventListener("click", retry);
    for (const type of ["touchstart", "wheel", "pointerdown"]) {
      els.panel.addEventListener(type, function () { pausedUntil = now() + MANUAL_SCROLL_PAUSE_MS; }, { passive: true });
    }

    return { show, update, clear, retry, getEntry: function () { return entry; } };
  }

  return { create, MESSAGES, FURIGANA_KEY, VIEW_KEY };
});
