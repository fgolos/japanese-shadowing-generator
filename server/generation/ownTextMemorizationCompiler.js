"use strict";

const CRYPTO = require("node:crypto");
const OWN_TEXT_FORMAT = "own_text_memorization";

function splitLines(source) {
  const lines = [];
  let blockStart = 0;
  let index = 0;
  while (index < source.length) {
    if (source[index] === "\r" || source[index] === "\n") {
      lines.push({ start: blockStart, end: index, text: source.slice(blockStart, index) });
      if (source[index] === "\r" && source[index + 1] === "\n") index += 2;
      else index += 1;
      blockStart = index;
    } else {
      index += 1;
    }
  }
  lines.push({ start: blockStart, end: source.length, text: source.slice(blockStart) });
  return lines;
}

function splitParagraphBlocks(source) {
  const lines = splitLines(source);
  const blocks = [];
  let blockStart = 0;
  let lineIndex = 0;
  while (lineIndex < lines.length) {
    if (!lines[lineIndex].text.trim()) {
      if (blockStart < lines[lineIndex].start) blocks.push({ start: blockStart, end: lines[lineIndex].start });
      while (lineIndex < lines.length && !lines[lineIndex].text.trim()) lineIndex += 1;
      blockStart = lineIndex < lines.length ? lines[lineIndex].start : source.length;
    } else {
      lineIndex += 1;
    }
  }
  if (blockStart < source.length) blocks.push({ start: blockStart, end: source.length });
  return blocks.map((block) => {
    let start = block.start;
    let end = block.end;
    while (start < end && /\s/u.test(source[start])) start += 1;
    while (end > start && /\s/u.test(source[end - 1])) end -= 1;
    return { start, end, text: source.slice(start, end) };
  }).filter((block) => block.text.trim());
}

function splitSentences(text, baseStart) {
  const sentences = [];
  let start = 0;
  let quoteDepth = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "「" || text[index] === "『") quoteDepth += 1;
    if (text[index] === "」" || text[index] === "』") quoteDepth = Math.max(0, quoteDepth - 1);
    if (quoteDepth === 0 && /[。！？]/u.test(text[index])) {
      let end = index + 1;
      if (text[index] === "！" || text[index] === "？") {
        while (end < text.length && /[！？]/u.test(text[end])) end += 1;
      }
      const part = text.slice(start, end);
      if (part.trim()) sentences.push({ text: part, start: baseStart + start, end: baseStart + end });
      start = end;
      index = end - 1;
    }
  }
  if (start < text.length) {
    const tail = text.slice(start);
    if (tail.trim()) sentences.push({ text: tail, start: baseStart + start, end: baseStart + text.length });
  }
  return sentences;
}

function compileOwnTextMemorization(normalizedRequest) {
  const confirmation = normalizedRequest && normalizedRequest.ownTextConfirmation;
  if (!confirmation || confirmation.confirmed !== true) {
    return { ok: false, errorCodes: ["OWN_TEXT_CONFIRMATION_REQUIRED"], userMessage: "Подтвердите план перед созданием аудио." };
  }
  const source = String(normalizedRequest.input && normalizedRequest.input.text || "");
  if (!source.trim()) return { ok: false, errorCodes: ["OWN_TEXT_SOURCE_EMPTY"], userMessage: "Вставьте японское сочинение." };

  const titleMode = String(confirmation.titleMode || "");
  if (titleMode !== "none" && titleMode !== "first_block") {
    return { ok: false, errorCodes: ["OWN_TEXT_TITLE_MODE_INVALID"], userMessage: "Выберите название или «Без названия»." };
  }
  const blocks = splitParagraphBlocks(source);
  if (!blocks.length) return { ok: false, errorCodes: ["OWN_TEXT_SOURCE_INVALID"], userMessage: "Не удалось разобрать сочинение." };

  let title = "";
  let titleRange = null;
  let paragraphBlocks = blocks;
  if (titleMode === "first_block") {
    if (blocks.length < 2) return { ok: false, errorCodes: ["OWN_TEXT_TITLE_BLOCK_INVALID"], userMessage: "Для названия нужен отдельный блок до текста выступления." };
    title = blocks[0].text;
    titleRange = { start: blocks[0].start, end: blocks[0].end };
    paragraphBlocks = blocks.slice(1);
  }
  if (titleMode === "none") titleRange = null;
  if (typeof confirmation.sourceRevision !== "string"
    || !/^[a-f0-9]{64}$/u.test(confirmation.sourceRevision)) {
    return { ok: false, errorCodes: ["OWN_TEXT_CONFIRMATION_REQUIRED"], userMessage: "Подтвердите план по проверенному исходнику." };
  }
  const sourceHash = CRYPTO.createHash("sha256").update(source).digest("hex");
  if (confirmation.sourceRevision !== sourceHash) return { ok: false, errorCodes: ["OWN_TEXT_SOURCE_CHANGED"], userMessage: "Исходник изменился после предпросмотра. Повторите подтверждение." };

  const paragraphs = [];
  const sentences = [];
  for (let p = 0; p < paragraphBlocks.length; p += 1) {
    const block = paragraphBlocks[p];
    const parts = splitSentences(block.text, block.start);
    if (!parts.length) return { ok: false, errorCodes: ["OWN_TEXT_BOUNDARY_AMBIGUOUS"], userMessage: "Не удалось определить границы предложений. Проверьте исходник." };
    const mapped = parts.map((part, s) => ({ id: "S" + String(sentences.length + s + 1), text: part.text, start: part.start, end: part.end }));
    sentences.push(...mapped);
    paragraphs.push({ id: "P" + String(p + 1), text: block.text, start: block.start, end: block.end, sentences: mapped });
  }
  if (titleMode === "none" && !paragraphBlocks.length) return { ok: false, errorCodes: ["OWN_TEXT_SOURCE_INVALID"], userMessage: "Не найден текст выступления." };

  const meanings = confirmation.meanings && typeof confirmation.meanings === "object" ? confirmation.meanings : {};
  for (const sentence of sentences) {
    if (typeof meanings[sentence.id] !== "string" || !meanings[sentence.id].trim()) {
      return { ok: false, errorCodes: ["OWN_TEXT_MEANING_REQUIRED"], userMessage: "Заполните смысл каждого японского предложения." };
    }
  }
  const hints = confirmation.hints && typeof confirmation.hints === "object" ? confirmation.hints : {};
  for (const paragraph of paragraphs) {
    const hint = typeof hints[paragraph.id] === "string" ? hints[paragraph.id] : "";
    const first = paragraph.sentences[0] && paragraph.sentences[0].text;
    if (!hint || hint.length >= first.length || !first.startsWith(hint)) {
      return { ok: false, errorCodes: ["OWN_TEXT_HINT_INVALID"], userMessage: "Проверьте короткую подсказку абзаца." };
    }
  }

  const step = (id, role, text, synthesisSpeed, pauseAfterMs, interaction, expectsLearnerResponse) => ({
    id, role, text, speechText: text, synthesisSpeed, pauseAfterMs: pauseAfterMs || 0,
    chunkType: "sentence", repeatCount: 1, interaction, expectsLearnerResponse
  });
  const sections = [];
  let stepIndex = 1;
  const fullRead = [];
  if (title) fullRead.push(step("own-full-" + stepIndex++, "speaker_female_ja", title, 1, 0, "listen", false));
  paragraphs.forEach((paragraph) => fullRead.push(step("own-full-" + stepIndex++, "speaker_female_ja", paragraph.text, 1, 0, "listen", false)));
  sections.push({ id: "own-full-read", type: "own_full_read", steps: fullRead });

  const drill = [];
  for (const sentence of sentences) {
    drill.push(step("own-drill-" + stepIndex++, "narrator_ru", meanings[sentence.id].trim(), 1, 0, "listen", false));
    drill.push(step("own-drill-" + stepIndex++, "speaker_female_ja", sentence.text, 0.8, 12000, "repeat", true));
    drill.push(step("own-drill-" + stepIndex++, "speaker_female_ja", sentence.text, 1, 10000, "repeat", true));
  }
  sections.push({ id: "own-sentence-drill", type: "own_sentence_drill", steps: drill });

  const recall = [];
  for (const sentence of sentences) {
    recall.push(step("own-recall-" + stepIndex++, "narrator_ru", meanings[sentence.id].trim(), 1, 12000, "answer", true));
    recall.push(step("own-recall-" + stepIndex++, "speaker_female_ja", sentence.text, 1, 0, "listen", false));
  }
  sections.push({ id: "own-self-recall", type: "own_self_recall", steps: recall });

  const paragraphRecall = [];
  for (const paragraph of paragraphs) {
    const hint = hints[paragraph.id];
    paragraphRecall.push(step("own-paragraph-" + stepIndex++, "speaker_female_ja", hint, 1, 30000, "answer", true));
    paragraphRecall.push(step("own-paragraph-" + stepIndex++, "speaker_female_ja", paragraph.text, 1, 0, "listen", false));
  }
  sections.push({ id: "own-paragraph-recall", type: "own_paragraph_recall", steps: paragraphRecall });

  const performance = [];
  if (title) {
    performance.push(step("own-performance-" + stepIndex++, "speaker_female_ja", title, 1, 90000, "answer", true));
  } else {
    performance.push({
      id: "own-performance-" + stepIndex++,
      role: "speaker_female_ja",
      text: "",
      speechText: "",
      synthesisSpeed: 1,
      pauseAfterMs: 90000,
      chunkType: "sentence",
      repeatCount: 1,
      interaction: "answer",
      expectsLearnerResponse: true,
      pausePromptLabel: "full_performance"
    });
  }
  paragraphs.forEach((paragraph) => {
    performance.push(step("own-performance-" + stepIndex++, "speaker_female_ja", paragraph.text, 1, 0, "listen", false));
  });
  sections.push({ id: "own-full-performance", type: "own_full_performance", steps: performance });

  const episode = {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: OWN_TEXT_FORMAT,
    title: title || "Собственный текст",
    topic: "own_text_memorization",
    language: "ja",
    learnerBoundary: { boundaryText: source, bannedConcepts: [], grammarFocus: null },
    speakerMap: {
      narrator_ru: "ru-RU-SvetlanaNeural",
      narrator_en: null,
      speaker_male_ja: null,
      speaker_female_ja: "ja-JP-NanamiNeural"
    },
    sections,
    generationWarnings: [],
    ownTextMemorization: {
      source,
      titleMode,
      titleRange,
      paragraphs: paragraphs.map((paragraph) => ({
        id: paragraph.id,
        text: paragraph.text,
        start: paragraph.start,
        end: paragraph.end,
        hint: hints[paragraph.id]
      })),
      sentences: sentences.map((sentence) => ({
        id: sentence.id,
        text: sentence.text,
        meaning: meanings[sentence.id].trim(),
        start: sentence.start,
        end: sentence.end
      })),
      silencePauseMs: {
        sentenceRepeatAfterSlow: 12000,
        sentenceRepeatAfterNormal: 10000,
        sentenceRecall: 12000,
        paragraphRecall: 30000,
        fullPerformance: 90000
      }
    }
  };
  return { ok: true, episode, plannedGenerationInput: normalizedRequest };
}

module.exports = {
  OWN_TEXT_FORMAT,
  compileOwnTextMemorization,
  splitParagraphBlocks,
  splitSentences
};
