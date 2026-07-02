"use strict";

const { stripMarkdownFence } = require("./providerAdapter");
const { buildRubyAnnotationPlan } = require("./rubyMarkupValidator");
const {
  buildRubySemanticReviewItems,
  createRubySemanticReviewRunner
} = require("./episodeRubySemanticReviewer");
const { ERROR_CODES } = require("./constants");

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
  // The semantic gate runs in the same mode as generation. Only two modes are
  // ever honored: an explicit "mock" (offline, deterministic approve-all) or an
  // explicit "real" (contact the injected reviewer). An absent, blank, or
  // unrecognized mode is NEVER treated as an implicit mock approval; it fails
  // the semantic gate closed so no unreviewed ruby is ever applied.
  const reviewMode = String((options && options.mode) || (adapter && adapter.mode) || "").trim().toLowerCase();
  const reviewModeIsValid = reviewMode === "mock" || reviewMode === "real";
  const rubySemanticReviewRunner = createRubySemanticReviewRunner(options);

  if (!source) {
    return source;
  }

  const episode = source.episode;
  const playbackSteps = Array.isArray(source.playbackSteps) ? source.playbackSteps : [];
  const playbackInstances = Array.isArray(source.playbackInstances) ? source.playbackInstances : [];

  // Candidate collection runs FIRST, before any provider-availability handling,
  // so every fail-closed summary (including provider-unavailable) reports an
  // accurate candidateCount rather than a placeholder zero.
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
    return attachRubyAnnotationSummary(source, {
      candidateCount: 0,
      structurallyValidCount: 0,
      semanticallyApprovedCount: 0,
      appliedCount: 0,
      status: "no_candidates",
      errorCode: null
    });
  }

  // Provider-availability is handled only AFTER candidates are known, and the
  // missing provider method is NEVER invoked.
  if (!adapter || typeof adapter.generateRubyAnnotations !== "function") {
    return attachRubyAnnotationSummary(source, {
      candidateCount: candidates.length,
      structurallyValidCount: 0,
      semanticallyApprovedCount: 0,
      appliedCount: 0,
      status: "annotation_provider_unavailable",
      errorCode: ERROR_CODES.RUBY_ANNOTATION_PROVIDER_UNAVAILABLE
    });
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
    return attachRubyAnnotationSummary(source, {
      candidateCount: candidates.length,
      structurallyValidCount: 0,
      semanticallyApprovedCount: 0,
      appliedCount: 0,
      status: "annotation_provider_transport_error",
      errorCode: ERROR_CODES.RUBY_ANNOTATION_PROVIDER_TRANSPORT_ERROR
    });
  }

  const parsedItems = parseRubyOutput(providerResult && providerResult.rawOutput);
  if (!parsedItems) {
    return attachRubyAnnotationSummary(source, {
      candidateCount: candidates.length,
      structurallyValidCount: 0,
      semanticallyApprovedCount: 0,
      appliedCount: 0,
      status: "annotation_provider_parse_error",
      errorCode: ERROR_CODES.RUBY_ANNOTATION_PROVIDER_PARSE_ERROR
    });
  }

  // Validate every candidate atomically. If any item is invalid, missing,
  // duplicated, or unexpected, apply none and preserve the plain text. The
  // plan's diagnostics never carry raw provider output.
  const plan = buildRubyAnnotationPlan(candidates, parsedItems);
  if (!plan.ok) {
    return attachRubyAnnotationSummary(source, {
      candidateCount: candidates.length,
      structurallyValidCount: 0,
      semanticallyApprovedCount: 0,
      appliedCount: 0,
      status: "structural_rejected",
      errorCode: plan.errorCode || null
    });
  }

  const structurallyValidCount = plan.plan instanceof Map ? plan.plan.size : candidates.length;

  // The semantic gate cannot run under an unknown mode. Fail closed BEFORE the
  // reviewer is contacted so an unrecognized mode can never mock-approve ruby.
  if (!reviewModeIsValid) {
    return attachRubyAnnotationSummary(source, {
      candidateCount: candidates.length,
      structurallyValidCount,
      semanticallyApprovedCount: 0,
      appliedCount: 0,
      status: "semantic_reviewer_unavailable",
      errorCode: ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE
    });
  }

  // Second gate: semantic review of the structurally valid candidates. The
  // canonical candidate is reviewed once; derived playback instances inherit the
  // canonical approval. Any failure fails closed: apply NO ruby, keep plain text.
  const reviewItems = buildRubySemanticReviewItems(candidates, plan);
  let reviewResult;
  try {
    reviewResult = await rubySemanticReviewRunner(adapter, reviewItems, {}, reviewMode);
  } catch (_error) {
    return attachRubyAnnotationSummary(source, {
      candidateCount: candidates.length,
      structurallyValidCount,
      semanticallyApprovedCount: 0,
      appliedCount: 0,
      status: "semantic_reviewer_unavailable",
      errorCode: ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE
    });
  }

  if (!reviewResult || reviewResult.ok !== true) {
    const reviewsPresent = Array.isArray(reviewResult && reviewResult.reviews);
    const approvedCount = reviewsPresent
      ? reviewResult.reviews.filter((review) => review && review.valid === true).length
      : 0;
    // Three distinct fail-closed outcomes, kept separate so telemetry never
    // conflates them:
    //   1) errorCode present  -> the gate could not complete (reviewer
    //      unavailable or a transport failure)         -> semantic_reviewer_unavailable
    //   2) reviews present     -> the reviewer returned a well-formed verdict
    //      that rejected one or more readings           -> semantic_rejected
    //   3) neither             -> the reviewer response was malformed and could
    //      not be interpreted as a verdict at all       -> semantic_review_invalid
    let status;
    let errorCode;
    if (reviewResult && reviewResult.errorCode) {
      status = "semantic_reviewer_unavailable";
      errorCode = ERROR_CODES.RUBY_SEMANTIC_REVIEWER_UNAVAILABLE;
    } else if (reviewsPresent) {
      status = "semantic_rejected";
      errorCode = ERROR_CODES.RUBY_SEMANTIC_REVIEW_REJECTED;
    } else {
      status = "semantic_review_invalid";
      errorCode = ERROR_CODES.RUBY_SEMANTIC_REVIEW_INVALID;
    }
    return attachRubyAnnotationSummary(source, {
      candidateCount: candidates.length,
      structurallyValidCount,
      semanticallyApprovedCount: approvedCount,
      appliedCount: 0,
      status,
      errorCode
    });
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
    synthesisPlan: nextSynthesisPlan,
    rubyAnnotation: {
      candidateCount: candidates.length,
      structurallyValidCount,
      semanticallyApprovedCount: structurallyValidCount,
      appliedCount: byStepId instanceof Map ? byStepId.size : structurallyValidCount,
      status: "applied",
      errorCode: null
    }
  };
}

// Attach a stable, bounded ruby annotation summary to the scaffolding result
// WITHOUT applying any ruby. Used on every fail-closed path so the pipeline can
// surface safe status counts. Never carries readings, base text, or raw output.
function attachRubyAnnotationSummary(source, summary) {
  if (!source || typeof source !== "object") {
    return source;
  }
  return {
    ...source,
    rubyAnnotation: {
      candidateCount: Number(summary.candidateCount) || 0,
      structurallyValidCount: Number(summary.structurallyValidCount) || 0,
      semanticallyApprovedCount: Number(summary.semanticallyApprovedCount) || 0,
      appliedCount: Number(summary.appliedCount) || 0,
      status: summary.status,
      errorCode: summary.errorCode || null
    }
  };
}

module.exports = {
  annotateEpisodeTextWithRuby,
  attachRubyAnnotationSummary,
  containsKanji
};
