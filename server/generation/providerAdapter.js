"use strict";

const { ERROR_CODES } = require("./constants");
const { buildMockItems: buildMockActiveProductionItems } = require("./activeProductionDrillPolicy");
const { buildMockActiveProductionReviewAllValid } = require("./activeProductionDrillReviewer");
const {
  buildMockGrammarProfile,
  buildMockLessonContent,
  buildMockSemanticReview
} = require("./guidedGrammarMockContent");

function buildPromptTopicLine(topic) {
  const normalized = String(topic || "").trim();
  return `requestedTopic: ${normalized}`;
}

function stripMarkdownFence(raw) {
  const text = String(raw || "").trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : text;
}

function createProviderAdapter(env) {
  const mode = (env.GENERATION_MODE || "mock").toLowerCase();

  function getRequestedTopic(input) {
    return String((input && (input.requestedTopic || input.topic)) || "").trim();
  }

  async function generatePass1(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const pass1Input = source.input && typeof source.input === "object" ? source.input : {};
    const requestedTopic = getRequestedTopic(pass1Input);

    if (mode === "mock") {
      return {
        rawOutput: buildMockPass1Output(requestedTopic),
        diagnostics: [`PROMPT_TOPIC_LINE:${buildPromptTopicLine(requestedTopic)}`, "MOCK_PASS1_GENERATION"]
      };
    }

    // Adaptive timeout based on content volume:
    // - short/normal: 90s (5-8 pairs)
    // - long: 120s (12 pairs with complex grammar may need more time for AI generation)
    const practiceLength = String(pass1Input.practiceLength || "").toLowerCase();
    const timeoutMs = practiceLength === "long" ? 120000 : 90000;

    return callRealProvider({
      env,
      prompt,
      diagnostics: [`PROMPT_TOPIC_LINE:${buildPromptTopicLine(requestedTopic)}`],
      promptKind: "pass1_generation",
      requestedTopic,
      timeoutMs
    });
  }

  async function generateRubyAnnotations(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const input = source.input && typeof source.input === "object" ? source.input : {};
    const requestedTopic = String(input.requestedTopic || "").trim();

    if (mode === "mock") {
      return {
        rawOutput: JSON.stringify({ items: [] }),
        diagnostics: ["MOCK_RUBY_ANNOTATION"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["RUBY_ANNOTATION_REQUEST"],
      promptKind: "ruby_annotation",
      requestedTopic
    });
  }

  async function reviewRubyAnnotations(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const items = Array.isArray(source.items) ? source.items : [];

    if (mode === "mock") {
      const mockReview = items.map((item, index) => ({
        id: item && item.id ? item.id : `ruby-${index + 1}`,
        valid: true,
        checks: {
          readingCorrectInContext: true,
          okuriganaBoundaryCorrect: true,
          kanjiGroupingCorrect: true,
          coverageAppropriate: true,
          compatibleWithPronunciationKana: true
        },
        reason: null
      }));
      return {
        rawOutput: JSON.stringify(mockReview),
        diagnostics: ["MOCK_RUBY_SEMANTIC_REVIEW"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["RUBY_SEMANTIC_REVIEW_REQUEST"],
      promptKind: "ruby_semantic_review"
    });
  }

  async function reviewTransformationDrill(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const items = Array.isArray(source.items) ? source.items : [];

    if (mode === "mock") {
      // Return a valid deterministic review for all items
      const mockReview = items.map((item) => ({
        id: item.id || `item-${items.indexOf(item) + 1}`,
        valid: true,
        checks: {
          sourceFormCorrect: true,
          targetFormCorrect: true,
          tensePreserved: true,
          polarityPreserved: true,
          meaningPreserved: true,
          naturalJapanese: true
        },
        reason: null
      }));
      return {
        rawOutput: JSON.stringify(mockReview),
        diagnostics: ["MOCK_TRANSFORMATION_DRILL_REVIEW"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["TRANSFORMATION_DRILL_LINGUISTIC_REVIEW_REQUEST"],
      promptKind: "transformation_drill_linguistic_review"
    });
  }

  async function generateTextbookExerciseAnalysis(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    // `images` is the ordered list of worksheet images. The single
    // imageDataUrl/imageMimeType pair is still accepted as a one-image request.
    const requestImages = Array.isArray(source.images) && source.images.length > 0
      ? source.images
      : [{ dataUrl: source.imageDataUrl, mimeType: source.imageMimeType }];
    const images = requestImages.map((image) => ({
      dataUrl: String((image && image.dataUrl) || "").trim(),
      mimeType: String((image && image.mimeType) || "").trim().toLowerCase()
    }));
    const input = source.input && typeof source.input === "object" ? source.input : {};
    const requestedTopic = getRequestedTopic(input);

    if (images.some((image) => !image.dataUrl || !image.mimeType)) {
      const error = new Error("Textbook analysis requires a data URL and MIME type for every image.");
      error.code = ERROR_CODES.TEXTBOOK_ANALYSIS_PROVIDER_ERROR;
      throw error;
    }

    if (mode === "mock") {
      return {
        rawOutput: JSON.stringify({
          schemaVersion: "textbook_exercise_analysis_v1",
          exerciseKind: "form_transformation",
          confidence: 0.96,
          objective: {
            description: "Convert polite Japanese forms to plain forms while preserving tense and polarity.",
            fromForm: "polite",
            toForm: "plain",
            mustPreserve: ["tense", "polarity"]
          },
          items: [
            {
              id: "item-1",
              englishMeaning: "I watch movies on weekends.",
              sourcePromptJa: "週末は映画を見ます。",
              answerJa: "週末は映画を見る。"
            },
            {
              id: "item-2",
              englishMeaning: "I did not drink coffee this morning.",
              sourcePromptJa: "今朝はコーヒーを飲みませんでした。",
              answerJa: "今朝はコーヒーを飲まなかった。"
            },
            {
              id: "item-3",
              englishMeaning: "Tomorrow I will study Japanese.",
              sourcePromptJa: "明日は日本語を勉強します。",
              answerJa: "明日は日本語を勉強する。"
            },
            {
              id: "item-4",
              englishMeaning: "I eat sushi with my family.",
              sourcePromptJa: "家族と寿司を食べます。",
              answerJa: "家族と寿司を食べる。"
            },
            {
              id: "item-5",
              englishMeaning: "I did not go to the station yesterday.",
              sourcePromptJa: "昨日は駅に行きませんでした。",
              answerJa: "昨日は駅に行かなかった。"
            },
            {
              id: "item-6",
              englishMeaning: "My friend reads this book.",
              sourcePromptJa: "友達はこの本を読みます。",
              answerJa: "友達はこの本を読む。"
            },
            {
              id: "item-7",
              englishMeaning: "This room is quiet.",
              sourcePromptJa: "この部屋は静かです。",
              answerJa: "この部屋は静かだ。"
            },
            {
              id: "item-8",
              englishMeaning: "The teacher was kind.",
              sourcePromptJa: "先生は親切でした。",
              answerJa: "先生は親切だった。"
            },
            {
              id: "item-9",
              englishMeaning: "This problem is not difficult.",
              sourcePromptJa: "この問題は難しくありません。",
              answerJa: "この問題は難しくない。"
            },
            {
              id: "item-10",
              englishMeaning: "The weather was not good.",
              sourcePromptJa: "天気はよくありませんでした。",
              answerJa: "天気はよくなかった。"
            },
            {
              id: "item-11",
              englishMeaning: "I run in the park every morning.",
              sourcePromptJa: "毎朝公園で走ります。",
              answerJa: "毎朝公園で走る。"
            },
            {
              id: "item-12",
              englishMeaning: "I did not call my mother last night.",
              sourcePromptJa: "昨夜は母に電話しませんでした。",
              answerJa: "昨夜は母に電話しなかった。"
            },
            {
              id: "item-13",
              englishMeaning: "My younger sister plays the piano.",
              sourcePromptJa: "妹はピアノを弾きます。",
              answerJa: "妹はピアノを弾く。"
            },
            {
              id: "item-14",
              englishMeaning: "That town is convenient.",
              sourcePromptJa: "あの町は便利です。",
              answerJa: "あの町は便利だ。"
            },
            {
              id: "item-15",
              englishMeaning: "The museum was crowded.",
              sourcePromptJa: "博物館はにぎやかでした。",
              answerJa: "博物館はにぎやかだった。"
            },
            {
              id: "item-16",
              englishMeaning: "This bag was not heavy.",
              sourcePromptJa: "このかばんは重くありませんでした。",
              answerJa: "このかばんは重くなかった。"
            }
          ],
          ambiguities: [],
          diagnostics: ["MOCK_TEXTBOOK_ANALYSIS_PROVIDER"]
        }),
        diagnostics: ["MOCK_TEXTBOOK_ANALYSIS_PROVIDER"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["TEXTBOOK_EXERCISE_ANALYSIS_REQUEST"],
      promptKind: "textbook_exercise_analysis",
      requestedTopic,
      multimodal: {
        imageDataUrls: images.map((image) => image.dataUrl)
      }
    });
  }

  async function reviewVocabularyDrill(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const items = Array.isArray(source.items) ? source.items : [];
    const context = source.context && typeof source.context === "object" ? source.context : {};
    const reviewSource = String(context.source || "free_topic").trim().toLowerCase();

    if (mode === "mock") {
      const itemModes = Array.isArray(context.itemModes) ? context.itemModes : [];
      const mockReview = items.map((item, index) => {
        let sourceSpecificChecks;
        if (reviewSource === "manual_vocabulary_list") {
          // Each manual-list item is judged with the check matching its mode.
          sourceSpecificChecks = itemModes[index] === "requested_concept"
            ? { requestedConceptAligned: true }
            : { exactTermPreserved: true };
        } else {
          sourceSpecificChecks = { topicRelevant: true };
        }
        return {
          id: item.id || `item-${index + 1}`,
          valid: true,
          checks: {
            fullReadingCorrect: true,
            latinPronunciationsCorrect: true,
            pronunciationsConsistent: true,
            meaningAccurate: true,
            collocationNatural: true,
            exampleUsesIntendedSense: true,
            exampleMeaningAligned: true,
            naturalJapanese: true,
            learnerLevelAppropriate: true,
            ...sourceSpecificChecks
          },
          reason: null
        };
      });
      return {
        rawOutput: JSON.stringify(mockReview),
        diagnostics: ["MOCK_VOCABULARY_DRILL_REVIEW"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["VOCABULARY_DRILL_LINGUISTIC_REVIEW_REQUEST"],
      promptKind: "vocabulary_drill_linguistic_review"
    });
  }

  async function reviewProgressiveGrammarDrill(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const items = Array.isArray(source.items) ? source.items : [];
    const context = source.context && typeof source.context === "object" ? source.context : {};

    if (mode === "mock") {
      const mockReview = items.map((item, index) => ({
        id: item.id || `ps-pair-${index + 1}`,
        valid: true,
        checks: {
          requestedGrammarUsedCorrectly: true,
          evidenceSpansAccurate: true,
          requestedVariantOrNuancePreserved: true,
          naturalJapanese: true,
          russianMeaningAligned: true,
          learnerLevelAppropriate: true
        },
        reason: null
      }));
      return {
        rawOutput: JSON.stringify(mockReview),
        diagnostics: ["MOCK_PROGRESSIVE_GRAMMAR_DRILL_REVIEW"]
      };
    }

    // Adaptive timeout: reviewing many pairs (long practice length with 12 items) needs more time
    // long: 120s (reviewing 12 pairs), normal/short: 90s (reviewing 5-8 pairs)
    const practiceLength = context && context.practiceLength ? String(context.practiceLength).toLowerCase() : "normal";
    const timeoutMs = practiceLength === "long" ? 120000 : 90000;

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["PROGRESSIVE_GRAMMAR_DRILL_LINGUISTIC_REVIEW_REQUEST"],
      promptKind: "progressive_drill_linguistic_review",
      timeoutMs
    });
  }

  async function generateActiveProductionDrill(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const input = source.input && typeof source.input === "object" ? source.input : {};

    if (mode === "mock") {
      const slots = Array.isArray(input.slots) ? input.slots : [];
      return {
        rawOutput: JSON.stringify({
          items: buildMockActiveProductionItems(input.requestedCount).map((item, index) => (
            slots[index] ? { topicId: slots[index].topicId, ...item } : item
          ))
        }),
        diagnostics: ["MOCK_ACTIVE_PRODUCTION_DRILL_CONTENT"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["ACTIVE_PRODUCTION_DRILL_CONTENT_REQUEST"],
      promptKind: "active_production_drill_content",
      timeoutMs: 90000
    });
  }

  async function reviewActiveProductionDrill(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const items = Array.isArray(source.items) ? source.items : [];

    if (mode === "mock") {
      return {
        rawOutput: JSON.stringify(buildMockActiveProductionReviewAllValid(items, source.context)),
        diagnostics: ["MOCK_ACTIVE_PRODUCTION_DRILL_REVIEW"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["ACTIVE_PRODUCTION_DRILL_LINGUISTIC_REVIEW_REQUEST"],
      promptKind: "active_production_drill_linguistic_review",
      timeoutMs: 120000
    });
  }

  async function reviewDialoguePractice(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();
    const items = Array.isArray(source.items) ? source.items : [];

    if (mode === "mock") {
      const mockReview = items.map((item, index) => ({
        id: item.id || `dl-line-${index + 1}`,
        valid: true,
        checks: {
          naturalJapanese: true,
          russianMeaningAligned: true,
          coherentResponseToPrevious: true,
          registerConsistent: true,
          speakerConsistent: true,
          learnerBoundaryRespected: true,
          grammarFocusUsedNaturally: true,
          noTeachingOrMetaLanguage: true,
          notDuplicateOrNearDuplicate: true,
          supportsNaturalConversationArc: true,
          doesNotLeaveConversationUnresolved: true
        },
        reason: null
      }));
      return {
        rawOutput: JSON.stringify(mockReview),
        diagnostics: ["MOCK_DIALOGUE_PRACTICE_REVIEW"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["DIALOGUE_PRACTICE_LINGUISTIC_REVIEW_REQUEST"],
      promptKind: "dialogue_practice_linguistic_review"
    });
  }

  async function reviewDialogueConversation(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();

    if (mode === "mock") {
      const mockReview = {
        valid: true,
        checks: {
          openingNatural: true,
          turnSequenceCoherent: true,
          noUnexplainedTopicJump: true,
          speakerRolesConsistent: true,
          registerConsistentAcrossDialogue: true,
          communicativeObjectiveAchieved: true,
          endingResolved: true,
          overallNaturalConversation: true
        },
        reasonCode: null
      };
      return {
        rawOutput: JSON.stringify(mockReview),
        diagnostics: ["MOCK_DIALOGUE_CONVERSATION_REVIEW"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["DIALOGUE_CONVERSATION_REVIEW_REQUEST"],
      promptKind: "dialogue_conversation_review"
    });
  }

  async function analyzeGuidedGrammar(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();

    if (mode === "mock") {
      return {
        rawOutput: JSON.stringify(buildMockGrammarProfile(source.request)),
        diagnostics: ["MOCK_GUIDED_GRAMMAR_ANALYSIS"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["GUIDED_GRAMMAR_ANALYSIS_REQUEST"],
      promptKind: "guided_grammar_analysis"
    });
  }

  async function generateGuidedGrammarLessonContent(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();

    if (mode === "mock") {
      const profile = source.profile && typeof source.profile === "object"
        ? source.profile
        : buildMockGrammarProfile(source.request);
      return {
        rawOutput: JSON.stringify(buildMockLessonContent(profile)),
        diagnostics: ["MOCK_GUIDED_GRAMMAR_CONTENT"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["GUIDED_GRAMMAR_CONTENT_REQUEST"],
      promptKind: "guided_grammar_content",
      timeoutMs: 120000
    });
  }

  async function generateOwnTextMeanings(request) {
    const source = request && typeof request === "object" ? request : {};
    if (mode === "mock") {
      return {
        rawOutput: JSON.stringify((source.sentences || []).map((sentence, index) => ({
          id: sentence.id,
          meaning: `Смысл предложения ${index + 1}.`
        }))),
        diagnostics: ["MOCK_OWN_TEXT_MEANINGS"]
      };
    }
    return callRealProvider({
      env,
      prompt: String(source.prompt || ""),
      diagnostics: ["OWN_TEXT_MEANINGS_REQUEST"],
      promptKind: "own_text_meanings",
      timeoutMs: 120000
    });
  }

  async function reviewGuidedGrammarLesson(request) {
    const source = request && typeof request === "object" ? request : {};
    const prompt = String(source.prompt || "").trim();

    if (mode === "mock") {
      return {
        rawOutput: JSON.stringify(buildMockSemanticReview()),
        diagnostics: ["MOCK_GUIDED_GRAMMAR_REVIEW"]
      };
    }

    return callRealProvider({
      env,
      prompt,
      diagnostics: ["GUIDED_GRAMMAR_SEMANTIC_REVIEW_REQUEST"],
      promptKind: "guided_grammar_semantic_review",
      timeoutMs: 120000
    });
  }

  return {
    generatePass1,
    generateRubyAnnotations,
    reviewRubyAnnotations,
    generateTextbookExerciseAnalysis,
    reviewTransformationDrill,
    reviewVocabularyDrill,
    reviewProgressiveGrammarDrill,
    generateActiveProductionDrill,
    reviewActiveProductionDrill,
    reviewDialoguePractice,
    reviewDialogueConversation,
    analyzeGuidedGrammar,
    generateGuidedGrammarLessonContent,
    generateOwnTextMeanings,
    reviewGuidedGrammarLesson,
    stripMarkdownFence,
    mode
  };
}

function buildMockPass1Output(topic) {
  const normalizedTopic = String(topic || "").trim() || "general";
  return JSON.stringify({
    dialogueLines: [
      `今日は${normalizedTopic}について話します。`,
      "朝は八時に起きます。",
      "午後は友達と話します。",
      "夜は本を読んだり、音楽を聞いたりします。"
    ],
    anchorVocabulary: ["今日", "朝", "午後", "夜", "友達", "週末"],
    anchorGrammar: ["～ます", "～に"],
    diagnostics: ["mock_pass1_output"],
    warnings: []
  });
}

function getProviderName(env) {
  return String(env.MODEL_PROVIDER || "openai_compatible").toLowerCase();
}

// Network hiccups and overloaded-service answers are worth another try; a rejected request or a timeout is not.
const TRANSIENT_NETWORK_ERROR_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ENETUNREACH", "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"
]);
const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const DEFAULT_TRANSIENT_RETRY_DELAYS_MS = Object.freeze([1000, 3000]);

function isTransientProviderFailure(error) {
  if (!error || error.code === ERROR_CODES.TIMEOUT) {
    return false;
  }
  if (TRANSIENT_HTTP_STATUSES.has(error.httpStatus)) {
    return true;
  }
  const cause = error.cause && typeof error.cause === "object" ? error.cause : null;
  if ((cause && TRANSIENT_NETWORK_ERROR_CODES.has(cause.code)) || TRANSIENT_NETWORK_ERROR_CODES.has(error.code)) {
    return true;
  }
  // Node's fetch reports every connection-level failure as TypeError("fetch failed").
  return error instanceof TypeError && /fetch failed/i.test(String(error.message || ""));
}

// PROVIDER_TRANSIENT_RETRY_DELAYS_MS (comma separated) overrides the waits between tries; "" or "0" disables retries.
function resolveTransientRetryDelaysMs(env) {
  const raw = env && env.PROVIDER_TRANSIENT_RETRY_DELAYS_MS;
  if (raw === undefined || raw === null) {
    return DEFAULT_TRANSIENT_RETRY_DELAYS_MS;
  }
  return String(raw).split(",").map((part) => Number(part.trim())).filter((ms) => Number.isFinite(ms) && ms > 0);
}

async function callWithTransientRetry(env, call) {
  const delays = resolveTransientRetryDelaysMs(env);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (attempt >= delays.length || !isTransientProviderFailure(error)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

async function callRealProvider({ env, prompt, diagnostics, promptKind, requestedTopic, multimodal, timeoutMs }) {
  const provider = getProviderName(env);
  const resolvedTimeoutMs = timeoutMs !== undefined ? timeoutMs : Number(env.REQUEST_TIMEOUT_MS || 45000);
  const safeDiagnostics = Array.isArray(diagnostics) ? diagnostics : [];

  if (provider === "azure_openai") {
    return callWithTransientRetry(env, () => callAzureOpenAiProvider({
      env,
      prompt,
      timeoutMs: resolvedTimeoutMs,
      diagnostics: safeDiagnostics,
      promptKind,
      requestedTopic,
      multimodal
    }));
  }

  if (multimodal && Array.isArray(multimodal.imageDataUrls) && multimodal.imageDataUrls.length > 0) {
    const error = new Error("Current provider does not support textbook image analysis.");
    error.code = ERROR_CODES.TEXTBOOK_ANALYSIS_PROVIDER_ERROR;
    throw error;
  }

  return callWithTransientRetry(env, () => callOpenAiCompatibleProvider({ env, prompt, timeoutMs: resolvedTimeoutMs, diagnostics: safeDiagnostics }));
}

function buildAzureChatCompletionsUrl(env) {
  const endpoint = String(env.AZURE_OPENAI_ENDPOINT || "").trim().replace(/\/+$/, "");
  const deployment = String(env.AZURE_OPENAI_DEPLOYMENT || "").trim();
  const apiVersion = String(env.AZURE_OPENAI_API_VERSION || "2024-06-01").trim();

  if (!endpoint || !deployment) {
    const error = new Error("Missing Azure OpenAI configuration values.");
    error.code = ERROR_CODES.PROVIDER_ERROR;
    throw error;
  }

  if (endpoint.includes("/openai/responses")) {
    if (endpoint.includes("api-version=")) {
      return endpoint;
    }
    const separator = endpoint.includes("?") ? "&" : "?";
    return `${endpoint}${separator}api-version=${encodeURIComponent(apiVersion)}`;
  }

  if (endpoint.includes("/openai/deployments/")) {
    if (endpoint.includes("api-version=")) {
      return endpoint;
    }
    const separator = endpoint.includes("?") ? "&" : "?";
    return `${endpoint}${separator}api-version=${encodeURIComponent(apiVersion)}`;
  }

  return `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
}

function isAzureResponsesUrl(url) {
  return /\/openai\/responses(?:\?|$)/i.test(String(url || ""));
}

function extractContentFromResponsesPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return "";
  }

  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text;
  }

  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    const content = Array.isArray(item && item.content) ? item.content : [];
    for (const part of content) {
      if (part && typeof part.text === "string" && part.text.trim()) {
        return part.text;
      }
    }
  }

  return "";
}

function shouldDebugModelPrompts(env) {
  const enabled = String(env.DEBUG_MODEL_PROMPTS || "false").toLowerCase() === "true";
  const isProduction = String(env.NODE_ENV || "").toLowerCase() === "production";
  return enabled && !isProduction;
}

function logAzurePromptDebug(prefix, requestedTopic, requestBody) {
  const redactImageData = (value) => {
    if (Array.isArray(value)) {
      return value.map(redactImageData);
    }
    if (!value || typeof value !== "object") {
      return value;
    }

    const clone = { ...value };
    if (clone.type === "input_image" && typeof clone.image_url === "string") {
      clone.image_url = "[redacted-image-data-url]";
    }
    if (clone.type === "image_url" && clone.image_url && typeof clone.image_url === "object") {
      clone.image_url = {
        ...clone.image_url,
        url: "[redacted-image-data-url]"
      };
    }

    for (const key of Object.keys(clone)) {
      clone[key] = redactImageData(clone[key]);
    }
    return clone;
  };

  const messagePayload = {
    requestedTopic: String(requestedTopic || ""),
    messages: requestBody && Array.isArray(requestBody.messages)
      ? requestBody.messages
      : requestBody && Array.isArray(requestBody.input)
        ? requestBody.input
        : []
  };

  process.stdout.write(`${prefix}\n${JSON.stringify(redactImageData(messagePayload), null, 2)}\n`);
}

async function callAzureOpenAiProvider({ env, prompt, timeoutMs, diagnostics, promptKind, requestedTopic, multimodal }) {
  const url = buildAzureChatCompletionsUrl(env);
  const apiKey = String(env.AZURE_OPENAI_API_KEY || "").trim();
  const deployment = String(env.AZURE_OPENAI_DEPLOYMENT || "").trim();

  if (!apiKey || !deployment) {
    const error = new Error("Missing Azure OpenAI credentials/configuration.");
    error.code = ERROR_CODES.PROVIDER_ERROR;
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const isResponsesApi = isAzureResponsesUrl(url);
    // Images follow the prompt in the order supplied, so "image 1" in the prompt
    // is the first image part.
    const imageDataUrls = multimodal && Array.isArray(multimodal.imageDataUrls)
      ? multimodal.imageDataUrls.map((dataUrl) => String(dataUrl || "")).filter((dataUrl) => dataUrl.trim())
      : [];
    const hasImage = imageDataUrls.length > 0;
    const requestBody = isResponsesApi
      ? {
        model: deployment,
        input: [
          { role: "system", content: [{ type: "input_text", text: "Return JSON only." }] },
          {
            role: "user",
            content: hasImage
              ? [{ type: "input_text", text: prompt }].concat(
                imageDataUrls.map((dataUrl) => ({ type: "input_image", image_url: dataUrl }))
              )
              : [{ type: "input_text", text: prompt }]
          }
        ]
      }
      : {
        messages: [
          { role: "system", content: "Return JSON only." },
          {
            role: "user",
            content: hasImage
              ? [{ type: "text", text: prompt }].concat(
                imageDataUrls.map((dataUrl) => ({ type: "image_url", image_url: { url: dataUrl } }))
              )
              : prompt
          }
        ],
        temperature: 0.2
      };

    if (shouldDebugModelPrompts(env)) {
      const prefix = promptKind === "repair" ? "REPAIR_PROMPT" : "GENERATION_PROMPT";
      logAzurePromptDebug(prefix, requestedTopic, requestBody);
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": apiKey
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    });

    if (!response.ok) {
      let details = "";
      try {
        const raw = await response.text();
        details = String(raw || "").trim();
      } catch (_error) {
        details = "";
      }
      if (details.length > 300) {
        details = `${details.slice(0, 300)}...`;
      }
      const suffix = details ? `: ${details}` : "";
      const error = new Error(`Azure OpenAI request failed with status ${response.status}${suffix}`);
      error.code = ERROR_CODES.PROVIDER_ERROR;
      error.httpStatus = response.status;
      throw error;
    }

    const payload = await response.json();
    const content = isResponsesApi
      ? extractContentFromResponsesPayload(payload)
      : payload && payload.choices && payload.choices[0] && payload.choices[0].message
        ? payload.choices[0].message.content
        : "";

    return {
      rawOutput: String(content || ""),
      diagnostics: [...(diagnostics || []), "REAL_PROVIDER_AZURE_OPENAI"]
    };
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Provider request timed out.");
      timeoutError.code = ERROR_CODES.TIMEOUT;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function callOpenAiCompatibleProvider({ env, prompt, timeoutMs, diagnostics }) {
  const baseUrl = String(env.MODEL_BASE_URL || "").trim();
  const apiKey = String(env.MODEL_API_KEY || "").trim();
  const model = String(env.MODEL_NAME || "").trim();

  if (!baseUrl || !apiKey || !model) {
    const error = new Error("Missing openai_compatible provider environment variables.");
    error.code = ERROR_CODES.PROVIDER_ERROR;
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: "Return JSON only." },
          { role: "user", content: prompt }
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      let details = "";
      try {
        const raw = await response.text();
        details = String(raw || "").trim();
      } catch (_error) {
        details = "";
      }
      if (details.length > 300) {
        details = `${details.slice(0, 300)}...`;
      }
      const suffix = details ? `: ${details}` : "";
      const error = new Error(`OpenAI-compatible provider request failed with status ${response.status}${suffix}`);
      error.code = ERROR_CODES.PROVIDER_ERROR;
      error.httpStatus = response.status;
      throw error;
    }

    const payload = await response.json();
    const content = payload && payload.choices && payload.choices[0] && payload.choices[0].message
      ? payload.choices[0].message.content
      : "";

    return {
      rawOutput: String(content || ""),
      diagnostics: [...(diagnostics || []), "REAL_PROVIDER_OPENAI_COMPATIBLE"]
    };
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Provider request timed out.");
      timeoutError.code = ERROR_CODES.TIMEOUT;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  createProviderAdapter,
  stripMarkdownFence,
  buildAzureChatCompletionsUrl,
  getProviderName,
  isAzureResponsesUrl
};
