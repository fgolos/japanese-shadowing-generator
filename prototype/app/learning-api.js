"use strict";

// Learning app: the only place that talks to the server. Thin wrappers over the existing
// APIs (study context, Minna catalog, lean library search, favourite flag). `fetchImpl` is
// injectable so tests need no network. Nothing here starts a generation.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.LearningApi = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  // With a revision the URL names one exact stored version of the recording: the server serves those bytes or
  // refuses, and never another version that became the active one meanwhile.
  function audioUrl(lessonId, revision) {
    return `/api/library/lessons/${encodeURIComponent(lessonId)}/audio${revision ? `?rev=${encodeURIComponent(revision)}` : ""}`;
  }

  function transcriptDownloadUrl(lessonId, revision) {
    const query = new URLSearchParams({ download: "txt" });
    if (revision) {
      query.set("rev", revision);
    }
    return `/api/library/lessons/${encodeURIComponent(lessonId)}/transcript?${query}`;
  }

  // Query for GET /api/library/episodes. `topics` for an ordinary search, or
  // `current` + `review` for a real Mixed Review search; `ready` keeps study-ready only.
  function buildSearchQuery(params) {
    const options = params || {};
    const query = new URLSearchParams();
    if (options.topicIds && options.topicIds.length > 0) {
      query.set("topics", options.topicIds.join(","));
    }
    if (options.mixedReview) {
      query.set("current", options.mixedReview.currentTopicIds.join(","));
      query.set("review", options.mixedReview.reviewTopicIds.join(","));
    }
    if (options.goal && options.goal !== "any") {
      query.set("goal", options.goal);
    }
    if (options.studyReadyOnly) {
      query.set("ready", "true");
    }
    return query.toString();
  }

  // Link into the existing generator ("Создать занятие"), keeping the chosen topics so the
  // generator prepares its form from them. No selection gives the plain generator link.
  function buildCreateUrl(selection) {
    const source = selection || {};
    // `format` and `from=home` only prepare the form (a suggestion from Home); the generator page validates them.
    const extras = (query) => {
      if (source.format) {
        query.set("format", source.format);
      }
      if (source.fromIdea) {
        query.set("from", "home");
      }
      return query;
    };
    if (source.mixedReview) {
      const query = extras(new URLSearchParams({
        current: source.mixedReview.currentTopicIds.join(","),
        review: source.mixedReview.reviewTopicIds.join(",")
      }));
      return `/create?${query}`;
    }
    if (source.lessonNumber && source.topicIds && source.topicIds.length > 0) {
      const query = extras(new URLSearchParams({ lesson: String(source.lessonNumber), topics: source.topicIds.join(",") }));
      return `/create?${query}`;
    }
    return "/create";
  }

  function createApi(fetchImpl) {
    const doFetch = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);

    async function getJson(url, init) {
      if (!doFetch) {
        throw new Error("fetch is unavailable");
      }
      const response = await doFetch(url, init);
      let body = null;
      try {
        body = await response.json();
      } catch (_error) {
        body = null;
      }
      if (!response.ok || !body || body.status === "error") {
        const error = new Error((body && body.userMessage) || `HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return body;
    }

    return {
      getStudyContext: () => getJson("/api/study-context"),
    getRuntimeMode: () => getJson("/api/runtime-modes"),
      getCatalog: async () => (await getJson("/api/minna-catalog")).catalog,
      listEpisodes: async (params) => {
        const query = buildSearchQuery(params);
        return getJson(`/api/library/episodes${query ? `?${query}` : ""}`);
      },
      deleteEpisode: (lessonId) => getJson(`/api/library/lessons/${encodeURIComponent(lessonId)}`, {
        method: "DELETE"
      }),
      renameEpisode: (lessonId, displayName) => getJson(`/api/library/lessons/${encodeURIComponent(lessonId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName })
      }),
      restorePreviousVersion: (lessonId) => getJson(`/api/library/lessons/${encodeURIComponent(lessonId)}/restore-previous`, {
        method: "POST"
      }),
      // The text of one episode and its timings (no audio, no saved inputs). Local-only; read-only.
      getTranscript: (lessonId, revision) => getJson(`/api/library/lessons/${encodeURIComponent(lessonId)}/transcript${revision ? `?rev=${encodeURIComponent(revision)}` : ""}`),
      setFavorite: (lessonId, isFavorite) => getJson(`/api/library/lessons/${encodeURIComponent(lessonId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isFavorite })
      })
    };
  }

  return { audioUrl, transcriptDownloadUrl, buildSearchQuery, buildCreateUrl, createApi };
});
