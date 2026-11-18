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
    scenarioRu: normalizeOptionalText(source.scenarioRu) || "разговор о планах на неделю"
  };
}

function buildSeedLines() {
  return [
    { speaker: "A", russianMeaning: "У тебя есть планы на эти выходные?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", russianMeaning: "Утром я собираюсь встретиться с другом.", japaneseText: "朝は友だちに会う予定だよ。" },
    { speaker: "A", russianMeaning: "Здорово.", japaneseText: "いいね。" },
    { speaker: "A", russianMeaning: "А что ты будешь делать потом?", japaneseText: "そのあと何するの？" },
    { speaker: "B", russianMeaning: "Может, схожу в кафе и почитаю.", japaneseText: "カフェに行って、本を読もうかな。" },
    { speaker: "A", russianMeaning: "Звучит расслабляюще.", japaneseText: "それ、ゆっくりできそうだね。" },
    { speaker: "B", russianMeaning: "А у тебя?", japaneseText: "そっちはどう？" },
    { speaker: "A", russianMeaning: "Я уберусь в комнате и приготовлю ужин.", japaneseText: "私は部屋を片づけて、夜ごはんを作るよ。" },
    { speaker: "B", russianMeaning: "Здорово, хороших выходных.", japaneseText: "いいね、週末楽しんで。" }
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
    scenarioRu: normalized.scenarioRu,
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
