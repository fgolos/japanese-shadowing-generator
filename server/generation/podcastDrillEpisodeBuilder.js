"use strict";

const {
  SECTION_ORDER,
  buildDialoguePracticeEpisode
} = require("./dialoguePracticeEpisodeBuilder");

function normalizeOptionalText(value) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeBannedConcepts(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizePodcastDrillInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const topic = String(source.topic || "").trim();
  if (!topic) {
    const error = new Error("topic is required for podcast drill episode building");
    error.code = "PODCAST_DRILL_INPUT_INVALID";
    throw error;
  }

  return {
    topic,
    grammarFocus: normalizeOptionalText(source.grammarFocus),
    learnerBoundaryText: normalizeOptionalText(source.learnerBoundaryText),
    bannedConcepts: normalizeBannedConcepts(source.bannedConcepts),
    lines: Array.isArray(source.lines) ? source.lines : buildSeedLines(),
    scenarioEn: normalizeOptionalText(source.scenarioEn) || "talking about daily plans",
    scenarioJa: normalizeOptionalText(source.scenarioJa) || "日常の予定について話す会話"
  };
}

function buildSeedLines() {
  return [
    { speaker: "A", englishMeaning: "Do you have plans for this weekend?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", englishMeaning: "I am going to meet a friend in the morning.", japaneseText: "朝は友だちに会う予定だよ。" },
    { speaker: "A", englishMeaning: "Nice.", japaneseText: "いいね。" },
    { speaker: "A", englishMeaning: "What will you do after that?", japaneseText: "そのあと何するの？" },
    { speaker: "B", englishMeaning: "I might go to a cafe and read.", japaneseText: "カフェに行って、本を読もうかな。" },
    { speaker: "A", englishMeaning: "That sounds relaxing.", japaneseText: "それ、ゆっくりできそうだね。" },
    { speaker: "B", englishMeaning: "How about you?", japaneseText: "そっちはどう？" },
    { speaker: "A", englishMeaning: "I will clean my room and cook dinner.", japaneseText: "私は部屋を片づけて、夜ごはんを作るよ。" },
    { speaker: "B", englishMeaning: "Great, have a good weekend.", japaneseText: "いいね、週末楽しんで。" }
  ];
}

function isKanaLike(value) {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  return /^[\u3040-\u309F\u30A0-\u30FFー・。、？！\s]+$/.test(trimmed);
}

function buildPodcastDrillEpisode(input) {
  const normalized = normalizePodcastDrillInput(input);

  return buildDialoguePracticeEpisode({
    topic: normalized.topic,
    scenarioEn: normalized.scenarioEn,
    scenarioJa: normalized.scenarioJa,
    lines: normalized.lines,
    learnerBoundary: normalized.learnerBoundaryText,
    grammarFocus: normalized.grammarFocus,
    bannedConcepts: normalized.bannedConcepts,
    warnings: []
  });
}

module.exports = {
  SECTION_ORDER,
  buildPodcastDrillEpisode,
  isKanaLike,
  normalizePodcastDrillInput
};
