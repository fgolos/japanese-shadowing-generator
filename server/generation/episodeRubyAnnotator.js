"use strict";

const { stripMarkdownFence } = require("./providerAdapter");

const KANJI_RE = /[\u4E00-\u9FFF]/;
const JAPANESE_SPEAKER_ROLES = new Set(["speaker_male_ja", "speaker_female_ja"]);

function containsKanji(text) {
  return typeof text === "string" && KANJI_RE.test(text);
}

function isRubyOnlyMarkup(text) {
  if (typeof text !== "string" || !text.trim()) {
    return false;
  }
  const tagOnly = text.replace(/<\/?(ruby|rt|rp)>/g, "");
  return !/[<>]/.test(tagOnly);
}

function stripRuby(text) {
  if (typeof text !== "string") {
    return "";
  }
  return text
    .replace(/<rt>[\s\S]*?<\/rt>/g, "")
    .replace(/<rp>[\s\S]*?<\/rp>/g, "")
    .replace(/<\/?ruby>/g, "")
    .trim();
}

function extractRubySpeakableText(text) {
  if (typeof text !== "string" || !/<ruby>/i.test(text)) {
    return "";
  }

  // Pass the original Japanese text (kanji + kana) to Azure TTS by stripping
  // only the ruby markup while keeping the base layer intact.
  //
  // Why not extract pure kana readings?
  // Kana-only strings lose word-boundary information. In extracted kana, a word
  // like гЃЇг‚„гЃЏ placed after particle гЃЊ produces the sequence гЃЊгЃЇг‚„гЃЏ, and Azure
  // TTS вЂ” correctly applying Japanese particle rules вЂ” reads гЃЇ as гѓЇ, giving
  // г‚Џг‚„гЃЏ instead of the correct гЃЇг‚„гЃЏ.
  //
  // With the original kanji+kana text (гЃЉе­ђгЃ•г‚“гЃЊж—©гЃЏвЂ¦), Azure's Japanese
  // language model knows ж—©гЃЏ is a word and reads its гЃЇ as гЃЇ, while still
  // reading a standalone particle гЃЇ (жЋж—ҐгЃЇе¤©ж°—гЃЊвЂ¦) correctly as гѓЇ.
  return stripRuby(text);
}

function buildRubyPrompt(items) {
  return [
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Return JSON only.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Task: add furigana ruby markup for every kanji token.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Rules:",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "1) Keep original display text exactly in base layer.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "2) Use HTML ruby tags: <ruby>жјўе­—<rt>гЃ‹г‚“гЃ</rt></ruby>.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "3) Do not add any tags other than ruby/rt/rp.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "4) Preserve punctuation and spacing.",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "5) Output shape: {\"items\":[{\"stepId\":\"...\",\"rubyText\":\"...\"}]}",
    // genericity-check: allow -- infrastructure literal per genericity policy
    "Input:",
    JSON.stringify({ items })
  ].join("\n");
}

function parseRubyOutput(rawOutput) {
  let parsed;
  try {
    parsed = JSON.parse(stripMarkdownFence(String(rawOutput || "")));
  } catch (_error) {
    return null;
  }
  if (!parsed || !Array.isArray(parsed.items)) {
    return null;
  }
  return parsed.items;
}

async function annotateEpisodeTextWithRuby(scaffoldingResult, options) {
  const source = scaffoldingResult && typeof scaffoldingResult === "object" ? scaffoldingResult : null;
  const adapter = options && options.adapter;

  if (!source || !adapter || typeof adapter.generateRubyAnnotations !== "function") {
    return source;
  }

  const episode = source.episode;
  const playbackSteps = Array.isArray(source.playbackSteps) ? source.playbackSteps : [];
  const playbackInstances = Array.isArray(source.playbackInstances) ? source.playbackInstances : [];

  const candidates = [];
  for (const step of playbackSteps) {
    const stepId = String(step && step.stepId || "").trim();
    const role = String(step && step.role || "").trim();
    const text = String(step && step.text || "").trim();
    if (!stepId || !JAPANESE_SPEAKER_ROLES.has(role) || !containsKanji(text)) {
      continue;
    }
    candidates.push({
      stepId,
      text,
      readingKana: String(step && step.pronunciation_kana || "").trim()
    });
  }

  if (candidates.length === 0) {
    return source;
  }

  let providerResult;
  try {
    providerResult = await adapter.generateRubyAnnotations({
      prompt: buildRubyPrompt(candidates),
      input: {
        itemCount: candidates.length,
        stepIds: candidates.map((item) => item.stepId)
      }
    });
  } catch (_error) {
    return source;
  }

  const parsedItems = parseRubyOutput(providerResult && providerResult.rawOutput);
  if (!parsedItems) {
    return source;
  }

  const byStepId = new Map();
  for (const item of parsedItems) {
    const stepId = String(item && item.stepId || "").trim();
    const rubyText = String(item && item.rubyText || "").trim();
    if (!stepId || !rubyText || !isRubyOnlyMarkup(rubyText)) {
      continue;
    }

    const original = candidates.find((candidate) => candidate.stepId === stepId);
    if (!original) {
      continue;
    }

    if (stripRuby(rubyText) !== original.text) {
      continue;
    }

    byStepId.set(stepId, {
      rubyText,
      speechText: extractRubySpeakableText(rubyText)
    });
  }

  if (byStepId.size === 0) {
    return source;
  }

  const nextPlaybackSteps = playbackSteps.map((step) => {
    const stepId = String(step && step.stepId || "").trim();
    const updated = byStepId.get(stepId);
    if (!updated) {
      return step;
    }

    const nextStep = {
      ...step,
      text: updated.rubyText
    };

    if (updated.speechText) {
      nextStep.speechText = updated.speechText;
    }

    return nextStep;
  });

  const speakableByStepId = new Map(
    Array.from(byStepId.entries())
      .filter((entry) => entry[1] && entry[1].speechText)
      .map((entry) => [entry[0], entry[1].speechText])
  );

  const nextPlaybackInstances = playbackInstances.map((instance) => {
    const stepId = String(instance && instance.sourceStepId || "").trim();
    const updated = byStepId.get(stepId);
    if (!updated) {
      return instance;
    }

    const nextInstance = {
      ...instance,
      text: updated.rubyText
    };

    const speakable = speakableByStepId.get(stepId);
    if (speakable) {
      nextInstance.speakableText = speakable;
    }

    return nextInstance;
  });

  const instanceSpeakableById = new Map(
    nextPlaybackInstances
      .filter((instance) => {
        const stepId = String(instance && instance.sourceStepId || "").trim();
        return stepId && speakableByStepId.has(stepId);
      })
      .map((instance) => [instance.instanceId, instance.speakableText])
  );

  const synthesisPlan = source.synthesisPlan && typeof source.synthesisPlan === "object"
    ? source.synthesisPlan
    : null;

  const nextSynthesisPlan = synthesisPlan
    ? {
      ...synthesisPlan,
      synthesisRequests: (Array.isArray(synthesisPlan.synthesisRequests) ? synthesisPlan.synthesisRequests : [])
        .map((request) => {
          const playbackInstanceIds = Array.isArray(request && request.playbackInstanceIds)
            ? request.playbackInstanceIds
            : [];

          const mappedSpeakable = Array.from(new Set(
            playbackInstanceIds
              .map((instanceId) => instanceSpeakableById.get(instanceId))
              .filter((value) => typeof value === "string" && value.trim())
          ));

          if (mappedSpeakable.length !== 1) {
            return request;
          }

          return {
            ...request,
            text: mappedSpeakable[0]
          };
        })
    }
    : synthesisPlan;

  const nextEpisode = episode && typeof episode === "object"
    ? {
      ...episode,
      sections: (Array.isArray(episode.sections) ? episode.sections : []).map((section) => ({
        ...section,
        steps: (Array.isArray(section.steps) ? section.steps : []).map((step) => {
          const stepId = String(step && step.id || "").trim();
          const updated = byStepId.get(stepId);
          if (!updated) {
            return step;
          }

          const nextStep = {
            ...step,
            text: updated.rubyText
          };

          if (updated.speechText) {
            nextStep.speechText = updated.speechText;
          }

          return nextStep;
        })
      }))
    }
    : episode;

  return {
    ...source,
    episode: nextEpisode,
    playbackSteps: nextPlaybackSteps,
    playbackInstances: nextPlaybackInstances,
    synthesisPlan: nextSynthesisPlan
  };
}

module.exports = {
  annotateEpisodeTextWithRuby,
  containsKanji
};
