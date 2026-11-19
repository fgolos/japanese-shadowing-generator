"use strict";

// Mixed Review for Active Production Drill: the code-owned part.
//
// A Mixed Review request carries an explicit, validated intent made only of Minna
// catalog topic ids (server/minnaCatalog.js): the topics ticked for the CURRENT
// lesson and the earlier topics ticked for review. Nothing here reads the request
// text. From that intent this module
//
//   1. resolves and validates the ids against the catalog (one current lesson,
//      review topics strictly earlier, at least one standalone `target` on each
//      side),
//   2. builds the allocation: how many of the N items are "current" and how many
//      "review" (about 40% / 60%, so 4 / 6 for a normal ten-item episode), which
//      topic each item must demonstrate, and in which unpredictable order,
//   3. checks the model's structured attribution (every item echoes the topic id of
//      its slot) and, after review, that the delivered set really has the quota.
//
// The model never chooses the split or the order; it only writes the item for the
// slot it was given. A linguistic reviewer then judges whether each sentence really
// demonstrates its slot's topic (see activeProductionDrillReviewer.js).
//
// Topic kinds (from the catalog, never guessed):
// - `target` topics get their own slots: they are the construction the item is about.
// - `supporting` words and `usage_rule` topics get NO slot. They are passed to the
//   generator as context that may appear naturally inside a sentence, and are never
//   counted. Forcing a filler word or a clause rule into its own exercise produces
//   unnatural sentences.

const { getMinnaCatalog } = require("../minnaCatalog");

const MAX_CURRENT_TOPICS = 12;
const MAX_REVIEW_TOPICS = 60;
// Share of the items given to the current lesson. 10 items: 4 current + 6 review.
const CURRENT_SHARE = 0.4;
const MAX_SAME_GROUP_RUN = 3;
const MAX_ORDER_ATTEMPTS = 500;

const GROUPS = Object.freeze({ CURRENT: "current", REVIEW: "review" });

const MIXED_REVIEW_ERROR_CODES = Object.freeze({
  MIXED_REVIEW_INVALID: "MIXED_REVIEW_INVALID",
  MIXED_REVIEW_COVERAGE_INVALID: "MIXED_REVIEW_COVERAGE_INVALID"
});

const SELECTION_KEYS = new Set(["currentTopicIds", "reviewTopicIds"]);

function invalid(message) {
  return { ok: false, errorCode: MIXED_REVIEW_ERROR_CODES.MIXED_REVIEW_INVALID, message };
}

// Validate { currentTopicIds, reviewTopicIds } against the catalog.
// Returns { ok: true, selection } or { ok: false, errorCode, message }.
// `selection` holds the catalog topics (with lessonNumber and catalog order) and the
// ids normalised to catalog order without duplicates.
function resolveMixedReviewSelection(raw, catalogIndex) {
  const catalog = catalogIndex || getMinnaCatalog();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return invalid("mixedReview must be an object with currentTopicIds and reviewTopicIds.");
  }
  for (const key of Object.keys(raw)) {
    if (!SELECTION_KEYS.has(key)) {
      return invalid(`Unsupported mixedReview field: ${key}.`);
    }
  }

  const resolveList = (value, field, max) => {
    if (!Array.isArray(value)) {
      return invalid(`mixedReview.${field} must be a list of catalog topic ids.`);
    }
    if (value.length > max) {
      return invalid(`mixedReview.${field} may list at most ${max} topics.`);
    }
    const byId = new Map();
    for (const id of value) {
      if (typeof id !== "string") {
        return invalid(`Every mixedReview.${field} entry must be a topic id.`);
      }
      const topic = catalog.getTopic(id);
      if (!topic) {
        return invalid(`Unknown catalog topic in mixedReview.${field}: ${id.slice(0, 60)}.`);
      }
      byId.set(id, topic);
    }
    return { ok: true, topics: [...byId.values()].sort((a, b) => a.order - b.order) };
  };

  const current = resolveList(raw.currentTopicIds, "currentTopicIds", MAX_CURRENT_TOPICS);
  if (!current.ok) {
    return current;
  }
  const review = resolveList(raw.reviewTopicIds, "reviewTopicIds", MAX_REVIEW_TOPICS);
  if (!review.ok) {
    return review;
  }
  if (current.topics.length === 0) {
    return invalid("Mixed Review needs at least one topic of the current lesson.");
  }
  const lessons = new Set(current.topics.map((topic) => topic.lessonNumber));
  if (lessons.size !== 1) {
    return invalid("All current topics must belong to the same lesson.");
  }
  const currentLesson = current.topics[0].lessonNumber;
  const laterOrCurrent = review.topics.find((topic) => topic.lessonNumber >= currentLesson);
  if (laterOrCurrent) {
    return invalid(`Review topic ${laterOrCurrent.id} is not from a lesson before lesson ${currentLesson}.`);
  }

  const currentTargets = current.topics.filter((topic) => topic.kind === "target");
  const reviewTargets = review.topics.filter((topic) => topic.kind === "target");
  if (currentTargets.length === 0) {
    return invalid("Mixed Review needs at least one standalone grammar target (not only supporting words or usage rules) in the current lesson.");
  }
  if (reviewTargets.length === 0) {
    return invalid("Mixed Review needs at least one standalone grammar target (not only supporting words or usage rules) from an earlier lesson.");
  }

  return {
    ok: true,
    selection: {
      currentLesson,
      currentTopicIds: current.topics.map((topic) => topic.id),
      reviewTopicIds: review.topics.map((topic) => topic.id),
      currentTopics: current.topics,
      reviewTopics: review.topics,
      currentTargets,
      reviewTargets,
      contextTopics: [
        ...current.topics.filter((topic) => topic.kind !== "target").map((topic) => ({ ...topic, group: GROUPS.CURRENT })),
        ...review.topics.filter((topic) => topic.kind !== "target").map((topic) => ({ ...topic, group: GROUPS.REVIEW }))
      ]
    }
  };
}

// The ids-only form that travels through the request and the planned input.
function toIntentIds(selection) {
  return {
    currentTopicIds: selection.currentTopicIds.slice(),
    reviewTopicIds: selection.reviewTopicIds.slice()
  };
}

// 4 / 6 for 10 items, 2 / 4 for 6, 6 / 8 for 14.
function splitItemCounts(count) {
  const current = Math.min(count - 1, Math.max(1, Math.round(count * CURRENT_SHARE)));
  return { current, review: count - current };
}

// Small deterministic PRNG so a single draw from the caller's random source is
// enough, and a stubbed source still yields a varied (but reproducible) order.
function createRng(random) {
  let state = (Math.floor(random() * 4294967296) >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, rng) {
  const copy = list.slice();
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rng() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

// Which topics fill `slots` slots. With enough slots every target is used and the
// uses differ by at most one. With more targets than slots a random subset is
// sampled, each topic once; the rest are reported as omitted.
function pickTopics(targets, slots, rng) {
  const order = shuffled(targets, rng);
  const picked = [];
  for (let index = 0; index < slots; index += 1) {
    picked.push(order[index % order.length]);
  }
  return picked;
}

// A group sequence that a learner could learn to predict: a long run of one group,
// or a short pattern simply repeated (for example current/review alternating).
function isPredictableOrder(groups) {
  let run = 1;
  for (let index = 1; index < groups.length; index += 1) {
    run = groups[index] === groups[index - 1] ? run + 1 : 1;
    if (run > MAX_SAME_GROUP_RUN) {
      return true;
    }
  }
  for (let period = 1; period <= Math.floor(groups.length / 2); period += 1) {
    if (groups.every((group, index) => group === groups[index % period])) {
      return true;
    }
  }
  return false;
}

// Builds the allocation for `count` items.
// Returns { count, currentCount, reviewCount, slots: [{ position, group, topicId }],
//           reviewSampledIds, reviewOmittedIds, currentOmittedIds, orderIsUnpredictable }
// options.random: () => [0, 1) (default Math.random); tests inject a fixed source.
function buildMixedReviewAllocation(selection, count, options) {
  const settings = options && typeof options === "object" ? options : {};
  const random = typeof settings.random === "function" ? settings.random : Math.random;
  const rng = createRng(random);
  const counts = splitItemCounts(count);

  const currentTopics = pickTopics(selection.currentTargets, counts.current, rng);
  const reviewTopics = pickTopics(selection.reviewTargets, counts.review, rng);

  const base = [
    ...Array.from({ length: counts.current }, () => GROUPS.CURRENT),
    ...Array.from({ length: counts.review }, () => GROUPS.REVIEW)
  ];
  let order = shuffled(base, rng);
  let unpredictable = !isPredictableOrder(order);
  for (let attempt = 0; attempt < MAX_ORDER_ATTEMPTS && !unpredictable; attempt += 1) {
    order = shuffled(base, rng);
    unpredictable = !isPredictableOrder(order);
  }

  let nextCurrent = 0;
  let nextReview = 0;
  const slots = order.map((group, index) => ({
    position: index + 1,
    group,
    topicId: group === GROUPS.CURRENT ? currentTopics[nextCurrent++].id : reviewTopics[nextReview++].id
  }));

  const used = (topics) => new Set(topics.map((topic) => topic.id));
  const reviewUsed = used(reviewTopics);
  const currentUsed = used(currentTopics);
  return {
    count,
    currentCount: counts.current,
    reviewCount: counts.review,
    slots,
    reviewSampledIds: selection.reviewTargets.filter((topic) => reviewUsed.has(topic.id)).map((topic) => topic.id),
    reviewOmittedIds: selection.reviewTargets.filter((topic) => !reviewUsed.has(topic.id)).map((topic) => topic.id),
    currentOmittedIds: selection.currentTargets.filter((topic) => !currentUsed.has(topic.id)).map((topic) => topic.id),
    orderIsUnpredictable: unpredictable
  };
}

// Structural check of the model's attribution: every item must echo the topic id of
// its slot. Returns problems as { position, code }; empty means the attribution is
// as planned. A wrong or missing id is repaired like any other structural problem.
function validateMixedAttribution(items, allocation) {
  const problems = [];
  if (!Array.isArray(items) || items.length !== allocation.slots.length) {
    return problems;
  }
  allocation.slots.forEach((slot, index) => {
    const topicId = items[index] ? items[index].topicId : undefined;
    if (typeof topicId !== "string" || topicId.trim() === "") {
      problems.push({ position: slot.position, code: "topic_missing" });
    } else if (topicId.trim() !== slot.topicId) {
      problems.push({ position: slot.position, code: "topic_mismatch" });
    }
  });
  return problems;
}

// Last line of defence after the linguistic review has accepted the set: recount the
// delivered items by their attributed topic. Returns { ok, diagnostics }.
function verifyMixedCoverage(items, allocation, selection) {
  const diagnostics = [];
  const currentIds = new Set(selection.currentTargets.map((topic) => topic.id));
  const reviewIds = new Set(selection.reviewTargets.map((topic) => topic.id));
  let current = 0;
  let review = 0;
  const covered = new Set();
  (Array.isArray(items) ? items : []).forEach((item) => {
    const topicId = item && typeof item.topicId === "string" ? item.topicId.trim() : "";
    covered.add(topicId);
    if (currentIds.has(topicId)) {
      current += 1;
    } else if (reviewIds.has(topicId)) {
      review += 1;
    }
  });
  if (current !== allocation.currentCount || review !== allocation.reviewCount) {
    diagnostics.push(`mixed_review_quota_expected=${allocation.currentCount}/${allocation.reviewCount}_actual=${current}/${review}`);
  }
  for (const id of allocation.reviewSampledIds) {
    if (!covered.has(id)) {
      diagnostics.push(`mixed_review_review_topic_not_covered=${id}`);
    }
  }
  return { ok: diagnostics.length === 0, diagnostics };
}

// Public, code-only description of what was delivered: the quota and, per item, its
// group and topic id. Safe to put in episode diagnostics.
function describeMixedReviewResult(items, allocation, selection) {
  const lines = [
    `mixed_review_quota=${allocation.currentCount}/${allocation.reviewCount}`,
    `mixed_review_current_lesson=${selection.currentLesson}`
  ];
  allocation.slots.forEach((slot) => {
    lines.push(`mixed_review_item_${slot.position}=${slot.group}:${slot.topicId}`);
  });
  if (allocation.reviewOmittedIds.length > 0) {
    lines.push(`mixed_review_review_topics_not_sampled=${allocation.reviewOmittedIds.join(",")}`);
  }
  if (allocation.currentOmittedIds.length > 0) {
    lines.push(`mixed_review_current_topics_not_sampled=${allocation.currentOmittedIds.join(",")}`);
  }
  if (selection.contextTopics.length > 0) {
    lines.push(`mixed_review_context_only=${selection.contextTopics.map((topic) => topic.id).join(",")}`);
  }
  return lines;
}

// How a topic is shown to the model. Only what the catalog holds: the book's
// heading, the short label, the kind and an optional hint. No grammar detail is
// invented here.
function describeTopicForPrompt(topic) {
  const label = topic.ja ? `${topic.ja} (${topic.ru})` : topic.ru;
  return topic.hint ? `${label}; note: ${topic.hint}` : label;
}

// "~たら (...) | current lesson 25" for the slot's assigned topic.
function describeSlotTarget(selection, slot) {
  const topic = [...selection.currentTopics, ...selection.reviewTopics].find((entry) => entry.id === slot.topicId) || null;
  const where = slot.group === GROUPS.CURRENT
    ? `current lesson ${selection.currentLesson}`
    : `earlier lesson ${topic ? topic.lessonNumber : "?"}`;
  return `${topic ? describeTopicForPrompt(topic) : slot.topicId} | ${where}`;
}

module.exports = {
  GROUPS,
  CURRENT_SHARE,
  MAX_CURRENT_TOPICS,
  MAX_REVIEW_TOPICS,
  MIXED_REVIEW_ERROR_CODES,
  resolveMixedReviewSelection,
  toIntentIds,
  splitItemCounts,
  isPredictableOrder,
  buildMixedReviewAllocation,
  validateMixedAttribution,
  verifyMixedCoverage,
  describeMixedReviewResult,
  describeTopicForPrompt,
  describeSlotTarget
};
