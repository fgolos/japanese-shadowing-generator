"use strict";

const DETERMINISTIC_SCHEMA_VERSION = "episode_deterministic_evaluation_v1";

const { sanitizeFailureDiagnostics } = require("./failureDiagnostics");
const {
  SELECTABLE_PRACTICE_FORMATS,
  FORMAT_TO_CANONICAL_EPISODE_TYPE,
  CANONICAL_GROUNDING_MODES
} = require("./canonicalDefinitions");

// Exact keys that must NEVER appear anywhere in the public response payload.
// These are planner internals and raw provider prompts. The safe production
// field `validationMeta.promptTopicLine` (a short "requestedTopic: ..." line) is
// intentionally NOT in this list and is allowed, even when long.
const FORBIDDEN_RESPONSE_KEYS = Object.freeze([
  "episodePlan",
  "plannedGenerationInput",
  "normalizedRequest",
  "systemPrompt",
  "userPrompt",
  "providerPrompt",
  "rawPrompt"
]);

const STATUS = Object.freeze({ PASS: "pass", WARNING: "warning", FAIL: "fail", SKIP: "skip" });

// Deterministic checks that depend on a successfully generated episode (episode
// content, audio, sync, or library record). When generation fails these are
// recorded as `skip` rather than emitting a wall of redundant failures.
const CHECKS_REQUIRING_GENERATED_EPISODE = Object.freeze([
  "request_id_present",
  "lesson_id_present",
  "generation_result_and_episode_present",
  "selected_format_canonical",
  "requested_equals_selected_when_explicit",
  "canonical_episode_type_matches",
  "grounding_mode_canonical",
  "planner_confidence_in_range",
  "episode_has_sections",
  "script_non_empty",
  "audio_artifact_non_zero",
  "script_artifact_non_zero",
  "sync_has_instances",
  "sync_values_finite_non_negative",
  "sync_instances_monotonic",
  "sync_ordering_within_instances",
  "library_save_succeeds",
  "library_playable",
  "required_strings_present",
  "forbidden_strings_absent",
  "duration_ratio_in_range",
  "planner_confidence_warning",
  "script_size_warning",
  "japanese_char_warning",
  "unique_line_ratio_warning",
  "auto_selected_format_allowed",
  "grounding_mode_expected",
  "japanese_production_windows_expected"
]);

const SMALL_SCRIPT_CHAR_THRESHOLD = 200;
const LOW_JAPANESE_CHAR_THRESHOLD = 120;
const LOW_CONFIDENCE_WARNING_THRESHOLD = 0.65;
const LOW_UNIQUE_LINE_RATIO_THRESHOLD = 0.25;

// Mock generation returns canned content that ignores the request, so what a
// case expects the content to say cannot be judged from a mock run.
const MOCK_GENERATION_MODE = "mock";
const CONTENT_EXPECTATION_SKIPPED_FOR_MOCK =
  "Skipped: mock generation ignores the request, so content expectations do not apply.";

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isJapaneseSpeakerRole(role) {
  return typeof role === "string" && /^speaker_.*_ja$/.test(role);
}

// Count the windows in which the learner is expected to speak, by what they are
// asked to do there. A window is a step that expects a response and leaves
// silence for it. The kind is read from the step and from what is played next,
// never from the practice format or the text:
//   japaneseProduction - an "answer" window followed by a Japanese model
//                        answer: the learner must say the Japanese before
//                        hearing it.
//   comprehension      - an "answer" window followed by narration: the learner
//                        says what the Japanese meant.
//   repeat / shadow    - the learner says Japanese they have just heard.
// These are facts about the episode's structure. Whether the windows are well
// placed, long enough, or useful is for a human listener to judge.
function countLearnerResponseWindows(episode) {
  const counts = {
    japaneseProduction: 0,
    comprehension: 0,
    repeat: 0,
    shadow: 0,
    shortestJapaneseProductionMs: null
  };
  const sections = episode && Array.isArray(episode.sections) ? episode.sections : [];
  for (const section of sections) {
    const steps = section && Array.isArray(section.steps) ? section.steps : [];
    steps.forEach((step, index) => {
      if (!step || step.expectsLearnerResponse !== true || !(step.pauseAfterMs > 0)) {
        return;
      }
      if (step.interaction === "repeat") {
        counts.repeat += 1;
      } else if (step.interaction === "shadow") {
        counts.shadow += 1;
      } else if (step.interaction === "answer") {
        const next = steps[index + 1];
        if (next && isJapaneseSpeakerRole(next.role)) {
          counts.japaneseProduction += 1;
          counts.shortestJapaneseProductionMs = counts.shortestJapaneseProductionMs === null
            ? step.pauseAfterMs
            : Math.min(counts.shortestJapaneseProductionMs, step.pauseAfterMs);
        } else {
          counts.comprehension += 1;
        }
      }
    });
  }
  return counts;
}

// Count Japanese (hiragana, katakana, CJK unified ideographs, prolonged sound mark).
function countJapaneseChars(text) {
  if (typeof text !== "string" || !text) {
    return 0;
  }
  const matches = text.match(/[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf\u30fc]/g);
  return matches ? matches.length : 0;
}

function extractJapaneseLines(scriptText) {
  if (typeof scriptText !== "string" || !scriptText) {
    return [];
  }
  return scriptText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && countJapaneseChars(line) > 0);
}

// Walk an object tree and detect forbidden keys and image data URLs anywhere.
function findResponseLeaks(value) {
  const leaks = [];
  const seen = new Set();

  const walk = (node, pathLabel) => {
    if (node === null || typeof node !== "object") {
      if (typeof node === "string" && /data:image\//i.test(node)) {
        leaks.push(`image data URL at ${pathLabel}`);
      }
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${pathLabel}[${index}]`));
      return;
    }

    for (const key of Object.keys(node)) {
      if (FORBIDDEN_RESPONSE_KEYS.includes(key)) {
        leaks.push(`forbidden key "${key}" at ${pathLabel}.${key}`);
      }
      // input.images / any "images" array carrying image payloads on input
      if (key === "images" && Array.isArray(node[key]) && pathLabel.endsWith("input")) {
        leaks.push(`input.images present at ${pathLabel}.images`);
      }
      walk(node[key], `${pathLabel}.${key}`);
    }
  };

  walk(value, "response");
  return leaks;
}

function buildCheck(id, status, message, expected, actual) {
  return { id, status, message, expected, actual };
}

// Safely run a check builder; any throw becomes a single failing check so the
// evaluator never throws on malformed input.
function safeCheck(id, fn) {
  try {
    return fn();
  } catch (error) {
    return buildCheck(id, STATUS.FAIL, `Check threw: ${error.message}`, null, null);
  }
}

// The canonical empty metrics shape, used for failed generations and as the
// base for successful ones so every record carries the same keys.
function buildBaseMetrics(extra) {
  const ex = extra && typeof extra === "object" ? extra : {};
  return {
    elapsedGenerationSec: null,
    actualDurationSec: null,
    targetDurationSec: isFiniteNumber(ex.targetDurationSec) ? ex.targetDurationSec : null,
    durationRatio: null,
    audioBytes: 0,
    scriptBytes: 0,
    scriptCharacters: 0,
    japaneseCharacterCount: 0,
    sectionCount: null,
    playbackStepCount: null,
    playbackInstanceCount: 0,
    uniqueSynthesisRequestCount: null,
    japaneseSpokenLineCount: 0,
    uniqueJapaneseSpokenLineCount: 0,
    uniqueLineRatio: null,
    japaneseProductionWindowCount: null,
    comprehensionWindowCount: null,
    repeatWindowCount: null,
    shadowWindowCount: null,
    shortestJapaneseProductionWindowMs: null,
    plannerConfidence: null,
    requestedFormat: ex.requestedFormat || null,
    selectedFormat: ex.selectedFormat || null,
    canonicalEpisodeType: null,
    groundingMode: null,
    errorCodes: Array.isArray(ex.errorCodes) ? ex.errorCodes : [],
    orchestrationStage: ex.orchestrationStage || null,
    // Allowlisted failure triage diagnostics (null unless a failed generation
    // surfaced safe diagnostics). Sanitized independently from the server.
    failureDiagnostics: ex.failureDiagnostics || null
  };
}

// Build a deterministic evaluation for a FAILED generation. Every execution —
// including HTTP/request, planner, adaptation, generation, and artifact
// failures — receives a result: one hard `generation_succeeded` failure, the
// remaining episode/audio/sync/library checks marked `skip` (not a wall of
// redundant failures), and an overall status of `fail`. `missing` is reserved
// for genuinely incomplete or corrupted run storage and is never produced here.
function buildFailedGenerationEvaluation(args) {
  const response = (args && args.response && typeof args.response === "object") ? args.response : {};
  const errorCodes = Array.isArray(args && args.errorCodes) ? args.errorCodes : [];
  const orchestrationStage = (args && args.orchestrationStage) || null;
  const requestedFormat = (response.validationMeta && response.validationMeta.requestedPracticeFormat) || null;

  const checks = [];
  checks.push(buildCheck(
    "generation_succeeded",
    STATUS.FAIL,
    "Generation must succeed before episode quality can be evaluated.",
    "ok",
    { status: response.status || null, errorCodes, orchestrationStage }
  ));
  for (const id of CHECKS_REQUIRING_GENERATED_EPISODE) {
    checks.push(buildCheck(id, STATUS.SKIP, "Skipped: generation did not succeed.", null, null));
  }
  // Response privacy still applies to whatever the server returned, even on failure.
  checks.push(safeCheck("response_privacy", () => {
    const leaks = findResponseLeaks(response);
    return buildCheck(
      "response_privacy",
      leaks.length === 0 ? STATUS.PASS : STATUS.FAIL,
      "Response must not expose plans, normalized requests, prompts, or image data URLs.",
      "no leaks",
      leaks
    );
  }));

  const failureCount = checks.filter((c) => c.status === STATUS.FAIL).length;
  const failureDiagnostics = sanitizeFailureDiagnostics(response.diagnostics);
  return {
    schemaVersion: DETERMINISTIC_SCHEMA_VERSION,
    status: STATUS.FAIL,
    generationSucceeded: false,
    checks,
    metrics: buildBaseMetrics({ requestedFormat, errorCodes, orchestrationStage, failureDiagnostics }),
    failureCount,
    warningCount: 0
  };
}

function evaluateEpisode(input) {
  const cfg = input && typeof input === "object" ? input : {};
  const response = (cfg.response && typeof cfg.response === "object") ? cfg.response : {};
  const savedLibraryResponse = (cfg.savedLibraryResponse && typeof cfg.savedLibraryResponse === "object")
    ? cfg.savedLibraryResponse
    : null;
  const expectations = (cfg.expectations && typeof cfg.expectations === "object") ? cfg.expectations : {};
  const targetDurationSec = isFiniteNumber(cfg.targetDurationSec) ? cfg.targetDurationSec : null;
  const audioByteLength = isFiniteNumber(cfg.audioByteLength) ? cfg.audioByteLength : 0;
  const scriptText = typeof cfg.scriptText === "string" ? cfg.scriptText : "";
  const elapsedGenerationMs = isFiniteNumber(cfg.elapsedGenerationMs) ? cfg.elapsedGenerationMs : null;
  const contentExpectationsApply = cfg.generationMode !== MOCK_GENERATION_MODE;

  const checks = [];
  const validationMeta = (response.validationMeta && typeof response.validationMeta === "object")
    ? response.validationMeta
    : {};
  const generationResult = (response.generationResult && typeof response.generationResult === "object")
    ? response.generationResult
    : null;
  const episode = (generationResult && generationResult.episode && typeof generationResult.episode === "object")
    ? generationResult.episode
    : null;
  const sync = (response.sync && typeof response.sync === "object") ? response.sync : null;
  const syncInstances = sync && Array.isArray(sync.instances) ? sync.instances : [];

  const requestedFormat = validationMeta.requestedPracticeFormat || null;
  const selectedFormat = validationMeta.selectedPracticeFormat || null;
  const canonicalEpisodeType = episode ? episode.episode_type : null;
  const groundingMode = validationMeta.groundingMode || null;
  const plannerConfidence = validationMeta.plannerConfidence;

  // Generation failure short-circuit: a failed generation receives a
  // deterministic `fail` (never `missing`), with content-dependent checks
  // recorded as `skip` rather than a wall of redundant failures.
  const failureErrorCodes = Array.isArray(cfg.errorCodes) && cfg.errorCodes.length
    ? cfg.errorCodes.slice()
    : (Array.isArray(response.errorCodes) ? response.errorCodes.slice() : []);
  const failureOrchestrationStage = cfg.orchestrationStage
    || response.orchestrationStage
    || (response.orchestrationMeta && typeof response.orchestrationMeta === "object"
      ? response.orchestrationMeta.stage
      : null)
    || null;
  if (response.status !== "ok") {
    return buildFailedGenerationEvaluation({
      response,
      errorCodes: failureErrorCodes,
      orchestrationStage: failureOrchestrationStage
    });
  }

  // ---- Hard checks ----
  checks.push(buildCheck(
    "generation_succeeded",
    STATUS.PASS,
    "Generation completed successfully.",
    "ok",
    response.status
  ));

  checks.push(safeCheck("server_status_ok", () => buildCheck(
    "server_status_ok",
    response.status === "ok" ? STATUS.PASS : STATUS.FAIL,
    "Server status must be ok.",
    "ok",
    response.status
  )));

  checks.push(safeCheck("request_id_present", () => buildCheck(
    "request_id_present",
    response.requestId ? STATUS.PASS : STATUS.FAIL,
    "requestId must be present.",
    "non-empty",
    response.requestId || null
  )));

  checks.push(safeCheck("lesson_id_present", () => buildCheck(
    "lesson_id_present",
    response.lessonId ? STATUS.PASS : STATUS.FAIL,
    "lessonId must be present.",
    "non-empty",
    response.lessonId || null
  )));

  checks.push(safeCheck("generation_result_and_episode_present", () => buildCheck(
    "generation_result_and_episode_present",
    generationResult && episode ? STATUS.PASS : STATUS.FAIL,
    "generationResult and episode must be present.",
    "present",
    { generationResult: Boolean(generationResult), episode: Boolean(episode) }
  )));

  checks.push(safeCheck("selected_format_canonical", () => buildCheck(
    "selected_format_canonical",
    SELECTABLE_PRACTICE_FORMATS.includes(selectedFormat) ? STATUS.PASS : STATUS.FAIL,
    "Selected practice format must be canonical.",
    SELECTABLE_PRACTICE_FORMATS.slice(),
    selectedFormat
  )));

  checks.push(safeCheck("requested_equals_selected_when_explicit", () => {
    if (!requestedFormat || requestedFormat === "auto") {
      return buildCheck("requested_equals_selected_when_explicit", STATUS.SKIP, "Auto request: no equality required.", "auto", requestedFormat);
    }
    return buildCheck(
      "requested_equals_selected_when_explicit",
      requestedFormat === selectedFormat ? STATUS.PASS : STATUS.FAIL,
      "Explicit requested format must equal selected format.",
      requestedFormat,
      selectedFormat
    );
  }));

  checks.push(safeCheck("canonical_episode_type_matches", () => {
    const expected = selectedFormat ? FORMAT_TO_CANONICAL_EPISODE_TYPE[selectedFormat] : null;
    return buildCheck(
      "canonical_episode_type_matches",
      expected && canonicalEpisodeType === expected ? STATUS.PASS : STATUS.FAIL,
      "Canonical episode type must match the selected format.",
      expected,
      canonicalEpisodeType
    );
  }));

  checks.push(safeCheck("grounding_mode_canonical", () => buildCheck(
    "grounding_mode_canonical",
    CANONICAL_GROUNDING_MODES.includes(groundingMode) ? STATUS.PASS : STATUS.FAIL,
    "Grounding mode must be canonical.",
    CANONICAL_GROUNDING_MODES.slice(),
    groundingMode
  )));

  checks.push(safeCheck("planner_confidence_in_range", () => buildCheck(
    "planner_confidence_in_range",
    isFiniteNumber(plannerConfidence) && plannerConfidence >= 0 && plannerConfidence <= 1 ? STATUS.PASS : STATUS.FAIL,
    "Planner confidence must be finite and between 0 and 1.",
    "0..1",
    plannerConfidence
  )));

  checks.push(safeCheck("episode_has_sections", () => {
    const sections = episode && Array.isArray(episode.sections) ? episode.sections : [];
    return buildCheck(
      "episode_has_sections",
      sections.length > 0 ? STATUS.PASS : STATUS.FAIL,
      "Episode must have non-empty sections.",
      "> 0",
      sections.length
    );
  }));

  checks.push(safeCheck("script_non_empty", () => buildCheck(
    "script_non_empty",
    scriptText.trim().length > 0 ? STATUS.PASS : STATUS.FAIL,
    "Script must be non-empty.",
    "> 0",
    scriptText.length
  )));

  checks.push(safeCheck("audio_artifact_non_zero", () => buildCheck(
    "audio_artifact_non_zero",
    audioByteLength > 0 ? STATUS.PASS : STATUS.FAIL,
    "Audio artifact must exist with non-zero bytes.",
    "> 0",
    audioByteLength
  )));

  checks.push(safeCheck("script_artifact_non_zero", () => buildCheck(
    "script_artifact_non_zero",
    Buffer.byteLength(scriptText, "utf8") > 0 ? STATUS.PASS : STATUS.FAIL,
    "Script artifact must exist with non-zero bytes.",
    "> 0",
    Buffer.byteLength(scriptText, "utf8")
  )));

  checks.push(safeCheck("sync_has_instances", () => buildCheck(
    "sync_has_instances",
    sync && syncInstances.length > 0 ? STATUS.PASS : STATUS.FAIL,
    "Sync must exist and have instances.",
    "> 0",
    syncInstances.length
  )));

  checks.push(safeCheck("sync_values_finite_non_negative", () => {
    let ok = syncInstances.length > 0;
    for (const inst of syncInstances) {
      if (![inst.startMs, inst.speechEndMs, inst.endMs].every((v) => isFiniteNumber(v) && v >= 0)) {
        ok = false;
        break;
      }
    }
    return buildCheck(
      "sync_values_finite_non_negative",
      ok ? STATUS.PASS : STATUS.FAIL,
      "Sync start/end values must be finite and non-negative.",
      "finite >= 0",
      ok
    );
  }));

  checks.push(safeCheck("sync_instances_monotonic", () => {
    let ok = true;
    let prevStart = -Infinity;
    for (const inst of syncInstances) {
      if (!isFiniteNumber(inst.startMs) || inst.startMs < prevStart) {
        ok = false;
        break;
      }
      prevStart = inst.startMs;
    }
    return buildCheck(
      "sync_instances_monotonic",
      syncInstances.length > 0 && ok ? STATUS.PASS : STATUS.FAIL,
      "Sync instance start times must be monotonic.",
      "monotonic",
      ok
    );
  }));

  checks.push(safeCheck("sync_ordering_within_instances", () => {
    let ok = syncInstances.length > 0;
    for (const inst of syncInstances) {
      if (!(isFiniteNumber(inst.startMs) && isFiniteNumber(inst.speechEndMs) && isFiniteNumber(inst.endMs)
        && inst.endMs >= inst.speechEndMs && inst.speechEndMs >= inst.startMs)) {
        ok = false;
        break;
      }
    }
    return buildCheck(
      "sync_ordering_within_instances",
      ok ? STATUS.PASS : STATUS.FAIL,
      "Each instance must satisfy endMs >= speechEndMs >= startMs.",
      "endMs >= speechEndMs >= startMs",
      ok
    );
  }));

  checks.push(safeCheck("library_save_succeeds", () => buildCheck(
    "library_save_succeeds",
    savedLibraryResponse && savedLibraryResponse.status === "ok" ? STATUS.PASS : STATUS.FAIL,
    "Saved library response must succeed.",
    "ok",
    savedLibraryResponse ? savedLibraryResponse.status : null
  )));

  checks.push(safeCheck("library_playable", () => {
    const base64 = savedLibraryResponse && savedLibraryResponse.audio && savedLibraryResponse.audio.base64;
    return buildCheck(
      "library_playable",
      typeof base64 === "string" && base64.length > 0 ? STATUS.PASS : STATUS.FAIL,
      "Saved library response must be playable.",
      "audio.base64 present",
      typeof base64 === "string" ? base64.length : null
    );
  }));

  const serializedEducationalContent = `${scriptText}\n${episode ? JSON.stringify(episode) : ""}`;

  checks.push(safeCheck("required_strings_present", () => {
    const required = Array.isArray(expectations.requiredStrings) ? expectations.requiredStrings : [];
    if (required.length === 0) {
      return buildCheck("required_strings_present", STATUS.SKIP, "No required strings configured.", [], []);
    }
    if (!contentExpectationsApply) {
      return buildCheck("required_strings_present", STATUS.SKIP, CONTENT_EXPECTATION_SKIPPED_FOR_MOCK, required, null);
    }
    const missing = required.filter((needle) => !serializedEducationalContent.includes(needle));
    return buildCheck(
      "required_strings_present",
      missing.length === 0 ? STATUS.PASS : STATUS.FAIL,
      "All required strings must appear in the educational content.",
      required,
      { missing }
    );
  }));

  checks.push(safeCheck("forbidden_strings_absent", () => {
    const forbidden = Array.isArray(expectations.forbiddenStrings) ? expectations.forbiddenStrings : [];
    if (forbidden.length === 0) {
      return buildCheck("forbidden_strings_absent", STATUS.SKIP, "No forbidden strings configured.", [], []);
    }
    if (!contentExpectationsApply) {
      return buildCheck("forbidden_strings_absent", STATUS.SKIP, CONTENT_EXPECTATION_SKIPPED_FOR_MOCK, forbidden, null);
    }
    const present = forbidden.filter((needle) => needle && serializedEducationalContent.includes(needle));
    return buildCheck(
      "forbidden_strings_absent",
      present.length === 0 ? STATUS.PASS : STATUS.FAIL,
      "No forbidden strings may appear in the educational content.",
      forbidden,
      { present }
    );
  }));

  const responseWindows = countLearnerResponseWindows(episode);

  checks.push(safeCheck("japanese_production_windows_expected", () => {
    const minimum = expectations.minJapaneseProductionWindows;
    if (!Number.isInteger(minimum) || minimum < 1) {
      return buildCheck(
        "japanese_production_windows_expected",
        STATUS.SKIP,
        "No Japanese production window expectation configured.",
        null,
        responseWindows.japaneseProduction
      );
    }
    return buildCheck(
      "japanese_production_windows_expected",
      responseWindows.japaneseProduction >= minimum ? STATUS.PASS : STATUS.FAIL,
      "The episode must contain windows in which the learner says Japanese before the model answer is played.",
      `>= ${minimum}`,
      responseWindows.japaneseProduction
    );
  }));

  checks.push(safeCheck("response_privacy", () => {
    const leaks = findResponseLeaks(response);
    return buildCheck(
      "response_privacy",
      leaks.length === 0 ? STATUS.PASS : STATUS.FAIL,
      "Response must not expose plans, normalized requests, prompts, or image data URLs.",
      "no leaks",
      leaks
    );
  }));

  // ---- Metrics ----
  const japaneseLines = extractJapaneseLines(scriptText);
  const uniqueJapaneseLines = new Set(japaneseLines);
  const uniqueLineRatio = japaneseLines.length > 0
    ? uniqueJapaneseLines.size / japaneseLines.length
    : null;
  const actualDurationSec = sync && isFiniteNumber(sync.durationMs) ? sync.durationMs / 1000 : null;
  const durationRatio = (actualDurationSec !== null && targetDurationSec)
    ? actualDurationSec / targetDurationSec
    : null;
  const scriptCharacters = scriptText.length;
  const japaneseCharCount = countJapaneseChars(scriptText);
  const sectionCount = episode && Array.isArray(episode.sections) ? episode.sections.length : null;
  const playbackInstanceCount = syncInstances.length;
  const uniqueStepIds = new Set(syncInstances.map((inst) => inst && inst.sourceStepId).filter(Boolean));
  const playbackStepCount = uniqueStepIds.size > 0 ? uniqueStepIds.size : null;

  const metrics = {
    elapsedGenerationSec: elapsedGenerationMs !== null ? elapsedGenerationMs / 1000 : null,
    actualDurationSec,
    targetDurationSec,
    durationRatio,
    audioBytes: audioByteLength,
    scriptBytes: Buffer.byteLength(scriptText, "utf8"),
    scriptCharacters,
    japaneseCharacterCount: japaneseCharCount,
    sectionCount,
    playbackStepCount,
    playbackInstanceCount,
    uniqueSynthesisRequestCount: playbackStepCount,
    japaneseSpokenLineCount: japaneseLines.length,
    uniqueJapaneseSpokenLineCount: uniqueJapaneseLines.size,
    uniqueLineRatio,
    japaneseProductionWindowCount: responseWindows.japaneseProduction,
    comprehensionWindowCount: responseWindows.comprehension,
    repeatWindowCount: responseWindows.repeat,
    shadowWindowCount: responseWindows.shadow,
    shortestJapaneseProductionWindowMs: responseWindows.shortestJapaneseProductionMs,
    plannerConfidence: isFiniteNumber(plannerConfidence) ? plannerConfidence : null,
    requestedFormat,
    selectedFormat,
    canonicalEpisodeType,
    groundingMode,
    errorCodes: [],
    orchestrationStage: null,
    // Successful generations never carry failure diagnostics; kept for a stable
    // metrics shape across passing and failing records.
    failureDiagnostics: null
  };

  // ---- Warning checks ----
  checks.push(safeCheck("duration_ratio_in_range", () => {
    const ratioCfg = (expectations.durationRatio && typeof expectations.durationRatio === "object")
      ? expectations.durationRatio
      : { warningMin: 0.6, warningMax: 1.4 };
    if (durationRatio === null) {
      return buildCheck("duration_ratio_in_range", STATUS.SKIP, "Duration ratio unavailable.", ratioCfg, null);
    }
    const inRange = durationRatio >= ratioCfg.warningMin && durationRatio <= ratioCfg.warningMax;
    return buildCheck(
      "duration_ratio_in_range",
      inRange ? STATUS.PASS : STATUS.WARNING,
      "Target-duration ratio should be within the corpus warning range.",
      ratioCfg,
      durationRatio
    );
  }));

  checks.push(safeCheck("planner_confidence_warning", () => {
    if (!isFiniteNumber(plannerConfidence)) {
      return buildCheck("planner_confidence_warning", STATUS.SKIP, "Planner confidence unavailable.", `>= ${LOW_CONFIDENCE_WARNING_THRESHOLD}`, null);
    }
    return buildCheck(
      "planner_confidence_warning",
      plannerConfidence >= LOW_CONFIDENCE_WARNING_THRESHOLD ? STATUS.PASS : STATUS.WARNING,
      "Planner confidence below 0.65 is a quality warning.",
      `>= ${LOW_CONFIDENCE_WARNING_THRESHOLD}`,
      plannerConfidence
    );
  }));

  checks.push(safeCheck("script_size_warning", () => buildCheck(
    "script_size_warning",
    scriptCharacters >= SMALL_SCRIPT_CHAR_THRESHOLD ? STATUS.PASS : STATUS.WARNING,
    "Unusually small script is a quality warning.",
    `>= ${SMALL_SCRIPT_CHAR_THRESHOLD} chars`,
    scriptCharacters
  )));

  checks.push(safeCheck("japanese_char_warning", () => buildCheck(
    "japanese_char_warning",
    japaneseCharCount >= LOW_JAPANESE_CHAR_THRESHOLD ? STATUS.PASS : STATUS.WARNING,
    "Unusually low Japanese character count is a quality warning.",
    `>= ${LOW_JAPANESE_CHAR_THRESHOLD}`,
    japaneseCharCount
  )));

  checks.push(safeCheck("unique_line_ratio_warning", () => {
    // Account for intentional repetition in shadowing drills: only flag when the
    // unique ratio is very low AND there are enough lines to be meaningful.
    if (uniqueLineRatio === null || japaneseLines.length < 8) {
      return buildCheck("unique_line_ratio_warning", STATUS.SKIP, "Not enough lines to assess uniqueness.", `>= ${LOW_UNIQUE_LINE_RATIO_THRESHOLD}`, uniqueLineRatio);
    }
    return buildCheck(
      "unique_line_ratio_warning",
      uniqueLineRatio >= LOW_UNIQUE_LINE_RATIO_THRESHOLD ? STATUS.PASS : STATUS.WARNING,
      "Unusually low unique spoken-line ratio is a quality warning (intentional repetition tolerated).",
      `>= ${LOW_UNIQUE_LINE_RATIO_THRESHOLD}`,
      uniqueLineRatio
    );
  }));

  checks.push(safeCheck("auto_selected_format_allowed", () => {
    const allowed = Array.isArray(expectations.allowedSelectedPracticeFormats)
      ? expectations.allowedSelectedPracticeFormats
      : [];
    if (requestedFormat !== "auto" || allowed.length === 0) {
      return buildCheck("auto_selected_format_allowed", STATUS.SKIP, "Not an Auto request or no allow-list configured.", allowed, selectedFormat);
    }
    return buildCheck(
      "auto_selected_format_allowed",
      allowed.includes(selectedFormat) ? STATUS.PASS : STATUS.WARNING,
      "Selected Auto format should be within the case's allowed formats.",
      allowed,
      selectedFormat
    );
  }));

  checks.push(safeCheck("grounding_mode_expected", () => {
    const allowed = Array.isArray(expectations.allowedGroundingModes) ? expectations.allowedGroundingModes : [];
    if (allowed.length === 0) {
      return buildCheck("grounding_mode_expected", STATUS.SKIP, "No grounding-mode expectation configured.", allowed, groundingMode);
    }
    return buildCheck(
      "grounding_mode_expected",
      allowed.includes(groundingMode) ? STATUS.PASS : STATUS.WARNING,
      "Grounding mode should be within the case's expectations.",
      allowed,
      groundingMode
    );
  }));

  const failureCount = checks.filter((c) => c.status === STATUS.FAIL).length;
  const warningCount = checks.filter((c) => c.status === STATUS.WARNING).length;
  const status = failureCount > 0 ? STATUS.FAIL : (warningCount > 0 ? STATUS.WARNING : STATUS.PASS);

  return {
    schemaVersion: DETERMINISTIC_SCHEMA_VERSION,
    status,
    generationSucceeded: true,
    checks,
    metrics,
    failureCount,
    warningCount
  };
}

module.exports = {
  DETERMINISTIC_SCHEMA_VERSION,
  STATUS,
  FORBIDDEN_RESPONSE_KEYS,
  CHECKS_REQUIRING_GENERATED_EPISODE,
  evaluateEpisode,
  countLearnerResponseWindows,
  countJapaneseChars,
  extractJapaneseLines,
  findResponseLeaks
};
