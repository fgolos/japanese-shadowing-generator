"use strict";

const { buildPodcastDrillPass1Prompt } = require("./podcastDrillPass1PromptBuilder");
const { ERROR_CODES } = require("./constants");
const { detectJapaneseMetaLanguage } = require("./progressiveSentencePolicy");

/**
 * Pass 1 core dialogue/scenario generator for podcast drill.
 * Produces anchoring dialogue material and vocabulary/grammar lists.
 * Internal module not exposed at public API.
 */

function createPodcastDrillPass1Generator(env, options) {
  const adapter = (options && options.adapter) || null;
  const mode = (env && env.GENERATION_MODE) || "mock";

  function resolveExpectedLineRange(targetDurationSec) {
    const sec = Number.isFinite(Number(targetDurationSec)) ? Number(targetDurationSec) : 300;
    if (sec <= 180) {
      return { min: 6, max: 8 };
    }
    if (sec <= 300) {
      return { min: 8, max: 10 };
    }
    return { min: 10, max: 12 };
  }

  function normalizePodcastDrillPass1Input(input) {
    const source = input && typeof input === "object" ? input : {};
    const topic = String(source.topic || "").trim();
    if (!topic) {
      const error = new Error("topic is required for Pass 1 podcast drill generation");
      error.code = "PODCAST_DRILL_PASS1_INPUT_INVALID";
      throw error;
    }

    const grammarFocus = typeof source.grammarFocus === "string" ? source.grammarFocus.trim() || null : null;
    const learnerBoundaryText = typeof source.learnerBoundaryText === "string" ? source.learnerBoundaryText.trim() || null : null;
    const bannedConcepts = Array.isArray(source.bannedConcepts)
      ? source.bannedConcepts
          .map(c => (typeof c === "string" ? c.trim() : ""))
          .filter(c => c)
      : [];

    return {
      topic,
      grammarFocus,
      learnerBoundaryText,
      bannedConcepts,
      targetDurationSec: Number.isFinite(Number(source.targetDurationSec)) ? Number(source.targetDurationSec) : null
    };
  }

  function validatePass1Output(rawOutput) {
    if (!rawOutput) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT" };
    }

    let parsed;
    try {
      parsed = JSON.parse(String(rawOutput).trim());
    } catch (_error) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_JSON" };
    }

    if (!Array.isArray(parsed.lines) || parsed.lines.length < 1) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_MISSING_DIALOGUE_LINES" };
    }

    if (parsed.lines.length > 50) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_TOO_MANY_DIALOGUE_LINES" };
    }

    const seenJapanese = new Set();
    const normalizedLines = [];
    for (const line of parsed.lines) {
      if (!line || typeof line !== "object") {
        return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
      }
      const speaker = String(line.speaker || "").trim();
      const englishMeaning = String(line.englishMeaning || "").trim();
      const japaneseText = String(line.japaneseText || "").trim();

      if ((speaker !== "A" && speaker !== "B") || !englishMeaning || !japaneseText) {
        return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
      }
      if (!containsLatinLetters(englishMeaning) || containsJapaneseCharacters(englishMeaning)) {
        return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_ENGLISH_MEANING" };
      }
      if (!containsJapaneseCharacters(japaneseText) || containsLatinLetters(japaneseText)) {
        return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_JAPANESE_TEXT" };
      }

      const japaneseSentences = splitSentences(japaneseText, "ja");
      const englishSentences = splitSentences(englishMeaning, "en");
      const splitCount = Math.max(japaneseSentences.length, 1);

      for (let splitIndex = 0; splitIndex < splitCount; splitIndex += 1) {
        const splitJapanese = String(japaneseSentences[splitIndex] || japaneseSentences[japaneseSentences.length - 1] || "").trim();
        const splitEnglish = String(englishSentences[splitIndex] || englishSentences[englishSentences.length - 1] || englishMeaning).trim();

        if (!splitJapanese || !splitEnglish) {
          return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_LINE" };
        }
        if (!containsLatinLetters(splitEnglish) || containsJapaneseCharacters(splitEnglish)) {
          return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_ENGLISH_MEANING" };
        }
        if (!containsJapaneseCharacters(splitJapanese) || containsLatinLetters(splitJapanese)) {
          return { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_JAPANESE_TEXT" };
        }
        if (detectJapaneseMetaLanguage(splitJapanese)) {
          return { valid: false, errorCode: "PODCAST_DRILL_PASS1_META_LANGUAGE" };
        }
        if (seenJapanese.has(splitJapanese)) {
          return { valid: false, errorCode: "PODCAST_DRILL_PASS1_DUPLICATE_DIALOGUE_LINE" };
        }

        seenJapanese.add(splitJapanese);
        normalizedLines.push({ speaker, englishMeaning: splitEnglish, japaneseText: splitJapanese });
      }
    }

    let hasSpeakerSwitch = false;
    for (let index = 1; index < normalizedLines.length; index += 1) {
      if (normalizedLines[index - 1].speaker !== normalizedLines[index].speaker) {
        hasSpeakerSwitch = true;
        break;
      }
    }
    if (!hasSpeakerSwitch) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_NO_SPEAKER_SWITCH" };
    }

    if (endsWithQuestion(normalizedLines[normalizedLines.length - 1] && normalizedLines[normalizedLines.length - 1].japaneseText)) {
      return { valid: false, errorCode: "PODCAST_DRILL_PASS1_UNANSWERED_FINAL_QUESTION" };
    }

    return {
      valid: true,
      parsed: {
        title: String(parsed.title || "").trim() || null,
        lines: normalizedLines,
        diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics.map(d => String(d || "")).filter(d => d) : [],
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(w => String(w || "")).filter(w => w) : []
      }
    };
  }

  async function generatePass1(input) {
    const normalized = normalizePodcastDrillPass1Input(input);
    const expectedLineRange = resolveExpectedLineRange(normalized.targetDurationSec);
    const prompt = buildPodcastDrillPass1Prompt(
      normalized.topic,
      normalized.grammarFocus,
      normalized.learnerBoundaryText,
      normalized.bannedConcepts,
      normalized.targetDurationSec
    );

    let rawOutput;
    if (mode === "mock" || !adapter) {
      rawOutput = buildMockPass1Output(normalized.topic, expectedLineRange.max);
    } else {
      let lastValidation = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const result = await adapter.generatePass1({
            prompt,
            input: normalized
          });
          rawOutput = result && result.rawOutput ? String(result.rawOutput) : null;
        } catch (error) {
          return {
            ok: false,
            errorCode: error.code || ERROR_CODES.PROVIDER_ERROR,
            diagnostics: [String(error.message || "Provider error")]
          };
        }

        if (!rawOutput) {
          lastValidation = { valid: false, errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT" };
          continue;
        }

        const candidateValidation = validatePass1Output(rawOutput);
        if (candidateValidation.valid) {
          const lineCount = candidateValidation.parsed.lines.length;
          if (lineCount >= expectedLineRange.min && lineCount <= expectedLineRange.max) {
            return {
              ok: true,
              pass1Result: {
                topic: normalized.topic,
                grammarFocus: normalized.grammarFocus,
                learnerBoundary: {
                  boundaryText: normalized.learnerBoundaryText,
                  bannedConcepts: normalized.bannedConcepts
                },
                targetDurationSec: normalized.targetDurationSec,
                ...candidateValidation.parsed
              }
            };
          }
          lastValidation = { valid: false, errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT" };
        } else {
          lastValidation = candidateValidation;
        }
      }

      return {
        ok: false,
        errorCode: (lastValidation && lastValidation.errorCode) || "PODCAST_DRILL_PASS1_INVALID_JSON",
        diagnostics: [(lastValidation && lastValidation.errorCode) || "PODCAST_DRILL_PASS1_INVALID_JSON"]
      };
    }

    if (!rawOutput) {
      return {
        ok: false,
        errorCode: "PODCAST_DRILL_PASS1_EMPTY_OUTPUT",
        diagnostics: ["No output from provider"]
      };
    }

    const validation = validatePass1Output(rawOutput);
    if (!validation.valid) {
      return {
        ok: false,
        errorCode: validation.errorCode,
        diagnostics: [validation.errorCode]
      };
    }

    const lineCount = validation.parsed.lines.length;
    if (lineCount < expectedLineRange.min || lineCount > expectedLineRange.max) {
      return {
        ok: false,
        errorCode: "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT",
        diagnostics: ["PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT"]
      };
    }

    return {
      ok: true,
      pass1Result: {
        topic: normalized.topic,
        grammarFocus: normalized.grammarFocus,
        learnerBoundary: {
          boundaryText: normalized.learnerBoundaryText,
          bannedConcepts: normalized.bannedConcepts
        },
        targetDurationSec: normalized.targetDurationSec,
        ...validation.parsed
      }
    };
  }

  return {
    generatePass1,
    normalizePodcastDrillPass1Input,
    validatePass1Output
  };
}

function splitSentences(text, language) {
  const value = String(text || "").trim();
  if (!value) {
    return [];
  }

  const sentenceRegex = language === "ja"
    ? /[^。！？!?]+[。！？!?]?/gu
    : /[^.!?]+[.!?]?/g;
  const parts = [];
  for (const match of value.matchAll(sentenceRegex)) {
    const part = String(match[0] || "").trim();
    if (part) {
      parts.push(part);
    }
  }
  return parts.length > 0 ? parts : [value];
}

function endsWithQuestion(text) {
  const value = String(text || "").trim();
  if (!value) {
    return false;
  }
  return /[?？]$/.test(value) || /か。$/.test(value) || /か$/.test(value);
}

function containsJapaneseCharacters(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(String(text || ""));
}

function containsLatinLetters(text) {
  return /[A-Za-z]/.test(String(text || ""));
}

function buildMockPass1Output(topic, lineCount) {
  const resolvedCount = Number.isFinite(Number(lineCount)) ? Math.max(6, Math.round(Number(lineCount))) : 8;
  const sample = [
    { speaker: "A", englishMeaning: "Do you have plans for this weekend?", japaneseText: "今週末、何か予定ある？" },
    { speaker: "B", englishMeaning: "Yeah, I am meeting a friend in the morning.", japaneseText: "うん、朝は友だちに会う予定だよ。" },
    { speaker: "A", englishMeaning: "Nice. What will you do in the afternoon?", japaneseText: "いいね。午後は何するの？" },
    { speaker: "B", englishMeaning: "I might go to a cafe and read.", japaneseText: "カフェに行って、本を読もうかな。" },
    { speaker: "A", englishMeaning: "That sounds relaxing.", japaneseText: "それ、ゆっくりできそうだね。" },
    { speaker: "B", englishMeaning: "How about you?", japaneseText: "そっちはどう？" },
    { speaker: "A", englishMeaning: "I will clean my room, then cook dinner.", japaneseText: "私は部屋を片づけてから、夜ごはんを作るよ。" },
    { speaker: "B", englishMeaning: "Great, have a good weekend.", japaneseText: "いいね、週末楽しんで。" },
    { speaker: "A", englishMeaning: "Thanks, you too.", japaneseText: "ありがとう、そっちもね。" },
    { speaker: "B", englishMeaning: "See you next week.", japaneseText: "また来週ね。" },
    { speaker: "A", englishMeaning: "See you.", japaneseText: "またね。" },
    { speaker: "B", englishMeaning: "Bye.", japaneseText: "じゃあね。" }
  ];

  const lines = sample.slice(0, resolvedCount);
  const mockOutput = {
    title: `Dialogue Practice: ${topic}`,
    lines,
    diagnostics: ["mock_output"],
    warnings: []
  };
  return JSON.stringify(mockOutput);
}

module.exports = {
  createPodcastDrillPass1Generator
};
