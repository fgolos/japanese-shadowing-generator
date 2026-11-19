"use strict";

// UX preview: pure logic (no DOM). Everything the prototype "does" that is more than
// drawing lives here so it can be tested offline: matching saved episodes to chosen
// topics, library search and filters, the queue and the resume position.
//
// DEMO ONLY. Nothing here talks to the server, the library or any provider. State is
// kept in the browser (localStorage) and playback is a simulated clock.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.UxPreviewLogic = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const STORE_KEY = "uxPreview.v1";
  const SPEEDS = Object.freeze([0.75, 1, 1.25, 1.5]);
  const SKIP_SECONDS = 15;
  const RESTART_THRESHOLD_SECONDS = 3;
  const SAVE_EVERY_SECONDS = 2;

  // ---------------------------------------------------------------------------
  // Text helpers
  // ---------------------------------------------------------------------------

  function pluralRu(count, one, few, many) {
    const n = Math.abs(count) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) {
      return many;
    }
    if (last === 1) {
      return one;
    }
    if (last >= 2 && last <= 4) {
      return few;
    }
    return many;
  }

  // "03:12", or "1:02:03" for an hour or more.
  function formatTime(totalSeconds) {
    const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const mm = String(m).padStart(2, "0");
    const ss = String(s).padStart(2, "0");
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function formatMinutes(totalSeconds) {
    const minutes = Math.max(1, Math.round((Number(totalSeconds) || 0) / 60));
    return `${minutes} ${pluralRu(minutes, "минута", "минуты", "минут")}`;
  }

  function formatMinutesShort(totalSeconds) {
    return `${Math.max(1, Math.round((Number(totalSeconds) || 0) / 60))} мин`;
  }

  function normalizeQuery(text) {
    return String(text || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  }

  // ---------------------------------------------------------------------------
  // Matching saved episodes to chosen topics
  //
  // Only grammar TARGETS count. Supporting words and usage rules are never a reason
  // for an episode to match, in line with Mixed Review (docs/MIXED_REVIEW.md).
  //   exact   : the episode covers EVERY chosen target
  //   partial : it covers at least one chosen target but not all of them
  //   none    : it covers none (it is simply not shown)
  // ---------------------------------------------------------------------------

  function targetsOf(topicIds, topicsById) {
    return topicIds.filter((id) => topicsById[id] && topicsById[id].kind === "target");
  }

  function byRecency(a, b) {
    return a.order - b.order;
  }

  function classify(selectedTargets, episode) {
    const covered = selectedTargets.filter((id) => episode.topicIds.includes(id));
    const missing = selectedTargets.filter((id) => !episode.topicIds.includes(id));
    return { covered, missing };
  }

  // goal: "any" or one of the learning goals; dialogues are never matched by grammar.
  function matchByTopics(selectedTopicIds, episodes, topicsById, options) {
    const settings = options || {};
    const goal = settings.goal || "any";
    const selectedTargets = targetsOf(selectedTopicIds, topicsById);
    if (selectedTargets.length === 0) {
      return { needs: selectedTopicIds.length > 0 ? "target" : "topics", exact: [], partial: [], selectedTargets };
    }
    const exact = [];
    const partial = [];
    for (const episode of episodes) {
      if (episode.goal === "dialogue") {
        continue;
      }
      if (goal !== "any" && episode.goal !== goal) {
        continue;
      }
      const { covered, missing } = classify(selectedTargets, episode);
      if (covered.length === 0) {
        continue;
      }
      const extras = episode.topicIds.filter((id) => !selectedTargets.includes(id) && topicsById[id] && topicsById[id].kind === "target");
      const entry = { episode, covered, missing, extras };
      (missing.length === 0 ? exact : partial).push(entry);
    }
    // Exact: the tightest fit (fewest unrelated extra targets) first. Only the Mixed Review
    // workflow (options.preferMixed) puts a Mixed Review episode ahead of that.
    exact.sort((a, b) => (settings.preferMixed ? Number(Boolean(b.episode.mixed)) - Number(Boolean(a.episode.mixed)) : 0)
      || a.extras.length - b.extras.length
      || byRecency(a.episode, b.episode));
    partial.sort((a, b) => (b.covered.length / selectedTargets.length) - (a.covered.length / selectedTargets.length)
      || byRecency(a.episode, b.episode));
    return { needs: null, exact, partial, selectedTargets };
  }

  // A review needs at least one target in the current lesson and one in an earlier lesson.
  function matchMixedReview(currentIds, reviewIds, episodes, topicsById, options) {
    const currentTargets = targetsOf(currentIds, topicsById);
    const reviewTargets = targetsOf(reviewIds, topicsById);
    if (currentTargets.length === 0 || reviewTargets.length === 0) {
      const needs = currentTargets.length === 0 && reviewTargets.length === 0 ? "both"
        : (currentTargets.length === 0 ? "current" : "review");
      return { needs, exact: [], partial: [], selectedTargets: [...currentTargets, ...reviewTargets] };
    }
    return matchByTopics([...currentTargets, ...reviewTargets], episodes, topicsById, { ...options, preferMixed: true });
  }

  function matchDialogues(scenarioId, episodes) {
    return episodes.filter((episode) => episode.goal === "dialogue" && episode.scenario === scenarioId).sort(byRecency);
  }

  // ---------------------------------------------------------------------------
  // Library
  // ---------------------------------------------------------------------------

  function episodeStatus(episode, progress, completed) {
    const position = Number((progress || {})[episode.id]) || 0;
    if (position > 0) {
      return "inProgress";
    }
    return (completed || {})[episode.id] ? "done" : "new";
  }

  function searchText(episode, topicsById, goalLabels, scenarioTitles) {
    const topicText = episode.topicIds.map((id) => {
      const topic = topicsById[id];
      return topic ? `${topic.label} ${topic.hint || ""} ${topic.ja || ""}` : "";
    });
    const lesson = episode.lesson ? `урок ${episode.lesson} ${episode.lesson}` : "";
    return normalizeQuery([
      episode.title,
      goalLabels[episode.goal] || "",
      scenarioTitles[episode.scenario] || "",
      lesson,
      ...topicText
    ].join(" "));
  }

  // filters: { query, goal ("all" | goal), favoritesOnly, status ("all" | "new" | "inProgress" | "done") }
  function filterLibrary(episodes, filters, context) {
    const f = filters || {};
    const ctx = context || {};
    const tokens = normalizeQuery(f.query).split(" ").filter(Boolean);
    return episodes
      .filter((episode) => {
        if (f.goal && f.goal !== "all" && episode.goal !== f.goal) {
          return false;
        }
        if (f.favoritesOnly && !(ctx.favorites || {})[episode.id]) {
          return false;
        }
        if (f.status && f.status !== "all" && episodeStatus(episode, ctx.progress, ctx.completed) !== f.status) {
          return false;
        }
        if (tokens.length > 0) {
          const text = searchText(episode, ctx.topicsById || {}, ctx.goalLabels || {}, ctx.scenarioTitles || {});
          return tokens.every((token) => text.includes(token));
        }
        return true;
      })
      .sort(byRecency);
  }

  // Lessons newest first, dialogues last.
  function groupByLesson(episodes) {
    const groups = new Map();
    for (const episode of episodes) {
      const key = episode.goal === "dialogue" ? "dialogues" : `lesson-${episode.lesson}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          title: episode.goal === "dialogue" ? "Диалоги" : `Урок ${episode.lesson}`,
          sort: episode.goal === "dialogue" ? -1 : episode.lesson,
          episodes: []
        });
      }
      groups.get(key).episodes.push(episode);
    }
    return [...groups.values()].sort((a, b) => {
      if (a.sort === -1) return 1;
      if (b.sort === -1) return -1;
      return b.sort - a.sort;
    });
  }

  // A ready-made queue for a walk: unfinished first, then new ones, newest first,
  // never two episodes of the same goal in a row when avoidable. Pure suggestion.
  function suggestQueue(episodes, progress, completed, count) {
    const wanted = count || 3;
    const rank = (episode) => {
      const status = episodeStatus(episode, progress, completed);
      return status === "inProgress" ? 0 : (status === "new" ? 1 : 2);
    };
    const pool = episodes.filter((e) => rank(e) < 2).sort((a, b) => rank(a) - rank(b) || byRecency(a, b));
    const picked = [];
    for (const episode of pool) {
      if (picked.length >= wanted) {
        break;
      }
      const previous = picked[picked.length - 1];
      if (previous && previous.goal === episode.goal && pool.some((other) => !picked.includes(other) && other.goal !== previous.goal)) {
        continue;
      }
      picked.push(episode);
    }
    for (const episode of pool) {
      if (picked.length >= wanted) {
        break;
      }
      if (!picked.includes(episode)) {
        picked.push(episode);
      }
    }
    return picked.slice(0, wanted);
  }

  // ---------------------------------------------------------------------------
  // Browser state (localStorage, with an in-memory fallback)
  // ---------------------------------------------------------------------------

  function emptyState() {
    return {
      version: 1,
      seeded: false,
      positions: {},
      completed: {},
      favorites: {},
      queue: [],
      resumeId: null,
      speed: 1
    };
  }

  function createStore(storage, key) {
    const storeKey = key || STORE_KEY;
    let memory = null;

    function read() {
      try {
        const raw = storage ? storage.getItem(storeKey) : null;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.version === 1) {
            return { ...emptyState(), ...parsed };
          }
        }
      } catch (_error) {
        // A broken or unavailable store behaves like an empty one.
      }
      return memory ? { ...memory } : emptyState();
    }

    function write(state) {
      memory = { ...state };
      try {
        if (storage) {
          storage.setItem(storeKey, JSON.stringify(state));
        }
      } catch (_error) {
        // Private mode or a full store: keep working from memory.
      }
    }

    return {
      load: read,
      save: write,
      update(mutator) {
        const state = read();
        mutator(state);
        write(state);
        return state;
      },
      clear() {
        memory = null;
        try {
          if (storage) {
            storage.removeItem(storeKey);
          }
        } catch (_error) {
          // ignore
        }
      }
    };
  }

  // The first visit starts with clearly demo progress so Home can show "continue".
  function seedDemoState(store, seed) {
    return store.update((state) => {
      if (state.seeded) {
        return;
      }
      state.seeded = true;
      state.positions = { ...(seed.positions || {}) };
      state.completed = { ...(seed.completed || {}) };
      state.favorites = { ...(seed.favorites || {}) };
      state.queue = [];
      state.resumeId = seed.resumeId || null;
    });
  }

  // ---------------------------------------------------------------------------
  // Player: a simulated clock with resume and a queue
  // ---------------------------------------------------------------------------

  function createPlayer(deps) {
    const episodes = deps.episodes;
    const store = deps.store;
    const byId = Object.fromEntries(episodes.map((episode) => [episode.id, episode]));
    const listeners = new Set();

    let currentId = null;
    let position = 0;
    let playing = false;
    let timeScale = 1;
    let lastSavedAt = 0;

    const persisted = store.load();
    let speed = SPEEDS.includes(persisted.speed) ? persisted.speed : 1;
    if (persisted.resumeId && byId[persisted.resumeId]) {
      currentId = persisted.resumeId;
      position = clamp(persisted.positions[currentId] || 0, currentEpisode().durationSec);
      lastSavedAt = position;
    }

    function currentEpisode() {
      return currentId ? byId[currentId] : null;
    }

    function clamp(value, max) {
      return Math.min(Math.max(0, Number(value) || 0), max);
    }

    function queueIds() {
      return store.load().queue.filter((id) => byId[id]);
    }

    function emit() {
      listeners.forEach((listener) => listener(getState()));
    }

    function savePosition() {
      const episode = currentEpisode();
      if (!episode) {
        return;
      }
      store.update((state) => {
        state.positions[episode.id] = Math.floor(position);
        state.resumeId = episode.id;
        state.speed = speed;
      });
      lastSavedAt = position;
    }

    function getState() {
      const state = store.load();
      const ids = queueIds();
      const episode = currentEpisode();
      return {
        current: episode,
        position,
        playing,
        speed,
        timeScale,
        queue: ids.map((id) => byId[id]),
        queueIndex: episode ? ids.indexOf(episode.id) : -1,
        resumeId: state.resumeId,
        resumePosition: state.resumeId ? (state.positions[state.resumeId] || 0) : 0
      };
    }

    function loadEpisode(id, startAt) {
      const episode = byId[id];
      if (!episode) {
        return false;
      }
      currentId = id;
      position = clamp(startAt, episode.durationSec);
      savePosition();
      return true;
    }

    // Starts an episode where it was left off, or from the beginning. Never plays by itself:
    // only a user action calls this.
    function playEpisode(id, options) {
      const settings = options || {};
      const saved = store.load().positions[id] || 0;
      if (!loadEpisode(id, settings.fromStart ? 0 : saved)) {
        return false;
      }
      playing = true;
      emit();
      return true;
    }

    function pause() {
      playing = false;
      savePosition();
      emit();
    }

    function play() {
      if (!currentEpisode()) {
        return;
      }
      playing = true;
      emit();
    }

    function toggle() {
      if (playing) {
        pause();
      } else {
        play();
      }
    }

    function seek(seconds) {
      const episode = currentEpisode();
      if (!episode) {
        return;
      }
      position = clamp(seconds, episode.durationSec);
      savePosition();
      emit();
    }

    function skip(delta) {
      seek(position + delta);
    }

    function finishCurrent() {
      const episode = currentEpisode();
      store.update((state) => {
        state.completed[episode.id] = true;
        state.positions[episode.id] = 0;
        if (state.resumeId === episode.id) {
          state.resumeId = null;
        }
      });
      const ids = queueIds();
      const index = ids.indexOf(episode.id);
      const nextId = index >= 0 ? ids[index + 1] : undefined;
      if (nextId) {
        loadEpisode(nextId, store.load().positions[nextId] || 0);
        playing = true;
        return { advanced: true };
      }
      playing = false;
      position = 0;
      lastSavedAt = 0; // a replay must be persisted from its first seconds
      return { advanced: false, finished: true };
    }

    // Advances the simulated clock. Returns what happened so the UI can announce it.
    function tick(deltaSeconds) {
      const episode = currentEpisode();
      if (!playing || !episode) {
        return { changed: false };
      }
      position += Math.max(0, deltaSeconds) * speed * timeScale;
      if (position >= episode.durationSec) {
        const result = finishCurrent();
        emit();
        return { changed: true, ...result };
      }
      if (position - lastSavedAt >= SAVE_EVERY_SECONDS) {
        savePosition();
      }
      emit();
      return { changed: true };
    }

    function next() {
      const episode = currentEpisode();
      const ids = queueIds();
      const index = episode ? ids.indexOf(episode.id) : -1;
      const nextId = ids[index + 1];
      if (!nextId) {
        return false;
      }
      const wasPlaying = playing;
      savePosition();
      loadEpisode(nextId, store.load().positions[nextId] || 0);
      playing = wasPlaying;
      emit();
      return true;
    }

    // Like a music player: restart the episode first, go back only when already near its start.
    function previous() {
      const episode = currentEpisode();
      if (!episode) {
        return false;
      }
      const ids = queueIds();
      const index = ids.indexOf(episode.id);
      if (position > RESTART_THRESHOLD_SECONDS || index <= 0) {
        seek(0);
        return true;
      }
      const wasPlaying = playing;
      savePosition();
      loadEpisode(ids[index - 1], store.load().positions[ids[index - 1]] || 0);
      playing = wasPlaying;
      emit();
      return true;
    }

    function setSpeed(value) {
      if (!SPEEDS.includes(value)) {
        return;
      }
      speed = value;
      store.update((state) => {
        state.speed = speed;
      });
      emit();
    }

    function cycleSpeed() {
      setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
      return speed;
    }

    // Demo helper: makes the simulated clock run faster so a whole queue can be tried quickly.
    function setTimeScale(value) {
      timeScale = Number(value) > 0 ? Number(value) : 1;
      emit();
    }

    function writeQueue(ids) {
      store.update((state) => {
        state.queue = ids;
      });
      emit();
    }

    function enqueue(id) {
      if (!byId[id]) {
        return { added: false };
      }
      const ids = queueIds();
      if (ids.includes(id)) {
        return { added: false, already: true, size: ids.length };
      }
      ids.push(id);
      writeQueue(ids);
      return { added: true, size: ids.length };
    }

    function dequeue(id) {
      writeQueue(queueIds().filter((entry) => entry !== id));
    }

    function move(id, direction) {
      const ids = queueIds();
      const index = ids.indexOf(id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= ids.length) {
        return false;
      }
      [ids[index], ids[target]] = [ids[target], ids[index]];
      writeQueue(ids);
      return true;
    }

    function clearQueue() {
      writeQueue([]);
    }

    function setQueue(ids) {
      writeQueue(ids.filter((id, index) => byId[id] && ids.indexOf(id) === index));
    }

    // Plays the queue from its first episode (or from where that episode was left).
    function startQueue() {
      const ids = queueIds();
      if (ids.length === 0) {
        return false;
      }
      return playEpisode(ids[0]);
    }

    function toggleFavorite(id) {
      let now = false;
      store.update((state) => {
        if (state.favorites[id]) {
          delete state.favorites[id];
        } else {
          state.favorites[id] = true;
          now = true;
        }
      });
      emit();
      return now;
    }

    return {
      getState,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      playEpisode,
      play,
      pause,
      toggle,
      seek,
      skip,
      next,
      previous,
      tick,
      setSpeed,
      cycleSpeed,
      setTimeScale,
      enqueue,
      dequeue,
      move,
      clearQueue,
      setQueue,
      startQueue,
      toggleFavorite
    };
  }

  return {
    STORE_KEY,
    SPEEDS,
    SKIP_SECONDS,
    pluralRu,
    formatTime,
    formatMinutes,
    formatMinutesShort,
    normalizeQuery,
    matchByTopics,
    matchMixedReview,
    matchDialogues,
    episodeStatus,
    filterLibrary,
    groupByLesson,
    suggestQueue,
    createStore,
    seedDemoState,
    createPlayer
  };
});
