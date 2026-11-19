"use strict";

// Mixed Review plan: intent validation, the 4/6 allocation, the unpredictable order,
// fair sampling and the attribution / coverage checks. Pure and offline.

const test = require("node:test");
const assert = require("node:assert/strict");

const { getMinnaCatalog } = require("../../server/minnaCatalog");
const {
  GROUPS,
  resolveMixedReviewSelection,
  toIntentIds,
  splitItemCounts,
  isPredictableOrder,
  buildMixedReviewAllocation,
  validateMixedAttribution,
  verifyMixedCoverage,
  describeMixedReviewResult
} = require("../../server/generation/mixedReviewPlan");

const CURRENT = ["mn-25-tara", "mn-25-temo"];
const REVIEW = ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-te-form-give-receive"];

function selection(current, review) {
  const result = resolveMixedReviewSelection({ currentTopicIds: current, reviewTopicIds: review });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.selection;
}

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// The intent is validated against the catalog
// ---------------------------------------------------------------------------

test("a valid intent resolves against the catalog, in catalog order and without duplicates", () => {
  const result = resolveMixedReviewSelection({
    currentTopicIds: ["mn-25-temo", "mn-25-tara", "mn-25-tara"],
    reviewTopicIds: ["mn-24-te-form-give-receive", "mn-23-toki-tense"]
  });
  assert.equal(result.ok, true);
  assert.equal(result.selection.currentLesson, 25);
  assert.deepEqual(toIntentIds(result.selection), {
    currentTopicIds: ["mn-25-tara", "mn-25-temo"],
    reviewTopicIds: ["mn-23-toki-tense", "mn-24-te-form-give-receive"]
  });
  assert.deepEqual(result.selection.currentTargets.map((topic) => topic.id), ["mn-25-tara", "mn-25-temo"]);
});

test("invalid intents are rejected with a specific reason", () => {
  const cases = [
    [null, /must be an object/],
    [[], /must be an object/],
    [{ currentTopicIds: CURRENT }, /reviewTopicIds must be a list/],
    [{ currentTopicIds: CURRENT, reviewTopicIds: REVIEW, extra: 1 }, /Unsupported mixedReview field: extra/],
    [{ currentTopicIds: CURRENT, reviewTopicIds: [5] }, /must be a topic id/],
    [{ currentTopicIds: ["mn-25-invented"], reviewTopicIds: REVIEW }, /Unknown catalog topic/],
    [{ currentTopicIds: [], reviewTopicIds: REVIEW }, /at least one topic of the current lesson/],
    // Current topics must share one lesson.
    [{ currentTopicIds: ["mn-25-tara", "mn-24-kuremasu"], reviewTopicIds: ["mn-23-toki-tense"] }, /same lesson/],
    // Review topics must be strictly earlier than the current lesson: neither the same lesson nor a later one.
    [{ currentTopicIds: CURRENT, reviewTopicIds: ["mn-25-moshi"] }, /not from a lesson before lesson 25/],
    [{ currentTopicIds: CURRENT, reviewTopicIds: ["mn-26-n-desu"] }, /not from a lesson before lesson 25/]
  ];
  for (const [raw, pattern] of cases) {
    const result = resolveMixedReviewSelection(raw);
    assert.equal(result.ok, false, JSON.stringify(raw));
    assert.equal(result.errorCode, "MIXED_REVIEW_INVALID");
    assert.match(result.message, pattern, JSON.stringify(raw));
  }
});

test("supporting words and usage rules never count as the required standalone targets", () => {
  // Only a supporting word (もし) and a usage rule on the current side.
  const noCurrentTarget = resolveMixedReviewSelection({
    currentTopicIds: ["mn-25-moshi", "mn-25-subordinate-subject"],
    reviewTopicIds: REVIEW
  });
  assert.equal(noCurrentTarget.ok, false);
  assert.match(noCurrentTarget.message, /standalone grammar target.*current lesson/);

  // Only a supporting word (なかなか) and a usage rule (the style overview) from earlier lessons.
  const noReviewTarget = resolveMixedReviewSelection({
    currentTopicIds: CURRENT,
    reviewTopicIds: ["mn-18-nakanaka", "mn-20-polite-vs-plain"]
  });
  assert.equal(noReviewTarget.ok, false);
  assert.match(noReviewTarget.message, /standalone grammar target.*earlier lesson/);
});

test("the intent is bounded", () => {
  const catalog = getMinnaCatalog();
  const many = catalog.catalog.lessons.slice(0, 24).flatMap((lesson) => lesson.topics.map((topic) => topic.id));
  assert.ok(many.length > 60);
  const result = resolveMixedReviewSelection({ currentTopicIds: CURRENT, reviewTopicIds: many });
  assert.equal(result.ok, false);
  assert.match(result.message, /at most 60/);
});

// ---------------------------------------------------------------------------
// Allocation: the 4/6 split is decided by code
// ---------------------------------------------------------------------------

test("a normal 10-item episode is 4 current + 6 review; short and long scale with the same share", () => {
  assert.deepEqual(splitItemCounts(10), { current: 4, review: 6 });
  assert.deepEqual(splitItemCounts(6), { current: 2, review: 4 });
  assert.deepEqual(splitItemCounts(14), { current: 6, review: 8 });

  const sel = selection(CURRENT, REVIEW);
  for (const [count, current, review] of [[10, 4, 6], [6, 2, 4], [14, 6, 8]]) {
    const allocation = buildMixedReviewAllocation(sel, count, { random: seeded(count) });
    assert.equal(allocation.slots.length, count);
    assert.equal(allocation.slots.filter((slot) => slot.group === GROUPS.CURRENT).length, current);
    assert.equal(allocation.slots.filter((slot) => slot.group === GROUPS.REVIEW).length, review);
    assert.deepEqual(allocation.slots.map((slot) => slot.position), Array.from({ length: count }, (_, i) => i + 1));
  }
});

test("every slot's topic belongs to its group, and only standalone targets get slots", () => {
  const sel = selection(
    ["mn-25-tara", "mn-25-moshi", "mn-25-subordinate-subject"],
    ["mn-23-toki-tense", "mn-18-nakanaka", "mn-20-polite-vs-plain"]
  );
  assert.deepEqual(sel.contextTopics.map((topic) => topic.id), ["mn-25-moshi", "mn-25-subordinate-subject", "mn-18-nakanaka", "mn-20-polite-vs-plain"]);
  for (let seed = 1; seed <= 25; seed += 1) {
    const allocation = buildMixedReviewAllocation(sel, 10, { random: seeded(seed) });
    for (const slot of allocation.slots) {
      assert.equal(slot.topicId, slot.group === GROUPS.CURRENT ? "mn-25-tara" : "mn-23-toki-tense");
    }
    assert.equal(allocation.slots.some((slot) => ["mn-25-moshi", "mn-25-subordinate-subject", "mn-18-nakanaka", "mn-20-polite-vs-plain"].includes(slot.topicId)), false);
  }
});

test("with few topics every selected target is covered and uses differ by at most one", () => {
  const sel = selection(CURRENT, REVIEW);
  for (let seed = 1; seed <= 40; seed += 1) {
    const allocation = buildMixedReviewAllocation(sel, 10, { random: seeded(seed) });
    const uses = (ids) => ids.map((id) => allocation.slots.filter((slot) => slot.topicId === id).length);
    const current = uses(CURRENT);
    const review = uses(REVIEW);
    assert.deepEqual(current, [2, 2]);
    assert.ok(review.every((n) => n >= 1), `every review topic is covered: ${review}`);
    assert.ok(Math.max(...review) - Math.min(...review) <= 1, `fair spread: ${review}`);
    assert.equal(review.reduce((a, b) => a + b, 0), 6);
    assert.deepEqual(allocation.reviewOmittedIds, []);
  }
});

test("with more review topics than slots a random subset is sampled, each once, and the rest are reported", () => {
  const many = ["mn-23-toki-tense", "mn-23-to-conditional", "mn-23-ga-adj", "mn-23-wo-motion", "mn-24-te-form-give-receive", "mn-24-kuremasu", "mn-24-wa-ga-v", "mn-22-mashouka"];
  const sel = selection(CURRENT, many);
  assert.equal(sel.reviewTargets.length, 8);
  const sampledSets = new Set();
  for (let seed = 1; seed <= 60; seed += 1) {
    const allocation = buildMixedReviewAllocation(sel, 10, { random: seeded(seed) });
    const reviewIds = allocation.slots.filter((slot) => slot.group === GROUPS.REVIEW).map((slot) => slot.topicId);
    assert.equal(reviewIds.length, 6);
    assert.equal(new Set(reviewIds).size, 6, "each sampled topic is used once");
    assert.ok(reviewIds.every((id) => many.includes(id)), "only selected topics are used");
    assert.equal(allocation.reviewSampledIds.length, 6);
    assert.equal(allocation.reviewOmittedIds.length, 2);
    assert.deepEqual([...allocation.reviewSampledIds, ...allocation.reviewOmittedIds].sort(), many.slice().sort());
    sampledSets.add(allocation.reviewSampledIds.join(","));
  }
  assert.ok(sampledSets.size > 3, "the sample varies between runs, so over time every topic is reached");
});

test("the order is unpredictable: no long runs, no repeated pattern, and it varies between runs", () => {
  const sel = selection(CURRENT, REVIEW);
  const orders = new Set();
  for (let seed = 1; seed <= 80; seed += 1) {
    const allocation = buildMixedReviewAllocation(sel, 10, { random: seeded(seed) });
    const groups = allocation.slots.map((slot) => slot.group);
    assert.equal(allocation.orderIsUnpredictable, true);
    assert.equal(isPredictableOrder(groups), false, groups.join(" "));
    assert.ok(!groups.join(" ").includes("current current current current"));
    orders.add(groups.join(" "));
  }
  assert.ok(orders.size >= 20, `orders vary: ${orders.size}`);
});

test("a fixed or stubbed random source still produces a valid, non-predictable allocation", () => {
  const sel = selection(CURRENT, REVIEW);
  for (const random of [() => 0, () => 0.5, () => 0.999999]) {
    const allocation = buildMixedReviewAllocation(sel, 10, { random });
    assert.equal(allocation.orderIsUnpredictable, true);
    assert.equal(allocation.slots.length, 10);
  }
  // The default source works too.
  assert.equal(buildMixedReviewAllocation(sel, 10).slots.length, 10);
});

test("predictable orders are recognised: long runs, alternation and repeated patterns", () => {
  const c = GROUPS.CURRENT;
  const r = GROUPS.REVIEW;
  assert.equal(isPredictableOrder([c, c, c, c, r, r, r, r, r, r]), true);
  assert.equal(isPredictableOrder([c, r, c, r, c, r, c, r, c, r]), true);
  assert.equal(isPredictableOrder([c, r, r, c, r, r, c, r, r, c]), true, "a repeated three-step pattern");
  assert.equal(isPredictableOrder([r, c, r, r, c, c, r, r, c, r]), false);
});

// ---------------------------------------------------------------------------
// Attribution and coverage checks
// ---------------------------------------------------------------------------

test("attribution must echo each slot's topic id: missing and wrong ids are structural problems", () => {
  const sel = selection(CURRENT, REVIEW);
  const allocation = buildMixedReviewAllocation(sel, 10, { random: seeded(3) });
  const items = allocation.slots.map((slot) => ({ topicId: slot.topicId, russianCue: "x", japaneseModel: "y" }));
  assert.deepEqual(validateMixedAttribution(items, allocation), []);

  const broken = items.map((item) => ({ ...item }));
  delete broken[1].topicId;
  broken[4].topicId = allocation.slots[4].group === GROUPS.CURRENT ? "mn-23-toki-tense" : "mn-25-tara";
  broken[7].topicId = "mn-99-made-up";
  assert.deepEqual(validateMixedAttribution(broken, allocation), [
    { position: 2, code: "topic_missing" },
    { position: 5, code: "topic_mismatch" },
    { position: 8, code: "topic_mismatch" }
  ]);
});

test("coverage is recounted from the delivered attribution: wrong ratio or an uncovered review topic fails", () => {
  const sel = selection(CURRENT, REVIEW);
  const allocation = buildMixedReviewAllocation(sel, 10, { random: seeded(9) });
  const items = allocation.slots.map((slot) => ({ topicId: slot.topicId }));
  assert.equal(verifyMixedCoverage(items, allocation, sel).ok, true);

  // Wrong ratio: one review item is swapped for a current-lesson topic.
  const reviewIndex = allocation.slots.findIndex((slot) => slot.group === GROUPS.REVIEW);
  const skewed = items.map((item) => ({ ...item }));
  skewed[reviewIndex].topicId = "mn-25-tara";
  const ratio = verifyMixedCoverage(skewed, allocation, sel);
  assert.equal(ratio.ok, false);
  assert.ok(ratio.diagnostics.some((line) => /quota_expected=4\/6_actual=5\/5/.test(line)), ratio.diagnostics.join(";"));

  // Same ratio, but a sampled review topic is no longer covered.
  const swapped = items.map((item) => ({ ...item }));
  const reviewPositions = allocation.slots.map((slot, index) => (slot.group === GROUPS.REVIEW ? index : -1)).filter((index) => index >= 0);
  const counts = new Map();
  reviewPositions.forEach((index) => counts.set(allocation.slots[index].topicId, (counts.get(allocation.slots[index].topicId) || 0) + 1));
  const [onlyOnce] = [...counts.entries()].find(([, n]) => n === 1) || [];
  const [twice] = [...counts.entries()].find(([, n]) => n === 2) || [];
  if (onlyOnce && twice) {
    const index = reviewPositions.find((position) => allocation.slots[position].topicId === onlyOnce);
    swapped[index].topicId = twice;
    const coverage = verifyMixedCoverage(swapped, allocation, sel);
    assert.equal(coverage.ok, false);
    assert.ok(coverage.diagnostics.includes(`mixed_review_review_topic_not_covered=${onlyOnce}`));
  }
});

test("the public description carries the quota and the per-item attribution, and nothing else", () => {
  const sel = selection(["mn-25-tara", "mn-25-moshi"], ["mn-23-toki-tense", "mn-18-nakanaka"]);
  const allocation = buildMixedReviewAllocation(sel, 10, { random: seeded(5) });
  const lines = describeMixedReviewResult([], allocation, sel);
  assert.equal(lines[0], "mixed_review_quota=4/6");
  assert.equal(lines[1], "mixed_review_current_lesson=25");
  assert.equal(lines.filter((line) => /^mixed_review_item_\d+=/.test(line)).length, 10);
  assert.ok(lines.includes("mixed_review_context_only=mn-25-moshi,mn-18-nakanaka"));
  assert.equal(lines.some((line) => /[\u3040-\u30FF\u4E00-\u9FFF\u0400-\u04FF]/.test(line)), false, "codes and ids only, no textbook text");
});
