"use strict";

// Topic matching: which saved episodes fit the grammar topics a learner chose.
//
// Pure functions, no DOM, no storage, no server code, so the SAME implementation runs in
// the browser (the UX preview, via window.TopicMatching) and in Node (the library search
// API, via require). Keep it that way: do not add anything environment-specific here.
//
// An "episode" here is any object { topicIds: string[], order: number (1 = newest),
// goal?: string, mixed?: boolean }. `topicsById` maps a catalog topic id to { kind }.
//
// Rules:
// - Only grammar TARGETS count. Supporting words and usage rules are never a reason for
//   an episode to match (see docs/MIXED_REVIEW.md).
//   exact   : the episode covers EVERY chosen target
//   partial : it covers at least one chosen target but not all of them
//   none    : it covers none (it is simply not returned)
// - Ordinary search ranks exact matches by the fewest unrelated extra targets, then newest.
//   Only a real Mixed Review search (matchMixedReview) puts a Mixed Review episode first.
// - Dialogue episodes are never matched by grammar.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.TopicMatching = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  function normalizeQuery(text) {
    return String(text || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function targetsOf(topicIds, topicsById) {
    return topicIds.filter((id) => topicsById[id] && topicsById[id].kind === "target");
  }

  // `order` 1 is the newest.
  function byRecency(a, b) {
    return a.order - b.order;
  }

  function classify(selectedTargets, episode) {
    const covered = selectedTargets.filter((id) => episode.topicIds.includes(id));
    const missing = selectedTargets.filter((id) => !episode.topicIds.includes(id));
    return { covered, missing };
  }

  // options.goal: "any" or a learning goal. options.preferMixed: Mixed Review workflow.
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

  return {
    normalizeQuery,
    byRecency,
    matchByTopics,
    matchMixedReview
  };
});
