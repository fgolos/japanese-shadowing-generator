"use strict";

// The listener's playback controller: ONE audio element, one recording at a time, and the rules that keep the learner's
// place. It knows nothing about the page. The audio element, the signing call, the clock and the progress store are handed
// in, so every rule below is tested without a browser.
//
// What it guarantees:
//  - Nothing plays by itself. Playback starts only from a call made on a tap (play, toggle, retry, skip); choosing or
//    restoring an episode loads nothing and plays nothing.
//  - The place is kept. A signed link is a short-lived bearer URL, so it expires in the middle of listening. Renewing it
//    signs the SAME recording again and puts the element back where it was (and playing again only if it was playing).
//  - Never two at once: one element, one signing request at a time, and the answer to a request that was overtaken by
//    another choice is dropped.
//  - Failures are told apart: the link could not be renewed (network, session, recording gone) is not the same as a
//    recording that will not play, and none of them skips to another episode or forgets the place.
//  - The progress kept for the next visit holds only an episode id, its revision and a number of seconds.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ListenerPlayer = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const SKIP_SECONDS = 15;
  const RENEW_MARGIN_MS = 30 * 1000;       // a link this close to its end is renewed before it is used
  const SAVE_EVERY_MS = 2000;
  const MAX_AUTO_RENEWALS = 1;             // in a row, without any playback in between
  const PROGRESS_KEEP = 50;
  const PROGRESS_KEY_VERSION = 1;
  const MEDIA_ERR_DECODE = 3;

  // The progress store holds { v, last, items: { [episodeId]: { rev, t } } }.
  function readProgress(store) {
    try {
      const value = store && store.get();
      if (value && value.v === PROGRESS_KEY_VERSION && value.items && typeof value.items === "object") return value;
    } catch (_error) { /* storage unavailable: no saved place */ }
    return { v: PROGRESS_KEY_VERSION, last: null, items: {} };
  }

  function writeProgress(store, value) {
    try {
      if (store) store.set(value);
    } catch (_error) { /* best effort */ }
  }

  const finite = (value) => typeof value === "number" && Number.isFinite(value);

  // deps: { audio, sign(path) -> Promise<{ url, expiresAt }>, store?, now?, onChange?, onAuthLost? }
  function create(deps) {
    const audio = deps.audio;
    const now = deps.now || (() => Date.now());
    const store = deps.store || null;

    let progress = readProgress(store);
    let current = null;          // the chosen row { id, revision, audio_path, title, duration_sec, ... }
    let loaded = null;           // { id, revision, path }: the recording the element really holds
    let link = null;             // { expiresAt } of the loaded recording
    let position = 0;
    let duration = 0;
    let playIntent = false;      // the learner wants sound (set by a tap, cleared by pause, the end, or a lost session)
    let busy = null;             // "loading" | "renewing" | "buffering" | null
    let failure = null;          // { kind: "network" | "link" | "gone" | "broken", retryable }
    let ended = false;
    let needsTap = false;        // the browser would not start playing without a tap
    let catalogNote = null;      // "removed" | "changed" | null: what the last list refresh says about the chosen episode
    let pendingSeek = null;      // a place to apply once the element can seek
    let loadStart = 0;           // the place where the current load began, to tell real playback from a failed start
    let renewalsInARow = 0;
    let generation = 0;          // a new choice or stop overtakes everything still on its way
    let inflight = null;         // { path, promise }
    let signing = false;         // a link is being signed: element events of the old source mean nothing
    let lastSaved = 0;

    function snapshot() {
      return {
        episode: current,
        loadedId: loaded ? loaded.id : null,
        position,
        duration: duration || (current && finite(Number(current.duration_sec)) ? Number(current.duration_sec) : 0),
        playing: Boolean(loaded) && playIntent && !audio.paused && !failure,
        wantsPlay: playIntent,
        busy,
        failure,
        ended,
        needsTap,
        catalogNote,
        hasRecording: Boolean(loaded)
      };
    }

    function emit() {
      if (deps.onChange) deps.onChange(snapshot());
    }

    // ---- progress kept for the next visit ------------------------------------------------------

    function saveProgress(force) {
      if (!current) return;
      const t = now();
      if (!force && t - lastSaved < SAVE_EVERY_MS) return;
      lastSaved = t;
      progress.last = current.id;
      progress.items[current.id] = { rev: current.revision, t: Math.max(0, Math.floor(position)) };
      const ids = Object.keys(progress.items);
      if (ids.length > PROGRESS_KEEP) {
        for (const id of ids.slice(0, ids.length - PROGRESS_KEEP)) {
          if (id !== current.id) delete progress.items[id];
        }
      }
      writeProgress(store, progress);
    }

    function clearProgressFor(id) {
      delete progress.items[id];
      if (progress.last === id) progress.last = null;
      writeProgress(store, progress);
    }

    // Where this recording was left, only if it is the same revision and not the very end.
    function savedPlace(row) {
      const item = progress.items[row.id];
      if (!item || item.rev !== row.revision || !finite(item.t) || item.t < 1) return 0;
      const total = Number(row.duration_sec);
      return finite(total) && total > 0 && item.t >= total - 2 ? 0 : item.t;
    }

    // ---- signing: one request at a time ---------------------------------------------------------

    // Never two signing requests at once, for the same recording or for different ones. The same path reuses the request on
    // its way; a different path waits for it to finish and is then signed only if it is still the newest choice (`token`),
    // so quick taps on several episodes cost one request for the first and one for the last, never a parallel pair.
    const STALE = Object.freeze({ stale: true });

    function signOnce(path, token) {
      if (inflight && inflight.path === path) return inflight.promise;
      if (inflight) {
        const noop = () => {};
        return inflight.promise.then(noop, noop).then(() => (token !== generation ? STALE : signOnce(path, token)));
      }
      const promise = Promise.resolve().then(() => deps.sign(path));
      const entry = { path, promise };
      inflight = entry;
      const clear = () => { if (inflight === entry) inflight = null; };
      promise.then(clear, clear);
      return promise;
    }

    function classifySignFailure(error) {
      const status = error && error.status;
      const code = String(error && error.code || "");
      const message = String(error && error.message || "");
      if (status === 401 || code === "not_signed_in") return { kind: "auth" };
      if (code === "network") return { kind: "network", retryable: true };
      if (code === "bad_audio_path") return { kind: "gone", retryable: false };
      if ((status === 400 || status === 404) && /not[ _]?found|404/i.test(message + code)) return { kind: "gone", retryable: false };
      return { kind: "link", retryable: true };
    }

    // ---- loading a recording ---------------------------------------------------------------------

    function dropSource() {
      audio.pause();
      audio.removeAttribute("src");
      if (typeof audio.load === "function") audio.load();
    }

    // Signs `row`'s recording and gives it to the element, to be started at `at`. `play`: start playing once it can.
    // Used for a first load (a tap on an episode) and for renewing a link (same recording, same place).
    async function loadRecording(row, at, play, renewing) {
      const token = ++generation;
      signing = true;
      busy = renewing ? "renewing" : "loading";
      failure = null;
      ended = false;
      needsTap = false;
      playIntent = play;
      position = at;
      emit();
      let signed;
      try {
        signed = await signOnce(row.audio_path, token);
      } catch (error) {
        if (token !== generation) return;
        signing = false;
        busy = null;
        const kind = classifySignFailure(error);
        if (kind.kind === "auth") {
          saveProgress(true);
          playIntent = false;
          dropSource();
          loaded = null;
          link = null;
          emit();
          if (deps.onAuthLost) deps.onAuthLost();
          return;
        }
        // A renewal that failed while the old recording was still sounding: stop it, so what is heard matches the buttons
        // (an error and «Повторить» on screen, silence in the ears). The place is kept.
        const wasSounding = renewing && loaded && !audio.paused;
        playIntent = false;
        failure = kind;
        if (wasSounding) audio.pause();
        emit();
        return;
      }
      if (token !== generation) return;
      signing = false;
      loaded = { id: row.id, revision: row.revision, path: row.audio_path };
      link = { expiresAt: signed.expiresAt };
      pendingSeek = at > 0 ? at : null;
      loadStart = at;
      audio.src = signed.url;
      if (typeof audio.load === "function") audio.load();
      emit();
    }

    function startPlayback() {
      needsTap = false;
      let attempt;
      try {
        attempt = audio.play();
      } catch (_error) {
        attempt = null;
      }
      if (attempt && typeof attempt.catch === "function") {
        attempt.catch((reason) => {
          const name = reason && reason.name;
          if (name === "AbortError") return;
          playIntent = false;
          if (name === "NotAllowedError") {
            needsTap = true;
          } else {
            failure = { kind: "broken", retryable: true };
          }
          emit();
        });
      }
    }

    // ---- what the learner does ------------------------------------------------------------------

    // Choose an episode WITHOUT loading or playing it: the page was opened and this was the last one listened to.
    function restore(row) {
      if (current && current.id === row.id) return;
      if (loaded) return;
      current = row;
      position = savedPlace(row);
      duration = 0;
      playIntent = false;
      failure = null;
      ended = false;
      emit();
    }

    // A tap on an episode: that episode, from where it was left, playing.
    function play(row) {
      if (current && loaded && current.id === row.id && current.revision === row.revision && !failure) {
        return toggle();
      }
      if (loaded || busy) {
        saveProgress(true);
        dropSource();
        loaded = null;
        link = null;
      }
      current = row;
      renewalsInARow = 0;
      catalogNote = null;
      duration = 0;
      return loadRecording(row, savedPlace(row), true, false);
    }

    function linkNeedsRenewal() {
      return !link || now() >= link.expiresAt - RENEW_MARGIN_MS;
    }

    // Play / pause on the current episode (the big button, a headset button).
    function toggle() {
      if (!current) return undefined;
      if (failure && failure.retryable) return retry();
      if (!loaded) return loadRecording(current, position, true, false);
      if (!audio.paused && playIntent) {
        playIntent = false;
        audio.pause();
        saveProgress(true);
        emit();
        return undefined;
      }
      if (ended || (duration > 0 && position >= duration - 0.25)) {
        position = 0;
        ended = false;
        if (linkNeedsRenewal()) return loadRecording(current, 0, true, true);
        audio.currentTime = 0;
        playIntent = true;
        startPlayback();
        emit();
        return undefined;
      }
      if (linkNeedsRenewal()) return loadRecording(current, position, true, true);
      playIntent = true;
      startPlayback();
      emit();
      return undefined;
    }

    // «Повторить»: sign the same recording again and carry on from where it was.
    function retry() {
      if (!current) return undefined;
      renewalsInARow = 0;
      return loadRecording(current, position, true, Boolean(loaded));
    }

    function seek(seconds) {
      if (!current || !finite(Number(seconds))) return undefined;
      const total = duration || Number(current.duration_sec) || 0;
      const target = Math.min(Math.max(0, Number(seconds)), total > 0 ? total : Math.max(0, Number(seconds)));
      position = target;
      ended = false;
      if (!loaded) {
        emit();
        saveProgress(true);
        return undefined;
      }
      if (linkNeedsRenewal()) {
        saveProgress(true);
        return loadRecording(current, target, playIntent, true);
      }
      if (audio.readyState >= 1) {
        audio.currentTime = target;
      } else {
        pendingSeek = target;
      }
      saveProgress(true);
      emit();
      return undefined;
    }

    function skip(deltaSeconds) {
      return seek(position + deltaSeconds);
    }

    // Leave the page's listening (the owner signed out, or the session ended). `forget`: also drop the saved place.
    function stop(forget, clearCurrent = forget) {
      generation += 1;
      signing = false;
      saveProgress(true);
      playIntent = false;
      busy = null;
      failure = null;
      needsTap = false;
      dropSource();
      loaded = null;
      link = null;
      pendingSeek = null;
      if (forget) {
        progress = { v: PROGRESS_KEY_VERSION, last: null, items: {} };
        writeProgress(store, { v: PROGRESS_KEY_VERSION, last: null, items: {} });
      }
      if (clearCurrent) {
        current = null;
        position = 0;
        duration = 0;
        ended = false;
        catalogNote = null;
      }
      emit();
    }

    // The list was refreshed: say what happened to the chosen episode, and never swap the recording under the learner.
    function reconcile(rows) {
      if (!current) return;
      const row = rows.find((candidate) => candidate.id === current.id);
      if (!row) {
        catalogNote = "removed";
      } else if (row.revision !== current.revision) {
        catalogNote = "changed";
      } else {
        catalogNote = null;
        current = row;
      }
      emit();
    }

    function lastEpisodeId() {
      return progress.last;
    }

    // ---- what the element reports ----------------------------------------------------------------

    function onLoadedMetadata() {
      if (!loaded) return;
      duration = finite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      busy = null;
      if (pendingSeek !== null) {
        const target = duration > 0 ? Math.min(pendingSeek, Math.max(0, duration - 0.25)) : pendingSeek;
        audio.currentTime = target;
        position = target;
      }
      if (playIntent) startPlayback();
      emit();
    }

    function onDuration() {
      if (loaded && finite(audio.duration) && audio.duration > 0) {
        duration = audio.duration;
        emit();
      }
    }

    // Some browsers (iOS Safari among them) ignore a place set before the first data arrives: check once it can play.
    function onCanPlay() {
      if (!loaded) return;
      if (pendingSeek !== null) {
        const target = pendingSeek;
        pendingSeek = null;
        if (Math.abs(audio.currentTime - target) > 1.5) audio.currentTime = target;
      }
      if (busy === "buffering") busy = null;
      emit();
    }

    function onTimeUpdate() {
      if (!loaded) return;
      if (pendingSeek !== null && audio.currentTime < 0.5 && pendingSeek > 1) return; // still at the start of a load
      position = finite(audio.currentTime) ? audio.currentTime : position;
      if (!audio.paused && position > loadStart + 1) renewalsInARow = 0; // real playback: the link works
      saveProgress(false);
      emit();
    }

    function onPlay() {
      if (!loaded) return;
      playIntent = true;
      needsTap = false;
      emit();
    }

    function onPause() {
      if (!loaded || signing) return;
      // A pause the learner did not ask for (a headset button, the system, a phone call) is still a pause.
      if (!ended) playIntent = false;
      saveProgress(true);
      emit();
    }

    function onWaiting() {
      if (!loaded || !playIntent) return;
      busy = "buffering";
      emit();
    }

    function onPlaying() {
      if (busy === "buffering") busy = null;
      emit();
    }

    function onEnded() {
      if (!loaded) return;
      ended = true;
      playIntent = false;
      position = 0;
      if (current) clearProgressFor(current.id);
      emit();
    }

    // The element could not use the link, or the file. Renew once (the usual cause is an expired link); if that did not
    // help, or the file itself cannot be decoded, say so and keep the place.
    function onError() {
      if (!loaded || signing || !audio.getAttribute("src")) return;
      const code = audio.error && audio.error.code;
      const row = current;
      if (!row || row.id !== loaded.id) return;
      if (code === MEDIA_ERR_DECODE) {
        playIntent = false;
        failure = { kind: "broken", retryable: true };
        saveProgress(true);
        emit();
        return;
      }
      if (renewalsInARow >= MAX_AUTO_RENEWALS) {
        playIntent = false;
        failure = { kind: "broken", retryable: true };
        saveProgress(true);
        emit();
        return;
      }
      renewalsInARow += 1;
      saveProgress(true);
      // The recording that was loaded, not whatever the list says now: its revision cannot have changed under it.
      loadRecording({ id: loaded.id, revision: loaded.revision, audio_path: loaded.path }, position, playIntent, true);
    }

    const handlers = {
      loadedmetadata: onLoadedMetadata, canplay: onCanPlay, timeupdate: onTimeUpdate, play: onPlay, pause: onPause,
      waiting: onWaiting, playing: onPlaying, ended: onEnded, error: onError, durationchange: onDuration
    };
    for (const [type, handler] of Object.entries(handlers)) audio.addEventListener(type, handler);

    return { restore, play, toggle, retry, seek, skip, stop, reconcile, saveProgress: () => saveProgress(true), lastEpisodeId, placeOf: savedPlace, getState: snapshot, SKIP_SECONDS };
  }

  return { create, SKIP_SECONDS, RENEW_MARGIN_MS, MAX_AUTO_RENEWALS };
});
