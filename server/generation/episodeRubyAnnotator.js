"use strict";

const { stripMarkdownFence } = require("./providerAdapter");
const { buildRubyAnnotationPlan } = require("./rubyMarkupValidator");

const KANJI_RE = /[\u4E00-\u9FFF]/;
const JAPANESE_SPEAKER_ROLES = new Set(["speaker_male_ja", "speaker_female_ja"]);

function containsKanji(text) {
  return typeof text === "string" && KANJI_RE.test(text);
}

function buildRubyPrompt(items) {
  return [
    "Return JSON only.",
    "Task: add furigana ruby markup for every kanji token.",
    "Rules:",
    "1) Keep original display text exactly in base layer.",
    "2) Use HTML ruby tags: <ruby>漢字<rt>かんじ</rt></ruby>.",
    "3) Do not add any tags other than ruby/rt/rp.",
    "4) Preserve punctuation and spacing.",
    "5) Output shape: {\"items\":[{\"stepId\":\"...\",\"rubyText\":\"...\"}]}",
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
    // Preserve the candidate text character-for-character; trimming is used only
    // to decide whether the text is empty, never to mutate what is sent to the
    // provider or compared against accepted annotations.
    const text = typeof (step && step.text) === "string" ? step.text : String(step && step.text || "");
    if (!stepId || !JAPANESE_SPEAKER_ROLES.has(role) || !text.trim() || !containsKanji(text)) {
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

  // Validate every candidate atomically. If any item is invalid, missing,
  // duplicated, or unexpected, apply none and preserve the plain text. The
  // plan's diagnostics never carry raw provider output.
  const plan = buildRubyAnnotationPlan(candidates, parsedItems);
  if (!plan.ok) {
    return source;
  }

  const byStepId = plan.plan;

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
