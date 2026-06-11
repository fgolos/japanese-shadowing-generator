"use strict";

const { SECTION_ORDER } = require("./constants");
const {
  normalizeGenerationSettings,
  getTargetDurationBand,
  getLearnerLevelGuidance,
  getLessonFocusGuidance,
  getRepetitionGuidance,
  getPauseStyleGuidance
} = require("./generationSettings");

function buildPromptTopicLine(requestedTopic) {
  return `requestedTopic: ${String(requestedTopic || "").trim()}`;
}

function buildGeneratePrompt(requestedTopic, rawSettings) {
  const settings = normalizeGenerationSettings(rawSettings);
  const durationBand = getTargetDurationBand(settings.targetDurationSec);
  const targetMinutes = Math.round(settings.targetDurationSec / 60);
  const topicLine = buildPromptTopicLine(requestedTopic);
  const schemaSnippet = [
    "{",
    "  \"title\": \"string\",",
    "  \"topic\": \"string (descriptive metadata, but must stay aligned with requestedTopic)\",",
    "  \"language\": \"ja\",",
    "  \"topicSignals\": [\"string\"] (optional informational metadata)",
    "  \"sections\": [",
    "    {",
    "      \"id\": \"string\",",
    `      \"type\": \"${SECTION_ORDER[0]}|${SECTION_ORDER[1]}|${SECTION_ORDER[2]}|${SECTION_ORDER[3]}|${SECTION_ORDER[4]}|${SECTION_ORDER[5]}\",`,
    "      \"segments\": [",
    "        {",
    "          \"id\": \"string\",",
    "          \"text\": \"string\",",
    "          \"chunkType\": \"phrase|sentence\",",
    "          \"repeatCount\": " + "1..4",
    "          \"pauseAfterMs\": " + "0..4000",
    "          \"synthesisSpeed\": " + "0.75..1.25",
    "          \"practiceMode\": \"listen|repeat_after|shadow|natural\"",
    "        }",
    "      ]",
    "    }",
    "  ],",
    "  \"generationWarnings\": [\"string\"]",
    "}"
  ].join("\n");

  return [
    "You are generating a Japanese shadowing lesson as STRICT JSON for Milestone 2.",
    "Return JSON only. Do not output prose, markdown, code fences, or explanations.",
    "",
    "REQUEST SETTINGS:",
    `- requestedTopic: ${String(requestedTopic || "").trim()}`,
    `- targetDurationSec: ${settings.targetDurationSec}`,
    `- targetDurationBandSec: ${durationBand.minSec}..${durationBand.maxSec}`,
    `- learnerLevel: ${settings.learnerLevel}`,
    `- lessonFocus: ${settings.lessonFocus}`,
    `- repetitionIntensity: ${settings.repetitionIntensity}`,
    `- pauseStyle: ${settings.pauseStyle}`,
    "",
    "TARGET PEDAGOGY:",
    `- Difficulty guidance: ${getLearnerLevelGuidance(settings.learnerLevel)}`,
    "- Spoken text language: Japanese only.",
    `- Target duration: approximately ${targetMinutes} minutes (${settings.targetDurationSec} seconds), aiming for ${durationBand.minSec}..${durationBand.maxSec} seconds.`,
    "- Progression: controlled repetition -> expanded practice -> repeat-after -> shadowing -> natural recap.",
    `- Lesson focus guidance: ${getLessonFocusGuidance(settings.lessonFocus)}`,
    `- Repetition guidance: ${getRepetitionGuidance(settings.repetitionIntensity)}`,
    `- Pause guidance: ${getPauseStyleGuidance(settings.pauseStyle)}`,
    "- Use one coherent everyday context across all sections.",
    "- Reuse and expand a small core vocabulary set.",
    "- New vocabulary should decrease in later sections.",
    "",
    "REQUIRED SECTION ORDER AND PURPOSE:",
    "1) introduction: establish one clear context with 1-2 natural segments, no grammar meta-language.",
    "2) short_practice: 4-6 short controlled examples using a small reusable vocabulary set.",
    "3) expanded_practice: 4-6 sentences extending short_practice with time/place/reason while reusing prior vocabulary.",
    "4) repeat_after: reinforce key prior sentences, almost no new content, longer pauses.",
    "5) shadowing: connect familiar material into smooth speakable lines.",
    "6) natural_speed: 2-4 connected recap segments with mostly familiar language.",
    "",
    "SECTION-SPECIFIC PARAMETER GUIDANCE:",
    "- introduction: repeatCount 1-2, pauseAfterMs 300-1200, synthesisSpeed 0.9-1.0, practiceMode listen.",
    "- short_practice: repeatCount 2-4, pauseAfterMs 500-2000, synthesisSpeed 0.85-1.0, practiceMode repeat_after.",
    "- expanded_practice: repeatCount 2-4, pauseAfterMs 400-1600, synthesisSpeed 0.85-1.0, practiceMode repeat_after.",
    "- repeat_after: repeatCount 2-4, pauseAfterMs 800-2500, synthesisSpeed 0.8-0.95, practiceMode repeat_after.",
    "- shadowing: repeatCount 2-4, pauseAfterMs 200-800, synthesisSpeed 0.95-1.1, practiceMode shadow.",
    "- natural_speed: repeatCount 1-3, pauseAfterMs 0-400 (0 allowed), synthesisSpeed 1.0-1.15, practiceMode natural.",

    "VOCABULARY REUSE TARGETS (prompt-level guidance):",
    "- expanded_practice: reuse >=70% of important vocabulary from short_practice.",
    "- repeat_after: reuse >=80% of content from short_practice + expanded_practice.",
    "- shadowing: reuse >=70% of earlier vocabulary.",
    "- natural_speed: reuse >=80% of core lesson vocabulary.",

    "NATURAL JAPANESE RULES:",
    "- Include particles where natural in learner-facing examples.",
    "- Avoid awkward direct translation style.",
    "- Avoid mechanical overuse of one sentence ending.",
    "- Use punctuation suitable for Japanese TTS.",
    "- Avoid overlong one-breath clauses.",
    "- Do not speak textbook notation symbols such as ～ in segments.",
    "",
    "STRICT CONTRACT RULES:",
    "- Include all required fields from the schema.",
    "- Preserve requestedTopic exactly; do not replace, reinterpret, or broaden it.",
    "- Build the complete lesson around requestedTopic across all six sections.",
    "- section.id and segment.id must be globally unique.",
    "- section order must be exact.",
    "- Do not include visibleLabel.",
    "- Do not include estimatedDurationSec.",
    "- Do not include spoken numbering (no \"1.\", no \"第1\").",
    "- topicSignals are optional metadata only.",

    "COHERENCE RULES:",
    "- Do not generate six unrelated mini-lessons.",
    "- Later sections must feel like continuation of earlier sections.",
    "- Prefer meaningful repetition over lexical novelty.",

    "COMPACT GOOD PROGRESSION EXAMPLE:",
    "Short: 本を読んだり、映画を見たりします。",
    "Expanded: 休みの日は、家で本を読んだり、映画を見たりします。",
    "Shadowing: 休みの日は、その日の気分で本を読んだり、映画を見たりして過ごします。",
    "Natural: 週末は家でゆっくりすることが多いです。",
    "Natural: 本を読んだり、映画を見たりして過ごします。",
    "",
    "JSON SCHEMA SHAPE:",
    schemaSnippet,
    "",
    topicLine,
    `requestedSettings: ${JSON.stringify(settings)}`,
    `Repeat requestedTopic for strict alignment: ${String(requestedTopic || "").trim()}`
  ].join("\n");
}

module.exports = {
  buildGeneratePrompt,
  buildPromptTopicLine
};
