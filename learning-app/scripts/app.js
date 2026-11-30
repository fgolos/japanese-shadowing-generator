"use strict";

(function (globalScope) {
  // Russian wording for formats and failures; a plain script in the page, a module under Node.
  const RuMessages = globalScope.RuMessages || require("./ru-messages.js");
  const ruPlural = RuMessages.ruPlural;
  const describePracticeFormatRu = RuMessages.describePracticeFormat;

  // The transcript's pure parts (safe furigana, badges, timing lookups, DOM and highlight) are shared with the
  // Learning App's player: scripts/transcript-core.js.
  const TranscriptCore = globalScope.TranscriptCore || require("./transcript-core.js");
  const {
    buildTranscriptRoleBadge,
    buildTranscriptRepeatBadge,
    renderSafeRubyText,
    buildRepeatProgressBySource,
    buildTranscriptDebugEntries
  } = TranscriptCore;

  const PRACTICE_FORMATS = Object.freeze({
    AUTO: "auto",
    TRANSFORMATION_DRILL: "transformation_drill",
    PROGRESSIVE_SENTENCE_DRILL: "progressive_sentence_drill",
    DIALOGUE_PRACTICE: "dialogue_practice",
    VOCABULARY_DRILL: "vocabulary_drill",
    GUIDED_GRAMMAR_LESSON: "guided_grammar_lesson",
    ACTIVE_PRODUCTION_DRILL: "active_production_drill",
    OWN_TEXT_MEMORIZATION: "own_text_memorization"
  });

  const REFERENCE_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
  const REFERENCE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
  // How many images the create form holds and how large they may be together.
  // These match the AI planner's default input limits (6 images, 20 MiB), which
  // reject a larger request outright. Anything that does not fit is reported to
  // the user, never dropped silently.
  const REFERENCE_IMAGE_MAX_COUNT = 6;
  const REFERENCE_IMAGE_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
  // Issue #82: the form no longer offers a practice-length choice. The request
  // omits practiceLength entirely and the server creates every new episode with
  // the "long" content volume. These labels only describe a saved old length in
  // the reuse notice.
  const PRACTICE_LENGTH_LABELS_RU = Object.freeze({ short: "Короткое", normal: "Обычное", long: "Длинное" });

  function resolveResponseKind(normalizedResponse) {
    const kind = normalizedResponse && typeof normalizedResponse.responseKind === "string"
      ? normalizedResponse.responseKind.trim()
      : "";
    return kind || "legacy_lesson";
  }

  // Universal episode request builder for POST /api/generate-episode.
  // Produces the canonical universal request: free-form text plus the browser's
  // images in the order shown and an explicit-or-Auto practice format. The form
  // sends no practiceLength: the server generates every new episode with the
  // "long" content volume (issue #82). Episode runtime is an observational
  // consequence, not a target. No content-source category and no client-side Auto
  // resolution are involved.
  function buildUniversalEpisodeRequestPayload(options) {
    const cfg = options && typeof options === "object" ? options : {};
    const practiceFormat = String(cfg.practiceFormat || PRACTICE_FORMATS.AUTO).trim() || PRACTICE_FORMATS.AUTO;
    const rawText = String(cfg.text || "");
    const trimmedText = practiceFormat === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION
      ? rawText
      : rawText.trim();

    const images = [];
    for (const image of practiceFormat === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION
      ? []
      : (Array.isArray(cfg.images) ? cfg.images : [])) {
      if (!image || typeof image !== "object") {
        continue;
      }
      const mimeType = String(image.mimeType || "").trim().toLowerCase();
      const dataUrl = String(image.dataUrl || "").trim();
      if (mimeType && dataUrl) {
        images.push({ mimeType, dataUrl });
      }
    }

    const payload = {
      input: {
        text: trimmedText,
        images
      },
      practiceFormat
    };
    if (cfg.ownTextConfirmation && typeof cfg.ownTextConfirmation === "object") {
      payload.ownTextConfirmation = {
        confirmed: true,
        titleMode: String(cfg.ownTextConfirmation.titleMode || ""),
        title: String(cfg.ownTextConfirmation.title || ""),
        meanings: Object.assign({}, cfg.ownTextConfirmation.meanings || {}),
        hints: Object.assign({}, cfg.ownTextConfirmation.hints || {}),
        ...(typeof cfg.ownTextConfirmation.sourceRevision === "string"
          ? { sourceRevision: cfg.ownTextConfirmation.sourceRevision }
          : {})
      };
    }

    // The explicit Mixed Review intent (catalog topic ids only). It only applies to an
    // Active Production Drill, so it is never sent with any other format.
    const mixed = cfg.mixedReview && typeof cfg.mixedReview === "object" ? cfg.mixedReview : null;
    if (mixed && practiceFormat === PRACTICE_FORMATS.ACTIVE_PRODUCTION_DRILL
      && Array.isArray(mixed.currentTopicIds) && Array.isArray(mixed.reviewTopicIds)) {
      payload.mixedReview = {
        currentTopicIds: mixed.currentTopicIds.slice(),
        reviewTopicIds: mixed.reviewTopicIds.slice()
      };
    }

    // The explicit library tags of an ordinary current-lesson request (catalog ids). A
    // Mixed Review carries its own ids, so the two are never sent together.
    const study = cfg.studySelection && typeof cfg.studySelection === "object" ? cfg.studySelection : null;
    if (study && practiceFormat !== PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION
      && !payload.mixedReview && Number.isInteger(study.lessonNumber) && Array.isArray(study.topicIds)) {
      payload.studySelection = {
        lessonNumber: study.lessonNumber,
        topicIds: study.topicIds.slice()
      };
    }

    return payload;
  }

  // Browser readiness for the universal request: at least non-empty trimmed text
  // OR at least one valid image. No source category and no format inference.
  function isUniversalEpisodeRequestReady(input) {
    const source = input && typeof input === "object" ? input : {};
    if (Boolean(source.isGenerating)) {
      return false;
    }
    const hasText = Boolean(String(source.text || "").trim());
    const hasImage = Boolean(source.hasImage);
    return hasText || hasImage;
  }

  function splitJapaneseSentences(block) {
    const text = String(block || "");
    return splitJapaneseSentencesWithRanges(text, 0).sentences.map(function (sentence) {
      return sentence.text;
    });
  }

  function splitJapaneseSentencesWithRanges(text, baseStart) {
    const source = String(text || "");
    const sentences = [];
    const warnings = [];
    const quoteClosers = [];
    const openingQuotes = { "「": "」", "『": "』", "“": "”" };
    const closingQuotes = new Set(["」", "』", "”"]);
    let straightQuoteOpen = false;
    const boundaryErrors = [];
    let segmentStart = 0;
    let quotedPunctuationWarned = false;
    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (Object.prototype.hasOwnProperty.call(openingQuotes, char)) {
        quoteClosers.push(openingQuotes[char]);
      } else if (closingQuotes.has(char)) {
        if (quoteClosers[quoteClosers.length - 1] !== char) {
          boundaryErrors.push("В исходнике не совпадают кавычки.");
        } else {
          quoteClosers.pop();
        }
      } else if (char === "\"") {
        straightQuoteOpen = !straightQuoteOpen;
      }

      if (quoteClosers.length > 0 || straightQuoteOpen) {
        if (!quotedPunctuationWarned && (char === "。" || char === "！" || char === "？")) {
          warnings.push("Знаки конца предложения внутри кавычек требуют ручной проверки границы.");
          quotedPunctuationWarned = true;
        }
        continue;
      }

      if (char === "。" || char === "！" || char === "？") {
        let end = index + 1;
        if (char === "！" || char === "？") {
          let runEnd = end;
          while (runEnd < source.length && (source[runEnd] === "！" || source[runEnd] === "？")) {
            runEnd += 1;
          }
          if (runEnd > end) {
            warnings.push("Повторные знаки !/？ требуют ручной проверки границы предложения.");
            end = runEnd;
            index = runEnd - 1;
          } else {
            warnings.push("Знак ! или ？ использован как граница предложения. Проверьте разбиение.");
          }
        }
        if (segmentStart < end) {
          let sentenceStart = segmentStart;
          let sentenceEnd = end;
          while (sentenceStart < sentenceEnd && /\s/u.test(source[sentenceStart])) {
            sentenceStart += 1;
          }
          while (sentenceEnd > sentenceStart && /\s/u.test(source[sentenceEnd - 1])) {
            sentenceEnd -= 1;
          }
          if (sentenceStart < sentenceEnd) {
            sentences.push({
              text: source.slice(sentenceStart, sentenceEnd),
              start: baseStart + sentenceStart,
              end: baseStart + sentenceEnd
            });
          }
        }
        segmentStart = end;
      }
    }

    if (segmentStart < source.length) {
      let tailStartInSource = segmentStart;
      let tailEndInSource = source.length;
      while (tailStartInSource < tailEndInSource && /\s/u.test(source[tailStartInSource])) {
        tailStartInSource += 1;
      }
      while (tailEndInSource > tailStartInSource && /\s/u.test(source[tailEndInSource - 1])) {
        tailEndInSource -= 1;
      }
      if (tailStartInSource < tailEndInSource) {
        sentences.push({
          text: source.slice(tailStartInSource, tailEndInSource),
          start: baseStart + tailStartInSource,
          end: baseStart + tailEndInSource
        });
        warnings.push("В конце абзаца есть незавершённый хвост без знака 。,！ или ？. Проверьте границу.");
        boundaryErrors.push("В конце абзаца есть незавершённое предложение без знака 。, ！ или ？.");
      }
    }
    if (quoteClosers.length > 0 || straightQuoteOpen) {
      boundaryErrors.push("В исходнике осталась незакрытая кавычка.");
    }
    return { sentences: sentences, warnings: warnings, boundaryErrors: boundaryErrors };
  }

  function buildOwnTextMemorizationPreview(sourceText, options) {
    const original = String(sourceText || "");
    const cfg = options && typeof options === "object" ? options : {};
    const blocks = [];
    const lines = [];
    let blockStart = 0;
    let index = 0;
    while (index < original.length) {
      if (original[index] === "\r" || original[index] === "\n") {
        lines.push({ start: blockStart, end: index, text: original.slice(blockStart, index) });
        if (original[index] === "\r" && original[index + 1] === "\n") {
          index += 2;
        } else {
          index += 1;
        }
        blockStart = index;
      } else {
        index += 1;
      }
    }
    lines.push({ start: blockStart, end: original.length, text: original.slice(blockStart, original.length) });

    blockStart = 0;
    let lineIndex = 0;
    while (lineIndex < lines.length) {
      if (!lines[lineIndex].text.trim()) {
        if (blockStart < lines[lineIndex].start) {
          blocks.push({ start: blockStart, end: lines[lineIndex].start });
        }
        while (lineIndex < lines.length && !lines[lineIndex].text.trim()) {
          lineIndex += 1;
        }
        blockStart = lineIndex < lines.length ? lines[lineIndex].start : original.length;
      } else {
        lineIndex += 1;
      }
    }
    if (blockStart < original.length) {
      blocks.push({ start: blockStart, end: original.length });
    }
    const trimmedBlocks = blocks.map(function (block) {
      let start = block.start;
      let end = block.end;
      while (start < end && /\s/u.test(original[start])) {
        start += 1;
      }
      while (end > start && /\s/u.test(original[end - 1])) {
        end -= 1;
      }
      return { start: start, end: end, text: original.slice(start, end) };
    }).filter(function (block) {
      return block.text.trim();
    });

    const firstNonSeparatorBlock = trimmedBlocks.length ? trimmedBlocks[0] : null;
    const titleCandidate = firstNonSeparatorBlock && trimmedBlocks.length > 1
      && !/[。！？]/u.test(firstNonSeparatorBlock.text)
      && firstNonSeparatorBlock.text.length <= 30
      ? firstNonSeparatorBlock
      : null;
    let title = "";
    let titleRange = null;
    let paragraphBlocks = trimmedBlocks.slice();
    if (cfg.titleMode === "first_block" && firstNonSeparatorBlock && paragraphBlocks.length > 1) {
      title = firstNonSeparatorBlock.text;
      titleRange = { start: firstNonSeparatorBlock.start, end: firstNonSeparatorBlock.end };
      paragraphBlocks = paragraphBlocks.slice(1);
    }

    let sentencesSeen = 0;
    const warnings = [];
    const boundaryErrors = [];
    const paragraphs = paragraphBlocks.map(function (block, paragraphIndex) {
      const split = splitJapaneseSentencesWithRanges(block.text, block.start);
      boundaryErrors.push(...split.boundaryErrors.map(function (error) {
        return "P" + String(paragraphIndex + 1) + ": " + error;
      }));
      warnings.push(...split.warnings.map(function (warning) {
        return paragraphIndex < 0 ? warning : "P" + String(paragraphIndex + 1) + ": " + warning;
      }));
      const sentences = split.sentences.map(function (sentence) {
        sentencesSeen += 1;
        return { id: "S" + String(sentencesSeen), text: sentence.text, start: sentence.start, end: sentence.end };
      });
      return { id: "P" + String(paragraphIndex + 1), text: block.text, start: block.start, end: block.end, sentences: sentences };
    });
    const sentences = paragraphs.reduce(function (all, paragraph) {
      return all.concat(paragraph.sentences);
    }, []);

    if (!title && original.trim() && cfg.titleMode !== "none") {
      if (cfg.titleMode === "first_block") {
        warnings.push("Для названия нужен отдельный первый блок и текст выступления после него. Проверьте границы или выберите «Без названия».");
      } else {
        warnings.push(titleCandidate
          ? "Первый блок похож на название, но выбор не подтверждён. Назначьте его или выберите «Без названия»."
          : "Название не выбрано. При необходимости назначьте первый блок вручную или выберите «Без названия».");
      }
    }
    if (paragraphBlocks.length < 2 && original.trim()) {
      warnings.push("Границы абзацев не обозначены пустыми строками. Проверьте, нужно ли разделить текст на абзацы.");
    }
    for (const paragraph of paragraphs) {
      if (paragraph.sentences.length === 0) {
        warnings.push("В " + paragraph.id + " не найдено предложение с границей 。, ！ или ？. Проверьте разбиение.");
      }
    }

    const hintOverrides = cfg.hints && typeof cfg.hints === "object" ? cfg.hints : {};
    const meaningOverrides = cfg.meanings && typeof cfg.meanings === "object" ? cfg.meanings : {};
    paragraphs.forEach(function (paragraph, index) {
      const firstSentence = paragraph.sentences.length ? paragraph.sentences[0].text : paragraph.text;
      const suggestedLength = firstSentence.length > 1
        ? Math.min(10, Math.max(1, Math.ceil(firstSentence.length / 2)))
        : 0;
      const suggested = suggestedLength > 0
        ? firstSentence.slice(0, suggestedLength)
        : "";
      const hint = typeof hintOverrides[paragraph.id] === "string"
        ? hintOverrides[paragraph.id]
        : suggested;
      const verified = isValidOwnTextHint(paragraph, hint);
      paragraph.hint = hint;
      paragraph.hintVerified = verified;
      if (!verified) {
        warnings.push(paragraph.id + ": подсказка должна быть точным непустым префиксом, короче первого предложения.");
      }
    });

    const countJapaneseCharacters = function (text) {
      const matches = String(text || "").match(/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g);
      return matches ? matches.length : 0;
    };
    const estimateSpeechMs = function (text, speed) {
      const value = String(text || "").trim();
      if (!value) return 0;
      const japaneseCount = countJapaneseCharacters(value);
      const base = japaneseCount > 0 ? 350 + japaneseCount * 140 : 350 + value.length * 55;
      return base / speed;
    };
    const estimateResponseWindowMs = function (text, speed, multiplier, allowanceMs, minimumMs) {
      const rawMs = Math.max(minimumMs, multiplier * estimateSpeechMs(text, speed) + allowanceMs);
      return Math.ceil(rawMs / 100) * 100;
    };
    const estimateResponseWindowFromDurationMs = function (durationMs, multiplier, allowanceMs, minimumMs) {
      const rawMs = Math.max(minimumMs, multiplier * durationMs + allowanceMs);
      return Math.ceil(rawMs / 100) * 100;
    };
    const formatApproximateSeconds = function (milliseconds) {
      const seconds = milliseconds / 1000;
      return (Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)).replace(".", ",");
    };
    const turnCueMs = 56;
    const stages = [
      {
        id: "full-read",
        title: "1. Полное чтение",
        instruction: "Сначала послушай весь текст.",
        voice: "RU 1.0 · Svetlana / JA 1.0 · Nanami",
        items: [title ? { kind: "title", id: "T", text: title } : null]
          .concat(paragraphs.map(function (paragraph) {
            return { kind: "paragraph", id: paragraph.id, text: paragraph.text };
          }))
          .filter(Boolean)
      },
      {
        id: "sentence-drill",
        title: "2. Повторение каждого предложения",
        instruction: "Теперь повторяй каждое предложение: сначала медленно, затем в обычном темпе.",
        voice: "RU 1.0 · Svetlana / JA 1.0 и JA 0.8 · Nanami",
        items: sentences.map(function (sentence) {
          const slowWindowMs = estimateResponseWindowMs(sentence.text, 1, 1.05, 400, 1000);
          const normalWindowMs = estimateResponseWindowMs(sentence.text, 1, 1.05, 300, 1000);
          return {
            kind: "sentence",
            id: sentence.id,
            text: sentence.text,
            meaning: String(meaningOverrides[sentence.id] || ""),
            steps: [
              "RU 1.0: " + (String(meaningOverrides[sentence.id] || "").trim() || "смысл не заполнен"),
              "JA 0.8: " + sentence.id + ", пауза ≈" + formatApproximateSeconds(slowWindowMs) + " с + сигнал 0,06 с",
              "JA 1.0: " + sentence.id + ", пауза ≈" + formatApproximateSeconds(normalWindowMs) + " с + сигнал 0,06 с"
            ]
          };
        })
      },
      {
        id: "self-recall",
        title: "3. Вспомнить предложение самостоятельно",
        instruction: "Услышав русский смысл, вспомни предложение по-японски. Затем проверь себя.",
        voice: "RU 1.0 · Svetlana / JA 1.0 · Nanami",
        items: sentences.map(function (sentence) {
          const responseWindowMs = estimateResponseWindowMs(sentence.text, 1, 1.1, 750, 1500);
          return {
            kind: "sentence",
            id: sentence.id,
            text: sentence.text,
            meaning: String(meaningOverrides[sentence.id] || ""),
            steps: [
              "RU 1.0: " + (String(meaningOverrides[sentence.id] || "").trim() || "смысл не заполнен"),
              "Пауза ≈" + formatApproximateSeconds(responseWindowMs) + " с + сигнал 0,06 с (оценка по следующему JA 1.0)",
              "JA 1.0: точный оригинал " + sentence.id
            ]
          };
        })
      },
      {
        id: "paragraph-recall",
        title: "4. Вспомнить по абзацам",
        instruction: "По началу абзаца попробуй произнести его целиком. Затем послушай оригинал.",
        voice: "RU 1.0 · Svetlana / JA 1.0 · Nanami",
        items: paragraphs.map(function (paragraph) {
          const responseWindowMs = estimateResponseWindowMs(paragraph.text, 1, 1.15, 1500, 3000);
          return {
            kind: "paragraph",
            id: paragraph.id,
            text: paragraph.text,
            hint: paragraph.hint,
            hintVerified: paragraph.hintVerified,
            steps: [
              "JA 1.0: начало — " + paragraph.hint,
              "Пауза ≈" + formatApproximateSeconds(responseWindowMs) + " с + сигнал 0,06 с",
              "JA 1.0: весь " + paragraph.id
            ]
          };
        })
      },
      {
        id: "full-performance",
        title: "5. Выступление целиком",
        instruction: "А теперь произнеси весь текст по памяти. После паузы послушай оригинал.",
        voice: "RU 1.0 · Svetlana / JA 1.0 · Nanami",
        items: [
          ...(title ? [{ kind: "title", id: "T", text: title, steps: ["JA 1.0: название"] }] : []),
          {
            kind: "pause",
            id: "pause",
            text: "Пауза ≈" + formatApproximateSeconds(estimateResponseWindowFromDurationMs(
              (title ? estimateSpeechMs(title, 1) : 0)
                + paragraphs.reduce(function (total, paragraph) {
                  return total + estimateSpeechMs(paragraph.text, 1);
                }, 0),
              1.2,
              3000,
              5000
            )) + " с для выступления, без сигнала"
          },
          ...paragraphs.map(function (paragraph) {
            return { kind: "paragraph", id: paragraph.id, text: paragraph.text, steps: ["JA 1.0: " + paragraph.id] };
          }),
          { kind: "outro", id: "outro", text: "На этом занятие закончено. До следующей встречи!", steps: ["RU 1.0: завершение"] }
        ]
      }
    ];

    let approximateSpeechMs = 0;
    if (title) approximateSpeechMs += estimateSpeechMs(title, 1) * 2;
    for (const paragraph of paragraphs) {
      approximateSpeechMs += estimateSpeechMs(paragraph.text, 1) * 3;
      approximateSpeechMs += estimateSpeechMs(paragraph.hint, 1);
    }
    for (const sentence of sentences) {
      approximateSpeechMs += estimateSpeechMs(sentence.text, 0.8) + estimateSpeechMs(sentence.text, 1) * 2;
      approximateSpeechMs += estimateSpeechMs(meaningOverrides[sentence.id], 1) * 2;
    }
    for (const instruction of [
      "Сначала послушай весь текст.",
      "Теперь повторяй каждое предложение: сначала медленно, затем в обычном темпе.",
      "Услышав русский смысл, вспомни предложение по-японски. Затем проверь себя.",
      "По началу абзаца попробуй произнести его целиком. Затем послушай оригинал.",
      "А теперь произнеси весь текст по памяти. После паузы послушай оригинал."
    ]) {
      approximateSpeechMs += estimateSpeechMs(instruction, 1);
    }
    approximateSpeechMs += estimateSpeechMs("На этом занятие закончено. До следующей встречи!", 1);
    const adaptivePauseMs = sentences.reduce(function (total, sentence) {
      return total
        + estimateResponseWindowMs(sentence.text, 1, 1.05, 400, 1000)
        + estimateResponseWindowMs(sentence.text, 1, 1.05, 300, 1000)
        + estimateResponseWindowMs(sentence.text, 1, 1.1, 750, 1500)
        + (turnCueMs * 3);
    }, 0);
    const paragraphPauseMs = paragraphs.reduce(function (total, paragraph) {
      return total + estimateResponseWindowMs(paragraph.text, 1, 1.15, 1500, 3000) + turnCueMs;
    }, 0);
    const performancePauseMs = estimateResponseWindowFromDurationMs(
      (title ? estimateSpeechMs(title, 1) : 0)
        + paragraphs.reduce(function (total, paragraph) {
          return total + estimateSpeechMs(paragraph.text, 1);
        }, 0),
      1.2,
      3000,
      5000
    );
    const pauseMs = adaptivePauseMs + paragraphPauseMs + performancePauseMs;
    const approximateDurationMs = approximateSpeechMs + pauseMs;

    return {
      original: original,
      firstBlock: firstNonSeparatorBlock ? firstNonSeparatorBlock.text : "",
      titleCandidate: titleCandidate ? titleCandidate.text : "",
      title: title,
      titleRange: titleRange,
      paragraphs: paragraphs,
      sentences: sentences,
      warnings: warnings,
      boundaryErrors: boundaryErrors,
      approximatePauseMs: pauseMs,
      approximateDurationMs: approximateDurationMs,
      approximateDurationSeconds: Math.round(approximateDurationMs / 1000),
      stages: stages
    };
  }

  function isValidOwnTextHint(paragraph, hint) {
    if (!paragraph || typeof hint !== "string" || !hint) {
      return false;
    }
    const firstSentence = paragraph.sentences.length ? paragraph.sentences[0].text : "";
    return Boolean(firstSentence)
      && paragraph.text.startsWith(hint)
      && firstSentence.startsWith(hint)
      && hint.length < firstSentence.length;
  }

  // Map an episode's saved source inputs onto what the create form can hold.
  // Anything the form cannot represent is described in `limitations` for the
  // caller to display; nothing is left out without a message. The practice format
  // is restored exactly as requested, so a saved "auto" stays Auto.
  function buildReusedInputsFormModel(sourceInputs, options) {
    const source = sourceInputs && typeof sourceInputs === "object" ? sourceInputs : {};
    const input = source.input && typeof source.input === "object" ? source.input : {};
    const cfg = options && typeof options === "object" ? options : {};
    const availablePracticeFormats = Array.isArray(cfg.availablePracticeFormats) && cfg.availablePracticeFormats.length > 0
      ? cfg.availablePracticeFormats
      : Object.values(PRACTICE_FORMATS);
    const limitations = [];

    const savedImages = Array.isArray(input.images) ? input.images : [];
    const savedImageCount = savedImages.length;
    // Images are loaded in their saved order for as long as they fit the form's
    // limits. Loading stops at the first one that does not, so the form always
    // holds an unbroken leading run and the notice can name exactly what is left.
    const images = [];
    let totalBytes = 0;
    let stopReason = "";
    for (const savedImage of savedImages) {
      const candidate = savedImage && typeof savedImage === "object" ? savedImage : {};
      const mimeType = String(candidate.mimeType || "").trim().toLowerCase();
      const dataUrl = String(candidate.dataUrl || "").trim();
      const byteLength = estimateDataUrlByteLength(dataUrl);
      if (!mimeType || !dataUrl) {
        stopReason = "одну из них не удалось прочитать";
        break;
      }
      if (images.length >= REFERENCE_IMAGE_MAX_COUNT) {
        stopReason = "в форму помещается не больше " + REFERENCE_IMAGE_MAX_COUNT + " " + ruPlural(REFERENCE_IMAGE_MAX_COUNT, "картинка", "картинки", "картинок");
        break;
      }
      if (totalBytes + byteLength > REFERENCE_IMAGE_MAX_TOTAL_BYTES) {
        stopReason = "в форму помещается не больше " + formatByteCount(REFERENCE_IMAGE_MAX_TOTAL_BYTES) + " картинок в сумме";
        break;
      }
      images.push({ mimeType, dataUrl, byteLength });
      totalBytes += byteLength;
    }

    if (images.length < savedImageCount) {
      const firstOmitted = images.length + 1;
      const omittedLabel = firstOmitted === savedImageCount
        ? "Картинка " + savedImageCount + " не включена в форму и не будет использована"
        : "Картинки " + firstOmitted + "\u2013" + savedImageCount + " не включены в форму и не будут использованы";
      const loadedLabel = images.length === 0
        ? "Ни одна картинка не загружена."
        : (images.length === 1 ? "Загружена только картинка 1." : "Загружены только картинки 1\u2013" + images.length + ".");
      limitations.push(
        "У этого занятия сохранено картинок: " + savedImageCount + ", но " + stopReason + ". "
        + loadedLabel + " " + omittedLabel + ", если создавать занятие из этой формы. "
        + "Все сохранённые картинки остаются у исходного занятия, пока вы не создадите его заново."
      );
    }

    const savedPracticeFormat = String(source.practiceFormat || "").trim();
    let practiceFormat = PRACTICE_FORMATS.AUTO;
    if (availablePracticeFormats.includes(savedPracticeFormat)) {
      practiceFormat = savedPracticeFormat;
    } else if (savedPracticeFormat) {
      limitations.push(
        "Сохранённый формат занятия «" + describePracticeFormatRu(savedPracticeFormat) + "» недоступен в этой форме, поэтому выбран режим «Авто»."
      );
    }

    const savedPracticeLength = String(source.practiceLength || "").trim();
    if (savedPracticeLength && savedPracticeLength !== "long") {
      const savedLengthLabel = Object.prototype.hasOwnProperty.call(PRACTICE_LENGTH_LABELS_RU, savedPracticeLength)
        ? "«" + PRACTICE_LENGTH_LABELS_RU[savedPracticeLength] + "»"
        : "«" + savedPracticeLength + "»";
      limitations.push(
        "У этого занятия сохранена длина " + savedLengthLabel
        + ", но длина больше не выбирается: каждое новое занятие создаётся длинным."
      );
    }

    return {
      text: typeof input.text === "string" ? input.text : "",
      images,
      practiceFormat,
      savedImageCount,
      // Saved Mixed Review topic ids (only meaningful with Active Production Drill);
      // the key is absent for every other episode.
      ...(source.mixedReview && typeof source.mixedReview === "object"
        && Array.isArray(source.mixedReview.currentTopicIds) && Array.isArray(source.mixedReview.reviewTopicIds)
        && practiceFormat === PRACTICE_FORMATS.ACTIVE_PRODUCTION_DRILL
        ? { mixedReview: { currentTopicIds: source.mixedReview.currentTopicIds.slice(), reviewTopicIds: source.mixedReview.reviewTopicIds.slice() } }
        : {}),
      // The saved library tags of an ordinary current-lesson request, restored as is.
      ...(source.studySelection && typeof source.studySelection === "object"
        && Number.isInteger(source.studySelection.lessonNumber) && Array.isArray(source.studySelection.topicIds)
        && !source.mixedReview
        ? { studySelection: { lessonNumber: source.studySelection.lessonNumber, topicIds: source.studySelection.topicIds.slice() } }
        : {}),
      ...(source.ownTextConfirmation && typeof source.ownTextConfirmation === "object"
        ? {
            ownTextConfirmation: {
              titleMode: String(source.ownTextConfirmation.titleMode || ""),
              title: String(source.ownTextConfirmation.title || ""),
              meanings: Object.assign({}, source.ownTextConfirmation.meanings || {}),
              hints: Object.assign({}, source.ownTextConfirmation.hints || {}),
              ...(typeof source.ownTextConfirmation.sourceRevision === "string"
                ? { sourceRevision: source.ownTextConfirmation.sourceRevision }
                : {})
            }
          }
        : {}),
      limitations
    };
  }

  // Decoded size of a base64 data URL, from its length alone (nothing is decoded).
  function estimateDataUrlByteLength(dataUrl) {
    const text = String(dataUrl || "");
    const markerIndex = text.toLowerCase().indexOf("base64,");
    if (markerIndex < 0) {
      return 0;
    }
    const encoded = text.slice(markerIndex + "base64,".length);
    if (!encoded) {
      return 0;
    }
    const padding = encoded.endsWith("==") ? 2 : (encoded.endsWith("=") ? 1 : 0);
    return Math.max(0, Math.floor((encoded.length * 3) / 4) - padding);
  }

  function formatByteCount(bytes) {
    const megabytes = Number(bytes) / (1024 * 1024);
    return (Number.isInteger(megabytes) ? String(megabytes) : megabytes.toFixed(1)) + " МБ";
  }

  function describeReferenceImageLimits() {
    return "Необязательно. Можно загрузить, вставить или перетащить до " + REFERENCE_IMAGE_MAX_COUNT
      + " картинок PNG, JPEG или WebP (до " + formatByteCount(REFERENCE_IMAGE_MAX_BYTES) + " каждая, до "
      + formatByteCount(REFERENCE_IMAGE_MAX_TOTAL_BYTES) + " всего). Они отправляются в показанном порядке.";
  }

  // Plain-language explanations for generation failures the user can act on.
  function describeKnownGenerationFailures(errorCodes) {
    return RuMessages.describeFailureCodes(errorCodes);
  }

  // Russian message plus the technical codes; the server's English text is never shown.
  function buildActionFailureLines(prefix, payload) {
    const codes = payload && Array.isArray(payload.errorCodes) ? payload.errorCodes : [];
    return [
      RuMessages.describeActionFailure(prefix, payload),
      "Коды ошибок: " + (codes.join(", ") || "нет")
    ];
  }

  // Decide which newly offered image files can join the images already attached.
  // Each candidate is judged in turn against the per-file rules and the form's
  // count and total-size limits. Returns the indexes to add and, for every file
  // that cannot be added, a message saying which file and why.
  function planReferenceImageAdditions(existingImages, candidateFiles) {
    const existing = Array.isArray(existingImages) ? existingImages : [];
    const candidates = Array.isArray(candidateFiles) ? candidateFiles : [];
    let count = existing.length;
    let totalBytes = existing.reduce(function (sum, image) {
      return sum + (Number(image && image.byteLength) || 0);
    }, 0);
    const acceptedIndexes = [];
    const rejections = [];

    candidates.forEach(function (file, index) {
      const label = file && typeof file.name === "string" && file.name.trim()
        ? "Файл \u00ab" + file.name.trim() + "\u00bb"
        : "Файл " + (index + 1);
      const validation = validateReferenceImageFile(file);
      if (!validation.valid) {
        rejections.push(label + " не добавлен. " + validation.message);
        return;
      }
      if (count >= REFERENCE_IMAGE_MAX_COUNT) {
        rejections.push(label + " не добавлен. Можно приложить не больше " + REFERENCE_IMAGE_MAX_COUNT + " картинок.");
        return;
      }
      const size = Number(file.size) || 0;
      if (totalBytes + size > REFERENCE_IMAGE_MAX_TOTAL_BYTES) {
        rejections.push(
          label + " не добавлен. Все приложенные картинки вместе не должны превышать "
          + formatByteCount(REFERENCE_IMAGE_MAX_TOTAL_BYTES) + "."
        );
        return;
      }
      acceptedIndexes.push(index);
      count += 1;
      totalBytes += size;
    });

    return { acceptedIndexes, rejections };
  }

  function utf8ByteLength(text) {
    const value = String(text || "");
    if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
      return Buffer.byteLength(value, "utf8");
    }
    return new TextEncoder().encode(value).length;
  }

  function buildBase64AudioDataUrl(base64Audio, contentType) {
    const base64 = String(base64Audio || "").trim();
    if (!base64) {
      return "";
    }
    const mime = String(contentType || "audio/mpeg").trim() || "audio/mpeg";
    return "data:" + mime + ";base64," + base64;
  }

  function buildScriptDataUrl(scriptText) {
    const text = String(scriptText || "");
    return "data:text/plain;charset=utf-8," + encodeURIComponent(text);
  }

  function summarizeArtifactSource(src, options) {
    const cfg = options || {};
    const trimmed = String(src || "").trim();
    const sourceLabel = String(cfg.sourceLabel || "Файл").trim() || "Файл";
    const maxLength = Number.isFinite(cfg.maxLength) && cfg.maxLength > 20 ? Math.floor(cfg.maxLength) : 120;
    const byteLength = Number.isFinite(cfg.byteLength) ? cfg.byteLength : null;

    if (!trimmed) {
      return "";
    }

    const dataUrlMatch = /^data:([^;,]+)(;base64)?,/i.exec(trimmed);
    if (dataUrlMatch) {
      const mime = dataUrlMatch[1] || "application/octet-stream";
      const encodingSuffix = dataUrlMatch[2] ? ", base64" : "";
      const sizeSuffix = byteLength !== null ? `, ${byteLength} байт` : "";
      return `${sourceLabel} встроен в data URL (${mime}${encodingSuffix}${sizeSuffix})`;
    }

    if (/^blob:/i.test(trimmed)) {
      const sizeSuffix = byteLength !== null ? `, ${byteLength} байт` : "";
      return `${sourceLabel}: blob URL (${sizeSuffix ? sizeSuffix.slice(2) : "в памяти"})`;
    }

    if (trimmed.length <= maxLength) {
      return trimmed;
    }

    return `${trimmed.slice(0, maxLength - 3)}...`;
  }

  function normalizeLibraryLessonResponse(payload) {
    const input = payload && typeof payload === "object" ? payload : {};
    // Wrapper metadata ONLY - no fallback to canonical fields
    const formatVersion = String(input.formatVersion || "").trim();
    const episodeType = String(input.episodeType || "").trim();

    if (
      formatVersion === "episode_v1"
      && episodeType === "podcast_drill"
      && input.generationResult
      && input.generationResult.episode
    ) {
      const metadataForEpisode = input.metadata && typeof input.metadata === "object" ? input.metadata : {};
      const validationMetaForEpisode = input.validationMeta && typeof input.validationMeta === "object"
        ? Object.assign({}, input.validationMeta)
        : {};
      const explicitEpisodeMode = String(
        input.episodeGenerationMode
        || validationMetaForEpisode.episodeGenerationMode
        || ""
      ).trim();
      const normalizedEpisodeMode = explicitEpisodeMode || null;
      const episodeDiagnostics = input.diagnostics && typeof input.diagnostics === "object"
        ? Object.assign({}, input.diagnostics)
        : {};

      if (!episodeDiagnostics.generationMode && normalizedEpisodeMode) {
        episodeDiagnostics.generationMode = normalizedEpisodeMode;
      }
      if (!episodeDiagnostics.speechMode) {
        episodeDiagnostics.speechMode = "transcript_only";
      }
      if (!episodeDiagnostics.provider) {
        episodeDiagnostics.provider = "transcript_only";
      }

      const episodeRequestId = String(input.requestId || metadataForEpisode.generationRequestId || input.lessonId || "").trim() || null;

      const hasEmbeddedAudio = Boolean(input.audio && typeof input.audio === "object" && typeof input.audio.base64 === "string" && input.audio.base64.trim());
      const hasEmbeddedSync = Boolean(input.sync && typeof input.sync === "object" && Array.isArray(input.sync.instances));
      const hasEmbeddedScript = typeof input.scriptText === "string" && input.scriptText.length > 0;

      if (hasEmbeddedAudio || hasEmbeddedSync || hasEmbeddedScript) {
        const syncForEpisode = input.sync && typeof input.sync === "object" ? input.sync : { instances: [] };
        const audioForEpisode = input.audio && typeof input.audio === "object" ? input.audio : {};
        const durationCandidateForEpisode = Number.isFinite(episodeDiagnostics.mp3DurationMs)
          ? episodeDiagnostics.mp3DurationMs
          : Number.isFinite(syncForEpisode.durationMs)
            ? syncForEpisode.durationMs
            : null;

        return {
          status: "ok",
          requestId: episodeRequestId,
          formatVersion: "episode_v1",
          episodeType: "podcast_drill",
          episodeGenerationMode: normalizedEpisodeMode,
          generationResult: input.generationResult,
          validationMeta: validationMetaForEpisode,
          diagnostics: episodeDiagnostics,
          audio: {
            src: buildBase64AudioDataUrl(audioForEpisode.base64, audioForEpisode.contentType),
            durationMs: durationCandidateForEpisode,
            byteLength: Number.isFinite(audioForEpisode.byteLength) ? audioForEpisode.byteLength : null,
            contentType: String(audioForEpisode.contentType || "audio/mpeg").trim() || "audio/mpeg",
            downloadName: "lesson.mp3"
          },
          script: {
            src: buildScriptDataUrl(String(input.scriptText || "")),
            byteLength: utf8ByteLength(String(input.scriptText || "")),
            contentType: "text/plain; charset=utf-8",
            downloadName: "lesson.txt"
          },
          sync: syncForEpisode
        };
      }

      return {
        status: "ok",
        requestId: episodeRequestId,
        formatVersion: "episode_v1",
        episodeType: "podcast_drill",
        episodeGenerationMode: normalizedEpisodeMode,
        generationResult: input.generationResult,
        validationMeta: validationMetaForEpisode,
        diagnostics: episodeDiagnostics
      };
    }

    const metadata = input.metadata && typeof input.metadata === "object" ? input.metadata : {};
    const sync = input.sync && typeof input.sync === "object" ? input.sync : { instances: [] };
    const diagnostics = input.diagnostics && typeof input.diagnostics === "object" ? input.diagnostics : {};
    const validationMeta = input.validationMeta && typeof input.validationMeta === "object"
      ? Object.assign({}, input.validationMeta)
      : {};
    const settings = input.settings && typeof input.settings === "object" ? input.settings : null;
    if (settings) {
      validationMeta.settings = Object.assign({}, settings);
    }

    const audio = input.audio && typeof input.audio === "object" ? input.audio : {};
    const scriptText = String(input.scriptText || "");
    const lessonId = String(input.lessonId || "").trim();
    const requestId = String(metadata.generationRequestId || lessonId || "").trim() || null;

    const durationCandidate = Number.isFinite(diagnostics.mp3DurationMs)
      ? diagnostics.mp3DurationMs
      : Number.isFinite(sync.durationMs)
        ? sync.durationMs
        : null;

    return {
      status: "ok",
      requestId,
      lesson: input.lesson || null,
      validationMeta,
      diagnostics,
      audio: {
        src: buildBase64AudioDataUrl(audio.base64, audio.contentType),
        durationMs: durationCandidate,
        byteLength: Number.isFinite(audio.byteLength) ? audio.byteLength : null,
        contentType: String(audio.contentType || "audio/mpeg").trim() || "audio/mpeg",
        downloadName: "lesson.mp3"
      },
      script: {
        src: buildScriptDataUrl(scriptText),
        byteLength: utf8ByteLength(scriptText),
        contentType: "text/plain; charset=utf-8",
        downloadName: "lesson.txt"
      },
      sync
    };
  }

  function resolveLibraryLessonIdForRequestId(libraryLessons, requestId) {
    const normalizedRequestId = String(requestId || "").trim();
    if (!normalizedRequestId || !Array.isArray(libraryLessons)) {
      return null;
    }

    for (const lesson of libraryLessons) {
      const lessonId = String(lesson && lesson.lessonId || "").trim();
      if (!lessonId) {
        continue;
      }

      const generationRequestId = String(lesson && lesson.generationRequestId || "").trim();
      const lessonRequestId = String(lesson && lesson.requestId || "").trim();
      if (generationRequestId === normalizedRequestId || lessonRequestId === normalizedRequestId) {
        return lessonId;
      }
    }

    return null;
  }

  function isLibraryRowInteractiveTarget(target) {
    return Boolean(target && typeof target.closest === "function" && target.closest("input, button, label, select, a"));
  }

  function listFromArrayLike(value) {
    if (!value || typeof value.length !== "number") {
      return [];
    }
    try {
      return Array.from(value);
    } catch (_error) {
      const result = [];
      for (let index = 0; index < value.length; index += 1) {
        result.push(value[index]);
      }
      return result;
    }
  }

  // Every image file in a drop or paste, in the order supplied. When nothing in
  // it is an image, the first file is returned on its own so the caller can
  // explain why it was not accepted.
  function extractReferenceImageFilesFromDataTransfer(dataTransfer) {
    if (!dataTransfer || typeof dataTransfer !== "object") {
      return [];
    }

    const isImageFile = function (file) {
      return Boolean(file) && typeof file.type === "string" && file.type.toLowerCase().startsWith("image/");
    };

    const files = listFromArrayLike(dataTransfer.files).filter(Boolean);
    if (files.length > 0) {
      const imageFiles = files.filter(isImageFile);
      return imageFiles.length > 0 ? imageFiles : [files[0]];
    }

    const itemFiles = [];
    for (const item of listFromArrayLike(dataTransfer.items)) {
      if (!item || typeof item.getAsFile !== "function") {
        continue;
      }
      const file = item.getAsFile();
      if (file) {
        itemFiles.push(file);
      }
    }
    const imageItemFiles = itemFiles.filter(isImageFile);
    if (imageItemFiles.length > 0) {
      return imageItemFiles;
    }
    return itemFiles.length > 0 ? [itemFiles[0]] : [];
  }

  // Where the Learning App's player opens an episode at a place, in the transcript mode (see applyHandoff in app/app.js).
  function buildLearningPlayerUrl(lessonId, seconds) {
    const query = new URLSearchParams({ play: String(lessonId || "") });
    const whole = Math.floor(Number(seconds));
    if (Number.isFinite(whole) && whole > 0) {
      query.set("t", String(whole));
    }
    query.set("mode", "text");
    return "/?" + query.toString() + "#/player";
  }

  const appApi = {
    buildLearningPlayerUrl,
    PRACTICE_FORMATS,
    REFERENCE_IMAGE_MAX_COUNT,
    REFERENCE_IMAGE_MAX_TOTAL_BYTES,
    buildUniversalEpisodeRequestPayload,
    isUniversalEpisodeRequestReady,
    splitJapaneseSentences,
    splitJapaneseSentencesWithRanges,
    buildOwnTextMemorizationPreview,
    buildReusedInputsFormModel,
    planReferenceImageAdditions,
    describeReferenceImageLimits,
    describeKnownGenerationFailures,
    resolveResponseKind,
    sanitizeMp3DownloadNameBase,
    resolveBulkDownloadTitle,
    buildBase64AudioDataUrl,
    buildScriptDataUrl,
    summarizeArtifactSource,
    buildTranscriptRoleBadge,
    buildTranscriptRepeatBadge,
    renderSafeRubyText,
    buildTranscriptDebugEntries,
    buildRepeatProgressBySource,
    resolveLibraryLessonDisplayName,
    normalizeLibraryLessonResponse,
    resolveLibraryLessonIdForRequestId,
    isLibraryRowInteractiveTarget,
    validateReferenceImageFile,
    extractReferenceImageFilesFromDataTransfer
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = appApi;
  }

  globalScope.PrototypeApp = appApi;

  if (typeof document === "undefined") {
    return;
  }

  const state = {
    assetsReady: false,
    enteredTopic: "",
    libraryLessons: [],
    librarySelectedLessonIds: new Set(),
    libraryLastClickedLessonId: null,
    librarySortKey: "created",
    librarySortDirection: "desc",
    isGenerating: false,
    route: { view: "library" },
    // { appMode, label, warning } as resolved by the server; shown in the sidebar.
    runtimeMode: null,
    pendingDeleteEpisodeIds: [],
    // Images attached to the create form, in the order they will be sent:
    // { mimeType, dataUrl, byteLength, name }.
    referenceImages: [],
    isLoadingSourceInputs: false,
    pendingReuseRequest: null,
    // Set while the create form holds inputs reused from a saved episode:
    // { lessonId, displayName, limitations, previousVersionAvailable }.
    reuseSource: null,
    // Explicit Mixed Review intent prepared by the Study Context card (or restored
    // from a saved episode): { currentTopicIds, reviewTopicIds, summary } or null.
    mixedReview: null,
    studySelection: null,
    ownTextSource: null,
    ownTextTitleMode: "none",
    ownTextHints: {},
    ownTextMeanings: {},
    ownTextConfirmationInFlight: false,
    ownTextReplaceLessonId: "",
    progressStartedAtMs: null,
    progressTimerId: null,
    progressStageLog: [],
    lastGenerationRequest: null
  };

  const PROGRESS_STAGE_LABELS = {
    input_validation: "Проверяю запрос",
    planning: "ИИ планирует занятие",
    plan_validation: "Проверяю план",
    adaptation: "Готовлю упражнения",
    planned_input_validation: "Проверяю данные для создания",
    execution: "Начинаю создание",
    validate_input: "Запрос проверен",
    generating_script: "Пишу текст занятия",
    composing_episode: "Собираю занятие",
    generating_audio: "Озвучиваю",
    saving_artifacts: "Сохраняю файлы"
  };
  const PROGRESS_STAGE_CANONICAL = {
    script_generated: "generating_script",
    episode_composed: "composing_episode",
    audio_generated: "generating_audio"
  };
  const PROGRESS_STAGE_PHASES = {
    input_validation: "Проверяю запрос",
    planning: "Проверяю запрос",
    plan_validation: "Проверяю запрос",
    adaptation: "Собираю занятие",
    planned_input_validation: "Собираю занятие",
    execution: "Собираю занятие",
    validate_input: "Собираю занятие",
    generating_script: "Собираю занятие",
    composing_episode: "Собираю занятие",
    generating_audio: "Готовлю озвучку",
    saving_artifacts: "Сохраняю"
  };
  const PROGRESS_STAGE_SEQUENCE = Object.keys(PROGRESS_STAGE_LABELS);

  const dom = {
    page: document.querySelector(".page"),
    libraryView: document.getElementById("libraryView"),
    generateView: document.getElementById("generateView"),
    libraryPanel: document.getElementById("libraryView"),
    libraryHeaderTitle: document.getElementById("libraryHeaderTitle"),
    nav: document.getElementById("nav"),
    libraryFooterSummary: document.getElementById("libraryFooterSummary"),
    librarySearch: document.getElementById("librarySearch"),
    librarySortHeaders: document.querySelectorAll(".library-sort-btn"),
    generateNewBtn: document.getElementById("generateNewBtn"),
    backToLibraryFromGenBtn: document.getElementById("backToLibraryFromGenBtn"),
    universalTextInput: document.getElementById("universalTextInput"),
    universalTextHelp: document.getElementById("universalTextHelp"),
    universalImageDropZone: document.getElementById("universalImageDropZone"),
    universalImageInput: document.getElementById("universalImageInput"),
    universalImageHelp: document.getElementById("universalImageHelp"),
    universalImageList: document.getElementById("universalImageList"),
    universalImageSelectBtn: document.getElementById("universalImageSelectBtn"),
    universalImageRemoveBtn: document.getElementById("universalImageRemoveBtn"),
    practiceFormatSelect: document.getElementById("practiceFormatSelect"),
    practiceFormatHelp: document.getElementById("practiceFormatHelp"),
    practiceFormatStatus: document.getElementById("practiceFormatStatus"),
    memorizationTitleFields: document.getElementById("memorizationTitleFields"),
    memorizationTitleMode: document.getElementById("memorizationTitleMode"),
    memorizationTitleCandidate: document.getElementById("memorizationTitleCandidate"),
    generateBtn: document.getElementById("generateBtn"),
    memorizationPreview: document.getElementById("memorizationPreview"),
    memorizationPreviewNotice: document.getElementById("memorizationPreviewNotice"),
    memorizationPreviewWarning: document.getElementById("memorizationPreviewWarning"),
    memorizationSourceContent: document.getElementById("memorizationSourceContent"),
    memorizationMeaningFields: document.getElementById("memorizationMeaningFields"),
    memorizationStages: document.getElementById("memorizationStages"),
    memorizationConfirmBtn: document.getElementById("memorizationConfirmBtn"),
    memorizationConfirmationStatus: document.getElementById("memorizationConfirmationStatus"),
    reuseInputsNotice: document.getElementById("reuseInputsNotice"),
    mixedReviewNotice: document.getElementById("mixedReviewNotice"),
    mixedReviewSummary: document.getElementById("mixedReviewSummary"),
    mixedReviewRemoveBtn: document.getElementById("mixedReviewRemoveBtn"),
    studySelectionNotice: document.getElementById("studySelectionNotice"),
    studySelectionSummary: document.getElementById("studySelectionSummary"),
    studySelectionRemoveBtn: document.getElementById("studySelectionRemoveBtn"),
    reuseInputsSummary: document.getElementById("reuseInputsSummary"),
    reuseInputsLimitations: document.getElementById("reuseInputsLimitations"),
    librarySelectAllVisible: document.getElementById("librarySelectAllVisible"),
    bulkDeleteBtn: document.getElementById("bulkDeleteBtn"),
    bulkDownloadMp3Btn: document.getElementById("bulkDownloadMp3Btn"),
    libraryStatus: document.getElementById("libraryStatus"),
    libraryList: document.getElementById("libraryList"),
    sampleModeNote: document.getElementById("sampleModeNote"),
    progressPanel: document.getElementById("progressPanel"),
    generationRequestFields: document.getElementById("generationRequestFields"),
    generationNavigationNotice: document.getElementById("generationNavigationNotice"),
    progressElapsedTimer: document.getElementById("progressElapsedTimer"),
    progressPhaseLabel: document.getElementById("progressPhaseLabel"),
    progressDetails: document.getElementById("progressDetails"),
    progressMilestoneLog: document.getElementById("progressMilestoneLog"),
    errorPanel: document.getElementById("errorPanel"),
    errorList: document.getElementById("errorList"),
    errorDetails: document.getElementById("errorDetails"),
    errorDetailsList: document.getElementById("errorDetailsList"),
    retryGenerateBtn: document.getElementById("retryGenerateBtn"),
    checkLibraryBtn: document.getElementById("checkLibraryBtn"),
    regenerateBtn: document.getElementById("regenerateBtn"),
    regenerateConfirmModal: document.getElementById("regenerateConfirmModal"),
    regenerateConfirmMessage: document.getElementById("regenerateConfirmMessage"),
    regenerateConfirmCancel: document.getElementById("regenerateConfirmCancel"),
    regenerateConfirmOk: document.getElementById("regenerateConfirmOk")
  };

  // View management for the local Library -> Generate flow.
  const viewManager = {
    currentView: "library",
    views: ["library", "generate"],

    getViewElement(viewName) {
      if (viewName === "library") {
        return dom.libraryView;
      }
      if (viewName === "generate") {
        return dom.generateView;
      }
      return null;
    },

    prefersReducedMotion() {
      return Boolean(globalScope.matchMedia && globalScope.matchMedia("(prefers-reduced-motion: reduce)").matches);
    },

    setCurrentView(viewName) {
      if (!this.views.includes(viewName)) {
        return;
      }

      if (this.currentView === viewName) {
        return;
      }

      this.currentView = viewName;
      if (dom.page) {
        dom.page.setAttribute("data-view", viewName);
      }

      this.updateVisibility();
    },

    updateVisibility() {
      for (const name of this.views) {
        const element = this.getViewElement(name);
        if (!element) {
          continue;
        }
        const isActive = this.currentView === name;
        element.hidden = !isActive;
        element.classList.toggle("is-active", isActive);

        if (!isActive) {
          element.classList.remove("is-enter");
          continue;
        }

        if (!this.prefersReducedMotion()) {
          element.classList.remove("is-enter");
          // Restart enter animation each time view changes.
          void element.offsetWidth;
          element.classList.add("is-enter");
        }
      }
    },

    showLibrary() {
      this.setCurrentView("library");
    },

    showGenerate() {
      this.setCurrentView("generate");
    },

  };

  viewManager.updateVisibility();


  function normalizeRoute(routeLike) {
    if (!routeLike || typeof routeLike !== "object") {
      return { view: "library" };
    }

    const view = String(routeLike.view || "").trim().toLowerCase();
    const normalizedView = (view === "library" || view === "create")
      ? view
      : "library";
    return { view: normalizedView };
  }

  // Convert a normalised route object to a URL path string.
  function routeToPath(route) {
    if (!route || route.view === "library") {
      return "/library";
    }
    if (route.view === "create") {
      return "/create";
    }
    return "/library";
  }

  // Parse a URL pathname back into a route object.
  function pathToRoute(pathname) {
    if (!pathname || pathname === "/" || pathname === "/library") {
      return { view: "library" };
    }
    if (pathname === "/create") {
      return { view: "create" };
    }
    return { view: "library" };
  }

  function applyDocumentRouteClass(route) {
    if (!globalScope.document || !globalScope.document.documentElement) {
      return;
    }

    const root = globalScope.document.documentElement;
    root.classList.remove("route-library", "route-create");

    if (!route || route.view === "library") {
      root.classList.add("route-library");
      return;
    }

    if (route.view === "create") {
      root.classList.add("route-create");
      return;
    }

    root.classList.add("route-library");
  }

  // The sidebar is the one the Learning App shows (scripts/app-shell.js, loaded before this script; absent only
  // in a bare test page). This page only tells it which section is open, the current lesson and the resolved
  // mode, and names the browser tab after the page.
  const appShell = globalScope.AppShell || null;
  let lastNavHtml = null;
  function updateShell() {
    // A page that is being closed has no document any more; its unfinished requests may still land here.
    const doc = globalScope.document;
    if (!doc) {
      return;
    }
    const view = state.route ? state.route.view : "library";
    const heading = view === "create" ? "Создать занятие" : "Таблица занятий";
    doc.title = heading + " · Мой японский";

    if (!appShell) {
      return;
    }
    const context = studyContextController ? studyContextController.getState().context : null;
    const html = appShell.navHtml({
      current: view === "create" ? "create" : "table",
      desktop: true,
      lesson: context ? context.currentLesson : null,
      runtime: state.runtimeMode
    });
    // Rewritten only when something changed, so a focused link keeps its focus.
    if (html !== lastNavHtml) {
      dom.nav.innerHTML = html;
      lastNavHtml = html;
    }
  }

  // options.skipHistoryPush = true  → don't touch history at all
  // options.historyMode = "replace" → use replaceState instead of pushState
  function applyRoute(routeLike, options) {
    const nextRoute = normalizeRoute(routeLike);
    if (state.route && state.route.view !== nextRoute.view) {
      state.pendingReuseRequest = null;
    }
    state.route = nextRoute;
    applyDocumentRouteClass(nextRoute);
    updateShell();

    const skipHistoryPush = options && options.skipHistoryPush;
    if (!skipHistoryPush && typeof globalScope.history !== "undefined") {
      const targetPath = routeToPath(nextRoute);
      const historyState = { view: nextRoute.view };
      if (options && options.historyMode === "replace") {
        globalScope.history.replaceState(historyState, "", targetPath);
      } else {
        globalScope.history.pushState(historyState, "", targetPath);
      }
    }

    if (nextRoute.view === "library") {
      viewManager.setCurrentView("library");
      renderLibraryLessons();
      return;
    }

    if (nextRoute.view === "create") {
      viewManager.setCurrentView("generate");
      return;
    }

    viewManager.setCurrentView("library");
  }

  // While an episode is being created (a request that may be paid and cannot be taken back), the Create page
  // is the only place that shows its progress and receives the result. Moving to another page of this document
  // does not fire "beforeunload", so every in-page way out is stopped here instead: the form and the progress stay
  // on screen, a notice says why, and nothing is cancelled or restarted. The result opens by itself when it is ready.
  const GENERATION_NAVIGATION_NOTICE = "Занятие ещё создаётся, поэтому остаёмся на этой странице. "
    + "Когда оно будет готово, оно откроется само. Создание не прервано и заново не запускается.";

  function showGenerationNavigationNotice() {
    if (!dom.generationNavigationNotice) {
      return;
    }
    dom.generationNavigationNotice.textContent = GENERATION_NAVIGATION_NOTICE;
    dom.generationNavigationNotice.hidden = false;
    const bringIntoView = function () {
      if (!dom.generationNavigationNotice.hidden && typeof dom.generationNavigationNotice.scrollIntoView === "function") {
        dom.generationNavigationNotice.scrollIntoView({ block: "nearest" });
      }
    };
    bringIntoView();
    // After Back/Forward the browser puts the scroll position of the history entry back once the handler is done.
    if (typeof globalScope.setTimeout === "function") {
      globalScope.setTimeout(bringIntoView, 0);
    }
  }

  function hideGenerationNavigationNotice() {
    if (dom.generationNavigationNotice) {
      dom.generationNavigationNotice.hidden = true;
    }
  }

  // True (after telling the owner why) when a move to another page must not happen right now.
  function isNavigationBlockedByGeneration() {
    if (!state.isGenerating) {
      return false;
    }
    showGenerationNavigationNotice();
    return true;
  }

  // Browser Back/Forward cannot be cancelled, only undone. The Create page is put back as the newest history
  // entry, which leaves the entries before it as they were.
  function restoreCreateRouteAfterHistoryMove() {
    const route = { view: "create" };
    if (globalScope.history && typeof globalScope.history.pushState === "function") {
      globalScope.history.pushState({ view: route.view }, "", routeToPath(route));
    }
    showGenerationNavigationNotice();
  }

  function openLibrary(options) {
    if (isNavigationBlockedByGeneration()) {
      return;
    }

    applyRoute({ view: "library" }, options);
  }

  function resolveCreateEpisodeTopic(options) {
    if (options && typeof options.topic === "string") {
      return options.topic.trim();
    }
    return String(state.enteredTopic || "").trim();
  }

  function openCreateEpisode(options) {
    state.pendingReuseRequest = null;
    // "New" starts a fresh request. An in-flight generation keeps its form so a
    // failure still leaves the edited inputs available to retry.
    if (!state.isGenerating) {
      endReuseInputsMode();
    }
    const nextTopic = resolveCreateEpisodeTopic(options);

    state.enteredTopic = nextTopic;
    if (dom.universalTextInput && nextTopic) {
      dom.universalTextInput.value = nextTopic;
    }

    applyRoute({ view: "create" });

    updateGenerationFormState();
  }

  const NO_SAVED_INPUTS_MESSAGE = "У этого занятия нет сохранённых исходных данных, использовать нечего. "
    + "Занятия, созданные до их сохранения, по-прежнему воспроизводятся как обычно.";
  const SOURCE_INPUTS_LOAD_FAILED_MESSAGE = "Не удалось загрузить сохранённые исходные данные этого занятия.";

  function listPracticeFormatOptionValues() {
    const options = dom.practiceFormatSelect ? listFromArrayLike(dom.practiceFormatSelect.options) : [];
    return options
      .map(function (option) {
        return String(option && option.value || "").trim();
      })
      .filter(Boolean);
  }

  function renderReuseInputsNotice() {
    const reuse = state.reuseSource;
    if (dom.reuseInputsNotice) {
      dom.reuseInputsNotice.hidden = !reuse;
    }
    if (dom.reuseInputsSummary) {
      // The episode name goes last so its own punctuation never runs into ours.
      dom.reuseInputsSummary.textContent = reuse
        ? "Используются исходные данные сохранённого занятия. «Создать как новое» создаёт отдельное занятие и не трогает исходное. "
          + "«Создать это занятие заново» заменяет содержимое исходного и оставляет заменённую версию для одного возврата."
          + (reuse.displayName ? " Исходное занятие: \u00ab" + reuse.displayName + "\u00bb" : "")
        : "";
    }
    if (dom.reuseInputsLimitations) {
      const limitations = reuse && Array.isArray(reuse.limitations) ? reuse.limitations : [];
      dom.reuseInputsLimitations.innerHTML = "";
      for (const limitation of limitations) {
        const item = document.createElement("li");
        item.textContent = limitation;
        dom.reuseInputsLimitations.appendChild(item);
      }
      dom.reuseInputsLimitations.hidden = limitations.length === 0;
    }
  }

  // The Mixed Review intent is shown under the form so the learner knows which topics
  // will be requested. It is dropped with the request it belongs to: a new request,
  // leaving reuse mode, removing it, or choosing another practice format.
  function renderMixedReviewNotice() {
    const intent = state.mixedReview;
    if (dom.mixedReviewNotice) {
      dom.mixedReviewNotice.hidden = !intent;
    }
    if (dom.mixedReviewSummary) {
      dom.mixedReviewSummary.textContent = intent ? intent.summary : "";
    }
  }

  function setMixedReviewIntent(intent) {
    state.mixedReview = intent && Array.isArray(intent.currentTopicIds) && Array.isArray(intent.reviewTopicIds)
      ? {
        currentTopicIds: intent.currentTopicIds.slice(),
        reviewTopicIds: intent.reviewTopicIds.slice(),
        summary: String(intent.summary || "")
      }
      : null;
    renderMixedReviewNotice();
  }

  // The explicit library tags (lesson and catalog topic ids) of an ordinary current-lesson
  // request are shown under the form so the learner knows what will be saved with the
  // episode. They are independent of the request text: editing the text does not change
  // them, and Remove drops them. A Mixed Review carries its own ids instead.
  function renderStudySelectionNotice() {
    const selection = state.studySelection;
    if (dom.studySelectionNotice) {
      dom.studySelectionNotice.hidden = !selection
        || getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION;
    }
    if (dom.studySelectionSummary) {
      dom.studySelectionSummary.textContent = selection ? selection.summary : "";
    }
  }

  function setStudySelection(selection) {
    state.studySelection = selection && Number.isInteger(selection.lessonNumber) && Array.isArray(selection.topicIds)
      ? {
        lessonNumber: selection.lessonNumber,
        topicIds: selection.topicIds.slice(),
        summary: String(selection.summary || "")
      }
      : null;
    renderStudySelectionNotice();
  }

  // Leaving reuse mode also clears the reused values, so the form never keeps
  // another episode's inputs without the notice that explains them.
  function endReuseInputsMode() {
    if (!state.reuseSource) {
      return;
    }
    state.reuseSource = null;
    state.ownTextReplaceLessonId = "";
    setMixedReviewIntent(null);
    setStudySelection(null);
    state.enteredTopic = "";
    state.ownTextSource = null;
    state.ownTextTitleMode = "pending";
    state.ownTextMeanings = {};
    state.ownTextHints = {};
    if (dom.universalTextInput) {
      dom.universalTextInput.value = "";
    }
    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.value = PRACTICE_FORMATS.AUTO;
    }
    clearReferenceImageState();
    renderReuseInputsNotice();
  }

  // Open the existing create form prefilled with an episode's saved inputs. The
  // source episode is only read here. From the form, "Generate as new" creates a
  // separate episode; "Regenerate this episode" replaces the source episode's
  // content, which is why reuseSource keeps its lessonId.
  function openCreateEpisodeWithReusedInputs(sourceInputs, source) {
    const model = buildReusedInputsFormModel(sourceInputs, {
      availablePracticeFormats: listPracticeFormatOptionValues()
    });

    clearErrors();
    state.ownTextReplaceLessonId = "";

    state.enteredTopic = model.text;
    if (dom.universalTextInput) {
      dom.universalTextInput.value = model.text;
    }
    state.referenceImages = model.images.map(function (image) {
      return { mimeType: image.mimeType, dataUrl: image.dataUrl, byteLength: image.byteLength, name: "" };
    });
    if (dom.universalImageInput) {
      dom.universalImageInput.value = "";
    }
    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.value = model.practiceFormat;
    }
    const savedOwnTextConfirmation = model.ownTextConfirmation || null;
    state.ownTextSource = model.practiceFormat === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION ? model.text : null;
    state.ownTextTitleMode = savedOwnTextConfirmation && ["none", "first_block"].includes(savedOwnTextConfirmation.titleMode)
      ? savedOwnTextConfirmation.titleMode
      : "pending";
    state.ownTextMeanings = savedOwnTextConfirmation
      ? Object.assign({}, savedOwnTextConfirmation.meanings || {})
      : {};
    state.ownTextHints = savedOwnTextConfirmation
      ? Object.assign({}, savedOwnTextConfirmation.hints || {})
      : {};
    if (dom.memorizationTitleMode) {
      dom.memorizationTitleMode.value = state.ownTextTitleMode;
    }
    state.reuseSource = {
      lessonId: source.lessonId,
      revision: source.revision || null,
      switchId: source.switchId || null,
      cloudReadOnly: source.cloudReadOnly === true,
      displayName: source.displayName,
      limitations: model.limitations,
      previousVersionAvailable: Boolean(source.previousVersionAvailable)
    };

    // A Mixed Review episode reuses its topics too, so the new request stays a Mixed
    // Review. If the catalog cannot describe the saved ids, say so and fall back to
    // the saved text as an ordinary Active Production request.
    setMixedReviewIntent(null);
    setStudySelection(null);
    if (model.mixedReview) {
      const summary = studyContextController && studyContextController.describeMixedReview
        ? studyContextController.describeMixedReview(model.mixedReview)
        : null;
      if (summary) {
        setMixedReviewIntent({
          currentTopicIds: model.mixedReview.currentTopicIds,
          reviewTopicIds: model.mixedReview.reviewTopicIds,
          summary: summary
        });
      } else {
        state.reuseSource.limitations = state.reuseSource.limitations.concat(
          "Это занятие было смешанным повторением, но его сохранённые темы не удалось найти в каталоге. Текст использован как обычный запрос формата «Говорю сам»."
        );
      }
    }

    // The saved library tags of an ordinary lesson request are restored too, so a new
    // version keeps being found by the same topics unless the learner removes them.
    if (model.studySelection) {
      const tagSummary = studyContextController && studyContextController.describeStudySelection
        ? studyContextController.describeStudySelection(model.studySelection)
        : null;
      if (tagSummary) {
        setStudySelection({
          lessonNumber: model.studySelection.lessonNumber,
          topicIds: model.studySelection.topicIds,
          summary: tagSummary
        });
      } else {
        state.reuseSource.limitations = state.reuseSource.limitations.concat(
          "У этого занятия были сохранены темы, но их не удалось сопоставить с каталогом, поэтому новая версия сохранится без тем."
        );
      }
    }

    applyRoute({ view: "create" });

    updateGenerationFormState();
  }

  // Fetch a saved episode's inputs on demand and open them in the create form.
  async function reuseInputsFromLibraryLesson(lessonId, request) {
    const isCurrentRequest = function () {
      return state.pendingReuseRequest === request && request.lessonId === lessonId
        && state.route.view === "create" && !state.isGenerating;
    };
    if (!isCurrentRequest()) {
      return;
    }
    if (state.isLoadingSourceInputs) {
      return;
    }

    if (state.isGenerating) {
      showErrors(["Занятие создаётся. Дождитесь окончания, прежде чем использовать исходные данные."]);
      return;
    }

    const normalizedLessonId = String(lessonId || "").trim();
    const libraryEntry = (state.libraryLessons || []).find(function (entry) {
      return String(entry && entry.lessonId || "").trim() === normalizedLessonId;
    });
    if (!normalizedLessonId) {
      showErrors([NO_SAVED_INPUTS_MESSAGE]);
      return;
    }

    const displayName = String(libraryEntry && (libraryEntry.customDisplayName || libraryEntry.title) || "").trim();
    const previousVersionAvailable = Boolean(libraryEntry && libraryEntry.previousVersionAvailable);
    state.isLoadingSourceInputs = true;

    try {
      const revision = request && request.revision;
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedLessonId) + "/source-inputs"
        + (revision ? "?rev=" + encodeURIComponent(revision) : "")
        + (request?.switchId ? "&switchId=" + encodeURIComponent(request.switchId) : ""));
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!isCurrentRequest()) {
        return;
      }
      if (!response.ok || !payload || payload.status !== "ok" || !payload.sourceInputs) {
        const errorCodes = payload && Array.isArray(payload.errorCodes) ? payload.errorCodes : [];
        if (errorCodes.includes("LIBRARY_SOURCE_INPUTS_NOT_FOUND")) {
          showErrors([NO_SAVED_INPUTS_MESSAGE]);
          return;
        }
        showErrors([
          RuMessages.describeActionFailure(SOURCE_INPUTS_LOAD_FAILED_MESSAGE, payload) + " Попробуйте ещё раз."
        ]);
        return;
      }

      if (normalizedLessonId.startsWith("cloud-") && Number.isFinite(payload.expiresAt)) {
        const forget = () => {
          if (state.reuseSource?.lessonId === normalizedLessonId) globalScope.location.replace("/create");
        };
        globalScope.setTimeout(forget, Math.max(0, payload.expiresAt - Date.now()));
        if (globalScope.BroadcastChannel) {
          const channel = new globalScope.BroadcastChannel("learning-owner-session");
          channel.onmessage = event => { if (event.data === "ended") { channel.close(); forget(); } };
        }
      }
      openCreateEpisodeWithReusedInputs(payload.sourceInputs, {
        lessonId: normalizedLessonId,
        revision: payload.revision,
        switchId: payload.switchId,
        cloudReadOnly: normalizedLessonId.startsWith("cloud-") && payload.canReplace !== true,
        displayName,
        previousVersionAvailable
      });
    } catch (_error) {
      if (isCurrentRequest()) {
        showErrors([SOURCE_INPUTS_LOAD_FAILED_MESSAGE + " Попробуйте ещё раз."]);
      }
    } finally {
      state.isLoadingSourceInputs = false;
      if (state.pendingReuseRequest === request) {
        state.pendingReuseRequest = null;
      }
    }
  }

  function openGeneratedEpisode(normalizedResponse) {
    const generatedLessonId = String(normalizedResponse && normalizedResponse.lessonId || "").trim() || null;
    if (!generatedLessonId) {
      return false;
    }
    globalScope.location.assign(buildLearningPlayerUrl(generatedLessonId, 0));
    return true;
  }

  async function refreshLibraryAfterGeneration(normalizedResponse) {
    const generatedRequestId = String(normalizedResponse && normalizedResponse.requestId || "").trim() || null;
    await refreshLibraryLessons();

    const resolvedLessonId = resolveLibraryLessonIdForRequestId(state.libraryLessons, generatedRequestId);
    if (!resolvedLessonId) {
      return null;
    }

    if (state.route && state.route.view === "library") {
      renderLibraryLessons();
    }

    return resolvedLessonId;
  }

  // Study Context card (scripts/study-context.js). It only prepares this form;
  // generation still starts from the Generate button.
  let studyContextController = null;
  let studyContextLoadPromise = null;

  // "/create?lesson=25&topics=a,b" or "/create?current=a,b&review=c" is the hand-over from the
  // learning app (/app/). Only the shape is read here; the Study Context controller validates
  // the ids against the catalog.
  function readCreateHandoff(search) {
    const params = new URLSearchParams(String(search || ""));
    const list = function (name) { return String(params.get(name) || "").split(",").map(function (id) { return id.trim(); }).filter(Boolean); };
    // Optional: a suggested format and a marker that the request comes from a Home suggestion. Both only
    // shape the prepared form; the controller checks the format against the known ones.
    const extras = { format: String(params.get("format") || "").trim(), fromIdea: params.get("from") === "home" };
    if (params.has("current")) {
      return Object.assign({ currentTopicIds: list("current"), reviewTopicIds: list("review") }, extras);
    }
    if (params.has("topics")) {
      return Object.assign({ lessonNumber: Number(params.get("lesson")), topicIds: list("topics") }, extras);
    }
    return null;
  }

  function initializeStudyContext() {
    if (!globalScope.StudyContext || !dom.generateBtn) {
      return;
    }
    const controller = globalScope.StudyContext.createStudyContextController({
      document: document,
      fetchImpl: globalScope.fetch ? globalScope.fetch.bind(globalScope) : null,
      form: {
        getText: function () { return dom.universalTextInput ? dom.universalTextInput.value : ""; },
        setText: function (text) {
          state.pendingReuseRequest = null;
          state.enteredTopic = text;
          if (dom.universalTextInput) {
            dom.universalTextInput.value = text;
          }
          updateGenerationFormState();
        },
        getFormat: function () { return dom.practiceFormatSelect ? dom.practiceFormatSelect.value : PRACTICE_FORMATS.AUTO; },
        setFormat: function (format) {
          state.pendingReuseRequest = null;
          if (dom.practiceFormatSelect) {
            dom.practiceFormatSelect.value = format;
            applyOwnTextMemorizationMode();
          }
          updateGenerationFormState();
        },
        isBusy: function () { return state.isGenerating; },
        isReusing: function () { return Boolean(state.reuseSource); },
        setMixedReview: function (intent) {
          state.pendingReuseRequest = null;
          setMixedReviewIntent(intent);
        },
        setStudySelection: function (selection) {
          state.pendingReuseRequest = null;
          setStudySelection(selection);
        }
      }
    });
    studyContextController = controller;
    studyContextLoadPromise = controller.load();

    // The sidebar shows the current lesson. It follows the card's summary line, which the controller
    // rewrites whenever the study context is loaded or saved.
    const summary = document.getElementById("studyContextSummary");
    if (summary && typeof globalScope.MutationObserver === "function") {
      new globalScope.MutationObserver(updateShell).observe(summary, { childList: true, characterData: true, subtree: true });
    }
  }

  async function initialize() {
    bindEvents();
    initializeStudyContext();

    // Determine the target view from the URL before touching the DOM.
    const createHandoff = readCreateHandoff(globalScope.location ? globalScope.location.search : "");
    const initialRoute = pathToRoute(globalScope.location ? globalScope.location.pathname : "/");
    const episodeQuery = new URLSearchParams(globalScope.location ? globalScope.location.search : "");
    const reuseInputsOnOpen = initialRoute.view === "create" ? String(episodeQuery.get("reuseFrom") || "").trim() : "";

    // Record initial route in state/UI without creating a duplicate history entry.
    applyRoute(initialRoute, { skipHistoryPush: true });
    // Replace the initial history entry before asynchronous startup can race with navigation.
    applyRoute(initialRoute, { historyMode: "replace" });
    const reuseRequest = reuseInputsOnOpen ? { lessonId: reuseInputsOnOpen, revision: episodeQuery.get("rev"), switchId: episodeQuery.get("switchId") } : null;
    state.pendingReuseRequest = reuseRequest;

    await applyMode({ skipViewSwitch: true });
    await refreshRuntimeModeBadge();
    await refreshLibraryLessons();
    if (reuseInputsOnOpen) {
      await reuseInputsFromLibraryLesson(reuseInputsOnOpen, reuseRequest);
    }

    if (createHandoff && initialRoute.view === "create" && studyContextController && studyContextLoadPromise) {
      await studyContextLoadPromise;
      studyContextController.prepareFromHandoff(createHandoff);
    }
  }

  // The one resolved APP_MODE, shown in the sidebar. Only a developer override mixes services,
  // and then the badge says so instead of pretending to be a single mode.
  async function refreshRuntimeModeBadge() {
    let runtime = null;
    try {
      const response = await fetch("/api/runtime-modes");
      const payload = response.ok ? await response.json() : null;
      state.cloudLibraryEnabled = Boolean(payload && payload.cloudLibraryEnabled);
      if (payload && payload.status === "ok") {
        runtime = {
          appMode: String(payload.appMode || ""),
          label: String(payload.appModeLabel || "").trim() || "режим не определён",
          warning: String(payload.modeWarning || "").trim()
        };
      }
    } catch (_error) {
      runtime = null;
    }
    state.runtimeMode = runtime;
    updateShell();
  }

  function bindEvents() {
    // Restore view when the user navigates with browser Back / Forward.
    globalScope.addEventListener("popstate", function (event) {
        const routeFromState = event.state && (event.state.view === "library" || event.state.view === "create")
        ? event.state
        : pathToRoute(globalScope.location ? globalScope.location.pathname : "/");
      const normalized = normalizeRoute(routeFromState);

      // Only the Create page is allowed to be on screen while an episode is being created.
      if (state.isGenerating && normalized.view !== "create") {
        restoreCreateRouteAfterHistoryMove();
        return;
      }

      state.pendingReuseRequest = null;
      applyRoute(normalized, { skipHistoryPush: true });

    });

    dom.generateBtn.addEventListener("click", onGenerateClicked);

    if (dom.generateView) {
      dom.generateView.addEventListener("input", function () { state.pendingReuseRequest = null; });
      dom.generateView.addEventListener("change", function () { state.pendingReuseRequest = null; });
    }

    if (dom.retryGenerateBtn) {
      dom.retryGenerateBtn.addEventListener("click", onRetryGenerationClicked);
    }

    if (dom.checkLibraryBtn) {
      dom.checkLibraryBtn.addEventListener("click", function () {
        openLibrary();
        return refreshLibraryLessons();
      });
    }

    if (dom.universalTextInput) {
      dom.universalTextInput.addEventListener("input", function () {
        const text = String(dom.universalTextInput.value || "");
        if (state.ownTextSource !== text) {
          state.ownTextSource = text;
          state.ownTextHints = {};
          state.ownTextMeanings = {};
          state.ownTextTitleMode = "pending";
          if (dom.memorizationTitleMode) {
            dom.memorizationTitleMode.value = "pending";
          }
        }
        updateOwnTextTitleCandidate(buildOwnTextMemorizationPreview(text, {
          titleMode: state.ownTextTitleMode,
          hints: state.ownTextHints,
          meanings: state.ownTextMeanings
        }));
        if (dom.memorizationPreview) {
          dom.memorizationPreview.hidden = true;
        }
        updateGenerateButtonState();
      });
    }

    if (dom.memorizationTitleMode) {
      dom.memorizationTitleMode.addEventListener("change", function () {
        const selectedTitleMode = String(dom.memorizationTitleMode.value || "");
        state.ownTextTitleMode = selectedTitleMode === "first_block"
          ? "first_block"
          : selectedTitleMode === "none"
            ? "none"
            : "pending";
        state.ownTextHints = {};
        state.ownTextMeanings = {};
        if (dom.memorizationPreview && !dom.memorizationPreview.hidden) {
          showOwnTextMemorizationPreview();
        }
      });
    }

    if (dom.memorizationStages) {
      dom.memorizationStages.addEventListener("input", function (event) {
        const input = event.target;
        if (!input || !input.matches) return;
        if (input.matches(".memorization-hint-input")) {
          const paragraphId = String(input.getAttribute("data-hint-for") || "");
          state.ownTextHints[paragraphId] = String(input.value || "");
          const preview = buildOwnTextMemorizationPreview(
            String(dom.universalTextInput && dom.universalTextInput.value || ""),
            { titleMode: state.ownTextTitleMode, hints: state.ownTextHints, meanings: state.ownTextMeanings }
          );
          const paragraph = preview.paragraphs.find(function (item) { return item.id === paragraphId; });
          const verified = isValidOwnTextHint(paragraph, String(input.value || ""));
          const status = dom.memorizationStages.querySelector('[data-hint-status-for="' + paragraphId + '"]');
          if (status) {
            status.textContent = verified
              ? "Проверено: точный префикс исходника"
              : "Не проверено: нужен точный непустой префикс, короче первого предложения";
          }
          renderOwnTextMemorizationWarning(preview);
        }
        if (dom.memorizationPreview && !dom.memorizationPreview.hidden) {
          updateOwnTextConfirmationState(buildOwnTextMemorizationPreview(
            String(dom.universalTextInput && dom.universalTextInput.value || ""),
            { titleMode: state.ownTextTitleMode, hints: state.ownTextHints, meanings: state.ownTextMeanings }
          ));
        }
      });
    }

    if (dom.memorizationMeaningFields) {
      dom.memorizationMeaningFields.addEventListener("input", function (event) {
        const input = event.target;
        if (!input || !input.matches || !input.matches(".memorization-meaning-input")) return;
        const sentenceId = String(input.getAttribute("data-meaning-for") || "");
        state.ownTextMeanings[sentenceId] = String(input.value || "");
        const status = dom.memorizationMeaningFields.querySelector('[data-meaning-status-for="' + sentenceId + '"]');
        if (status) status.textContent = input.value.trim() ? "Заполнено" : "Неподтверждено / не заполнено";
        if (dom.memorizationStages) {
          dom.memorizationStages.querySelectorAll("[data-meaning-preview-for]").forEach(function (preview) {
            if (preview.getAttribute("data-meaning-preview-for") === sentenceId) {
              preview.textContent = "Русский смысл: " + (input.value.trim() || "не заполнен");
            }
          });
          dom.memorizationStages.querySelectorAll("[data-meaning-step-for]").forEach(function (step) {
            if (step.getAttribute("data-meaning-step-for") === sentenceId) {
              step.textContent = "RU 1.0: " + (input.value.trim() || "смысл не заполнен");
            }
          });
        }
        updateOwnTextConfirmationState(buildOwnTextMemorizationPreview(
          String(dom.universalTextInput && dom.universalTextInput.value || ""),
          { titleMode: state.ownTextTitleMode, hints: state.ownTextHints, meanings: state.ownTextMeanings }
        ));
      });
    }

    if (dom.memorizationConfirmBtn) {
      dom.memorizationConfirmBtn.addEventListener("click", async function () {
        if (dom.memorizationConfirmBtn.disabled || state.isGenerating || state.ownTextConfirmationInFlight) return;
        const source = String(dom.universalTextInput && dom.universalTextInput.value || "");
        const preview = buildOwnTextMemorizationPreview(source, {
          titleMode: state.ownTextTitleMode,
          hints: state.ownTextHints,
          meanings: state.ownTextMeanings
        });
        const snapshot = buildOwnTextConfirmationSnapshot(preview);
        const replaceLessonId = state.ownTextReplaceLessonId;
        if (!snapshot || preview.approximateDurationMs > 900000) {
          updateOwnTextConfirmationState(preview);
          return;
        }

        state.ownTextConfirmationInFlight = true;
        updateGenerationFormState();
        updateOwnTextConfirmationState(preview);
        try {
          const sourceRevision = await buildOwnTextSourceRevision(snapshot);
          if (!currentOwnTextSnapshotMatches(snapshot) || replaceLessonId !== state.ownTextReplaceLessonId
            || (replaceLessonId && (!state.reuseSource || state.reuseSource.lessonId !== replaceLessonId))) {
            showErrors(["План изменился во время подтверждения. Проверьте его и подтвердите заново."]);
            return;
          }
          state.ownTextConfirmationInFlight = false;
          await startGeneration({
            ownTextConfirmed: true,
            ownTextSnapshot: snapshot,
            sourceRevision,
            regenerateLessonId: replaceLessonId
          });
        } catch (error) {
          showErrors([error && error.message
            ? error.message
            : "Не удалось безопасно подтвердить план. Проверьте поддержку SHA-256 и повторите попытку."]);
        } finally {
          if (state.ownTextConfirmationInFlight) {
            state.ownTextConfirmationInFlight = false;
            updateGenerationFormState();
          }
        }
      });
    }

    const memorizationManualBtn = document.getElementById("memorizationManualBtn");
    if (memorizationManualBtn) {
      memorizationManualBtn.addEventListener("click", function () {
        if (state.isGenerating || state.ownTextConfirmationInFlight) return;
        state.ownTextReplaceLessonId = "";
        if (dom.memorizationPreview && !dom.memorizationPreview.hidden) {
          dom.memorizationPreview.hidden = true;
          updateGenerationFormState();
          return;
        }
        showOwnTextMemorizationPreview();
        updateGenerationFormState();
      });
    }

    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.addEventListener("change", function () {
        state.ownTextReplaceLessonId = "";
        hideRegenerateConfirmModal();
        // A Mixed Review only exists as an Active Production Drill.
        if (state.mixedReview && getSelectedPracticeFormatFromDom() !== PRACTICE_FORMATS.ACTIVE_PRODUCTION_DRILL) {
          setMixedReviewIntent(null);
        }
        applyOwnTextMemorizationMode();
        updateGenerateButtonState();
      });
    }

    if (dom.mixedReviewRemoveBtn) {
      dom.mixedReviewRemoveBtn.addEventListener("click", function () {
        setMixedReviewIntent(null);
      });
    }

    if (dom.studySelectionRemoveBtn) {
      dom.studySelectionRemoveBtn.addEventListener("click", function () {
        setStudySelection(null);
      });
    }

    if (dom.universalImageSelectBtn && dom.universalImageInput) {
      dom.universalImageSelectBtn.addEventListener("click", function () {
        dom.universalImageInput.click();
      });
    }

    if (dom.universalImageRemoveBtn) {
      dom.universalImageRemoveBtn.addEventListener("click", function () {
        clearReferenceImageState();
        updateGenerateButtonState();
      });
    }

    if (dom.universalImageDropZone && dom.universalImageInput) {
      dom.universalImageDropZone.addEventListener("click", function () {
        dom.universalImageInput.click();
      });

      dom.universalImageDropZone.addEventListener("keydown", function (event) {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          dom.universalImageInput.click();
        }
      });

      dom.universalImageDropZone.addEventListener("dragenter", function (event) {
        event.preventDefault();
        dom.universalImageDropZone.classList.add("is-drag-over");
      });

      dom.universalImageDropZone.addEventListener("dragover", function (event) {
        event.preventDefault();
        dom.universalImageDropZone.classList.add("is-drag-over");
      });

      dom.universalImageDropZone.addEventListener("dragleave", function (event) {
        if (!dom.universalImageDropZone.contains(event.relatedTarget)) {
          dom.universalImageDropZone.classList.remove("is-drag-over");
        }
      });

      dom.universalImageDropZone.addEventListener("drop", async function (event) {
        event.preventDefault();
        dom.universalImageDropZone.classList.remove("is-drag-over");
        await ingestReferenceImageFiles(extractReferenceImageFilesFromDataTransfer(event.dataTransfer), {
          missingMessage: "Перетащите один или несколько файлов с картинками в область загрузки.",
          invalidReadMessage: "Не удалось прочитать перетащенную картинку. Попробуйте другой файл."
        });
      });
    }

    if (dom.universalImageInput) {
      dom.universalImageInput.addEventListener("change", async function () {
        const files = listFromArrayLike(dom.universalImageInput.files).filter(Boolean);
        await ingestReferenceImageFiles(files, {
          missingMessage: "Выберите картинку.",
          invalidReadMessage: "Не удалось прочитать картинку. Попробуйте выбрать другой файл."
        });
        // Let the same file be chosen again after it has been removed.
        dom.universalImageInput.value = "";
      });
    }

    if (dom.generateView) {
      dom.generateView.addEventListener("paste", async function (event) {
        if (!canIngestReferenceImage()) {
          return;
        }
        const files = extractReferenceImageFilesFromDataTransfer(event.clipboardData);
        if (files.length === 0) {
          return;
        }
        event.preventDefault();
        await ingestReferenceImageFiles(files, {
          missingMessage: "Вставьте картинку из буфера обмена на странице «Создать занятие».",
          invalidReadMessage: "Не удалось прочитать вставленную картинку. Попробуйте скопировать её снова."
        });
      });
    }

    if (dom.generateNewBtn) {
      dom.generateNewBtn.addEventListener("click", function () {
        openCreateEpisode();
      });
    }

    if (dom.backToLibraryFromGenBtn) {
      dom.backToLibraryFromGenBtn.addEventListener("click", function () {
        openLibrary();
      });
    }

    if (dom.librarySearch) {
      dom.librarySearch.addEventListener("input", function () {
        renderLibraryLessons();
      });
    }

    if (dom.librarySortHeaders && dom.librarySortHeaders.length) {
      for (const sortHeader of dom.librarySortHeaders) {
        sortHeader.addEventListener("click", function () {
          const key = String(sortHeader.getAttribute("data-sort-key") || "").trim().toLowerCase();
          if (!key) {
            return;
          }

          if (state.librarySortKey === key) {
            state.librarySortDirection = state.librarySortDirection === "asc" ? "desc" : "asc";
          } else {
            state.librarySortKey = key;
            state.librarySortDirection = key === "created" ? "desc" : "asc";
          }

          renderLibraryLessons();
        });
      }
    }

    if (dom.librarySelectAllVisible) {
      dom.librarySelectAllVisible.addEventListener("change", function () {
        const visibleLessons = getVisibleLibraryLessons();
        const shouldSelectAll = Boolean(dom.librarySelectAllVisible.checked);

        for (const lesson of visibleLessons) {
          const id = String(lesson && lesson.lessonId || "").trim();
          if (!id) {
            continue;
          }
          if (shouldSelectAll) {
            state.librarySelectedLessonIds.add(id);
          } else {
            state.librarySelectedLessonIds.delete(id);
          }
        }

        renderLibraryLessons();
      });
    }

    if (dom.bulkDeleteBtn) {
      dom.bulkDeleteBtn.addEventListener("click", async function () {
        await bulkDeleteSelectedLessons();
      });
    }

    if (dom.bulkDownloadMp3Btn) {
      dom.bulkDownloadMp3Btn.addEventListener("click", async function () {
        await bulkDownloadSelectedLessonMp3s();
      });
    }

    if (dom.regenerateBtn) {
      dom.regenerateBtn.addEventListener("click", function () {
        showRegenerateConfirmModal();
      });
    }

    if (dom.regenerateConfirmCancel) {
      dom.regenerateConfirmCancel.addEventListener("click", function () {
        hideRegenerateConfirmModal();
      });
    }

    if (dom.regenerateConfirmOk) {
      dom.regenerateConfirmOk.addEventListener("click", async function () {
        if (!dom.regenerateConfirmModal || dom.regenerateConfirmModal.hidden || state.isGenerating) return;
        const lessonId = state.reuseSource ? state.reuseSource.lessonId : null;
        hideRegenerateConfirmModal();
        if (lessonId) {
          if (getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION) {
            state.ownTextReplaceLessonId = lessonId;
            if (dom.memorizationPreview && !dom.memorizationPreview.hidden) {
              showOwnTextMemorizationPreview();
              updateGenerationFormState();
              return;
            }
          }
          await startGeneration({ regenerateLessonId: lessonId });
        }
      });
    }

    // The sidebar offers ways out of this page. While an episode is being created (possibly a paid call),
    // leaving would lose its progress and its result on screen, so the browser asks first.
    globalScope.addEventListener("beforeunload", function (event) {
      if (state.isGenerating) {
        event.preventDefault();
        event.returnValue = "";
      }
    });

    // The two local sections open in place, exactly like the buttons in the page headers. Every other
    // sidebar link is an ordinary navigation to the Learning App.
    dom.nav.addEventListener("click", function (event) {
      const link = event.target && typeof event.target.closest === "function" ? event.target.closest("a[data-nav]") : null;
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const section = link.getAttribute("data-nav");
      if (section !== "create" && section !== "table") {
        return;
      }
      event.preventDefault();
      if (link.getAttribute("aria-current") === "page") {
        return;
      }
      if (section === "create") {
        openCreateEpisode();
      } else {
        openLibrary();
      }
    });

  }

  async function applyMode(options) {
    const skipViewSwitch = options && options.skipViewSwitch;
    clearErrors();
    dom.progressPanel.hidden = true;
    if (!skipViewSwitch) {
      openLibrary({ skipHistoryPush: true });
    }

    setGenerationControlsEnabled(true);
    if (dom.sampleModeNote) {
      dom.sampleModeNote.textContent =
        "Создайте или откройте занятие, чтобы начать шэдоуинг.";
    }

    if (dom.practiceFormatSelect) {
      dom.practiceFormatSelect.value = PRACTICE_FORMATS.AUTO;
    }

    if (dom.universalTextInput) {
      dom.universalTextInput.value = "";
    }
    clearReferenceImageState();

    state.assetsReady = true;
    if (dom.libraryPanel) {
      dom.libraryPanel.hidden = false;
    }
    updateGenerationFormState();
  }

  function setLibraryStatus(message) {
    if (!dom.libraryStatus) {
      return;
    }
    const text = String(message || "");
    dom.libraryStatus.textContent = text;
    dom.libraryStatus.hidden = !text;
    dom.libraryStatus.setAttribute("role", "status");
    dom.libraryStatus.setAttribute("aria-live", "polite");
    dom.libraryStatus.classList.remove("is-error");
  }

  function showLibraryDeleteBlocked(message) {
    setLibraryStatus(message);
    if (!dom.libraryStatus) {
      return;
    }
    dom.libraryStatus.setAttribute("role", "alert");
    dom.libraryStatus.setAttribute("aria-live", "assertive");
    dom.libraryStatus.classList.add("is-error");

    const link = document.createElement("a");
    link.href = "/#/lessons";
    link.textContent = "Открыть «Мои занятия» для проверки облака";
    dom.libraryStatus.appendChild(document.createTextNode(" "));
    dom.libraryStatus.appendChild(link);
  }

  function updateLibraryFooterSummary() {
    if (!dom.libraryFooterSummary) {
      return;
    }

    const totalCount = Array.isArray(state.libraryLessons) ? state.libraryLessons.length : 0;
    const selectedCount = state.librarySelectedLessonIds ? state.librarySelectedLessonIds.size : 0;

    if (selectedCount > 0) {
      dom.libraryFooterSummary.textContent = selectedCount + "/" + totalCount;
      return;
    }

    dom.libraryFooterSummary.textContent = String(totalCount);
  }

  function formatLibrarySavedAt(savedAt) {
    const value = String(savedAt || "").trim();
    if (!value) {
      return "unknown save date";
    }
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      return value;
    }
    return date.toLocaleString("ru-RU");
  }

  function formatLibraryDate(value) {
    const normalized = String(value || "").trim();
    if (!normalized) {
      return "unknown";
    }
    const date = new Date(normalized);
    if (!Number.isFinite(date.getTime())) {
      return normalized;
    }
    return date.toLocaleString("ru-RU");
  }

  function formatDurationSeconds(seconds) {
    const numeric = Number(seconds);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return "—";
    }
    const totalSeconds = Math.round(numeric);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    if (mins <= 0) {
      return `${secs} с`;
    }
    return `${mins} мин ${secs.toString().padStart(2, "0")} с`;
  }

  function formatByteSize(bytes) {
    const numeric = Number(bytes);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return "—";
    }
    const units = ["Б", "КБ", "МБ", "ГБ"];
    let value = numeric;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    const decimals = value >= 10 || unitIndex === 0 ? 0 : 1;
    return `${value.toFixed(decimals)} ${units[unitIndex]}`;
  }

  function resolveLibraryDuration(lesson) {
    const stats = lesson && lesson.episodeStats && typeof lesson.episodeStats === "object"
      ? lesson.episodeStats
      : null;
    if (stats && Number.isFinite(Number(stats.actualAudioDurationSec))) {
      return Number(stats.actualAudioDurationSec);
    }
    if (stats && Number.isFinite(Number(stats.estimatedDurationSec))) {
      return Number(stats.estimatedDurationSec);
    }
    return null;
  }

  function resolveLibraryLessonDisplayName(lesson) {
    const displayName = String(lesson && lesson.displayName || "").trim();
    if (displayName) {
      return displayName;
    }

    const title = String(lesson && lesson.title || "").trim();
    const topic = String(lesson && lesson.topic || "").trim();
    if (!title && !topic) {
      return "Занятие без названия";
    }
    if (!title) {
      return topic;
    }
    if (!topic) {
      return title;
    }
    if (title.toLowerCase().includes(topic.toLowerCase())) {
      return title;
    }
    return title + " - " + topic;
  }

  function resolveLibraryLessonTypeLabel(lesson) {
    const canonicalType = String(lesson && lesson.canonicalEpisodeType || "").trim();
    if (!canonicalType) {
      return "Не указан";
    }

    // The four current formats use their learner-facing names; older types keep a plain Russian label.
    const normalized = canonicalType.toLowerCase();
    const TYPE_LABELS = {
      active_production_drill: "Говорю сам",
      guided_grammar_lesson: "Разбираю грамматику",
      progressive_grammar_drill: "Слушаю и повторяю",
      dialogue_practice: "Диалоги",
      textbook_exercise_drill: "Упражнение из учебника",
      transformation_drill: "Преобразование форм",
      vocabulary_drill: "Слова",
      shadowing_marathon: "Шэдоуинг"
    };
    return TYPE_LABELS[normalized] || canonicalType;
  }

  function resolveLibraryLessonRequestedTopic(lesson) {
    const requestedTopic = String(lesson && lesson.requestedTopic || "").trim();
    if (requestedTopic) {
      return requestedTopic;
    }
    const topic = String(lesson && lesson.topic || "").trim();
    return topic || "unknown";
  }

  function getVisibleLibraryLessons() {
    const allLessons = Array.isArray(state.libraryLessons) ? state.libraryLessons.slice() : [];
    const searchTerm = String(dom.librarySearch && dom.librarySearch.value || "").trim().toLowerCase();
    const sortKey = String(state.librarySortKey || "created").trim().toLowerCase();
    const sortDirection = String(state.librarySortDirection || "desc").trim().toLowerCase();

    let lessons = allLessons;

    if (searchTerm) {
      lessons = lessons.filter(function (lesson) {
        const displayName = resolveLibraryLessonDisplayName(lesson).toLowerCase();
        return displayName.includes(searchTerm);
      });
    }

    lessons.sort(function (a, b) {
      let compareValue = 0;

      if (sortKey === "type") {
        compareValue = resolveLibraryLessonTypeLabel(a).localeCompare(resolveLibraryLessonTypeLabel(b));
      } else if (sortKey === "topic") {
        compareValue = resolveLibraryLessonRequestedTopic(a).localeCompare(resolveLibraryLessonRequestedTopic(b));
      } else if (sortKey === "transcript") {
        const aStats = a && a.episodeStats && typeof a.episodeStats === "object" ? a.episodeStats : {};
        const bStats = b && b.episodeStats && typeof b.episodeStats === "object" ? b.episodeStats : {};
        compareValue = Number(aStats.transcriptSizeBytes || 0) - Number(bStats.transcriptSizeBytes || 0);
      } else if (sortKey === "audio") {
        compareValue = Number(resolveLibraryDuration(a) || 0) - Number(resolveLibraryDuration(b) || 0);
      } else if (sortKey === "plays") {
        const aStats = a && a.episodeStats && typeof a.episodeStats === "object" ? a.episodeStats : {};
        const bStats = b && b.episodeStats && typeof b.episodeStats === "object" ? b.episodeStats : {};
        compareValue = Number(aStats.playCount || 0) - Number(bStats.playCount || 0);
      } else if (sortKey === "favorite") {
        compareValue = Number(Boolean(a && a.isFavorite)) - Number(Boolean(b && b.isFavorite));
      } else {
        const aTime = new Date(a && (a.savedAt || a.createdAt) || 0).getTime();
        const bTime = new Date(b && (b.savedAt || b.createdAt) || 0).getTime();
        compareValue = aTime - bTime;
      }

      return sortDirection === "asc" ? compareValue : -compareValue;
    });

    return lessons;
  }

  function updateLibrarySortIndicators() {
    if (!dom.librarySortHeaders || !dom.librarySortHeaders.length) {
      return;
    }

    for (const header of dom.librarySortHeaders) {
      const key = String(header.getAttribute("data-sort-key") || "").trim().toLowerCase();
      const isActive = key === state.librarySortKey;
      const baseLabel = String(header.getAttribute("data-label") || header.textContent || "").replace(/\s[▲▼]$/, "");
      if (!header.getAttribute("data-label")) {
        header.setAttribute("data-label", baseLabel);
      }
      header.classList.toggle("is-active", isActive);
      header.textContent = baseLabel + (isActive ? (state.librarySortDirection === "asc" ? " ▲" : " ▼") : "");
    }
  }

  function renderLibraryLessons() {
    if (!dom.libraryList) {
      return;
    }

    dom.libraryList.innerHTML = "";
    const lessons = getVisibleLibraryLessons();

    syncLibraryBulkActions(lessons);

    if (lessons.length === 0) {
      setLibraryStatus("Нет занятий, подходящих под поиск.");
      updateLibrarySortIndicators();
      updateLibraryFooterSummary();
      return;
    }

    setLibraryStatus("Сохранённых занятий: " + lessons.length);
    updateLibrarySortIndicators();

    const visibleLessonIds = lessons.map(function (lesson) {
      return String(lesson && lesson.lessonId || "").trim();
    }).filter(Boolean);

    for (const lesson of lessons) {
      const lessonId = String(lesson && lesson.lessonId || "").trim();
      const isFavorite = Boolean(lesson && lesson.isFavorite);
      const isSelected = state.librarySelectedLessonIds.has(lessonId);
      const row = document.createElement("tr");
      row.className = "library-row";
      row.dataset.lessonId = lessonId;

      const selectCell = document.createElement("td");
      selectCell.className = "library-cell library-cell-select";

      const selectWrap = document.createElement("label");
      selectWrap.className = "library-table-select";
      const selectCheckbox = document.createElement("input");
      selectCheckbox.type = "checkbox";
      selectCheckbox.dataset.libraryLessonId = lessonId;
      selectCheckbox.checked = isSelected;
      selectCheckbox.setAttribute("aria-label", "Выбрать занятие " + resolveLibraryLessonDisplayName(lesson));
      selectCheckbox.addEventListener("click", function (event) {
        event.preventDefault();

        const currentlySelected = state.librarySelectedLessonIds.has(lessonId);
        const nextSelected = !currentlySelected;
        const anchorId = String(state.libraryLastClickedLessonId || "").trim();

        if (event.shiftKey && anchorId && anchorId !== lessonId) {
          const anchorIndex = visibleLessonIds.indexOf(anchorId);
          const currentIndex = visibleLessonIds.indexOf(lessonId);

          if (anchorIndex >= 0 && currentIndex >= 0) {
            const fromIndex = Math.min(anchorIndex, currentIndex);
            const toIndex = Math.max(anchorIndex, currentIndex);
            for (let index = fromIndex; index <= toIndex; index += 1) {
              const rangeId = visibleLessonIds[index];
              if (!rangeId) {
                continue;
              }
              if (nextSelected) {
                state.librarySelectedLessonIds.add(rangeId);
              } else {
                state.librarySelectedLessonIds.delete(rangeId);
              }
            }
          } else if (nextSelected) {
            state.librarySelectedLessonIds.add(lessonId);
          } else {
            state.librarySelectedLessonIds.delete(lessonId);
          }
        } else if (nextSelected) {
          state.librarySelectedLessonIds.add(lessonId);
        } else {
          state.librarySelectedLessonIds.delete(lessonId);
        }

        state.libraryLastClickedLessonId = lessonId;
        renderLibraryLessons();
      });
      selectWrap.appendChild(selectCheckbox);
      selectCell.appendChild(selectWrap);

      const typeCell = document.createElement("td");
      typeCell.className = "library-cell";
      typeCell.textContent = resolveLibraryLessonTypeLabel(lesson);

      const titleCell = document.createElement("td");
      titleCell.className = "library-cell library-cell-title";
      const title = document.createElement("div");
      title.className = "library-table-title";
      const displayName = resolveLibraryLessonDisplayName(lesson);
      if (lessonId) {
        const topicLink = document.createElement("a");
        topicLink.className = "library-table-topic-link";
        topicLink.href = buildLearningPlayerUrl(lessonId, 0);
        topicLink.textContent = displayName;
        topicLink.setAttribute("aria-label", "Открыть занятие " + displayName);
        title.appendChild(topicLink);
      } else {
        title.textContent = displayName;
      }
      titleCell.appendChild(title);

      const createdCell = document.createElement("td");
      createdCell.className = "library-cell";
      createdCell.textContent = formatLibraryDate(lesson && lesson.createdAt);

      const stats = lesson && lesson.episodeStats && typeof lesson.episodeStats === "object"
        ? lesson.episodeStats
        : {};

      const generationMode = String(stats.generationMode || "").toLowerCase();
      const speechMode = String(stats.speechMode || "").toLowerCase();
      const isTranscriptMock = generationMode === "mock";
      const isAudioMock = speechMode === "mock";

      const transcriptCell = document.createElement("td");
      transcriptCell.className = "library-cell" + (isTranscriptMock ? " library-cell-mock" : "");
      const transcriptSize = Number(stats.transcriptSizeBytes || 0);
      transcriptCell.textContent = transcriptSize > 0 ? formatByteSize(transcriptSize) : "—";

      const audioCell = document.createElement("td");
      audioCell.className = "library-cell" + (isAudioMock ? " library-cell-mock" : "");
      audioCell.textContent = formatDurationSeconds(resolveLibraryDuration(lesson));

      const playsCell = document.createElement("td");
      playsCell.className = "library-cell";
      playsCell.textContent = Number.isFinite(Number(stats.playCount)) ? String(Number(stats.playCount)) : "0";

      const favoriteCell = document.createElement("td");
      favoriteCell.className = "library-cell";
      const favoriteBtn = document.createElement("button");
      favoriteBtn.type = "button";
      favoriteBtn.className = "library-favorite-toggle star-toggle-btn" + (isFavorite ? " is-favorite" : "");
      favoriteBtn.textContent = isFavorite ? "★" : "☆";
      favoriteBtn.setAttribute("aria-label", (isFavorite ? "Убрать из избранного: " : "Добавить в избранное: ") + resolveLibraryLessonDisplayName(lesson));
      favoriteBtn.setAttribute("title", isFavorite ? "Убрать из избранного" : "В избранное");
      favoriteBtn.addEventListener("click", async function (event) {
        event.stopPropagation();
        const updated = await updateLibraryLesson(lessonId, {
          isFavorite: !isFavorite
        });
        if (updated) {
          renderLibraryLessons();
        }
      });
      favoriteCell.appendChild(favoriteBtn);

      row.appendChild(selectCell);
      row.appendChild(typeCell);
      row.appendChild(titleCell);
      row.appendChild(createdCell);
      row.appendChild(transcriptCell);
      row.appendChild(audioCell);
      row.appendChild(playsCell);
      row.appendChild(favoriteCell);

      dom.libraryList.appendChild(row);
    }
  }

  function syncLibraryBulkActions(visibleLessons) {
    const visibleIds = new Set((visibleLessons || []).map(function (lesson) {
      return String(lesson && lesson.lessonId || "").trim();
    }).filter(Boolean));

    // Keep only selections that still exist in the loaded library list
    const existingIds = new Set((state.libraryLessons || []).map(function (lesson) {
      return String(lesson && lesson.lessonId || "").trim();
    }).filter(Boolean));

    for (const selectedId of state.librarySelectedLessonIds) {
      if (!existingIds.has(selectedId)) {
        state.librarySelectedLessonIds.delete(selectedId);
      }
    }

    const selectedCount = state.librarySelectedLessonIds.size;

    if (dom.bulkDeleteBtn) {
      dom.bulkDeleteBtn.disabled = selectedCount === 0;
    }

    if (dom.bulkDownloadMp3Btn) {
      dom.bulkDownloadMp3Btn.disabled = selectedCount === 0;
    }

    if (dom.librarySelectAllVisible) {
      const visibleCount = visibleIds.size;
      let selectedVisibleCount = 0;
      for (const id of visibleIds) {
        if (state.librarySelectedLessonIds.has(id)) {
          selectedVisibleCount += 1;
        }
      }
      dom.librarySelectAllVisible.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleCount;
      dom.librarySelectAllVisible.checked = visibleCount > 0 && selectedVisibleCount === visibleCount;
      dom.librarySelectAllVisible.disabled = visibleCount === 0;
    }

    updateLibraryFooterSummary();
  }

  async function updateLibraryLesson(lessonId, updates) {
    const normalizedId = String(lessonId || "").trim();
    if (!normalizedId) {
      return false;
    }

    try {
      const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedId), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(updates || {})
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok") {
        showErrors(buildActionFailureLines("Не удалось обновить занятие.", payload));
        setLibraryStatus("Не удалось обновить занятие.");
        return false;
      }

      state.libraryLessons = (state.libraryLessons || []).map(function (entry) {
        if (String(entry && entry.lessonId || "").trim() !== normalizedId) {
          return entry;
        }
        return Object.assign({}, entry, updates || {});
      });

      return true;
    } catch (_error) {
      showErrors(["Не удалось обновить занятие."]);
      setLibraryStatus("Не удалось обновить занятие.");
      return false;
    }
  }

  async function refreshLibraryLessons() {
    if (!dom.libraryList) {
      return;
    }

    setLibraryStatus("Загружаю сохранённые занятия...");
    try {
      const response = await fetch("/api/library/lessons");
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }

      if (!response.ok || !payload || payload.status !== "ok" || !Array.isArray(payload.lessons)) {
        setLibraryStatus("Не удалось загрузить сохранённые занятия.");
        state.libraryLessons = [];
        renderLibraryLessons();
        return;
      }

      state.libraryLessons = payload.lessons;
      syncLibraryBulkActions(getVisibleLibraryLessons());
      renderLibraryLessons();
    } catch (_error) {
      setLibraryStatus("Не удалось загрузить сохранённые занятия.");
      state.libraryLessons = [];
      syncLibraryBulkActions([]);
      renderLibraryLessons();
    }
  }

  async function bulkDeleteSelectedLessons() {
    const selectedIds = Array.from(state.librarySelectedLessonIds || []);
    if (selectedIds.length === 0) {
      return;
    }

    const safety = await verifyLibraryLessonsBeforeDelete(selectedIds);
    if (!safety.allowed) {
      showLibraryDeleteBlocked(safety.message);
      return;
    }

    state.pendingDeleteEpisodeIds = selectedIds;
    if (!globalScope.confirm(deleteConfirmationMessage(selectedIds.length))) {
      state.pendingDeleteEpisodeIds = [];
      return;
    }
    await confirmEpisodeDelete();
  }

  function isRealManagedLibraryLesson(lesson) {
    if (!lesson || lesson.storageKind !== "episode_real_package") {
      return false;
    }
    const stats = lesson.episodeStats && typeof lesson.episodeStats === "object"
      ? lesson.episodeStats
      : {};
    const speech = String(stats.speechMode || "").trim().toLowerCase();
    const generation = String(stats.generationMode || "").trim().toLowerCase();
    return (speech === "azure" || speech === "real") && generation !== "" && generation !== "mock";
  }

  async function readPublishJson(method, path, body, token) {
    const headers = {};
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (token) {
      headers["X-Publish-Token"] = token;
    }
    try {
      const response = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }
      if (!response.ok || !payload || payload.status === "error") {
        return null;
      }
      return payload;
    } catch (_error) {
      return null;
    }
  }

  async function verifyLibraryLessonsBeforeDelete(selectedIds) {
    const lessonsById = new Map((state.libraryLessons || []).map(function (lesson) {
      return [String(lesson && lesson.lessonId || "").trim(), lesson];
    }));
    const realIds = selectedIds.filter(function (id) {
      return isRealManagedLibraryLesson(lessonsById.get(id));
    });

    if (realIds.length === 0) {
      return { allowed: true, message: "" };
    }

    const config = await readPublishJson("GET", "/api/publish/config");
    if (!config || config.status !== "ok" || !config.configured) {
      return {
        allowed: false,
        message: "Подключение к облаку не настроено. Перейдите в «Мои занятия», чтобы проверить настройки перед удалением реальных занятий."
      };
    }

    const status = await readPublishJson("POST", "/api/publish/refresh-status", {}, config.token);
    if (!status || status.status !== "ok") {
      return {
        allowed: false,
        message: "Не удалось проверить состояние облака. Перейдите в «Мои занятия» и повторите проверку перед удалением реальных занятий."
      };
    }
    if (!status.session || status.session.signedIn !== true || !status.check || status.check.fresh !== true || status.check.error) {
      return {
        allowed: false,
        message: "Облачный статус не подтверждён. Перейдите в «Мои занятия», войдите в облако и повторите проверку перед удалением реальных занятий."
      };
    }

    const episodes = status.episodes && typeof status.episodes === "object" ? status.episodes : {};
    const blockedPublished = [];
    const blockedUnknown = [];
    for (const lessonId of realIds) {
      const entry = episodes[lessonId];
      const cloudState = entry && String(entry.state || "").trim();
      if (cloudState === "published" || cloudState === "different") {
        blockedPublished.push(lessonId);
      } else if (!entry || cloudState !== "not_published") {
        blockedUnknown.push(lessonId);
      }
    }

    if (blockedPublished.length > 0) {
      return {
        allowed: false,
        message: "Для выбранного занятия найдена облачная копия. Локальные записи не удалены. Перейдите в «Мои занятия», чтобы управлять публикацией."
      };
    }
    if (blockedUnknown.length > 0) {
      return {
        allowed: false,
        message: "Не удалось подтвердить состояние облака для выбранного занятия. Перейдите в «Мои занятия» и повторите проверку."
      };
    }
    return { allowed: true, message: "" };
  }

  function sanitizeMp3DownloadNameBase(input, fallback) {
    const raw = String(input || "").trim();
    const candidate = raw || String(fallback || "episode").trim() || "episode";

    // Replace reserved filesystem characters to keep downloads portable.
    const withoutInvalidChars = candidate.replace(/[\\/:*?"<>|]/g, " ");
    const collapsed = withoutInvalidChars.replace(/\s+/g, " ").trim();
    const withoutTrailingDots = collapsed.replace(/[.\s]+$/g, "");
    return withoutTrailingDots || "episode";
  }

  function triggerFileDownload(href, downloadName) {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = downloadName;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  function resolveBulkDownloadTitle(lessonEntry, normalizedResponse, lessonId) {
    const libraryTitle = String(lessonEntry && lessonEntry.title || "").trim();
    if (libraryTitle) {
      return libraryTitle;
    }

    const displayName = String(lessonEntry && lessonEntry.displayName || "").trim();
    if (displayName) {
      return displayName;
    }

    const responseLesson = normalizedResponse && normalizedResponse.lesson;
    const responseTitle = String(responseLesson && responseLesson.title || "").trim();
    if (responseTitle) {
      return responseTitle;
    }

    const requestedTopic = String(lessonEntry && lessonEntry.requestedTopic || "").trim();
    if (requestedTopic) {
      return requestedTopic;
    }

    const lessonTopic = String(lessonEntry && lessonEntry.topic || "").trim();
    if (lessonTopic) {
      return lessonTopic;
    }

    const responseTopic = String(responseLesson && responseLesson.topic || "").trim();
    if (responseTopic) {
      return responseTopic;
    }

    return "episode-" + String(lessonId || "").trim();
  }

  async function bulkDownloadSelectedLessonMp3s() {
    const selectedIds = Array.from(state.librarySelectedLessonIds || []);
    if (selectedIds.length === 0) {
      return;
    }

    setLibraryStatus("Готовлю MP3 для скачивания: " + selectedIds.length + "...");

    const lessonsById = new Map((state.libraryLessons || []).map(function (lesson) {
      return [String(lesson && lesson.lessonId || "").trim(), lesson];
    }));

    let downloadedCount = 0;
    const skippedMissingAudio = [];
    const failedIds = [];

    for (const lessonId of selectedIds) {
      const normalizedId = String(lessonId || "").trim();
      if (!normalizedId) {
        continue;
      }

      try {
        const response = await fetch("/api/library/lessons/" + encodeURIComponent(normalizedId));

        let payload = null;
        try {
          payload = await response.json();
        } catch (_error) {
          payload = null;
        }

        if (!response.ok || !payload || payload.status !== "ok") {
          failedIds.push(normalizedId);
          continue;
        }

        const normalizedResponse = LessonViewModel.normalizeGeneratedResponse(
          normalizeLibraryLessonResponse(payload)
        );
        const audioSrc = String(normalizedResponse && normalizedResponse.audio && normalizedResponse.audio.src || "").trim();
        if (!audioSrc) {
          skippedMissingAudio.push(normalizedId);
          continue;
        }

        const lessonEntry = lessonsById.get(normalizedId) || null;
        const title = resolveBulkDownloadTitle(lessonEntry, normalizedResponse, normalizedId);
        const fileNameBase = sanitizeMp3DownloadNameBase(title, "episode-" + normalizedId);
        triggerFileDownload(audioSrc, fileNameBase + ".mp3");
        downloadedCount += 1;
      } catch (_error) {
        failedIds.push(normalizedId);
      }
    }

    if (failedIds.length > 0 || skippedMissingAudio.length > 0) {
      const errorLines = [];
      if (failedIds.length > 0) {
        errorLines.push("Не удалось подготовить MP3 для: " + failedIds.join(", "));
      }
      if (skippedMissingAudio.length > 0) {
        errorLines.push("Занятия без MP3 для скачивания: " + skippedMissingAudio.join(", "));
      }
      showErrors(errorLines);
    }

    if (downloadedCount === 0) {
      setLibraryStatus("Ни один MP3-файл не скачан.");
      return;
    }

    if (failedIds.length > 0 || skippedMissingAudio.length > 0) {
      setLibraryStatus("Скачано MP3: " + downloadedCount + ". Некоторые занятия пропущены.");
      return;
    }

    setLibraryStatus("Скачано MP3: " + downloadedCount + ".");
  }

  function deleteConfirmationMessage(episodeCount) {
    const count = Number(episodeCount) || 1;
    return count === 1
      ? "Удалить занятие только с этого компьютера? Облачная копия не удаляется. Это нельзя отменить."
      : "Удалить выбранные занятия (" + count + ") только с этого компьютера? Облачные копии не удаляются. Это нельзя отменить.";
  }

  async function confirmEpisodeDelete() {
    const bulkIds = state.pendingDeleteEpisodeIds.slice();
    state.pendingDeleteEpisodeIds = [];

    if (bulkIds.length === 0) {
      return;
    }

    const safety = await verifyLibraryLessonsBeforeDelete(bulkIds);
    if (!safety.allowed) {
      showLibraryDeleteBlocked(safety.message);
      return;
    }

    setLibraryStatus("Удаляю занятия: " + bulkIds.length + "...");

    let deletedCount = 0;
    const failedIds = [];

    for (const lessonId of bulkIds) {
      try {
        const response = await fetch("/api/library/lessons/" + encodeURIComponent(lessonId), {
          method: "DELETE"
        });

        let payload = null;
        try {
          payload = await response.json();
        } catch (_error) {
          payload = null;
        }

        if (!response.ok || !payload || payload.status !== "ok") {
          failedIds.push(lessonId);
          continue;
        }

        deletedCount += 1;
        state.librarySelectedLessonIds.delete(lessonId);
      } catch (_error) {
        failedIds.push(lessonId);
      }
    }

    await refreshLibraryLessons();

    if (failedIds.length > 0) {
      showErrors([
        "Некоторые выбранные занятия не удалось удалить.",
        "Идентификаторы: " + failedIds.join(", ")
      ]);
    }

    if (deletedCount > 0 && failedIds.length === 0) {
      setLibraryStatus("Удалено занятий: " + deletedCount + ".");
      return;
    }

    if (deletedCount > 0) {
      setLibraryStatus("Удалено занятий: " + deletedCount + ". Не удалось удалить: " + failedIds.length + ".");
      return;
    }

    setLibraryStatus("Не удалось удалить выбранные занятия.");
  }

  function setGenerationControlsEnabled(enabled) {
    const controls = [
      dom.practiceFormatSelect,
      dom.universalTextInput,
      dom.universalImageSelectBtn,
      dom.universalImageRemoveBtn
    ];

    for (const control of controls) {
      if (control) {
        control.disabled = !enabled;
      }
    }
  }

  function getSelectedPracticeFormatFromDom() {
    const value = dom.practiceFormatSelect ? String(dom.practiceFormatSelect.value || "").trim() : "";
    if (!value) {
      return PRACTICE_FORMATS.AUTO;
    }
    return value;
  }

  function canIngestReferenceImage() {
    return viewManager.currentView === "generate"
      && !state.isGenerating
      && getSelectedPracticeFormatFromDom() !== PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION;
  }

  function clearReferenceImageState() {
    if (state.isGenerating) {
      return;
    }
    state.referenceImages = [];
    if (dom.universalImageInput) {
      dom.universalImageInput.value = "";
    }
    renderReferenceImageState();
  }

  function buildReferenceImageItemButton(label, ariaLabel, disabled, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button compact";
    button.textContent = label;
    button.setAttribute("aria-label", ariaLabel);
    button.disabled = Boolean(disabled);
    button.addEventListener("click", onClick);
    return button;
  }

  // One numbered thumbnail per attached image, in sending order, each with its
  // own controls to move it earlier or later or to remove it.
  function renderReferenceImageState() {
    const images = state.referenceImages;
    const total = images.length;
    if (dom.universalImageDropZone) {
      dom.universalImageDropZone.classList.remove("is-drag-over");
    }
    if (dom.universalImageList) {
      dom.universalImageList.innerHTML = "";
      images.forEach(function (image, index) {
        const position = index + 1;
        const item = document.createElement("li");
        item.className = "reference-image-item";

        const thumbnail = document.createElement("img");
        thumbnail.className = "reference-image-thumb";
        thumbnail.src = image.dataUrl;
        thumbnail.alt = "Картинка " + position + " из " + total;
        item.appendChild(thumbnail);

        const label = document.createElement("span");
        label.className = "reference-image-item-label";
        label.textContent = "Картинка " + position + " из " + total;
        item.appendChild(label);

        const actions = document.createElement("div");
        actions.className = "reference-image-item-actions";
        actions.appendChild(buildReferenceImageItemButton(
          "Выше", "Поставить картинку " + position + " раньше", index === 0,
          function () { moveReferenceImage(index, -1); }
        ));
        actions.appendChild(buildReferenceImageItemButton(
          "Ниже", "Поставить картинку " + position + " позже", index === total - 1,
          function () { moveReferenceImage(index, 1); }
        ));
        actions.appendChild(buildReferenceImageItemButton(
          "Убрать", "Убрать картинку " + position, false,
          function () { removeReferenceImage(index); }
        ));
        item.appendChild(actions);

        dom.universalImageList.appendChild(item);
      });
      dom.universalImageList.hidden = total === 0;
    }
    if (dom.universalImageHelp) {
      dom.universalImageHelp.textContent = describeReferenceImageLimits();
    }
    if (dom.universalImageRemoveBtn) {
      dom.universalImageRemoveBtn.disabled = total === 0
        || getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION;
    }
    if (dom.universalImageSelectBtn) {
      dom.universalImageSelectBtn.disabled = getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION;
    }
  }

  function removeReferenceImage(index) {
    if (state.isGenerating || index < 0 || index >= state.referenceImages.length) {
      return;
    }
    state.referenceImages.splice(index, 1);
    updateGenerationFormState();
  }

  function moveReferenceImage(index, offset) {
    const target = index + offset;
    if (state.isGenerating || index < 0 || index >= state.referenceImages.length || target < 0 || target >= state.referenceImages.length) {
      return;
    }
    const moved = state.referenceImages.splice(index, 1)[0];
    state.referenceImages.splice(target, 0, moved);
    updateGenerationFormState();
  }

  function updateGenerateButtonState() {
    if (!dom.generateBtn) {
      return;
    }

    applyOwnTextMemorizationMode();
    const text = String(dom.universalTextInput && dom.universalTextInput.value || "");
    const ownTextMode = getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION;
    const manualPreviewOpen = ownTextMode && dom.memorizationPreview && !dom.memorizationPreview.hidden;
    const requestLocked = state.isGenerating || state.ownTextConfirmationInFlight;
    const ready = ownTextMode
      ? !requestLocked && Boolean(text.trim())
      : isUniversalEpisodeRequestReady({
        text,
        hasImage: state.referenceImages.length > 0,
        isGenerating: requestLocked
      });
    dom.generateBtn.disabled = !ready;
    dom.generateBtn.hidden = Boolean(manualPreviewOpen);
    dom.generateBtn.textContent = state.reuseSource ? "Создать как новое" : "Создать занятие";
    // Replacing an episode is offered only while its inputs are being reused.
    if (dom.regenerateBtn) {
      dom.regenerateBtn.hidden = !state.reuseSource;
      const readOnly = Boolean(state.reuseSource && state.reuseSource.cloudReadOnly);
      dom.regenerateBtn.disabled = !ready || !state.reuseSource || readOnly;
      dom.regenerateBtn.textContent = readOnly ? "Для замены требуется облачное согласие" : "Создать это занятие заново";
    }
  }

  function escapeOwnTextPreview(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function updateOwnTextTitleCandidate(preview) {
    if (!dom.memorizationTitleCandidate) {
      return;
    }
    if (preview.title) {
      dom.memorizationTitleCandidate.textContent = "Назначено название: «" + preview.title + "». Проверьте, что это первый блок.";
    } else if (preview.titleCandidate) {
      dom.memorizationTitleCandidate.textContent = "Предполагаемый первый блок названия: «" + preview.titleCandidate + "». Назначьте его только после проверки.";
    } else if (preview.firstBlock) {
      dom.memorizationTitleCandidate.textContent = "Название не распознано автоматически. Первый блок: «"
        + preview.firstBlock + "». При необходимости назначьте его вручную.";
    } else {
      dom.memorizationTitleCandidate.textContent = "Сначала вставьте текст, чтобы проверить название.";
    }
  }

  function renderOwnTextMemorizationWarning(preview) {
    if (!dom.memorizationPreviewWarning) {
      return;
    }
    if (preview.warnings.length) {
      dom.memorizationPreviewWarning.hidden = false;
      dom.memorizationPreviewWarning.innerHTML = "<strong>Проверьте разбиение.</strong><ul><li>"
        + preview.warnings.map(escapeOwnTextPreview).join("</li><li>")
        + "</li></ul>";
    } else {
      dom.memorizationPreviewWarning.hidden = true;
      dom.memorizationPreviewWarning.textContent = "";
    }
  }

  function applyOwnTextMemorizationMode() {
    const ownTextMode = getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION;
    const label = document.querySelector('label[for="universalTextInput"]');
    const help = dom.universalTextHelp;
    const imageField = document.getElementById("universalImageField");
    const studyCard = document.getElementById("studyContextCard");
    if (label) {
      label.textContent = ownTextMode ? "Японское сочинение" : "Что вы хотите потренировать?";
    }
    if (dom.universalTextInput) {
      dom.universalTextInput.placeholder = ownTextMode
        ? "Например:\n私が一番欲しい物\n\n私が今一番欲しい物は…"
        : "Например:\nПотренировать ～といい для выражения надежды.\nВежливо заказать кофе.\n買い物\n値段\n支払う\nИспользовать упражнение из учебника на картинке.";
    }
    if (help) {
      help.textContent = ownTextMode
        ? "Вставьте японский текст и нажмите «Создать занятие». Русские смыслы подготовит ИИ. Отделяйте абзацы пустыми строками и заканчивайте предложения знаками 。！？"
        : "Вставьте объяснение грамматики, список слов, текст упражнения или цель разговора либо просто опишите, что хотите потренировать. Можно приложить только картинку.";
    }
    if (imageField) {
      imageField.hidden = ownTextMode;
    }
    if (studyCard) {
      studyCard.hidden = ownTextMode;
    }
    renderStudySelectionNotice();
    if (dom.memorizationTitleFields) {
      dom.memorizationTitleFields.hidden = !ownTextMode || !dom.memorizationPreview || dom.memorizationPreview.hidden;
    }
    const manualButton = document.getElementById("memorizationManualBtn");
    if (manualButton) {
      manualButton.hidden = !ownTextMode;
      manualButton.textContent = dom.memorizationPreview && !dom.memorizationPreview.hidden
        ? "Закрыть ручной план"
        : "Заполнить смыслы вручную";
    }
    if (dom.universalImageInput) {
      dom.universalImageInput.disabled = ownTextMode;
    }
    if (dom.universalImageSelectBtn) {
      dom.universalImageSelectBtn.disabled = ownTextMode;
    }
    if (dom.universalImageRemoveBtn) {
      dom.universalImageRemoveBtn.disabled = ownTextMode || state.referenceImages.length === 0;
    }
    if (dom.memorizationPreview && !ownTextMode) {
      dom.memorizationPreview.hidden = true;
    }
  }

  async function buildOwnTextSourceRevision(source) {
    if (!window.crypto || !window.crypto.subtle || typeof window.crypto.subtle.digest !== "function"
      || typeof window.TextEncoder !== "function") {
      throw new Error("Для безопасного подтверждения нужен контекст с поддержкой SHA-256. Откройте приложение через защищённый локальный адрес.");
    }
    const canonicalSnapshot = [
      String(source.source || ""),
      String(source.titleMode || ""),
      String(source.title || ""),
      Object.keys(source.meanings || {}).sort().map(function (key) { return [key, source.meanings[key]]; }),
      Object.keys(source.hints || {}).sort().map(function (key) { return [key, source.hints[key]]; })
    ];
    const bytes = new window.TextEncoder().encode(JSON.stringify(canonicalSnapshot));
    const digest = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map(function (byte) {
      return byte.toString(16).padStart(2, "0");
    }).join("");
  }

  function buildOwnTextConfirmationSnapshot(preview) {
    const titleReady = state.ownTextTitleMode === "none"
      ? preview.title === ""
      : state.ownTextTitleMode === "first_block" && Boolean(preview.title);
    if (!titleReady || preview.boundaryErrors.length > 0) {
      return null;
    }

    const meanings = {};
    for (const sentence of preview.sentences) {
      const meaning = state.ownTextMeanings[sentence.id];
      if (typeof meaning !== "string" || !meaning.trim()) return null;
      meanings[sentence.id] = meaning;
    }

    const hints = {};
    for (const paragraph of preview.paragraphs) {
      if (!isValidOwnTextHint(paragraph, paragraph.hint)) return null;
      hints[paragraph.id] = paragraph.hint;
    }

    return {
      source: String(dom.universalTextInput && dom.universalTextInput.value || ""),
      titleMode: state.ownTextTitleMode,
      title: preview.title,
      meanings,
      hints
    };
  }

  function currentOwnTextSnapshotMatches(snapshot) {
    if (getSelectedPracticeFormatFromDom() !== PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION) return false;
    const source = String(dom.universalTextInput && dom.universalTextInput.value || "");
    const preview = buildOwnTextMemorizationPreview(source, {
      titleMode: state.ownTextTitleMode,
      hints: state.ownTextHints,
      meanings: state.ownTextMeanings
    });
    const current = buildOwnTextConfirmationSnapshot(preview);
    return Boolean(current) && JSON.stringify(current) === JSON.stringify(snapshot);
  }

  function updateOwnTextConfirmationState(preview) {
    const ready = Boolean(buildOwnTextConfirmationSnapshot(preview))
      && preview.approximateDurationMs <= 900000;
    const locked = state.isGenerating || state.ownTextConfirmationInFlight;
    if (dom.memorizationConfirmBtn) {
      dom.memorizationConfirmBtn.disabled = !ready || locked;
      dom.memorizationConfirmBtn.textContent = state.ownTextReplaceLessonId
        ? "Подтвердить план и заменить занятие"
        : "Подтвердить план и создать занятие";
    }
    if (dom.memorizationConfirmationStatus) {
      dom.memorizationConfirmationStatus.textContent = ready
        ? (locked ? "План подтверждается или создаётся. Изменения временно заблокированы." : (state.ownTextReplaceLessonId
          ? "План готов. Подтверждение заменит исходное занятие."
          : "План готов. Подтверждение создаст аудио и сохранит занятие локально."))
        : (preview.boundaryErrors.length
          ? preview.boundaryErrors.join(" ")
          : (preview.approximateDurationMs > 900000
            ? "План превышает лимит длительности. Сократите текст до подтверждения."
            : "Выберите название или «Без названия», заполните все русские смыслы и проверьте подсказки."));
    }
  }

  function showOwnTextMemorizationPreview() {
    if (!dom.universalTextInput) {
      return;
    }
    const text = String(dom.universalTextInput.value || "");
    if (!text.trim()) {
      showErrors(["Вставьте японское сочинение, прежде чем показывать план."]);
      return;
    }
    if (state.ownTextSource !== text) {
      state.ownTextSource = text;
      state.ownTextTitleMode = "pending";
      state.ownTextHints = {};
      state.ownTextMeanings = {};
      if (dom.memorizationTitleMode) {
        dom.memorizationTitleMode.value = "pending";
      }
    }
    const preview = buildOwnTextMemorizationPreview(text, {
      titleMode: state.ownTextTitleMode,
      hints: state.ownTextHints,
      meanings: state.ownTextMeanings
    });
    updateOwnTextTitleCandidate(preview);
    if (dom.errorPanel) {
      dom.errorPanel.hidden = true;
    }
    if (dom.memorizationPreview) {
      dom.memorizationPreview.hidden = false;
    }
    if (dom.memorizationPreviewNotice) {
      dom.memorizationPreviewNotice.textContent = preview.sentences.length + " "
        + ruPlural(preview.sentences.length, "предложение", "предложения", "предложений")
        + ", " + preview.paragraphs.length + " "
        + ruPlural(preview.paragraphs.length, "абзац", "абзаца", "абзацев")
        + ". Адаптивные паузы и окна: около " + Math.round(preview.approximatePauseMs / 60000)
        + " мин.; всё занятие — примерно " + Math.round(preview.approximateDurationSeconds / 60)
        + " мин. Оценка до TTS, фактическое время зависит от произношения.";
    }
    renderOwnTextMemorizationWarning(preview);
    if (dom.memorizationSourceContent) {
      dom.memorizationSourceContent.innerHTML = "";
      const originalBlock = document.createElement("pre");
      originalBlock.className = "memorization-original";
      originalBlock.setAttribute("data-source-start", "0");
      originalBlock.setAttribute("data-source-end", String(preview.original.length));
      originalBlock.textContent = preview.original;
      dom.memorizationSourceContent.appendChild(originalBlock);
      let sourceHtml = "";
      if (preview.title) {
        sourceHtml += "<p class=\"memorization-title\" data-source-start=\""
          + String(preview.titleRange ? preview.titleRange.start : 0) + "\" data-source-end=\""
          + String(preview.titleRange ? preview.titleRange.end : 0) + "\"><strong>T.</strong> "
          + escapeOwnTextPreview(preview.title) + "</p>";
      }
      sourceHtml += preview.paragraphs.map(function (paragraph) {
        const sentenceHtml = paragraph.sentences.map(function (sentence) {
          return "<li data-source-start=\"" + String(sentence.start) + "\" data-source-end=\"" + String(sentence.end) + "\"><strong>"
            + escapeOwnTextPreview(sentence.id) + "</strong> " + escapeOwnTextPreview(sentence.text) + "</li>";
        }).join("");
        return "<article class=\"memorization-paragraph\" data-source-start=\"" + String(paragraph.start) + "\" data-source-end=\"" + String(paragraph.end) + "\"><h4>"
          + escapeOwnTextPreview(paragraph.id) + "</h4><ol>" + sentenceHtml + "</ol></article>";
      }).join("");
      const sourceRest = document.createElement("div");
      sourceRest.innerHTML = sourceHtml;
      dom.memorizationSourceContent.appendChild(sourceRest);
    }
    if (dom.memorizationMeaningFields) {
      dom.memorizationMeaningFields.innerHTML = preview.sentences.map(function (sentence) {
        return "<div class=\"memorization-meaning-row\"><span><strong>"
          + escapeOwnTextPreview(sentence.id) + "</strong> " + escapeOwnTextPreview(sentence.text)
          + "</span><label class=\"memorization-meaning-label\">Русский смысл"
          + "<textarea class=\"textarea memorization-meaning-input\" rows=\"2\" data-meaning-for=\"" + escapeOwnTextPreview(sentence.id) + "\">"
          + escapeOwnTextPreview(state.ownTextMeanings[sentence.id] || "")
          + "</textarea><span class=\"memorization-meaning-status\" data-meaning-status-for=\"" + escapeOwnTextPreview(sentence.id) + "\">"
          + (String(state.ownTextMeanings[sentence.id] || "").trim() ? "Заполнено" : "Неподтверждено / не заполнено")
          + "</span></label></div>";
      }).join("");
    }
    if (dom.memorizationStages) {
      dom.memorizationStages.innerHTML = preview.stages.map(function (stage) {
        const itemsHtml = stage.items.map(function (item) {
          if (!item) {
            return "";
          }
          if (item.kind === "sentence") {
            return "<li><strong>" + escapeOwnTextPreview(item.id) + "</strong> " + escapeOwnTextPreview(item.text)
              + "<span class=\"memorization-reference\" data-meaning-preview-for=\"" + escapeOwnTextPreview(item.id) + "\">Русский смысл: " + escapeOwnTextPreview(item.meaning || "не заполнен") + "</span>"
              + "<span class=\"memorization-reference\"><span data-meaning-step-for=\"" + escapeOwnTextPreview(item.id) + "\">"
              + escapeOwnTextPreview(item.steps[0]) + "</span> → " + item.steps.slice(1).map(escapeOwnTextPreview).join(" → ") + "</span></li>";
          }
          if (item.kind === "pause") {
            return "<li class=\"memorization-pause\">" + escapeOwnTextPreview(item.text) + "</li>";
          }
          if (stage.id === "paragraph-recall" && item.kind === "paragraph") {
            return "<li><strong>" + escapeOwnTextPreview(item.id) + "</strong> " + escapeOwnTextPreview(item.text)
              + "<label class=\"memorization-hint-label\">Подсказка для ручной проверки"
              + "<input class=\"input memorization-hint-input\" data-hint-for=\"" + escapeOwnTextPreview(item.id) + "\" value=\""
              + escapeOwnTextPreview(item.hint) + "\"><span class=\"memorization-hint-status\" data-hint-status-for=\"" + escapeOwnTextPreview(item.id) + "\">"
              + (item.hintVerified ? "Проверено: точный префикс исходника" : "Не проверено: нужен точный непустой префикс, короче первого предложения")
              + "</span></label>"
              + "<span class=\"memorization-reference\">" + item.steps.slice(1).map(escapeOwnTextPreview).join(" → ") + "</span></li>";
          }
          return "<li><strong>" + escapeOwnTextPreview(item.id) + "</strong> "
            + escapeOwnTextPreview(item.text)
            + (item.steps ? "<span class=\"memorization-reference\">" + item.steps.map(escapeOwnTextPreview).join(" → ") + "</span>" : "")
            + "</li>";
        }).join("");
        return "<article class=\"memorization-stage\"><h3>" + escapeOwnTextPreview(stage.title) + "</h3>"
          + "<p class=\"memorization-voice\"><strong>Голоса:</strong> " + escapeOwnTextPreview(stage.voice) + "</p>"
          + (stage.instruction ? "<p class=\"memorization-reference\"><strong>RU 1.0:</strong> " + escapeOwnTextPreview(stage.instruction) + "</p>" : "")
          + "<ol>" + itemsHtml + "</ol></article>";
      }).join("");
    }
    updateOwnTextConfirmationState(preview);
    updateGenerateButtonState();
  }

  function updateGenerationFormState() {
    const requestLocked = state.isGenerating || state.ownTextConfirmationInFlight;
    if (dom.generationRequestFields) {
      dom.generationRequestFields.disabled = requestLocked;
      dom.generationRequestFields.setAttribute("aria-busy", requestLocked ? "true" : "false");
    }
    if (dom.memorizationPreview) {
      dom.memorizationPreview.querySelectorAll("input, textarea, select, button").forEach(function (control) {
        control.disabled = requestLocked;
      });
    }
    renderReferenceImageState();
    renderReuseInputsNotice();
    updateGenerateButtonState();
    if (dom.memorizationPreview && !dom.memorizationPreview.hidden
      && getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION) {
      updateOwnTextConfirmationState(buildOwnTextMemorizationPreview(
        String(dom.universalTextInput && dom.universalTextInput.value || ""),
        { titleMode: state.ownTextTitleMode, hints: state.ownTextHints, meanings: state.ownTextMeanings }
      ));
    }
  }

  function validateReferenceImageFile(file) {
    if (!file) {
      return { valid: false, errorCode: "REFERENCE_IMAGE_REQUIRED", message: "Выберите картинку." };
    }

    const mimeType = String(file.type || "").trim().toLowerCase();
    if (!REFERENCE_IMAGE_MIME_TYPES.has(mimeType)) {
      return { valid: false, errorCode: "REFERENCE_IMAGE_TYPE_UNSUPPORTED", message: "Поддерживаются только картинки PNG, JPEG и WebP." };
    }

    if (Number(file.size) > REFERENCE_IMAGE_MAX_BYTES) {
      return { valid: false, errorCode: "REFERENCE_IMAGE_TOO_LARGE", message: "Картинка слишком большая. Выберите файл поменьше." };
    }

    return { valid: true, mimeType };
  }

  // Add image files to the ones already attached. Images already in the form are
  // never touched by a failed addition. Every file that is not added is named in
  // the error list with the reason.
  async function ingestReferenceImageFiles(files, messages) {
    if (!canIngestReferenceImage()) {
      return false;
    }
    state.pendingReuseRequest = null;

    const messageConfig = messages && typeof messages === "object" ? messages : {};
    const candidates = Array.isArray(files) ? files.filter(Boolean) : [];
    if (candidates.length === 0) {
      showErrors([messageConfig.missingMessage || "Выберите картинку."]);
      return false;
    }

    const plan = planReferenceImageAdditions(state.referenceImages, candidates);
    const problems = plan.rejections.slice();

    for (const index of plan.acceptedIndexes) {
      const file = candidates[index];
      try {
        const dataUrl = await readFileAsDataUrl(file);
        // Re-check at the moment of adding: another drop or paste may have
        // filled the form while this file was being read.
        if (state.referenceImages.length >= REFERENCE_IMAGE_MAX_COUNT) {
          problems.push("Можно приложить не больше " + REFERENCE_IMAGE_MAX_COUNT + " картинок.");
          break;
        }
        state.referenceImages.push({
          mimeType: String(file.type || "").trim().toLowerCase(),
          dataUrl,
          byteLength: Number(file.size) || estimateDataUrlByteLength(dataUrl),
          name: typeof file.name === "string" ? file.name : ""
        });
      } catch (_error) {
        problems.push(messageConfig.invalidReadMessage || "Не удалось прочитать картинку. Попробуйте выбрать другой файл.");
      }
    }

    updateGenerationFormState();
    if (problems.length > 0) {
      showErrors(problems);
      return false;
    }
    clearErrors();
    return true;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = function () {
        resolve(String(reader.result || ""));
      };
      reader.onerror = function () {
        reject(new Error("Не удалось прочитать картинку"));
      };
      reader.readAsDataURL(file);
    });
  }

  function getReferenceImagesPayloadFromState() {
    return state.referenceImages
      .filter(function (image) {
        return image && image.dataUrl;
      })
      .map(function (image) {
        return {
          mimeType: String(image.mimeType || "").trim().toLowerCase(),
          dataUrl: String(image.dataUrl || "").trim()
        };
      });
  }

  function getProgressStageLabel(stage) {
    const key = normalizeProgressStage(stage);
    if (Object.prototype.hasOwnProperty.call(PROGRESS_STAGE_LABELS, key)) {
      return PROGRESS_STAGE_LABELS[key];
    }
    return key || "Обработка";
  }

  function getProgressPhaseLabel(stage) {
    const key = normalizeProgressStage(stage);
    return PROGRESS_STAGE_PHASES[key] || "";
  }

  function normalizeProgressStage(stage) {
    const key = String(stage || "").trim();
    if (!key) {
      return "";
    }
    if (Object.prototype.hasOwnProperty.call(PROGRESS_STAGE_CANONICAL, key)) {
      return PROGRESS_STAGE_CANONICAL[key];
    }
    return key;
  }

  function formatProgressElapsedMs(elapsedMs) {
    const ms = Number(elapsedMs);
    if (!Number.isFinite(ms) || ms < 0) {
      return "00:00.0";
    }
    const totalSec = ms / 1000;
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec - minutes * 60;
    const secText = seconds.toFixed(1).padStart(4, "0");
    return String(minutes).padStart(2, "0") + ":" + secText;
  }

  function formatProgressElapsedClock(elapsedMs) {
    const ms = Number(elapsedMs);
    if (!Number.isFinite(ms) || ms < 0) {
      return "00:00";
    }

    const totalSec = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec - minutes * 60;
    return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
  }

  function updateProgressElapsedTimer() {
    if (!dom.progressElapsedTimer) {
      return;
    }

    if (!Number.isFinite(state.progressStartedAtMs)) {
      dom.progressElapsedTimer.textContent = "00:00";
      return;
    }

    dom.progressElapsedTimer.textContent = formatProgressElapsedClock(Date.now() - state.progressStartedAtMs);
  }

  function stopProgressElapsedTimer() {
    if (state.progressTimerId !== null) {
      globalScope.clearTimeout(state.progressTimerId);
      state.progressTimerId = null;
    }
    state.progressStartedAtMs = null;
  }

  function scheduleProgressElapsedTimer() {
    state.progressTimerId = globalScope.setTimeout(function tickProgressElapsedTimer() {
      state.progressTimerId = null;
      if (!Number.isFinite(state.progressStartedAtMs)) {
        return;
      }
      updateProgressElapsedTimer();
      scheduleProgressElapsedTimer();
    }, 250);
  }

  function startProgressElapsedTimer() {
    stopProgressElapsedTimer();
    state.progressStartedAtMs = Date.now();
    updateProgressElapsedTimer();
    scheduleProgressElapsedTimer();
  }

  function resetProgressDisplay() {
    startProgressElapsedTimer();
    state.progressStageLog = [];
    if (dom.progressElapsedTimer) {
      dom.progressElapsedTimer.textContent = "00:00";
    }
    if (dom.progressPhaseLabel) {
      dom.progressPhaseLabel.textContent = "Проверяю запрос";
    }
    if (dom.progressDetails) {
      dom.progressDetails.open = false;
    }
    if (dom.progressMilestoneLog) {
      dom.progressMilestoneLog.innerHTML = "";

      for (const stage of PROGRESS_STAGE_SEQUENCE) {
        const item = document.createElement("li");
        item.className = "progress-milestone is-not-started";
        item.dataset.stage = stage;

        const marker = document.createElement("span");
        marker.className = "progress-milestone-marker";
        marker.setAttribute("aria-hidden", "true");

        const label = document.createElement("span");
        label.className = "progress-milestone-label";
        label.textContent = getProgressStageLabel(stage);

        item.appendChild(marker);
        item.appendChild(label);
        dom.progressMilestoneLog.appendChild(item);
      }
    }
  }

  function updateProgressMilestoneVisuals(activeStage) {
    if (!dom.progressMilestoneLog) {
      return;
    }

    const activeIndex = PROGRESS_STAGE_SEQUENCE.indexOf(activeStage);
    if (activeIndex < 0) {
      return;
    }

    const items = dom.progressMilestoneLog.querySelectorAll(".progress-milestone");
    for (const item of items) {
      const stage = String(item.dataset.stage || "");
      const stageIndex = PROGRESS_STAGE_SEQUENCE.indexOf(stage);
      if (stageIndex < 0) {
        continue;
      }

      item.classList.remove("is-not-started", "is-active", "is-completed");
      if (stageIndex < activeIndex) {
        item.classList.add("is-completed");
      } else if (stageIndex === activeIndex) {
        item.classList.add("is-active");
      } else {
        item.classList.add("is-not-started");
      }

    }
  }

  function renderProgressMilestone(entry) {
    if (!entry || !dom.progressMilestoneLog) {
      return;
    }

    const stage = normalizeProgressStage(entry.stage);
    if (!stage) {
      return;
    }

    if (!state.progressStageLog.includes(stage)) {
      state.progressStageLog.push(stage);
    }
    const phase = getProgressPhaseLabel(stage);
    if (phase && dom.progressPhaseLabel) {
      dom.progressPhaseLabel.textContent = phase;
    }
    updateProgressMilestoneVisuals(stage);
  }

  function markProgressMilestonesCompleted() {
    if (!dom.progressMilestoneLog) {
      return;
    }

    const items = dom.progressMilestoneLog.querySelectorAll(".progress-milestone");
    for (const item of items) {
      item.classList.remove("is-not-started", "is-active");
      item.classList.add("is-completed");
    }
  }

  function renderProgressMilestonesFromLog(generationLog) {
    if (!Array.isArray(generationLog) || generationLog.length === 0) {
      return;
    }

    if (dom.progressMilestoneLog && dom.progressMilestoneLog.childElementCount === 0) {
      resetProgressDisplay();
    }

    for (const entry of generationLog) {
      renderProgressMilestone(entry);
    }
  }

  // With regenerateLessonId the same request goes to that episode's regenerate
  // route, which replaces its content instead of creating a new episode.
  async function requestGenerationWithProgress(requestPayload, options) {
    const regenerateLessonId = options && options.regenerateLessonId ? String(options.regenerateLessonId) : "";
    const requestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(requestPayload)
    };
    const cloudReplace = regenerateLessonId.startsWith("cloud-");
    const base = options?.catalogBase;
    if (cloudReplace || (!regenerateLessonId && state.cloudLibraryEnabled)) {
      if (globalScope.innerWidth < 900) throw new Error("Создание облачных занятий доступно на компьютере.");
      const config = await fetch("/api/publish/config");
      if (!config.ok) throw new Error("Облачная библиотека недоступна.");
      requestInit.headers["X-Publish-Token"] = (await config.json()).token;
    }
    const response = cloudReplace
      ? await fetch("/api/library/lessons/" + encodeURIComponent(regenerateLessonId) + "/regenerate?streamProgress=1&rev="
        + encodeURIComponent(base?.revision || "") + "&switchId=" + encodeURIComponent(base?.switchId || ""), requestInit)
      : regenerateLessonId
      ? await fetch(
        "/api/library/lessons/" + encodeURIComponent(regenerateLessonId) + "/regenerate?streamProgress=1",
        requestInit
      )
      : await fetch("/api/generate-episode?streamProgress=1", requestInit);

    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    if (!response.body || contentType.includes("application/json")) {
      return response.json();
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let resultPayload = null;

    while (true) {
      const chunkResult = await reader.read();
      if (chunkResult.done) {
        break;
      }

      buffer += decoder.decode(chunkResult.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }

        let event;
        try {
          event = JSON.parse(line);
        } catch (_error) {
          continue;
        }

        if (event.type === "milestone") {
          renderProgressMilestone(event);
          continue;
        }

        if (event.type === "result") {
          resultPayload = event.payload || null;
        }
      }
    }

    if (!resultPayload && buffer.trim()) {
      try {
        const trailingEvent = JSON.parse(buffer.trim());
        if (trailingEvent.type === "result") {
          resultPayload = trailingEvent.payload || null;
        }
      } catch (_error) {
        // Ignore malformed trailing chunk.
      }
    }

    return resultPayload;
  }

  async function onGenerateClicked() {
    if (state.isGenerating || state.ownTextConfirmationInFlight || dom.generateBtn.hidden) return;
    state.ownTextReplaceLessonId = "";
    await startGeneration({});
  }

  async function onRetryGenerationClicked() {
    const previousRequest = state.lastGenerationRequest;
    if (!previousRequest || state.isGenerating) {
      return;
    }
    const previousPayload = previousRequest.requestPayload;
    const previousOwnTextConfirmation = previousPayload && previousPayload.ownTextConfirmation;
    if (getSelectedPracticeFormatFromDom() === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION
      && previousPayload && previousPayload.practiceFormat !== PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION) {
      showErrors(["Формат изменился после неудачной попытки. Создайте занятие заново из текущей формы."]);
      return;
    }
    if (previousOwnTextConfirmation) {
      if ((previousRequest.regenerateLessonId || "") !== state.ownTextReplaceLessonId
        || (previousRequest.regenerateLessonId
          && (!state.reuseSource || state.reuseSource.lessonId !== previousRequest.regenerateLessonId))) {
        showErrors(["Способ сохранения или исходное занятие изменились. Проверьте план и подтвердите действие заново."]);
        return;
      }
      if (getSelectedPracticeFormatFromDom() !== PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION) {
        showErrors(["Повторная попытка относится к подтверждённому японскому тексту. Выберите этот формат и проверьте, что план не менялся."]);
        return;
      }
      const snapshot = {
        source: previousPayload.input && previousPayload.input.text,
        titleMode: previousOwnTextConfirmation.titleMode,
        title: previousOwnTextConfirmation.title,
        meanings: Object.assign({}, previousOwnTextConfirmation.meanings || {}),
        hints: Object.assign({}, previousOwnTextConfirmation.hints || {})
      };
      if (!currentOwnTextSnapshotMatches(snapshot)) {
        showOwnTextMemorizationPreview();
        showErrors(["План изменился после неудачной попытки. Проверьте его и подтвердите заново, чтобы создать новую версию."]);
        return;
      }
      await startGeneration({
        ownTextConfirmed: true,
        ownTextSnapshot: snapshot,
        sourceRevision: previousOwnTextConfirmation.sourceRevision,
        requestPayload: previousPayload,
        catalogBase: previousRequest.catalogBase,
        regenerateLessonId: previousRequest.regenerateLessonId
      });
      return;
    }
    if (previousPayload && previousPayload.practiceFormat === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION) {
      const currentText = String(dom.universalTextInput && dom.universalTextInput.value || "");
      if (getSelectedPracticeFormatFromDom() !== PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION
        || currentText !== previousPayload.input.text
        || (previousRequest.regenerateLessonId || "") !== state.ownTextReplaceLessonId
        || (previousRequest.regenerateLessonId
          && (!state.reuseSource || state.reuseSource.lessonId !== previousRequest.regenerateLessonId))) {
        showErrors(["Исходный текст или занятие изменились. Создайте занятие заново из текущей формы."]);
        return;
      }
    }
    await startGeneration({
      regenerateLessonId: previousRequest.regenerateLessonId,
      catalogBase: previousRequest.catalogBase,
      requestPayload: previousRequest.requestPayload
    });
  }

  function showRegenerateConfirmModal() {
    const reuse = state.reuseSource;
    if (!reuse || state.isGenerating) {
      return;
    }
    if (dom.regenerateConfirmMessage) {
      dom.regenerateConfirmMessage.textContent = reuse.lessonId.startsWith("cloud-")
        ? "Создать новую версию в облачной библиотеке? Прежняя останется доступна до проверки новой версии."
        : "Содержимое занятия "
        + (reuse.displayName ? "\u00ab" + reuse.displayName + "\u00bb" : "(исходного)")
        + " будет заменено новой версией, созданной по этой форме. Ссылка, название, избранное и дата создания останутся прежними. "
        + "Текущая версия сохранится, и её можно будет вернуть один раз."
        + (reuse.previousVersionAvailable
          ? " Ранее сохранённая предыдущая версия будет удалена навсегда."
          : "");
    }
    if (dom.regenerateConfirmModal) {
      dom.regenerateConfirmModal.hidden = false;
    }
  }

  function hideRegenerateConfirmModal() {
    if (dom.regenerateConfirmModal) {
      dom.regenerateConfirmModal.hidden = true;
    }
  }

  // Start generating from the form. With options.regenerateLessonId the result
  // replaces that episode's content in place; otherwise it becomes a new episode.
  async function startGeneration(options) {
    if (state.isGenerating) {
      return;
    }
    const selectedPracticeFormat = getSelectedPracticeFormatFromDom();
    const ownTextMode = selectedPracticeFormat === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION;
    const ownTextSnapshot = options && options.ownTextSnapshot;
    const retryPayload = options && options.requestPayload;
    if (retryPayload && retryPayload.practiceFormat === PRACTICE_FORMATS.OWN_TEXT_MEMORIZATION && !ownTextMode) {
      showErrors(["Формат изменился после подтверждения. Выберите режим заучивания и проверьте исходный план перед повторной попыткой."]);
      return;
    }
    if (ownTextMode && options && options.ownTextConfirmed && (!ownTextSnapshot
      || !currentOwnTextSnapshotMatches(ownTextSnapshot)
      || !/^[a-f0-9]{64}$/u.test(String(options.sourceRevision || "")))) {
      hideRegenerateConfirmModal();
      showOwnTextMemorizationPreview();
      showErrors(["Подтверждённый план устарел. Проверьте исходник, смыслы и подсказки, затем подтвердите его заново."]);
      return;
    }
    state.pendingReuseRequest = null;

    const regenerateLessonId = options && options.regenerateLessonId ? String(options.regenerateLessonId) : "";
    const text = ownTextSnapshot
      ? ownTextSnapshot.source
      : String(dom.universalTextInput && dom.universalTextInput.value || "").trim();
    if (!retryPayload && !text && state.referenceImages.length === 0) {
      showErrors(["Введите текст или добавьте картинку, прежде чем создавать занятие."]);
      return;
    }

    // Build the immutable universal request payload BEFORE mutating state or
    // navigating. This guarantees image-only input keeps input.text === "" and
    // that no synthetic topic is ever written into the textarea and read back.
    const requestPayload = retryPayload || buildUniversalEpisodeRequestPayload({
      text: ownTextSnapshot
        ? ownTextSnapshot.source
        : String(dom.universalTextInput && dom.universalTextInput.value || ""),
      images: getReferenceImagesPayloadFromState(),
      practiceFormat: selectedPracticeFormat,
      mixedReview: state.mixedReview,
      studySelection: state.studySelection,
      ...(ownTextSnapshot
        ? {
            ownTextConfirmation: {
              titleMode: ownTextSnapshot.titleMode,
              title: ownTextSnapshot.title,
              meanings: ownTextSnapshot.meanings,
              hints: ownTextSnapshot.hints,
              sourceRevision: String(options.sourceRevision)
            }
          }
        : {})
    });

    state.enteredTopic = text;
    const catalogBase = regenerateLessonId.startsWith("cloud-")
      ? (retryPayload ? options.catalogBase : { revision: state.reuseSource?.revision, switchId: state.reuseSource?.switchId })
      : null;
    state.lastGenerationRequest = {
      requestPayload,
      catalogBase,
      regenerateLessonId
    };
    state.isGenerating = true;
    updateGenerationFormState();
    hideGenerationNavigationNotice();
    dom.progressPanel.hidden = false;
    resetProgressDisplay();
    clearErrors();

    await generateMilestone2Lesson(requestPayload, { regenerateLessonId, catalogBase });
  }

  async function generateMilestone2Lesson(requestPayload, options) {
    const regenerateLessonId = options && options.regenerateLessonId ? String(options.regenerateLessonId) : "";
    try {
      const payload = await requestGenerationWithProgress(requestPayload, options);
      renderProgressMilestonesFromLog(payload && payload.generationLog);

      if (!payload || payload.status !== "ok") {
        const failedStage = payload && payload.orchestrationStage
          ? String(payload.orchestrationStage)
          : state.progressStageLog[state.progressStageLog.length - 1];
        const validationDiagnostics = payload && payload.validationMeta
          && Array.isArray(payload.validationMeta.diagnostics)
          ? payload.validationMeta.diagnostics
          : [];
        const generationDiagnostics = payload
          && payload.generationResult
          && payload.generationResult.diagnostics
          && Array.isArray(payload.generationResult.diagnostics.details)
          ? payload.generationResult.diagnostics.details
          : [];
        const plannedFailureDiagnostics = payload
          && payload.diagnostics
          && Array.isArray(payload.diagnostics.validationErrors)
          ? payload.diagnostics.validationErrors
          : [];
        const combinedDiagnostics = plannedFailureDiagnostics
          .concat(validationDiagnostics, generationDiagnostics)
          .map(function (item) {
            return String(item || "").trim();
          })
          .filter(Boolean);
        const technicalDetails = [];
        if (failedStage) {
          technicalDetails.push("Технический этап: " + failedStage);
        }
        for (const stage of state.progressStageLog) {
          technicalDetails.push("Этап: " + stage + " — " + getProgressStageLabel(stage));
        }
        for (const line of combinedDiagnostics.slice(0, 4)) {
          technicalDetails.push("Проверка: " + line);
        }
        const errorCodes = Array.isArray(payload && payload.errorCodes) ? payload.errorCodes.map(String) : [];
        for (const message of [payload && payload.userMessage, payload && payload.errorMessage]) {
          const text = String(message || "").trim();
          if (text) {
            technicalDetails.push("Ответ сервера: " + text);
          }
        }
        technicalDetails.push("Коды ошибок: " + (errorCodes.join(", ") || "нет"));

        if (!payload || payload.status !== "error") {
          showErrors(
            ["Не удалось подтвердить, завершилось ли создание. Проверьте таблицу занятий перед повторным запуском."],
            { checkLibrary: true, technicalDetails }
          );
          return;
        }

        const failure = RuMessages.describeGenerationFailure(payload);
        const errorLines = [failure.headline].concat(failure.hints);
        if (regenerateLessonId) {
          errorLines.push("Существующее занятие не изменилось. Ваши правки остались в форме.");
        }
        const failedPhase = getProgressPhaseLabel(failedStage);
        if (failedPhase) {
          errorLines.push("Последний этап: " + failedPhase);
        }
        const canRetry = payload.retryable === true;
        if (payload.retryable === false) {
          errorLines.push("Измените запрос или настройки перед новой попыткой.");
        } else if (!canRetry) {
          errorLines.push("Сначала проверьте таблицу занятий, прежде чем запускать создание повторно.");
        }
        showErrors(errorLines, {
          retryGeneration: canRetry,
          checkLibrary: !canRetry && payload.retryable !== false,
          technicalDetails
        });
        return;
      }

      if (payload.cloudLibraryStatus) {
        showErrors([payload.cloudLibraryStatus === "pending"
          ? "Занятие сохранено для передачи. Оно появится в облачной библиотеке после проверки. Повторно создавать его не нужно."
          : "Локальный пакет сохранён, но ещё не передан. Проверьте ожидающие операции в облачной библиотеке. Не запускайте создание повторно."],
        { checkLibrary: true });
        return;
      }
      const normalizedResponse = LessonViewModel.normalizeGeneratedResponse(payload);
      if (!normalizedResponse.lesson) {
        showErrors(
          ["Создание завершилось, но приложение не смогло открыть занятие. Проверьте таблицу занятий, чтобы не создавать его повторно."],
          { checkLibrary: true, technicalDetails: ["В успешном ответе сервера отсутствует содержимое занятия."] }
        );
        return;
      }

      state.isGenerating = false;
      if (!openGeneratedEpisode(normalizedResponse)) {
        showErrors(
          ["Занятие создано, но в ответе сервера нет его идентификатора. Проверьте таблицу занятий перед повторным запуском."],
          { checkLibrary: true, technicalDetails: ["В успешном ответе сервера отсутствует lessonId."] }
        );
      }
    } catch (error) {
      showErrors([
        "Не удалось подтвердить, завершилось ли создание. Проверьте таблицу занятий перед повторным запуском."
      ], {
        checkLibrary: true,
        technicalDetails: [
          "Сбой запроса: " + String(error && error.message || error),
          ...state.progressStageLog.map(function (stage) {
            return "Этап: " + stage + " — " + getProgressStageLabel(stage);
          })
        ]
      });
    } finally {
      stopProgressElapsedTimer();
      dom.progressPanel.hidden = true;
      hideGenerationNavigationNotice();
      state.isGenerating = false;
      updateGenerationFormState();
    }
  }

  function showErrors(errors, options) {
    dom.errorPanel.hidden = false;
    dom.errorList.innerHTML = "";

    for (const message of errors) {
      const li = dom.errorList.ownerDocument.createElement("li");
      li.textContent = message;
      dom.errorList.appendChild(li);
    }

    const settings = options && typeof options === "object" ? options : {};
    if (dom.retryGenerateBtn) {
      dom.retryGenerateBtn.hidden = settings.retryGeneration !== true;
      dom.retryGenerateBtn.disabled = false;
    }
    if (dom.checkLibraryBtn) {
      dom.checkLibraryBtn.hidden = settings.checkLibrary !== true;
    }
    if (dom.errorDetails && dom.errorDetailsList) {
      const technicalDetails = Array.isArray(settings.technicalDetails) ? settings.technicalDetails : [];
      dom.errorDetailsList.innerHTML = "";
      for (const detail of technicalDetails) {
        const li = dom.errorDetailsList.ownerDocument.createElement("li");
        li.textContent = String(detail);
        dom.errorDetailsList.appendChild(li);
      }
      dom.errorDetails.hidden = technicalDetails.length === 0;
      dom.errorDetails.open = false;
    }
  }

  function clearErrors() {
    dom.errorPanel.hidden = true;
    dom.errorList.innerHTML = "";
    if (dom.retryGenerateBtn) {
      dom.retryGenerateBtn.hidden = true;
    }
    if (dom.checkLibraryBtn) {
      dom.checkLibraryBtn.hidden = true;
    }
    if (dom.errorDetails) {
      dom.errorDetails.hidden = true;
      dom.errorDetails.open = false;
    }
    if (dom.errorDetailsList) {
      dom.errorDetailsList.innerHTML = "";
    }
  }

  initialize();
})(typeof window !== "undefined" ? window : globalThis);
