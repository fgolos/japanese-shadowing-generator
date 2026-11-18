"use strict";

// Deterministic guided-grammar-lesson episode builder.
//
// This builder owns the entire audio topology of a guided grammar lesson:
// the ten canonical sections and their order, every Russian instructional
// scaffold, the narrator and Japanese speaker roles, all pauses and speeds,
// and the three dialogue projections.
//
// It is grammar-agnostic. It reads only:
//   - the validated grammar profile (ids, counts, Russian labels/meanings);
//   - the validated lesson content (allow-listed primitives and segments);
//   - the deterministic policy (counts, windows, speeds).
// It contains no knowledge of any particular Japanese construction.

const {
  validateGuidedGrammarLessonContent,
  GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES
} = require("./guidedGrammarLessonContentContract");
const { listTargetIds, getTargetById } = require("./guidedGrammarProfileContract");
const {
  RECOGNITION_RESPONSE_MS,
  QUIZ_RESPONSE_MS,
  DIALOGUE_RECOGNITION_PAUSE_MS,
  EXPLANATORY_GAP_MS,
  SHADOWING_GAP_MS,
  SYNTHESIS_SPEEDS,
  resolveDrillResponseMs,
  resolveDialogueRepeatMs,
  resolveGuidedGrammarLessonBudget,
  selectBalancedDrills,
  selectWarmupDrills,
  selectContrastMatrices,
  selectDialogueLines,
  isProductionPrimitive
} = require("./guidedGrammarLessonPolicy");

const EPISODE_TYPE = "guided_grammar_lesson";

// The fixed learning purpose and order of the lesson. Section ids equal section
// types: they are the canonical, code-owned identifiers of the ten phases.
const SECTION_ORDER = Object.freeze([
  "brief_intro",
  "guided_warmup",
  "recognition_drill",
  "production_drill",
  "contrast_or_variation_drill",
  "dialogue_recognition",
  "dialogue_repeat",
  "dialogue_shadowing",
  "listening_quiz",
  "brief_outro"
]);

const NARRATOR_ROLE = "narrator_ru";
// Every Japanese line of every exercise (warm-up, recognition, production,
// contrast matrices, quiz) is spoken by this one voice. Choosing the voice from
// an index or from the target made the voice predict the grammatical answer:
// with targets alternating in order, one voice always said the conditional and
// the other always said the concessive, so a learner could answer from the voice
// alone. A single voice cannot leak anything, needs no randomness, and keeps
// episodes reproducible. Only the dialogue uses two voices, because there the
// speaker is part of the scene (see DIALOGUE_SPEAKER_ROLES).
const DRILL_JAPANESE_ROLE = "speaker_female_ja";
// Dialogue speakers always use distinct Japanese voices.
const DIALOGUE_SPEAKER_ROLES = Object.freeze({
  A: "speaker_female_ja",
  B: "speaker_male_ja"
});

// Russian instructional scaffolding. Every template is parameterized only from
// the profile; nothing here assumes a number of targets, a polarity, an anchor
// verb, or any semantic category.
const NARRATION = Object.freeze({
  introInstruction: "Слушай внимательно и отвечай вслух в паузах.",
  warmupIntro: "Сначала послушай основные формы и их значения.",
  warmupReplayIntro: "А теперь все формы подряд ещё раз, чуть быстрее. Слушай разницу.",
  matrixCoreIntro: "Одна и та же основа проходит через все формы.",
  recognitionIntro: "Теперь слушай японскую фразу и в паузе скажи её смысл по-русски.",
  productionIntro: "Теперь сам говори по-японски вслух.",
  contrastIntro: "Теперь слушай одну и ту же основу во всех формах и повторяй вслух в паузах.",
  dialogueTitle: "Теперь диалог.",
  dialogueRecognitionIntro: "Слушай диалог по одной фразе и понимай смысл.",
  dialogueRepeatIntro: "Теперь повторяй каждую фразу вслух.",
  dialogueShadowingIntro: "А теперь весь диалог целиком. Повторяй почти одновременно, примерно на полсекунды позже диктора.",
  quizIntro: "И наконец проверка на слух. Слушай японскую фразу и назови её смысл.",
  outroClosing: "Отличная работа. Продолжай тренироваться."
});

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function sentence(text) {
  const normalized = normalizeText(text);
  if (!normalized) {
    return "";
  }
  return /[.!?:;]$/.test(normalized) ? normalized : `${normalized}.`;
}

function buildStep(input) {
  const source = input && typeof input === "object" ? input : {};
  return {
    id: source.id,
    role: source.role,
    text: source.text,
    speechText: null,
    pronunciation_kana: null,
    chunkType: source.chunkType || "sentence",
    repeatCount: 1,
    pauseAfterMs: Number.isInteger(source.pauseAfterMs) ? source.pauseAfterMs : 0,
    synthesisSpeed: Number.isFinite(source.synthesisSpeed) ? source.synthesisSpeed : SYNTHESIS_SPEEDS.narratorRu,
    interaction: source.interaction || "listen",
    expectsLearnerResponse: Boolean(source.expectsLearnerResponse),
    pausePromptLabel: source.pausePromptLabel || null
  };
}

function narratorStep(id, text, pauseAfterMs) {
  return buildStep({
    id,
    role: NARRATOR_ROLE,
    text: sentence(text),
    pauseAfterMs,
    synthesisSpeed: SYNTHESIS_SPEEDS.narratorRu
  });
}

// Render one semantic drill into episode steps. The primitive decides whether a
// learner response window is inserted; the section decides the base window.
function renderDrill(drill, options) {
  const settings = options && typeof options === "object" ? options : {};
  const idBase = settings.idBase;
  const expectsResponse = settings.expectsResponse !== false;
  const responseMs = expectsResponse ? resolveDrillResponseMs(drill, { recognitionMs: settings.recognitionMs }) : 0;
  const steps = [];

  const promptSegments = drill.promptSegments;
  promptSegments.forEach((segment, index) => {
    const isLast = index === promptSegments.length - 1;
    const isJapanese = segment.language === "ja";
    const pauseAfterMs = isLast && expectsResponse ? responseMs : EXPLANATORY_GAP_MS;
    steps.push(buildStep({
      id: `${idBase}-prompt-${index + 1}`,
      role: isJapanese ? DRILL_JAPANESE_ROLE : NARRATOR_ROLE,
      text: isJapanese ? normalizeText(segment.text) : sentence(segment.text),
      pauseAfterMs,
      synthesisSpeed: isJapanese ? SYNTHESIS_SPEEDS.japaneseDrill : SYNTHESIS_SPEEDS.narratorRu,
      interaction: isLast && expectsResponse ? "answer" : "listen",
      expectsLearnerResponse: isLast && expectsResponse,
      pausePromptLabel: isLast && expectsResponse
        ? (isProductionPrimitive(drill.type) ? "answer" : "think")
        : null
    }));
  });

  const answerSegments = drill.answerSegments;
  answerSegments.forEach((segment, index) => {
    const isLast = index === answerSegments.length - 1;
    const isJapanese = segment.language === "ja";
    steps.push(buildStep({
      id: `${idBase}-answer-${index + 1}`,
      role: isJapanese ? DRILL_JAPANESE_ROLE : NARRATOR_ROLE,
      text: isJapanese ? normalizeText(segment.text) : sentence(segment.text),
      pauseAfterMs: EXPLANATORY_GAP_MS,
      synthesisSpeed: isJapanese ? SYNTHESIS_SPEEDS.japaneseDrill : SYNTHESIS_SPEEDS.narratorRu,
      interaction: "listen",
      expectsLearnerResponse: false
    }));
  });

  return steps;
}

function renderDrillSection(sectionId, prefix, introText, drills, options) {
  const settings = options && typeof options === "object" ? options : {};
  const steps = [narratorStep(`${prefix}-intro`, introText, EXPLANATORY_GAP_MS)];

  drills.forEach((drill, index) => {
    const drillSteps = renderDrill(drill, {
      idBase: `${prefix}-item-${index + 1}`,
      expectsResponse: settings.expectsResponse,
      recognitionMs: settings.recognitionMs
    });
    steps.push(...drillSteps);
  });

  return { id: sectionId, type: sectionId, steps };
}

// One contrast matrix, rendered as an audible row-by-row contrast: the shared
// lexical core is stated once, then every target is heard applied to it and
// repeated by the learner before the Russian meaning is revealed.
function buildMatrixSteps(prefix, matrix, profile) {
  const core = matrix.lexicalCore;
  const steps = [
    narratorStep(`${prefix}-core-intro`, NARRATION.matrixCoreIntro, EXPLANATORY_GAP_MS),
    buildStep({
      id: `${prefix}-core-ja`,
      role: DRILL_JAPANESE_ROLE,
      text: normalizeText(core.ja),
      pauseAfterMs: EXPLANATORY_GAP_MS,
      synthesisSpeed: SYNTHESIS_SPEEDS.japaneseDrill
    }),
    narratorStep(`${prefix}-core-ru`, core.ru, EXPLANATORY_GAP_MS)
  ];

  matrix.rows.forEach((row, index) => {
    const rowPrefix = `${prefix}-row-${index + 1}`;
    const target = getTargetById(profile, row.targetId);
    if (target) {
      steps.push(narratorStep(`${rowPrefix}-label`, target.labelRu, EXPLANATORY_GAP_MS));
    }
    steps.push(buildStep({
      id: `${rowPrefix}-ja`,
      role: DRILL_JAPANESE_ROLE,
      text: normalizeText(row.ja),
      pauseAfterMs: resolveDialogueRepeatMs(row.ja),
      synthesisSpeed: SYNTHESIS_SPEEDS.japaneseDrill,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    }));
    steps.push(narratorStep(`${rowPrefix}-ru`, row.ru, EXPLANATORY_GAP_MS));
  });

  return steps;
}

function buildContrastSection(matrices, profile, drills) {
  const steps = [narratorStep("ggl-con-intro", NARRATION.contrastIntro, EXPLANATORY_GAP_MS)];

  matrices.forEach((matrix, index) => {
    steps.push(...buildMatrixSteps(`ggl-con-matrix-${index + 1}`, matrix, profile));
  });

  drills.forEach((drill, index) => {
    steps.push(...renderDrill(drill, {
      idBase: `ggl-con-item-${index + 1}`,
      recognitionMs: RECOGNITION_RESPONSE_MS
    }));
  });

  return { id: "contrast_or_variation_drill", type: "contrast_or_variation_drill", steps };
}

function buildBriefIntroSection(profile) {
  const labels = profile.targets.map((target) => normalizeText(target.labelRu)).filter(Boolean);
  const steps = [
    narratorStep("ggl-intro-1", `Сегодня тренируем: ${labels.join(", ")}`, EXPLANATORY_GAP_MS),
    narratorStep("ggl-intro-2", profile.scopeRu, EXPLANATORY_GAP_MS),
    narratorStep("ggl-intro-3", NARRATION.introInstruction, EXPLANATORY_GAP_MS)
  ];
  return { id: "brief_intro", type: "brief_intro", steps };
}

function buildWarmupSection(profile, drills, replayMatrix) {
  const steps = [narratorStep("ggl-warmup-intro", NARRATION.warmupIntro, EXPLANATORY_GAP_MS)];
  const targetIds = listTargetIds(profile);
  const remaining = drills.slice();
  let drillIndex = 0;

  const emitDrill = (drill) => {
    steps.push(...renderDrill(drill, {
      idBase: `ggl-warmup-item-${drillIndex + 1}`,
      expectsResponse: false
    }));
    drillIndex += 1;
  };

  targetIds.forEach((targetId, index) => {
    const target = profile.targets[index];
    const headerParts = [target.labelRu];
    steps.push(narratorStep(
      `ggl-warmup-target-${index + 1}`,
      headerParts.map((part) => sentence(part)).join(" "),
      EXPLANATORY_GAP_MS
    ));

    for (let position = remaining.length - 1; position >= 0; position -= 1) {
      const drill = remaining[position];
      if (drill.type === "model" && drill.targetIds.includes(targetId)) {
        remaining.splice(position, 1);
        emitDrill(drill);
        break;
      }
    }
  });

  remaining.forEach((drill) => emitDrill(drill));

  // Deterministic second pass over the SAME modelled forms at a slightly
  // quicker pace. The model is never asked to author duplicate rows: the
  // replay is derived here from the Japanese already present in the warmup.
  if (replayMatrix) {
    const replayLines = steps
      .filter((step) => step.role === DRILL_JAPANESE_ROLE)
      .map((step) => step.text);
    if (replayLines.length > 0) {
      steps.push(narratorStep("ggl-warmup-replay-intro", NARRATION.warmupReplayIntro, EXPLANATORY_GAP_MS));
      replayLines.forEach((text, index) => {
        steps.push(buildStep({
          id: `ggl-warmup-replay-${index + 1}`,
          role: DRILL_JAPANESE_ROLE,
          text,
          pauseAfterMs: EXPLANATORY_GAP_MS,
          synthesisSpeed: SYNTHESIS_SPEEDS.japaneseWarmupReplay
        }));
      });
    }
  }

  return { id: "guided_warmup", type: "guided_warmup", steps };
}

function buildDialogueRecognitionSection(dialogue, lines) {
  const steps = [
    narratorStep("ggl-dlg-rec-title", NARRATION.dialogueTitle, EXPLANATORY_GAP_MS),
    narratorStep("ggl-dlg-rec-intro", NARRATION.dialogueRecognitionIntro, EXPLANATORY_GAP_MS)
  ];

  lines.forEach((line, index) => {
    steps.push(buildStep({
      id: `ggl-dlg-rec-line-${index + 1}-ja`,
      role: DIALOGUE_SPEAKER_ROLES[line.speaker],
      text: normalizeText(line.ja),
      pauseAfterMs: DIALOGUE_RECOGNITION_PAUSE_MS,
      synthesisSpeed: SYNTHESIS_SPEEDS.japaneseDialogue,
      interaction: "listen",
      expectsLearnerResponse: false
    }));
    steps.push(narratorStep(`ggl-dlg-rec-line-${index + 1}-ru`, line.ru, EXPLANATORY_GAP_MS));
  });

  return { id: "dialogue_recognition", type: "dialogue_recognition", steps };
}

function buildDialogueRepeatSection(lines) {
  const steps = [narratorStep("ggl-dlg-rep-intro", NARRATION.dialogueRepeatIntro, EXPLANATORY_GAP_MS)];

  lines.forEach((line, index) => {
    steps.push(buildStep({
      id: `ggl-dlg-rep-line-${index + 1}`,
      role: DIALOGUE_SPEAKER_ROLES[line.speaker],
      text: normalizeText(line.ja),
      pauseAfterMs: resolveDialogueRepeatMs(line.ja),
      synthesisSpeed: SYNTHESIS_SPEEDS.japaneseDialogue,
      interaction: "repeat",
      expectsLearnerResponse: true,
      pausePromptLabel: "repeat"
    }));
  });

  return { id: "dialogue_repeat", type: "dialogue_repeat", steps };
}

function buildDialogueShadowingSection(lines) {
  const steps = [narratorStep("ggl-dlg-sha-intro", NARRATION.dialogueShadowingIntro, EXPLANATORY_GAP_MS)];

  lines.forEach((line, index) => {
    steps.push(buildStep({
      id: `ggl-dlg-sha-line-${index + 1}`,
      role: DIALOGUE_SPEAKER_ROLES[line.speaker],
      text: normalizeText(line.ja),
      pauseAfterMs: SHADOWING_GAP_MS,
      synthesisSpeed: SYNTHESIS_SPEEDS.japaneseShadowing,
      interaction: "shadow",
      expectsLearnerResponse: false
    }));
  });

  return { id: "dialogue_shadowing", type: "dialogue_shadowing", steps };
}

function buildBriefOutroSection(profile) {
  const labels = profile.targets.map((target) => normalizeText(target.labelRu)).filter(Boolean);
  const recap = `Сегодня мы потренировали: ${labels.join(", ")}`;
  const steps = [
    narratorStep("ggl-outro-1", recap, EXPLANATORY_GAP_MS),
    narratorStep("ggl-outro-2", NARRATION.outroClosing, 0)
  ];
  return { id: "brief_outro", type: "brief_outro", steps };
}

// Build a complete episode_v1 guided grammar lesson from validated content.
//
// input:
//   content            validated guided_grammar_lesson_content_v1
//   topic              optional requested topic (defaults to the profile title)
//   grammarFocus       optional learner-boundary grammar focus
//   practiceLength     content-volume mode
//   targetDurationSec  legacy content-volume compatibility input
function buildGuidedGrammarLessonEpisode(input) {
  const source = input && typeof input === "object" ? input : {};
  const content = source.content;

  const validation = validateGuidedGrammarLessonContent(content);
  if (!validation.valid) {
    throw createError(
      GUIDED_GRAMMAR_LESSON_CONTENT_ERROR_CODES.GUIDED_GRAMMAR_LESSON_CONTENT_INVALID,
      `Guided grammar lesson content is invalid: ${validation.diagnostics.join("; ")}`
    );
  }

  const profile = content.grammarProfile;
  const targetIds = listTargetIds(profile);
  const budget = resolveGuidedGrammarLessonBudget({
    practiceLength: source.practiceLength,
    targetDurationSec: source.targetDurationSec,
    targetCount: targetIds.length
  });

  const warmupDrills = selectWarmupDrills(content.phases.warmup.drills, targetIds, budget.warmupExtra);
  const recognitionDrills = selectBalancedDrills(content.phases.recognition.drills, budget.recognition, targetIds);
  const productionDrills = selectBalancedDrills(content.phases.production.drills, budget.production, targetIds);
  const contrastMatrices = selectContrastMatrices(
    content.phases.contrastOrVariation.matrices,
    budget.contrastMatrices,
    targetIds
  );
  const contrastDrills = selectBalancedDrills(
    Array.isArray(content.phases.contrastOrVariation.drills) ? content.phases.contrastOrVariation.drills : [],
    budget.contrastMatrices,
    targetIds
  );
  const quizDrills = selectBalancedDrills(content.phases.quiz.drills, budget.quiz, targetIds);
  const dialogueLines = selectDialogueLines(content.dialogue.lines, budget.dialogueLines);

  const sections = [
    buildBriefIntroSection(profile),
    buildWarmupSection(profile, warmupDrills, budget.warmupReplay),
    renderDrillSection("recognition_drill", "ggl-rec", NARRATION.recognitionIntro, recognitionDrills, {
      recognitionMs: RECOGNITION_RESPONSE_MS
    }),
    renderDrillSection("production_drill", "ggl-pro", NARRATION.productionIntro, productionDrills, {
      recognitionMs: RECOGNITION_RESPONSE_MS
    }),
    buildContrastSection(contrastMatrices, profile, contrastDrills),
    buildDialogueRecognitionSection(content.dialogue, dialogueLines),
    buildDialogueRepeatSection(dialogueLines),
    buildDialogueShadowingSection(dialogueLines),
    renderDrillSection("listening_quiz", "ggl-quiz", NARRATION.quizIntro, quizDrills, {
      recognitionMs: QUIZ_RESPONSE_MS
    }),
    buildBriefOutroSection(profile)
  ];

  const generationWarnings = []
    .concat(Array.isArray(profile.warnings) ? profile.warnings : [])
    .concat(Array.isArray(content.generationWarnings) ? content.generationWarnings : []);

  return {
    formatVersion: "episode_v1",
    format: "podcast_drill",
    episode_type: EPISODE_TYPE,
    title: normalizeText(source.title) || normalizeText(profile.titleRu),
    topic: normalizeText(profile.titleRu),
    language: "ja",
    learnerBoundary: {
      boundaryText: normalizeText(source.learnerBoundaryText) || null,
      bannedConcepts: Array.isArray(source.bannedConcepts) ? source.bannedConcepts.slice() : [],
      grammarFocus: normalizeText(source.grammarFocus) || normalizeText(profile.titleRu)
    },
    speakerMap: {
      narrator_en: null,
      narrator_ru: null,
      speaker_male_ja: null,
      speaker_female_ja: null
    },
    sections,
    generationWarnings
  };
}

module.exports = {
  EPISODE_TYPE,
  SECTION_ORDER,
  NARRATION,
  DRILL_JAPANESE_ROLE,
  DIALOGUE_SPEAKER_ROLES,
  buildGuidedGrammarLessonEpisode
};
