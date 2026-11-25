"use strict";

// Learning app: the real player. It drives a real audio element (anything with the small
// HTMLMediaElement surface used below), so position, duration, ended and errors come from
// genuine media events, never from a timer. The element is injected: the page passes its
// <audio>, tests pass a fake one.
//
// What it remembers, in browser storage only (no sync, no server): the listening position
// of each episode, which ones were finished, the queue, the resume episode, the speed and
// whether the learner has hidden the mini player.
// Episodes are always referred to by their stable library id.
//
// It never starts playing by itself: only playEpisode / play / startQueue / next /
// previous, which the UI calls from a tap, begin playback. Only study-ready episodes can be
// queued; a test recording can be played on its own, never queued.
//
// Hiding the mini player (dismissMini) pauses and saves the position; it deletes nothing and
// changes neither the resume episode nor the queue. It stays hidden, across reloads too, until
// the learner starts playback again or switches to another episode: loading the resume episode
// after a reload (prepareResume) is not such a start, and anything that plays brings it back,
// so sound never continues with no visible control.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.LearningPlayer = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const STORE_KEY = "learningApp.v1";
  const SPEEDS = Object.freeze([0.75, 1, 1.25, 1.5]);
  const SKIP_SECONDS = 15;
  const RESTART_THRESHOLD_SECONDS = 3;
  const SAVE_EVERY_SECONDS = 2;
  const MAX_QUEUE = 30;

  const MESSAGES = Object.freeze({
    loadFailed: "Не удалось загрузить запись. Возможно, занятие удалено или сервер остановлен.",
    playFailed: "Не удалось начать воспроизведение."
  });

  // The revision a recording URL names (?rev=...), or null.
  function revisionOfUrl(url) {
    const match = /[?&]rev=([^&#]+)/.exec(String(url || ""));
    if (!match) {
      return null;
    }
    try {
      return decodeURIComponent(match[1]);
    } catch (_error) {
      return null;
    }
  }

  function emptyState() {
    return { version: 1, positions: {}, completed: {}, queue: [], resumeId: null, speed: 1, miniDismissed: false };
  }

  function createStore(storage) {
    let memory = null;

    function read() {
      try {
        const raw = storage ? storage.getItem(STORE_KEY) : null;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.version === 1) {
            return { ...emptyState(), ...parsed };
          }
        }
      } catch (_error) {
        // Unreadable storage behaves like an empty one.
      }
      return memory ? { ...memory } : emptyState();
    }

    function write(state) {
      memory = { ...state };
      try {
        if (storage) {
          storage.setItem(STORE_KEY, JSON.stringify(state));
        }
      } catch (_error) {
        // Private mode or a full store: keep working from memory.
      }
    }

    return {
      load: read,
      update(mutator) {
        const state = read();
        mutator(state);
        write(state);
        return state;
      }
    };
  }

  // deps: { audio, storage, audioUrl(id, revision), getEpisode(id) -> record | null }
  // getEpisode returns the lean library record ({ id, title, durationSec, playable,
  // studyReady, audioRevision, ... }) or null when it is unknown (deleted or not loaded).
  function createPlayer(deps) {
    const audio = deps.audio;
    const store = createStore(deps.storage);
    const listeners = new Set();
    const unavailable = new Set();

    let currentId = null;
    let position = 0;
    let duration = 0;
    let playing = false;
    let error = null;
    let pendingSeek = null;
    let lastSavedAt = 0;
    // The stored revision of the recording that was really given to the audio element (read back from its URL), or
    // null when the URL names none. Whatever belongs to the recording (its timings) must match THIS, never the
    // revision the catalog lists now.
    let loadedRevision = null;
    let speed = SPEEDS.includes(store.load().speed) ? store.load().speed : 1;

    function playableRecord(id) {
      const record = id ? deps.getEpisode(id) : null;
      return record && record.playable && !unavailable.has(id) ? record : null;
    }

    // Only study-ready episodes are a study session. A test recording can be played, but it is
    // never the episode Home offers to continue.
    function resumeRecord(id) {
      const record = playableRecord(id);
      return record && record.studyReady ? record : null;
    }

    function queueIds() {
      return store.load().queue.filter((id) => {
        const record = deps.getEpisode(id);
        return record && record.studyReady && !unavailable.has(id);
      });
    }

    function getState() {
      const saved = store.load();
      const ids = queueIds();
      const resume = saved.resumeId && resumeRecord(saved.resumeId) ? saved.resumeId : null;
      return {
        current: currentId ? deps.getEpisode(currentId) : null,
        currentId,
        position,
        duration: duration || (currentId && deps.getEpisode(currentId) ? Number(deps.getEpisode(currentId).durationSec) || 0 : 0),
        playing,
        speed,
        audioRevision: loadedRevision,
        error,
        queue: ids.map((id) => deps.getEpisode(id)),
        queueIndex: currentId ? ids.indexOf(currentId) : -1,
        resumeId: resume,
        resumePosition: resume ? (saved.positions[resume] || 0) : 0,
        miniDismissed: saved.miniDismissed === true
      };
    }

    function emit() {
      const state = getState();
      listeners.forEach((listener) => listener(state));
    }

    // The learner started playback or chose another episode: the mini player is wanted again.
    function showMini() {
      if (store.load().miniDismissed === true) {
        store.update((state) => {
          state.miniDismissed = false;
        });
      }
    }

    function savePosition() {
      if (!currentId) {
        return;
      }
      const countsAsStudy = Boolean(deps.getEpisode(currentId) && deps.getEpisode(currentId).studyReady);
      store.update((state) => {
        state.positions[currentId] = Math.floor(position);
        if (countsAsStudy) {
          state.resumeId = currentId;
        }
        state.speed = speed;
      });
      lastSavedAt = position;
    }

    function setSource(id, startAt) {
      currentId = id;
      position = Math.max(0, Number(startAt) || 0);
      duration = 0;
      error = null;
      pendingSeek = position > 0 ? position : null;
      const record = deps.getEpisode(id);
      const url = deps.audioUrl(id, record && record.audioRevision ? record.audioRevision : null);
      loadedRevision = revisionOfUrl(url);
      audio.src = url;
      if (typeof audio.load === "function") {
        audio.load();
      }
      audio.playbackRate = speed;
      lastSavedAt = position;
      savePosition();
    }

    function startPlayback() {
      playing = true;
      showMini();
      const attempt = audio.play();
      if (attempt && typeof attempt.catch === "function") {
        attempt.catch((reason) => {
          // A browser refusing to start without a tap is not an error in the file.
          if (reason && reason.name === "NotAllowedError") {
            playing = false;
          } else if (reason && reason.name !== "AbortError") {
            playing = false;
            error = { id: currentId, message: MESSAGES.playFailed };
          }
          emit();
        });
      }
    }

    // Start an episode where it was left (or from the start). Any playable episode, but
    // only a tap calls this.
    function playEpisode(id, options) {
      // Pressing Play on an episode that failed to load is a deliberate retry: allow one new
      // attempt. Automatic paths (queue advance, skip after an error) never come through here
      // for a failed id, so they still cannot loop.
      unavailable.delete(id);
      const record = playableRecord(id);
      if (!record) {
        return false;
      }
      const settings = options || {};
      const saved = store.load().positions[id] || 0;
      setSource(id, settings.fromStart ? 0 : saved);
      startPlayback();
      emit();
      return true;
    }

    // Load the resume episode WITHOUT playing it, so the player can show it after a reload.
    function prepareResume() {
      const saved = store.load();
      if (currentId || !saved.resumeId || !resumeRecord(saved.resumeId)) {
        return false;
      }
      setSource(saved.resumeId, saved.positions[saved.resumeId] || 0);
      playing = false;
      emit();
      return true;
    }

    // Show an episode at a given place WITHOUT playing it: the hand-over from the local episode page, which has
    // paused its own audio first. Choosing an episode brings the mini player back, like starting one does; the
    // place becomes the saved place of that episode (and the resume place, for a study-ready one).
    function openAt(id, startAt) {
      const record = playableRecord(id);
      if (!record) {
        return false;
      }
      if (currentId) {
        savePosition();
      }
      if (playing) {
        audio.pause();
      }
      showMini();
      setSource(id, startAt);
      playing = false;
      emit();
      return true;
    }

    function pause() {
      audio.pause();
      playing = false;
      savePosition();
      emit();
    }

    function unload() {
      if (!currentId) {
        return false;
      }
      if (playing) {
        audio.pause();
        playing = false;
      }
      savePosition();
      currentId = null;
      position = 0;
      duration = 0;
      error = null;
      pendingSeek = null;
      loadedRevision = null;
      lastSavedAt = 0;
      if (typeof audio.removeAttribute === "function") {
        audio.removeAttribute("src");
      } else {
        audio.src = "";
      }
      if (typeof audio.load === "function") {
        audio.load();
      }
      emit();
      return true;
    }

    // Hide the mini player: pause (so nothing plays unseen) and keep the place. The episode stays
    // loaded, so the full player still shows it; the resume episode and the queue are untouched.
    function dismissMini() {
      if (!currentId) {
        return false;
      }
      store.update((state) => {
        state.miniDismissed = true;
      });
      if (playing) {
        audio.pause();
        playing = false;
      }
      savePosition();
      emit();
      return true;
    }

    function play() {
      if (!currentId) {
        return;
      }
      startPlayback();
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
      if (!currentId) {
        return;
      }
      const limit = duration || Number(deps.getEpisode(currentId) && deps.getEpisode(currentId).durationSec) || Infinity;
      position = Math.min(Math.max(0, Number(seconds) || 0), limit);
      if (duration || audio.readyState >= 1) {
        audio.currentTime = position;
        pendingSeek = null;
      } else {
        pendingSeek = position;
      }
      savePosition();
      emit();
    }

    function skip(delta) {
      seek(position + delta);
    }

    function nextInQueue() {
      const ids = queueIds();
      const index = currentId ? ids.indexOf(currentId) : -1;
      return index >= 0 ? ids[index + 1] || null : (ids.length > 0 && !currentId ? ids[0] : null);
    }

    function next() {
      const nextId = nextInQueue();
      if (!nextId) {
        return false;
      }
      const wasPlaying = playing;
      savePosition();
      showMini();
      setSource(nextId, store.load().positions[nextId] || 0);
      if (wasPlaying) {
        startPlayback();
      } else {
        playing = false;
      }
      emit();
      return true;
    }

    // Like a music player: restart the episode first, go back only when already near its start.
    function previous() {
      if (!currentId) {
        return false;
      }
      const ids = queueIds();
      const index = ids.indexOf(currentId);
      if (position > RESTART_THRESHOLD_SECONDS || index <= 0) {
        seek(0);
        return true;
      }
      const wasPlaying = playing;
      savePosition();
      showMini();
      setSource(ids[index - 1], store.load().positions[ids[index - 1]] || 0);
      if (wasPlaying) {
        startPlayback();
      } else {
        playing = false;
      }
      emit();
      return true;
    }

    function setSpeed(value) {
      if (!SPEEDS.includes(value)) {
        return;
      }
      speed = value;
      audio.playbackRate = speed;
      store.update((state) => {
        state.speed = speed;
      });
      emit();
    }

    function cycleSpeed() {
      setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
      return speed;
    }

    function writeQueue(ids) {
      store.update((state) => {
        state.queue = ids;
      });
      emit();
    }

    // Only study-ready episodes are queued, once each, up to MAX_QUEUE.
    function enqueue(id) {
      const record = deps.getEpisode(id);
      if (!record || !record.playable || !record.studyReady) {
        return { added: false, reason: "not_ready" };
      }
      const ids = queueIds();
      if (ids.includes(id)) {
        return { added: false, already: true, size: ids.length };
      }
      if (ids.length >= MAX_QUEUE) {
        return { added: false, reason: "full" };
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

    function startQueue() {
      const ids = queueIds();
      return ids.length > 0 ? playEpisode(ids[0]) : false;
    }

    // Drop ids that no longer exist or are not study-ready (deleted episodes, a reset
    // library). Call after the library has been loaded.
    function reconcile() {
      const saved = store.load();
      const keptQueue = saved.queue.filter((id) => {
        const record = deps.getEpisode(id);
        return record && record.studyReady;
      });
      const resumeOk = saved.resumeId && resumeRecord(saved.resumeId);
      if (keptQueue.length !== saved.queue.length || (saved.resumeId && !resumeOk)) {
        store.update((state) => {
          state.queue = keptQueue;
          if (state.resumeId && !resumeOk) {
            state.resumeId = null;
          }
        });
      }
      emit();
    }

    function progressOf(id) {
      const saved = store.load();
      return { position: saved.positions[id] || 0, completed: Boolean(saved.completed[id]) };
    }

    // --- genuine media events -------------------------------------------------------

    function finishCurrent() {
      const finishedId = currentId;
      store.update((state) => {
        state.completed[finishedId] = true;
        state.positions[finishedId] = 0;
        if (state.resumeId === finishedId) {
          state.resumeId = null;
        }
      });
      const nextId = nextInQueue();
      if (nextId) {
        setSource(nextId, store.load().positions[nextId] || 0);
        startPlayback();
      } else {
        playing = false;
        position = 0;
        lastSavedAt = 0;
      }
      emit();
    }

    audio.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        duration = audio.duration;
      }
      if (pendingSeek !== null) {
        const target = duration ? Math.min(pendingSeek, duration) : pendingSeek;
        audio.currentTime = target;
        position = target;
        pendingSeek = null;
      }
      emit();
    });

    audio.addEventListener("timeupdate", () => {
      if (!currentId || pendingSeek !== null) {
        return;
      }
      position = Number(audio.currentTime) || 0;
      if (Math.abs(position - lastSavedAt) >= SAVE_EVERY_SECONDS) {
        savePosition();
      }
      emit();
    });

    audio.addEventListener("play", () => {
      // A "play" that arrives after the element was paused again is stale news.
      if (audio.paused === true) {
        return;
      }
      // Whatever started it (a tap here, a headset button, the lock screen): what plays is shown.
      playing = true;
      showMini();
      emit();
    });

    audio.addEventListener("pause", () => {
      // An ended file also pauses; "ended" handles that case.
      if (!audio.ended) {
        playing = false;
        savePosition();
        emit();
      }
    });

    audio.addEventListener("ended", () => {
      if (currentId) {
        finishCurrent();
      }
    });

    audio.addEventListener("error", () => {
      if (!currentId) {
        return;
      }
      const failedId = currentId;
      const before = queueIds();
      const index = before.indexOf(failedId);
      unavailable.add(failedId);
      playing = false;
      // In a queue, skip the broken item and carry on with the next one, but still say
      // which recording could not be loaded.
      const nextId = index >= 0 ? before[index + 1] || null : null;
      if (nextId) {
        setSource(nextId, store.load().positions[nextId] || 0);
        startPlayback();
      }
      error = { id: failedId, message: MESSAGES.loadFailed };
      emit();
    });

    return {
      getState,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      playEpisode,
      prepareResume,
      openAt,
      play,
      pause,
      unload,
      dismissMini,
      toggle,
      seek,
      skip,
      next,
      previous,
      setSpeed,
      cycleSpeed,
      enqueue,
      dequeue,
      move,
      clearQueue,
      startQueue,
      reconcile,
      progressOf
    };
  }

  return { STORE_KEY, SPEEDS, SKIP_SECONDS, MESSAGES, createStore, createPlayer };
});
