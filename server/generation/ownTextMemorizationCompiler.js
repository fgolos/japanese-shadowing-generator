"use strict";

const CRYPTO = require("node:crypto");
const OWN_TEXT_FORMAT = "own_text_memorization";
const OWN_TEXT_VOICE_INSTRUCTION_REVISION = "own-text-voice-instructions-v1";
const OWN_TEXT_V2_OUTRO = "На этом занятие закончено. До следующей встречи!";
const OWN_TEXT_VOICE_INSTRUCTIONS = {
  own_full_read: "Сначала послушай весь текст.",
  own_sentence_drill: "Теперь повторяй каждое предложение: сначала медленно, затем в обычном темпе.",
  own_self_recall: "Услышав русский смысл, вспомни предложение по-японски. Затем проверь себя.",
  own_paragraph_recall: "По началу абзаца попробуй произнести его целиком. Затем послушай оригинал.",
  own_full_performance: "А теперь произнеси весь текст по памяти. После паузы послушай оригинал."
};
const MAX_OWN_TEXT_SOURCE_LENGTH = 20000;
const { AUDIO_ASSEMBLY_LIMITS, FIXED_WAV_PCM_FORMAT } = require("./audioFormat");
const { estimatePlaybackStepsDurationMs, estimateStepSpeechMs } = require("./episodeDurationBudgeter");
const {
  OWN_TEXT_ADAPTIVE_PAUSE_REVISION,
  OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION,
  SAMPLE_RATE,
  buildAdaptivePauseEntry,
  buildAdaptivePauseEntryV2
} = require("./ownTextAdaptivePausePolicy");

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
  const quoteStack = [];
  const quotePairs = new Map([
    ["「", "」"],
    ["『", "』"],
    ["“", "”"]
  ]);
  const closingQuotes = new Set(quotePairs.values());
  let straightQuoteOpen = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quotePairs.has(character)) {
      quoteStack.push(quotePairs.get(character));
    } else if (closingQuotes.has(character)) {
      if (quoteStack[quoteStack.length - 1] !== character) {
        return { sentences: [], error: "mismatched_quote" };
      }
      quoteStack.pop();
    } else if (character === "\"") {
      straightQuoteOpen = !straightQuoteOpen;
    }

    if (quoteStack.length === 0 && !straightQuoteOpen && /[。！？]/u.test(character)) {
      let end = index + 1;
      if (character === "！" || character === "？") {
        while (end < text.length && /[！？]/u.test(text[end])) end += 1;
      }
      let sentenceStart = start;
      let sentenceEnd = end;
      while (sentenceStart < sentenceEnd && /\s/u.test(text[sentenceStart])) sentenceStart += 1;
      while (sentenceEnd > sentenceStart && /\s/u.test(text[sentenceEnd - 1])) sentenceEnd -= 1;
      if (sentenceStart < sentenceEnd) {
        sentences.push({
          text: text.slice(sentenceStart, sentenceEnd),
          start: baseStart + sentenceStart,
          end: baseStart + sentenceEnd
        });
      }
      start = end;
      index = end - 1;
    }
  }
  if (quoteStack.length > 0 || straightQuoteOpen) {
    return { sentences: [], error: "unclosed_quote" };
  }
  const tail = text.slice(start);
  if (tail.trim()) return { sentences: [], error: "unfinished_tail" };
  return sentences.length ? { sentences, error: null } : { sentences: [], error: "no_sentence_boundary" };
}

function sortedStringEntries(value) {
  return Object.keys(value || {}).sort().map((key) => [key, value[key]]);
}

function buildOwnTextPlanRevision(snapshot) {
  const canonicalSnapshot = [
    String(snapshot.source || ""),
    String(snapshot.titleMode || ""),
    String(snapshot.title || ""),
    sortedStringEntries(snapshot.meanings),
    sortedStringEntries(snapshot.hints)
  ];
  return CRYPTO.createHash("sha256").update(JSON.stringify(canonicalSnapshot)).digest("hex");
}

function failure(errorCode, userMessage) {
  return { ok: false, errorCodes: [errorCode], userMessage };
}

function compileOwnTextMemorization(normalizedRequest, options) {
  const cfg = options && typeof options === "object" ? options : {};
  const includeVoiceInstructions = cfg.legacyPlan !== true;
  const includeAdaptivePauses = includeVoiceInstructions && cfg.fixedPausePolicy !== true;
  const suppliedPausePolicy = cfg.pausePolicyData;
  const pausePolicyRevision = suppliedPausePolicy
    ? suppliedPausePolicy.version
    : OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION;
  if (includeAdaptivePauses && suppliedPausePolicy
    && (![OWN_TEXT_ADAPTIVE_PAUSE_REVISION, OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION].includes(suppliedPausePolicy.version)
      || !["estimated", "measured"].includes(suppliedPausePolicy.basis)
      || !Array.isArray(suppliedPausePolicy.entries))) {
    return failure("OWN_TEXT_PAUSE_POLICY_INVALID", "План адаптивных пауз повреждён. Создайте новый эпизод.");
  }
  const pausePolicyBasis = suppliedPausePolicy ? suppliedPausePolicy.basis : "estimated";
  const suppliedPauseEntries = new Map();
  for (const entry of (suppliedPausePolicy && suppliedPausePolicy.entries) || []) {
    if (!entry || typeof entry.pauseStepId !== "string" || suppliedPauseEntries.has(entry.pauseStepId)) {
      return failure("OWN_TEXT_PAUSE_POLICY_INVALID", "План адаптивных пауз содержит повторные или неверные шаги.");
    }
    suppliedPauseEntries.set(entry.pauseStepId, entry);
  }
  const confirmation = normalizedRequest && normalizedRequest.ownTextConfirmation;
  if (!confirmation || confirmation.confirmed !== true) {
    return { ok: false, errorCodes: ["OWN_TEXT_CONFIRMATION_REQUIRED"], userMessage: "Подтвердите план перед созданием аудио." };
  }
  const allowedConfirmationKeys = new Set(["confirmed", "titleMode", "title", "meanings", "hints", "sourceRevision"]);
  if (Object.keys(confirmation).some((key) => !allowedConfirmationKeys.has(key))) {
    return failure("OWN_TEXT_CONFIRMATION_INVALID", "План содержит неизвестные поля. Откройте предпросмотр и подтвердите его заново.");
  }
  const input = normalizedRequest.input && typeof normalizedRequest.input === "object"
    ? normalizedRequest.input
    : {};
  const source = typeof input.text === "string" ? input.text : "";
  if (!source.trim()) return { ok: false, errorCodes: ["OWN_TEXT_SOURCE_EMPTY"], userMessage: "Вставьте японское сочинение." };
  if (source.length > MAX_OWN_TEXT_SOURCE_LENGTH) {
    return failure("OWN_TEXT_SOURCE_INVALID", "Сократите японский текст до 20 000 символов.");
  }
  if ((Array.isArray(input.images) && input.images.length > 0)
    || normalizedRequest.mixedReview
    || normalizedRequest.studySelection) {
    return failure("OWN_TEXT_INPUT_FIELDS_INCOMPATIBLE", "Для заучивания используйте только японский текст, без картинок и учебных тем.");
  }

  const submittedRevision = confirmation.sourceRevision;
  if (typeof submittedRevision !== "string" || !/^[a-f0-9]{64}$/u.test(submittedRevision)) {
    return failure("OWN_TEXT_CONFIRMATION_REQUIRED", "Подтвердите план по проверенному исходнику.");
  }
  const currentRevision = buildOwnTextPlanRevision({
    source,
    titleMode: confirmation.titleMode,
    title: confirmation.title,
    meanings: confirmation.meanings,
    hints: confirmation.hints
  });
  if (submittedRevision !== currentRevision) {
    return failure("OWN_TEXT_SOURCE_CHANGED", "Исходник или подтверждённый план изменился. Проверьте и подтвердите его заново.");
  }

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
  if (typeof confirmation.title !== "string" || confirmation.title !== title) {
    return failure("OWN_TEXT_TITLE_CHANGED", "Название изменилось после проверки плана. Откройте предпросмотр и подтвердите его заново.");
  }

  const paragraphs = [];
  const sentences = [];
  for (let p = 0; p < paragraphBlocks.length; p += 1) {
    const block = paragraphBlocks[p];
    const parsed = splitSentences(block.text, block.start);
    if (parsed.error) {
      const message = parsed.error === "unclosed_quote" || parsed.error === "mismatched_quote"
        ? "В исходнике не совпадают кавычки. Исправьте текст и проверьте границы предложений."
        : "В каждом абзаце закончите предложения знаком 。, ！ или ？ перед созданием аудио.";
      return failure("OWN_TEXT_BOUNDARY_AMBIGUOUS", message);
    }
    const mapped = parsed.sentences.map((part, s) => ({ id: "S" + String(sentences.length + s + 1), text: part.text, start: part.start, end: part.end }));
    sentences.push(...mapped);
    paragraphs.push({ id: "P" + String(p + 1), text: block.text, start: block.start, end: block.end, sentences: mapped });
  }
  if (titleMode === "none" && !paragraphBlocks.length) return { ok: false, errorCodes: ["OWN_TEXT_SOURCE_INVALID"], userMessage: "Не найден текст выступления." };

  const meanings = confirmation.meanings && typeof confirmation.meanings === "object" ? confirmation.meanings : {};
  const expectedMeaningKeys = sentences.map((sentence) => sentence.id).sort();
  if (JSON.stringify(Object.keys(meanings).sort()) !== JSON.stringify(expectedMeaningKeys)
    || Object.values(meanings).some((meaning) => typeof meaning !== "string")) {
    return failure("OWN_TEXT_MEANING_KEYS_INVALID", "Проверьте, что русские смыслы заполнены ровно для всех предложений.");
  }
  for (const sentence of sentences) {
    if (typeof meanings[sentence.id] !== "string" || !meanings[sentence.id].trim()) {
      return { ok: false, errorCodes: ["OWN_TEXT_MEANING_REQUIRED"], userMessage: "Заполните смысл каждого японского предложения." };
    }
  }
  const hints = confirmation.hints && typeof confirmation.hints === "object" ? confirmation.hints : {};
  const expectedHintKeys = paragraphs.map((paragraph) => paragraph.id).sort();
  if (JSON.stringify(Object.keys(hints).sort()) !== JSON.stringify(expectedHintKeys)
    || Object.values(hints).some((hint) => typeof hint !== "string")) {
    return failure("OWN_TEXT_HINT_KEYS_INVALID", "Проверьте, что для каждого абзаца задана одна точная подсказка.");
  }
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
  const adaptivePauseEntries = [];
  const resolveAdaptivePause = (pauseStepId, referenceSteps, formula) => {
    const references = Array.isArray(referenceSteps) ? referenceSteps : [referenceSteps];
    if (pausePolicyRevision === OWN_TEXT_ADAPTIVE_PAUSE_REVISION) {
      const supplied = suppliedPauseEntries.get(pauseStepId);
      if (references.length !== 1 || !references[0]) return null;
      const referenceStep = references[0];
      const entryInput = {
        pauseStepId,
        referenceStepId: referenceStep.id,
        formula,
        basis: pausePolicyBasis
      };
      if (pausePolicyBasis === "measured") {
        if (!supplied || supplied.referenceStepId !== referenceStep.id
          || !Number.isInteger(supplied.referenceSpeechSamples) || supplied.referenceSpeechSamples <= 0
          || supplied.sampleRate !== SAMPLE_RATE) {
          return null;
        }
        entryInput.referenceSpeechSamples = supplied.referenceSpeechSamples;
        entryInput.sampleRate = supplied.sampleRate;
      } else {
        entryInput.referenceSpeechDurationMs = estimateStepSpeechMs(referenceStep);
      }
      const entry = buildAdaptivePauseEntry(entryInput);
      adaptivePauseEntries.push(entry);
      return entry.pauseAfterMs;
    }

    if (!references.length) return null;
    const supplied = suppliedPauseEntries.get(pauseStepId);
    let measuredReferences;
    if (pausePolicyBasis === "measured") {
      const suppliedReferences = supplied && supplied.references;
      if (!supplied || supplied.formula !== formula || !Array.isArray(suppliedReferences)
        || suppliedReferences.length !== references.length
        || suppliedReferences.some((item, index) => !item
          || item.referenceStepId !== references[index].id
          || !Number.isInteger(item.referenceSpeechSamples)
          || item.referenceSpeechSamples <= 0
          || item.sampleRate !== SAMPLE_RATE)) {
        return null;
      }
      measuredReferences = suppliedReferences;
    } else {
      measuredReferences = references.map((referenceStep) => ({
        referenceStepId: referenceStep.id,
        referenceSpeechDurationMs: estimateStepSpeechMs(referenceStep)
      }));
    }
    const entry = buildAdaptivePauseEntryV2({
      pauseStepId,
      formula,
      basis: pausePolicyBasis,
      references: measuredReferences
    });
    adaptivePauseEntries.push(entry);
    return entry.pauseAfterMs;
  };
  let stepIndex = 1;
  const fullRead = [];
  if (includeVoiceInstructions) {
    fullRead.push(step("own-instruction-full-read-" + stepIndex++, "narrator_ru", OWN_TEXT_VOICE_INSTRUCTIONS.own_full_read, 1, 0, "listen", false));
  }
  if (title) fullRead.push(step("own-full-" + stepIndex++, "speaker_female_ja", title, 1, 0, "listen", false));
  paragraphs.forEach((paragraph) => fullRead.push(step("own-full-" + stepIndex++, "speaker_female_ja", paragraph.text, 1, 0, "listen", false)));
  sections.push({ id: "own-full-read", type: "own_full_read", steps: fullRead });

  const drill = [];
  if (includeVoiceInstructions) {
    drill.push(step("own-instruction-sentence-drill-" + stepIndex++, "narrator_ru", OWN_TEXT_VOICE_INSTRUCTIONS.own_sentence_drill, 1, 0, "listen", false));
  }
  for (const sentence of sentences) {
    drill.push(step("own-drill-" + stepIndex++, "narrator_ru", meanings[sentence.id].trim(), 1, 0, "listen", false));
    const slowStepId = "own-drill-" + stepIndex++;
    const slowStep = step(slowStepId, "speaker_female_ja", sentence.text, 0.8, 12000, "repeat", true);
    const normalStepId = "own-drill-" + stepIndex;
    const normalStep = step(normalStepId, "speaker_female_ja", sentence.text, 1, 10000, "repeat", true);
    if (includeAdaptivePauses) {
      const referenceStep = pausePolicyRevision === OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION
        ? normalStep
        : slowStep;
      const pauseAfterMs = resolveAdaptivePause(slowStepId, [referenceStep], "slow_repeat");
      if (pauseAfterMs === null) return failure("OWN_TEXT_PAUSE_POLICY_INVALID", "Не удалось рассчитать адаптивную паузу для медленного повтора.");
      slowStep.pauseAfterMs = pauseAfterMs;
    }
    drill.push(slowStep);
    stepIndex += 1;
    if (includeAdaptivePauses) {
      const pauseAfterMs = resolveAdaptivePause(normalStepId, [normalStep], "normal_repeat");
      if (pauseAfterMs === null) return failure("OWN_TEXT_PAUSE_POLICY_INVALID", "Не удалось рассчитать адаптивную паузу для обычного повтора.");
      normalStep.pauseAfterMs = pauseAfterMs;
    }
    drill.push(normalStep);
  }
  sections.push({ id: "own-sentence-drill", type: "own_sentence_drill", steps: drill });

  const recall = [];
  if (includeVoiceInstructions) {
    recall.push(step("own-instruction-self-recall-" + stepIndex++, "narrator_ru", OWN_TEXT_VOICE_INSTRUCTIONS.own_self_recall, 1, 0, "listen", false));
  }
  for (const sentence of sentences) {
    const meaningStepId = "own-recall-" + stepIndex++;
    const answerStepId = "own-recall-" + stepIndex++;
    const answerStep = step(answerStepId, "speaker_female_ja", sentence.text, 1, 0, "listen", false);
    const meaningStep = step(meaningStepId, "narrator_ru", meanings[sentence.id].trim(), 1, 12000, "answer", true);
    if (includeAdaptivePauses) {
      const pauseAfterMs = resolveAdaptivePause(meaningStepId, [answerStep], "meaning_recall");
      if (pauseAfterMs === null) return failure("OWN_TEXT_PAUSE_POLICY_INVALID", "Не удалось рассчитать паузу для вспоминания по русскому смыслу.");
      meaningStep.pauseAfterMs = pauseAfterMs;
    }
    recall.push(meaningStep, answerStep);
  }
  sections.push({ id: "own-self-recall", type: "own_self_recall", steps: recall });

  const paragraphRecall = [];
  if (includeVoiceInstructions) {
    paragraphRecall.push(step("own-instruction-paragraph-recall-" + stepIndex++, "narrator_ru", OWN_TEXT_VOICE_INSTRUCTIONS.own_paragraph_recall, 1, 0, "listen", false));
  }
  for (const paragraph of paragraphs) {
    const hint = hints[paragraph.id];
    const hintStep = step("own-paragraph-" + stepIndex++, "speaker_female_ja", hint, 1, 30000, "answer", true);
    const answerStep = step("own-paragraph-" + stepIndex++, "speaker_female_ja", paragraph.text, 1, 0, "listen", false);
    if (includeAdaptivePauses && pausePolicyRevision === OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION) {
      const pauseAfterMs = resolveAdaptivePause(hintStep.id, [answerStep], "paragraph_recall");
      if (pauseAfterMs === null) return failure("OWN_TEXT_PAUSE_POLICY_INVALID", "Не удалось рассчитать паузу для вспоминания абзаца.");
      hintStep.pauseAfterMs = pauseAfterMs;
    }
    paragraphRecall.push(hintStep, answerStep);
  }
  sections.push({ id: "own-paragraph-recall", type: "own_paragraph_recall", steps: paragraphRecall });

  const performance = [];
  if (includeVoiceInstructions) {
    performance.push(step("own-instruction-full-performance-" + stepIndex++, "narrator_ru", OWN_TEXT_VOICE_INSTRUCTIONS.own_full_performance, 1, 0, "listen", false));
  }
  let performanceWindowStep;
  if (title) {
    performanceWindowStep = step("own-performance-" + stepIndex++, "speaker_female_ja", title, 1, 90000, "answer", true);
    performanceWindowStep.pausePromptLabel = "full_performance";
    performance.push(performanceWindowStep);
  } else {
    performanceWindowStep = {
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
    };
    performance.push(performanceWindowStep);
  }
  const performanceParagraphSteps = paragraphs.map((paragraph) =>
    step("own-performance-" + stepIndex++, "speaker_female_ja", paragraph.text, 1, 0, "listen", false));
  if (includeAdaptivePauses && pausePolicyRevision === OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION) {
    const referenceSteps = [...(title ? [performanceWindowStep] : []), ...performanceParagraphSteps];
    const pauseAfterMs = resolveAdaptivePause(performanceWindowStep.id, referenceSteps, "full_performance");
    if (pauseAfterMs === null) return failure("OWN_TEXT_PAUSE_POLICY_INVALID", "Не удалось рассчитать паузу для полного выступления.");
    performanceWindowStep.pauseAfterMs = pauseAfterMs;
  }
  performance.push(...performanceParagraphSteps);
  if (includeAdaptivePauses && pausePolicyRevision === OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION) {
    performance.push(step("own-performance-" + stepIndex++, "narrator_ru", OWN_TEXT_V2_OUTRO, 1, 0, "listen", false));
  }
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
      title,
      sourceRevision: confirmation.sourceRevision,
      ...(includeVoiceInstructions ? { voiceInstructionRevision: OWN_TEXT_VOICE_INSTRUCTION_REVISION } : {}),
      ...(includeAdaptivePauses ? {
        pausePolicy: {
          version: pausePolicyRevision,
          basis: pausePolicyBasis,
          entries: adaptivePauseEntries
        }
      } : {}),
      titleRange,
      paragraphs: paragraphs.map((paragraph) => ({
        id: paragraph.id,
        text: paragraph.text,
        start: paragraph.start,
        end: paragraph.end,
        hint: hints[paragraph.id]
      })),
      confirmedMeanings: Object.assign({}, meanings),
      sentences: sentences.map((sentence) => ({
        id: sentence.id,
        text: sentence.text,
        meaning: meanings[sentence.id].trim(),
        start: sentence.start,
        end: sentence.end
      })),
      ...(includeAdaptivePauses && pausePolicyRevision === OWN_TEXT_ADAPTIVE_PAUSE_V2_REVISION
        ? {}
        : {
          silencePauseMs: includeAdaptivePauses
            ? { paragraphRecall: 30000, fullPerformance: 90000 }
            : {
              sentenceRepeatAfterSlow: 12000,
              sentenceRepeatAfterNormal: 10000,
              sentenceRecall: 12000,
              paragraphRecall: 30000,
              fullPerformance: 90000
            }
        })
    }
  };
  const plannedSteps = sections.flatMap((section) => section.steps);
  const estimatedDurationMs = estimatePlaybackStepsDurationMs(plannedSteps);
  const maxDurationMs = (AUDIO_ASSEMBLY_LIMITS.MAX_ASSEMBLED_SAMPLES * 1000) / FIXED_WAV_PCM_FORMAT.sampleRate;
  if (plannedSteps.length > AUDIO_ASSEMBLY_LIMITS.MAX_PLAYBACK_INSTANCES
    || (pausePolicyBasis !== "measured" && estimatedDurationMs > maxDurationMs)) {
    return failure("OWN_TEXT_EPISODE_TOO_LONG", "Этот план превышает допустимую длину аудио. Сократите текст или число предложений перед созданием.");
  }

  return { ok: true, episode, plannedGenerationInput: normalizedRequest };
}

module.exports = {
  OWN_TEXT_FORMAT,
  OWN_TEXT_VOICE_INSTRUCTION_REVISION,
  OWN_TEXT_VOICE_INSTRUCTIONS,
  OWN_TEXT_V2_OUTRO,
  MAX_OWN_TEXT_SOURCE_LENGTH,
  compileOwnTextMemorization,
  buildOwnTextPlanRevision,
  splitParagraphBlocks,
  splitSentences
};
