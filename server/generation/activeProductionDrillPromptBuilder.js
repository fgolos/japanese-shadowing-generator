"use strict";

// Generation prompt for Active Production Drill items. The model writes only
// {russianCue, japaneseModel} pairs; audio topology, pauses and narration are
// owned by code (activeProductionDrillEpisodeBuilder.js).

const { describeTopicForPrompt, describeSlotTarget } = require("./mixedReviewPlan");

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

const CUE_MODEL_RULES = [
  "Rules for \"russianCue\":",
  "- Natural Russian only. No English, no Japanese, no romaji.",
  "- One or two short sentences stating a meaning to express or a situation to react to (for example \"Скажи, что вчера ты ходил в библиотеку.\" or \"Если будет дождь, я останусь дома.\").",
  "- It must carry everything needed to say the sentence, and must be a meaning or situation, never a grammar label, an instruction about the exercise, or a hint that names the construction or reveals Japanese words.",
  "- Do not ask the learner to transform, convert or conjugate a given Japanese form.",
  "- Never write the cue as a bare command to the listener (for example \"Позвони мне.\" or \"Посмотри этот храм.\"): it is unclear whether the learner should give a polite request or a blunt order. When the sentence to say is a request, invitation or suggestion, write the cue as an instruction to the learner about what to say, naming the act and the person (for example \"Попроси друга позвонить тебе, когда он придёт домой.\" or \"Предложи коллеге вместе пообедать.\"). The Japanese model is then exactly what the learner says to that person, the request or invitation itself, never a report that someone asked. A request is a polite request unless the cue clearly says otherwise; plain command forms are taught late and are not needed here.",
  "- Put in the cue only facts that the Japanese sentence will really say. Do not add an element Japanese leaves implicit or that is already part of an idiom (for example \"от меня\" with a greeting like \"передай привет\"), and do not rely on a pronoun to carry the meaning.",
  "- Choose cue verbs that have one clear Japanese counterpart, so the model can say exactly the same event (for example do not mix \"увидеть\", \"встретить\" and \"посмотреть\" when the situation is about meeting a person).",
  "- Choose the Russian register (ты or вы) from the relationship and situation of the speakers, not from the Japanese verb form: polite です/ます between friends or acquaintances may well be ты. Keep the intended tone and degree of respect.",
  "",
  "Rules for \"japaneseModel\":",
  "- One natural Japanese sentence (two short clauses at most) that faithfully says what the cue asks for, in natural spoken Japanese at the learner scope.",
  "- Japanese script only: no romaji, no readings in brackets, no Latin letters, no Russian.",
  "- Do not comment on the sentence, do not say it is an example or practice.",
  "- It is ONE good answer; do not make the cue so narrow that only this wording fits.",
  ""
];

function describeRequest(source) {
  const topic = normalizeText(source.topic);
  const grammarFocus = normalizeText(source.grammarFocus);
  const learnerBoundaryText = normalizeText(source.learnerBoundaryText);
  const bannedConcepts = Array.isArray(source.bannedConcepts)
    ? source.bannedConcepts.map(normalizeText).filter(Boolean)
    : [];
  return [
    `Topic: ${topic || "(none; use everyday situations suited to the learner scope)"}`,
    `Grammar focus: ${grammarFocus || "(none; use everyday grammar suited to the learner scope)"}`,
    `Learner scope: ${learnerBoundaryText || "(not specified; use simple, common beginner Japanese)"}`,
    `Banned concepts: ${bannedConcepts.length > 0 ? JSON.stringify(bannedConcepts) : "(none)"}`
  ];
}

// ---------------------------------------------------------------------------
// Mixed Review. `source.mixed` is { selection, allocation } from mixedReviewPlan.js.
// The code decides which construction each position is about and the order; the
// model only writes the item for the position it is given and copies the topicId.
// ---------------------------------------------------------------------------

function describeSlot(mixed, slot) {
  return `topicId ${slot.topicId} | ${describeSlotTarget(mixed.selection, slot)}`;
}

function describeMixedContext(mixed) {
  const context = mixed.selection.contextTopics;
  if (context.length === 0) {
    return [];
  }
  return [
    "Context only (the learner also ticked these, but they are NOT assigned to any item and are not counted):",
    ...context.map((topic) => `- ${describeTopicForPrompt(topic)} (${topic.kind === "supporting" ? "supporting word" : "usage rule"})`),
    "You may let them appear naturally inside a complete sentence of some item, but never write an item whose point is one of these, and never bend a sentence to include one.",
    ""
  ];
}

const MIXED_ITEM_RULES = [
  "Mixed Review rules:",
  "- The learner is reviewing grammar from several lessons at once. Each position below is assigned ONE target construction (topicId). The target labels are the textbook's own section headings; use your accurate knowledge of that Japanese construction.",
  "- The Japanese model of an item must naturally use that item's target construction as the natural way to say the cue's meaning. The cue must be a meaning or situation for which that construction is the natural choice, and it must not name the construction, a grammar label or any Japanese.",
  "- Another item's target must not be what makes this item work: do not answer a position with a different assigned construction, and do not use unrelated easy grammar instead of the assigned one.",
  "- Use grammar and vocabulary only from the current lesson and the lessons before it; nothing from later lessons.",
  "- Every item needs its own situation and sentence frame.",
  ""
];

function mixedAssignmentLines(mixed) {
  return [
    "Assigned targets, in the order the items must be written (position | target | lesson):",
    ...mixed.allocation.slots.map((slot) => `${slot.position}. ${describeSlot(mixed, slot)}`),
    ""
  ];
}

function buildActiveProductionDrillPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const count = source.requestedCount;
  const feedback = Array.isArray(source.rejectionFeedback) ? source.rejectionFeedback : [];
  const mixed = source.mixed || null;

  const lines = [
    "You write items for a Japanese speaking drill for a Russian-speaking learner.",
    "For each item the learner hears a Russian cue, then says a Japanese sentence aloud in silence, then hears your Japanese model and repeats it.",
    "The goal is independent sentence production, not recognition or pronunciation.",
    "",
    ...describeRequest(source),
    "",
    `Write exactly ${count} items.`,
    "",
    ...(mixed ? [...MIXED_ITEM_RULES, ...mixedAssignmentLines(mixed), ...describeMixedContext(mixed)] : []),
    ...CUE_MODEL_RULES,
    ...(mixed
      ? [
        "Variety:",
        "- Vary situations, vocabulary and sentence frames; no two items may share the same situation or wording.",
        "- Keep every item short enough to say aloud in one breath."
      ]
      : [
        "Variety:",
        "- About two thirds of the items should be situations where the grammar focus is the natural way to say it; the rest use other familiar grammar within the learner scope, so the learner must still choose the form.",
        "- Mix the order. Vary situations, vocabulary and sentence frames; no two items may share the same situation or wording.",
        "- Keep every item short enough to say aloud in one breath."
      ])
  ];

  if (feedback.length > 0) {
    lines.push("");
    lines.push("The previous attempt had problems. Write a fresh, complete set that fixes them:");
    feedback.forEach((entry) => lines.push(`- ${entry}`));
  }

  lines.push("");
  lines.push("Return ONLY valid JSON, no markdown fences, in exactly this shape:");
  lines.push(mixed
    ? "{\"items\":[{\"topicId\":\"...\",\"russianCue\":\"...\",\"japaneseModel\":\"...\"}]}"
    : "{\"items\":[{\"russianCue\":\"...\",\"japaneseModel\":\"...\"}]}");
  if (mixed) {
    lines.push("Item number N of the array is position N above and its topicId must be copied exactly from position N.");
  }
  return lines.join("\n");
}

// Targeted repair: the accepted items stay exactly as they are and the model
// replaces only the listed positions. The whole current set is shown so a
// replacement neither repeats another item nor upsets the mix of situations and
// grammar. `items` is the full validated set; `replacePositions` are 1-based.
function buildActiveProductionRepairPrompt(input) {
  const source = input && typeof input === "object" ? input : {};
  const items = Array.isArray(source.items) ? source.items : [];
  const positions = Array.isArray(source.replacePositions) ? source.replacePositions : [];
  const feedback = Array.isArray(source.rejectionFeedback) ? source.rejectionFeedback : [];
  const replacing = new Set(positions);
  const mixed = source.mixed || null;

  const lines = [
    "You repair a Japanese speaking drill for a Russian-speaking learner.",
    "For each item the learner hears a Russian cue, then says a Japanese sentence aloud in silence, then hears the Japanese model and repeats it.",
    "",
    ...describeRequest(source),
    "",
    `The drill has ${items.length} items. These are the current items:`
  ];
  items.forEach((item, index) => {
    const position = index + 1;
    const marker = replacing.has(position) ? "REPLACE" : "KEEP";
    const target = mixed && mixed.allocation.slots[index] ? ` | assigned target: ${describeSlot(mixed, mixed.allocation.slots[index])}` : "";
    lines.push(`${position}. [${marker}] cue: ${normalizeText(item.russianCue)} | model: ${normalizeText(item.japaneseModel)}${target}`);
  });
  lines.push("");
  lines.push(`Write a new cue and model ONLY for position${positions.length > 1 ? "s" : ""} ${positions.join(", ")}. Do not return or change any KEEP item.`);
  if (mixed) {
    lines.push("Each replaced position keeps its assigned target and its topicId: the new Japanese model must naturally use exactly that target construction, and the new item must be a different situation from every other item.");
    lines.push("Use grammar and vocabulary only from the current lesson and the lessons before it.");
    lines.push("");
    lines.push(...describeMixedContext(mixed));
  } else {
    lines.push("Each new item must be a different situation and a different sentence from every other item in the drill, keep the mix of grammar the drill already has, and fix the problem listed below.");
    lines.push("");
  }
  lines.push(...CUE_MODEL_RULES);

  if (feedback.length > 0) {
    lines.push("Problems with the items being replaced:");
    feedback.forEach((entry) => lines.push(`- ${entry}`));
    lines.push("");
  }

  lines.push("Return ONLY valid JSON, no markdown fences, with exactly one entry per replaced position and no other positions, in this shape:");
  lines.push(mixed
    ? "{\"replacements\":[{\"position\":1,\"topicId\":\"...\",\"russianCue\":\"...\",\"japaneseModel\":\"...\"}]}"
    : "{\"replacements\":[{\"position\":1,\"russianCue\":\"...\",\"japaneseModel\":\"...\"}]}");
  return lines.join("\n");
}

module.exports = { buildActiveProductionDrillPrompt, buildActiveProductionRepairPrompt };
