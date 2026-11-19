"use strict";

// Mixed Review inside the Active Production generator: the 4/6 quota, structured
// attribution, the independent attribution review, targeted repair that keeps the
// quota, the negative fixtures, and the diagnostic trace. Everything is offline: a
// scripted adapter stands in for the model and the reviewer.
//
// The Japanese in the fixtures is ordinary, correct lesson-23/24/25 material, so
// the sentences can be read and judged by a person. A scripted reviewer passing
// proves the plumbing, not the Japanese: see docs/MIXED_REVIEW.md for what still
// needs a real model and a human ear.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createActiveProductionDrillGenerator } = require("../../server/generation/activeProductionDrillGenerator");
const {
  ACTIVE_PRODUCTION_REVIEW_CHECKS,
  MIXED_REVIEW_ATTRIBUTION_CHECK,
  buildActiveProductionReviewPrompt
} = require("../../server/generation/activeProductionDrillReviewer");
const { buildActiveProductionDrillPrompt } = require("../../server/generation/activeProductionDrillPromptBuilder");
const { createActiveProductionTrace, formatActiveProductionTrace } = require("../../server/generation/activeProductionTrace");
const { validateEpisodeV1 } = require("../../server/generation/episodeV1Contract");
const { GROUPS } = require("../../server/generation/mixedReviewPlan");
const policy = require("../../server/generation/activeProductionDrillPolicy");

const REAL_ENV = { GENERATION_MODE: "real" };
const BOUNDARY = "Minna no Nihongo (2nd edition), lesson 25; no grammar from later lessons";
const MIXED = {
  currentTopicIds: ["mn-25-tara", "mn-25-temo"],
  reviewTopicIds: ["mn-23-toki-tense", "mn-23-to-conditional", "mn-24-te-form-give-receive"]
};
const INPUT = {
  topic: "Choose the right grammar from the meaning",
  grammarFocus: "～たら, ～ても",
  learnerBoundaryText: BOUNDARY,
  practiceLength: "normal",
  mixedReview: MIXED
};

// Two correct items per topic for the first attempt, plus spares for repairs.
const BANK = {
  "mn-25-tara": [
    ["Если завтра будет дождь, я останусь дома.", "明日雨が降ったら、うちにいます。"],
    ["Когда закончу работу, позвоню тебе.", "仕事が終わったら、電話します。"],
    ["Если будет время, пойдём вместе в кино.", "時間があったら、いっしょに映画を見に行きましょう。"]
  ],
  "mn-25-temo": [
    ["Даже если будет дорого, я это куплю.", "高くても、買います。"],
    ["Даже если завтра будет дождь, я пойду гулять.", "明日雨が降っても、散歩に行きます。"],
    ["Даже если я устал, я пойду на работу.", "疲れていても、会社へ行きます。"]
  ],
  "mn-23-toki-tense": [
    ["Когда я еду в Киото, я всегда еду на поезде.", "京都へ行くとき、いつも電車で行きます。"],
    ["Когда я вернулся домой, мама готовила ужин.", "うちへ帰ったとき、母は晩ごはんを作っていました。"],
    ["Когда я был в Токио, я купил этот словарь.", "東京へ行ったとき、この辞書を買いました。"]
  ],
  "mn-23-to-conditional": [
    ["Если повернуть направо, там будет банк.", "右へ曲がると、銀行があります。"],
    ["Если нажать на эту кнопку, выйдет билет.", "このボタンを押すと、切符が出ます。"],
    ["Если идти прямо, там будет станция.", "まっすぐ行くと、駅があります。"]
  ],
  "mn-24-te-form-give-receive": [
    ["Я объяснил другу, как делать домашнее задание.", "友だちに宿題を教えてあげました。"],
    ["Друг показал мне, как пользоваться компьютером.", "友だちがパソコンの使い方を教えてくれました。"],
    ["Коллега одолжил мне словарь.", "同僚が辞書を貸してくれました。"]
  ]
};

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function allChecks(failed) {
  return Object.fromEntries([...ACTIVE_PRODUCTION_REVIEW_CHECKS, MIXED_REVIEW_ATTRIBUTION_CHECK].map((name) => [name, !failed.includes(name)]));
}

// A verdict rejecting the given 1-based positions on one check each.
function rejecting(positions, check = MIXED_REVIEW_ATTRIBUTION_CHECK, reason = "scripted") {
  return (items) => items.map((item, index) => {
    const bad = positions.includes(index + 1);
    return { id: item.id, valid: !bad, checks: allChecks(bad ? [check] : []), reason: bad ? reason : null };
  });
}
const accepting = rejecting([]);

// `shape(call, ctx)` may return the raw provider object to override the default
// behaviour. By default a full call writes the correct item for each slot and a
// targeted call writes the next spare item of each replaced slot's topic.
function scriptedAdapter({ shape, reviews } = {}) {
  const generationCalls = [];
  const reviewCalls = [];
  const used = new Map();
  const take = (topicId) => {
    const index = used.get(topicId) || 0;
    used.set(topicId, index + 1);
    return BANK[topicId][index % BANK[topicId].length];
  };
  const mine = (slot) => {
    const [russianCue, japaneseModel] = take(slot.topicId);
    return { topicId: slot.topicId, russianCue, japaneseModel };
  };
  return {
    generationCalls,
    reviewCalls,
    generateActiveProductionDrill: async ({ prompt, input }) => {
      const call = { kind: input.kind, replacePositions: input.replacePositions, slots: input.slots, prompt, attempt: generationCalls.length + 1 };
      generationCalls.push(call);
      const overridden = shape ? shape(call, { mine, take }) : undefined;
      if (overridden !== undefined) {
        return { rawOutput: typeof overridden === "string" ? overridden : JSON.stringify(overridden) };
      }
      if (call.kind === "full") {
        return { rawOutput: JSON.stringify({ items: input.slots.map(mine) }) };
      }
      return {
        rawOutput: JSON.stringify({
          replacements: input.replacePositions.map((position) => ({ position, ...mine(input.slots[position - 1]) }))
        })
      };
    },
    reviewActiveProductionDrill: async ({ prompt, items }) => {
      reviewCalls.push({ prompt, items });
      const verdict = (reviews || [accepting])[Math.min(reviewCalls.length - 1, (reviews || [accepting]).length - 1)];
      return { rawOutput: JSON.stringify(verdict(items)) };
    }
  };
}

function generator(adapter, extra) {
  return createActiveProductionDrillGenerator(REAL_ENV, { adapter, random: seeded(7), ...extra });
}

const groupOf = (topicId) => (MIXED.currentTopicIds.includes(topicId) ? GROUPS.CURRENT : GROUPS.REVIEW);

// ---------------------------------------------------------------------------
// Quota, order and attribution
// ---------------------------------------------------------------------------

test("a normal Mixed Review is 4 current + 6 review items, each attributed to its planned topic, built into a valid episode", async () => {
  const adapter = scriptedAdapter();
  const result = await generator(adapter).generate(INPUT);

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(adapter.generationCalls.length, 1);
  assert.equal(adapter.reviewCalls.length, 1);
  assert.equal(result.items.length, 10);

  const slots = adapter.generationCalls[0].slots;
  assert.equal(slots.filter((slot) => slot.group === GROUPS.CURRENT).length, 4);
  assert.equal(slots.filter((slot) => slot.group === GROUPS.REVIEW).length, 6);
  result.items.forEach((item, index) => assert.equal(item.topicId, slots[index].topicId, `item ${index + 1}`));
  // Counted from the delivered items themselves, not from the plan.
  assert.equal(result.items.filter((item) => groupOf(item.topicId) === GROUPS.CURRENT).length, 4);
  assert.equal(result.items.filter((item) => groupOf(item.topicId) === GROUPS.REVIEW).length, 6);
  // Every selected review topic is actually used.
  for (const id of MIXED.reviewTopicIds) {
    assert.ok(result.items.some((item) => item.topicId === id), id);
  }

  assert.ok(result.diagnostics.includes("mixed_review_quota=4/6"));
  assert.ok(result.diagnostics.includes("mixed_review_current_lesson=25"));
  slots.forEach((slot) => assert.ok(result.diagnostics.includes(`mixed_review_item_${slot.position}=${slot.group}:${slot.topicId}`)));
  assert.ok(result.diagnostics.includes("active_production_attempts=1"));

  // The episode is the ordinary Active Production episode: no new structure.
  assert.equal(validateEpisodeV1(result.episode).valid, true);
  const steps = result.episode.sections[1].steps;
  assert.equal(steps.length, 20);
  assert.equal(steps.filter((step) => step.interaction === "answer").length, 10);
  assert.equal(new Set(steps.filter((step) => step.interaction === "repeat").map((step) => step.role)).size, 1, "one Japanese voice for every model");
  for (let index = 0; index < steps.length; index += 2) {
    assert.doesNotMatch(steps[index].text, /[\u3040-\u30FF\u4E00-\u9FFF]/, "no Japanese before the production window");
    assert.ok(steps[index].pauseAfterMs >= 5000 && steps[index].pauseAfterMs <= 10000);
    assert.ok(steps[index + 1].pauseAfterMs >= 3000 && steps[index + 1].pauseAfterMs <= 5000);
  }
  assert.equal(JSON.stringify(result.episode).includes("mn-2"), false, "topic ids stay out of the spoken episode content");
});

test("the plan is fixed for the request: every attempt sees the same slots, and the order varies between requests", async () => {
  const orders = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const adapter = scriptedAdapter({ reviews: [rejecting([3]), accepting] });
    const result = await generator(adapter, { random: seeded(seed) }).generate(INPUT);
    assert.equal(result.ok, true);
    assert.equal(adapter.generationCalls.length, 2);
    assert.deepEqual(adapter.generationCalls[1].slots, adapter.generationCalls[0].slots, "a repair never changes the plan");
    orders.add(adapter.generationCalls[0].slots.map((slot) => slot.group).join(" "));
  }
  assert.ok(orders.size >= 4, `orders differ between requests: ${orders.size}`);
});

test("the generation prompt assigns one target per position in the planned order, and states the Mixed Review rules", async () => {
  const adapter = scriptedAdapter();
  await generator(adapter).generate(INPUT);
  const { prompt, slots } = adapter.generationCalls[0];

  assert.match(prompt, /Write exactly 10 items/);
  assert.match(prompt, /Mixed Review rules:/);
  assert.match(prompt, /Assigned targets, in the order the items must be written/);
  slots.forEach((slot) => assert.ok(prompt.includes(`${slot.position}. topicId ${slot.topicId} |`), `position ${slot.position}`));
  assert.match(prompt, /current lesson 25/);
  assert.match(prompt, /earlier lesson 23/);
  assert.match(prompt, /earlier lesson 24/);
  assert.match(prompt, /must naturally use that item's target construction/);
  assert.match(prompt, /do not use unrelated easy grammar instead of the assigned one/);
  assert.match(prompt, /nothing from later lessons/);
  assert.match(prompt, /"topicId":"\.\.\."/);
  // The Mixed Review prompt replaces, not adds to, the ordinary two-thirds rule.
  assert.equal(/About two thirds/.test(prompt), false);
  assert.match(prompt, new RegExp(BOUNDARY.replace(/[()]/g, "\\$&")));
});

test("the reviewer sees each item with its assigned target and a closed check set that includes attribution", async () => {
  const adapter = scriptedAdapter();
  await generator(adapter).generate(INPUT);
  const { prompt, items } = adapter.reviewCalls[0];
  assert.equal(items.length, 10);
  assert.ok(items.every((item) => typeof item.assignedTarget === "string" && /current lesson 25|earlier lesson 2[34]/.test(item.assignedTarget)));
  assert.match(prompt, /This is a Mixed Review/);
  assert.equal((prompt.match(/Assigned target construction:/g) || []).length, 10);
  assert.match(prompt, /"targetAttributionCorrect": true only if the Japanese model really uses the item's ASSIGNED target construction/);
  assert.match(prompt, /Using the current lesson's grammar does not satisfy an item assigned to an earlier lesson's construction/);
  assert.match(prompt, /nothing from lessons after the current lesson/);
});

test("ordinary Active Production prompts and review are unchanged by the Mixed Review support", () => {
  const prompt = buildActiveProductionDrillPrompt({ topic: "t", grammarFocus: "g", requestedCount: 10 });
  assert.match(prompt, /About two thirds of the items/);
  assert.equal(/topicId|Mixed Review|Assigned targets/.test(prompt), false);
  assert.match(prompt, /\{"items":\[\{"russianCue":"\.\.\.","japaneseModel":"\.\.\."\}\]\}/);

  const review = buildActiveProductionReviewPrompt({}, [{ id: "ap-item-1", russianCue: "Да.", japaneseModel: "はい。" }]);
  assert.equal(/targetAttributionCorrect|Mixed Review|Assigned target/.test(review), false);
});

test("short and long Mixed Review episodes scale the same share: 2/4 and 6/8", async () => {
  for (const [length, count, current, review] of [["short", 6, 2, 4], ["long", 14, 6, 8]]) {
    const adapter = scriptedAdapter();
    const result = await generator(adapter).generate({ ...INPUT, practiceLength: length });
    assert.equal(result.ok, true, `${length}: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(result.items.length, count);
    assert.ok(result.diagnostics.includes(`mixed_review_quota=${current}/${review}`));
  }
});

test("more review topics than slots: a subset is sampled and the rest are reported, never replaced by unrelated grammar", async () => {
  const many = [...MIXED.reviewTopicIds, "mn-23-ga-adj", "mn-23-wo-motion", "mn-24-kuremasu", "mn-24-wa-ga-v"];
  Object.assign(BANK, {
    "mn-23-ga-adj": [["У меня болит голова.", "頭が痛いです。"]],
    "mn-23-wo-motion": [["Я каждый день гуляю по парку.", "毎日公園を散歩します。"]],
    "mn-24-kuremasu": [["Друг подарил мне цветы.", "友だちが花をくれました。"]],
    "mn-24-wa-ga-v": [["У меня есть брат, а у сестры — пёс.", "兄は犬がいます。"]]
  });
  try {
    const adapter = scriptedAdapter();
    const result = await generator(adapter).generate({ ...INPUT, mixedReview: { currentTopicIds: MIXED.currentTopicIds, reviewTopicIds: many } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const reviewItems = result.items.filter((item) => many.includes(item.topicId));
    assert.equal(reviewItems.length, 6);
    assert.equal(new Set(reviewItems.map((item) => item.topicId)).size, 6, "each sampled topic once");
    const omitted = result.diagnostics.find((line) => line.startsWith("mixed_review_review_topics_not_sampled="));
    assert.ok(omitted, "the unsampled topics are reported");
    const omittedIds = omitted.split("=")[1].split(",");
    assert.equal(omittedIds.length, 1, "7 review targets, 6 slots");
    assert.ok(omittedIds.every((id) => many.includes(id) && !result.items.some((item) => item.topicId === id)));
  } finally {
    for (const key of ["mn-23-ga-adj", "mn-23-wo-motion", "mn-24-kuremasu", "mn-24-wa-ga-v"]) {
      delete BANK[key];
    }
  }
});

// ---------------------------------------------------------------------------
// Supporting words and usage rules
// ---------------------------------------------------------------------------

test("supporting words and usage rules get no slot: they are context only and never counted", async () => {
  const adapter = scriptedAdapter();
  const result = await generator(adapter).generate({
    ...INPUT,
    mixedReview: {
      currentTopicIds: [...MIXED.currentTopicIds, "mn-25-moshi", "mn-25-subordinate-subject"],
      reviewTopicIds: [...MIXED.reviewTopicIds, "mn-18-nakanaka", "mn-20-polite-vs-plain"]
    }
  });
  assert.equal(result.ok, true);
  const contextIds = ["mn-25-moshi", "mn-25-subordinate-subject", "mn-18-nakanaka", "mn-20-polite-vs-plain"];
  assert.equal(adapter.generationCalls[0].slots.some((slot) => contextIds.includes(slot.topicId)), false);
  assert.equal(result.items.some((item) => contextIds.includes(item.topicId)), false);
  assert.ok(result.diagnostics.includes(`mixed_review_context_only=${contextIds.join(",")}`));
  assert.ok(result.diagnostics.includes("mixed_review_quota=4/6"));

  const prompt = adapter.generationCalls[0].prompt;
  assert.match(prompt, /Context only \(the learner also ticked these, but they are NOT assigned to any item and are not counted\)/);
  assert.match(prompt, /never write an item whose point is one of these, and never bend a sentence to include one/);
  // They appear only in the context block, never in the assigned-targets list.
  const assigned = prompt.slice(prompt.indexOf("Assigned targets"), prompt.indexOf("Context only"));
  assert.equal(contextIds.some((id) => assigned.includes(id)), false);
});

test("a selection with only supporting words or usage rules on a side is refused before any provider call", async () => {
  for (const mixedReview of [
    { currentTopicIds: ["mn-25-moshi"], reviewTopicIds: MIXED.reviewTopicIds },
    { currentTopicIds: MIXED.currentTopicIds, reviewTopicIds: ["mn-18-nakanaka", "mn-20-polite-vs-plain"] }
  ]) {
    const adapter = scriptedAdapter();
    const result = await generator(adapter).generate({ ...INPUT, mixedReview });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID");
    assert.deepEqual(result.diagnostics, ["mixed_review_invalid"]);
    assert.equal(adapter.generationCalls.length, 0);
    assert.equal(adapter.reviewCalls.length, 0);
  }
});

test("grammar from a later lesson cannot be requested: it is not a valid review topic", async () => {
  const adapter = scriptedAdapter();
  const result = await generator(adapter).generate({ ...INPUT, mixedReview: { currentTopicIds: MIXED.currentTopicIds, reviewTopicIds: ["mn-26-n-desu", ...MIXED.reviewTopicIds] } });
  assert.equal(result.ok, false);
  assert.deepEqual(result.diagnostics, ["mixed_review_invalid"]);
  assert.equal(adapter.generationCalls.length, 0);
});

// ---------------------------------------------------------------------------
// Negative fixtures: attribution is verified, repair is bounded and targeted
// ---------------------------------------------------------------------------

function firstSlotOf(call, group) {
  return call.slots.find((slot) => slot.group === group);
}

test("unrelated grammar in a review slot is rejected by the attribution review, replaced alone, and the quota survives", async () => {
  const adapter = scriptedAdapter({
    // Attempt 1: the item of the first review slot is an ordinary past-tense sentence,
    // not the assigned construction.
    shape: (call, { mine }) => {
      if (call.kind !== "full") {
        return undefined;
      }
      const target = firstSlotOf(call, GROUPS.REVIEW);
      return {
        items: call.slots.map((slot) => (slot.position === target.position
          ? { topicId: slot.topicId, russianCue: "Вчера я смотрел фильм с другом.", japaneseModel: "昨日、友だちと映画を見ました。" }
          : mine(slot)))
      };
    },
    reviews: [
      (items) => rejecting([items.findIndex((item) => item.japaneseModel === "昨日、友だちと映画を見ました。") + 1])(items),
      accepting
    ]
  });
  const result = await generator(adapter).generate(INPUT);

  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "targeted"]);
  const slots = adapter.generationCalls[0].slots;
  const bad = firstSlotOf(adapter.generationCalls[0], GROUPS.REVIEW);
  assert.deepEqual(adapter.generationCalls[1].replacePositions, [bad.position]);
  // The repair prompt keeps the assigned topic of the replaced position and shows it.
  const repair = adapter.generationCalls[1].prompt;
  assert.match(repair, new RegExp(`${bad.position}\\. \\[REPLACE\\] .*assigned target: topicId ${bad.topicId}`));
  assert.match(repair, /Each replaced position keeps its assigned target and its topicId/);
  assert.match(repair, /targetAttributionCorrect \(the Japanese model must naturally use the assigned target construction/);
  assert.match(repair, /"topicId":"\.\.\."/);
  // Quota and attribution are intact after the repair.
  result.items.forEach((item, index) => assert.equal(item.topicId, slots[index].topicId));
  assert.equal(result.items.filter((item) => groupOf(item.topicId) === GROUPS.CURRENT).length, 4);
  assert.equal(result.items.filter((item) => groupOf(item.topicId) === GROUPS.REVIEW).length, 6);
  assert.equal(result.items.some((item) => item.japaneseModel === "昨日、友だちと映画を見ました。"), false);
  assert.ok(result.diagnostics.includes("active_production_targeted_repairs=1"));
});

test("if the attribution review keeps rejecting, the run fails closed after three attempts with the failing check named", async () => {
  const adapter = scriptedAdapter({ reviews: [rejecting([4])] });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "ACTIVE_PRODUCTION_DRILL_REVIEW_REJECTED");
  assert.equal(adapter.generationCalls.length, 3, "the attempt budget does not grow");
  assert.deepEqual(adapter.generationCalls.slice(1).map((call) => call.replacePositions), [[4], [4]]);
  assert.ok(result.diagnostics.includes("attempt_3_rejected_item_4=targetAttributionCorrect"));
  assert.equal(result.episode, undefined, "nothing is delivered");
});

test("a Japanese review check (grammar beyond the lesson) rejects a Mixed Review item just like an ordinary one", async () => {
  const adapter = scriptedAdapter({ reviews: [rejecting([2], "withinLearnerScope"), accepting] });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  assert.deepEqual(adapter.generationCalls[1].replacePositions, [2]);
  assert.match(adapter.generationCalls[1].prompt, /withinLearnerScope/);
});

test("wrong attribution (a topicId that is not the slot's) is a structural problem, repaired for that position only", async () => {
  const adapter = scriptedAdapter({
    shape: (call, { mine }) => {
      if (call.kind !== "full") {
        return undefined;
      }
      const review = firstSlotOf(call, GROUPS.REVIEW);
      return {
        // The model claims a current-lesson topic for a review slot: the ratio would be wrong.
        items: call.slots.map((slot) => (slot.position === review.position ? { ...mine(slot), topicId: "mn-25-tara" } : mine(slot)))
      };
    }
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const bad = firstSlotOf(adapter.generationCalls[0], GROUPS.REVIEW);
  assert.deepEqual(adapter.generationCalls.map((call) => call.kind), ["full", "targeted"]);
  assert.deepEqual(adapter.generationCalls[1].replacePositions, [bad.position]);
  assert.match(adapter.generationCalls[1].prompt, new RegExp(`item ${bad.position}: copy the topicId assigned to this position exactly`));
  assert.equal(adapter.reviewCalls.length, 1, "the review only sees a structurally valid set");
  assert.equal(result.items.filter((item) => groupOf(item.topicId) === GROUPS.CURRENT).length, 4);
});

test("a missing topicId is a structural problem, and persistent wrong attribution fails with a precise diagnostic", async () => {
  const missing = scriptedAdapter({
    shape: (call, { mine }) => (call.kind === "full"
      ? { items: call.slots.map((slot) => { const item = mine(slot); return slot.position === 3 ? { russianCue: item.russianCue, japaneseModel: item.japaneseModel } : item; }) }
      : undefined)
  });
  const repaired = await generator(missing).generate(INPUT);
  assert.equal(repaired.ok, true);
  assert.deepEqual(missing.generationCalls[1].replacePositions, [3]);
  assert.match(missing.generationCalls[1].prompt, /item 3: give the topicId of this position/);

  const stubborn = scriptedAdapter({
    shape: (call, { mine }) => {
      const wrong = (position) => ({ ...mine(call.slots[position - 1]), topicId: "mn-23-ga-adj" });
      return call.kind === "full"
        ? { items: call.slots.map((slot) => (slot.position === 5 ? wrong(5) : mine(slot))) }
        : { replacements: call.replacePositions.map((position) => ({ position, ...wrong(position) })) };
    }
  });
  const failed = await generator(stubborn).generate(INPUT);
  assert.equal(failed.ok, false);
  assert.equal(failed.errorCode, "ACTIVE_PRODUCTION_DRILL_GENERATION_INVALID");
  assert.equal(stubborn.generationCalls.length, 3);
  assert.ok(failed.diagnostics.includes("attempt_3_structural_item_5=topic_mismatch"), failed.diagnostics.join("; "));
  assert.equal(stubborn.reviewCalls.length, 0, "an attribution that is wrong never reaches the reviewer");
});

test("a duplicated scenario is a structural problem in a Mixed Review too, and only the duplicate is repaired", async () => {
  const adapter = scriptedAdapter({
    shape: (call, { mine }) => {
      if (call.kind !== "full") {
        return undefined;
      }
      // Two slots of the same topic get the very same sentence.
      const byTopic = new Map();
      for (const slot of call.slots) {
        const list = byTopic.get(slot.topicId) || [];
        list.push(slot.position);
        byTopic.set(slot.topicId, list);
      }
      const [first, second] = [...byTopic.values()].find((positions) => positions.length >= 2);
      const items = call.slots.map(mine);
      items[second - 1] = { ...items[first - 1] };
      return { items };
    }
  });
  const result = await generator(adapter).generate(INPUT);
  assert.equal(result.ok, true);
  assert.equal(adapter.generationCalls[1].kind, "targeted");
  assert.equal(adapter.generationCalls[1].replacePositions.length, 1);
  assert.match(adapter.generationCalls[1].prompt, /repeats item/);
});

test("a reviewer that omits the attribution check, or is missing, fails closed", async () => {
  const withoutCheck = scriptedAdapter({
    reviews: [(items) => items.map((item) => ({
      id: item.id,
      valid: true,
      checks: Object.fromEntries(ACTIVE_PRODUCTION_REVIEW_CHECKS.map((name) => [name, true])),
      reason: null
    }))]
  });
  const malformed = await generator(withoutCheck).generate(INPUT);
  assert.equal(malformed.ok, false);
  assert.equal(withoutCheck.generationCalls.length, 1, "a malformed review is not a content verdict, so nothing is regenerated");

  const noReviewer = { generateActiveProductionDrill: scriptedAdapter().generateActiveProductionDrill };
  const unavailable = await createActiveProductionDrillGenerator(REAL_ENV, { adapter: noReviewer, random: seeded(1) }).generate(INPUT);
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.errorCode, "ACTIVE_PRODUCTION_DRILL_REVIEWER_UNAVAILABLE");
});

// ---------------------------------------------------------------------------
// Mock mode, ordinary behaviour and the trace
// ---------------------------------------------------------------------------

test("mock mode produces an attributed Mixed Review without any adapter, and the ordinary mock is unchanged", async () => {
  const mock = createActiveProductionDrillGenerator({ GENERATION_MODE: "mock" }, { random: seeded(11) });
  const mixed = await mock.generate(INPUT);
  assert.equal(mixed.ok, true);
  assert.equal(mixed.items.length, 10);
  assert.ok(mixed.items.every((item) => typeof item.topicId === "string"));
  assert.equal(mixed.items.filter((item) => groupOf(item.topicId) === GROUPS.CURRENT).length, 4);
  assert.ok(mixed.diagnostics.includes("mixed_review_quota=4/6"));
  assert.equal(validateEpisodeV1(mixed.episode).valid, true);

  const ordinary = await mock.generate({ topic: "x", grammarFocus: "y", practiceLength: "normal" });
  assert.equal(ordinary.ok, true);
  assert.equal(ordinary.items.some((item) => "topicId" in item), false);
  assert.equal(ordinary.diagnostics.some((line) => line.startsWith("mixed_review_")), false);
  assert.deepEqual(ordinary.items, policy.buildMockItems(10));
});

test("a request without a Mixed Review intent behaves exactly as before", async () => {
  const items = policy.buildMockItems(10);
  const adapter = {
    generateActiveProductionDrill: async ({ prompt, input }) => {
      assert.equal("slots" in input, false);
      assert.equal(/Assigned targets|topicId/.test(prompt), false);
      return { rawOutput: JSON.stringify({ items }) };
    },
    reviewActiveProductionDrill: async ({ items: reviewed }) => ({ rawOutput: JSON.stringify(accepting(reviewed.map((item) => ({ id: item.id })))
      .map((verdict) => ({ ...verdict, checks: Object.fromEntries(ACTIVE_PRODUCTION_REVIEW_CHECKS.map((name) => [name, true])) }))) })
  };
  const result = await createActiveProductionDrillGenerator(REAL_ENV, { adapter }).generate({ topic: "t", grammarFocus: "g", practiceLength: "normal" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
});

test("the opt-in trace records the plan, the attribution and what the reviewer rejected, and prints it readably", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixed-review-trace-"));
  try {
    const trace = createActiveProductionTrace({ enabled: true, dir, log: () => {} });
    const adapter = scriptedAdapter({ reviews: [rejecting([4], MIXED_REVIEW_ATTRIBUTION_CHECK, "the sentence uses 〜たら, not the assigned 〜と"), accepting] });
    const result = await generator(adapter, { trace }).generate(INPUT);
    assert.equal(result.ok, true);

    const [file] = fs.readdirSync(dir);
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    assert.equal(recorded.request.mixedReview.quota, "4/6");
    assert.equal(recorded.request.mixedReview.currentLesson, 25);
    assert.equal(recorded.request.mixedReview.slots.length, 10);
    const first = recorded.events[0];
    assert.equal(first.candidate[3].assignedTopicId, adapter.generationCalls[0].slots[3].topicId);
    assert.equal(first.review.items[3].valid, false);
    assert.deepEqual(first.review.items[3].failedChecks, [MIXED_REVIEW_ATTRIBUTION_CHECK]);

    const text = formatActiveProductionTrace(recorded);
    assert.match(text, /mixed review:\s+lesson 25, current\/review quota 4\/6/);
    assert.match(text, /\{assigned mn-/);
    assert.match(text, /item 4 REJECTED: targetAttributionCorrect/);
    assert.match(text, /reviewer says: the sentence uses/);
    // The reviewer's prose is only in the trace; it never reached the repair prompt.
    assert.equal(adapter.generationCalls[1].prompt.includes("the sentence uses"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the provider adapter's own mock path stays consistent with a Mixed Review (topic ids and the attribution verdict)", async () => {
  const { createProviderAdapter } = require("../../server/generation/providerAdapter");
  const adapter = createProviderAdapter({ GENERATION_MODE: "mock" });
  // A real-mode generator wired to a mock-mode adapter exercises both mock methods.
  const result = await createActiveProductionDrillGenerator(REAL_ENV, { adapter, random: seeded(21) }).generate(INPUT);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.items.every((item) => typeof item.topicId === "string"));
  assert.ok(result.diagnostics.includes("mixed_review_quota=4/6"));
});