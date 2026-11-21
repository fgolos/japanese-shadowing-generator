(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.PlaybackLock = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  // One voice at a time. The Learning App and the local episode page (/episodes/:id) are separate documents with
  // their own <audio> elements; open in two tabs, both could play at once. Each page announces when its audio starts
  // playing, and a page that hears another page's announcement pauses its own audio. The newest start wins.
  //
  // The announcement carries only a random page id and a time: no episode, no position, nothing private. It stays
  // inside this browser (BroadcastChannel, or the "storage" event of localStorage where that is missing).

  const CHANNEL_NAME = "jsg.playback";
  const STORAGE_KEY = "jsg.playback.lock";

  function randomId() {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  // options: { audio, onPaused(), channelFactory(name) -> channel | null, storage, win, now() }
  function create(options) {
    const settings = options || {};
    const audio = settings.audio;
    const win = settings.win || root;
    const now = typeof settings.now === "function" ? settings.now : Date.now;
    const self = randomId();
    let lastStart = 0;

    let channel = null;
    try {
      if (typeof settings.channelFactory === "function") {
        channel = settings.channelFactory(CHANNEL_NAME);
      } else if (typeof win.BroadcastChannel === "function") {
        channel = new win.BroadcastChannel(CHANNEL_NAME);
      }
    } catch (_error) {
      channel = null;
    }

    let storage = null;
    try {
      storage = settings.storage || win.localStorage || null;
    } catch (_error) {
      storage = null;
    }

    function otherStarted(message) {
      if (!message || typeof message.id !== "string" || message.id === self || !Number.isFinite(message.at)) {
        return;
      }
      // If this page started later than the announcement, this page is the newer one and keeps playing.
      if (lastStart > message.at || (lastStart === message.at && self > message.id)) {
        return;
      }
      if (audio && audio.paused === false) {
        audio.pause();
        if (typeof settings.onPaused === "function") {
          settings.onPaused();
        }
      }
    }

    function onChannelMessage(event) {
      otherStarted(event && event.data);
    }

    function onStorage(event) {
      if (!event || event.key !== STORAGE_KEY || !event.newValue) {
        return;
      }
      try {
        otherStarted(JSON.parse(event.newValue));
      } catch (_error) {
        // Not ours; ignore.
      }
    }

    if (channel && typeof channel.addEventListener === "function") {
      channel.addEventListener("message", onChannelMessage);
    } else if (channel) {
      channel.onmessage = onChannelMessage;
    } else if (typeof win.addEventListener === "function") {
      win.addEventListener("storage", onStorage);
    }

    function announce() {
      lastStart = now();
      const message = { id: self, at: lastStart };
      if (channel) {
        try {
          channel.postMessage(message);
        } catch (_error) {
          // The channel was closed; nothing to tell.
        }
      } else if (storage) {
        try {
          storage.setItem(STORAGE_KEY, JSON.stringify(message));
        } catch (_error) {
          // Private mode or a full store: the lock simply cannot work here.
        }
      }
    }

    if (audio && typeof audio.addEventListener === "function") {
      audio.addEventListener("play", announce);
    }

    return {
      id: self,
      announce,
      destroy() {
        if (audio && typeof audio.removeEventListener === "function") {
          audio.removeEventListener("play", announce);
        }
        if (channel && typeof channel.close === "function") {
          channel.close();
        } else if (!channel && typeof win.removeEventListener === "function") {
          win.removeEventListener("storage", onStorage);
        }
      }
    };
  }

  return { create, CHANNEL_NAME, STORAGE_KEY };
});
