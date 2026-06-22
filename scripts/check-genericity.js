"use strict";

const fs = require("node:fs");
const path = require("node:path");
const acorn = require("acorn");
const walk = require("acorn-walk");

const DEFAULT_SCAN_PATHS = ["server"];
const ALLOWED_EXTENSIONS = new Set([".js", ".cjs", ".mjs"]);
const EXCLUDED_PATH_PREFIXES = [
  "node_modules/",
  ".git/",
  "docs/",
  "manual-tests/",
  "prototype/",
  "runtime/",
  "tests/",
  "server/fixtures/"
];

const SUPPRESSION_PREFIX = "genericity-check: allow";
const SUPPRESSION_PATTERN = /genericity-check:\s*allow\s*--\s*(.*)$/;
const MIN_SUPPRESSION_REASON_NON_WS = 10;

const EQUALITY_OPERATORS = new Set(["===", "!==", "==", "!="]);
const STRING_METHODS = new Set(["includes", "startsWith", "endsWith", "match", "search"]);

const STRUCTURAL_FIELD_NAMES = new Set([
  "contentSource",
  "practiceFormat",
  "generationMode",
  "episode_type",
  "errorCode",
  "eventType",
  "format",
  "role",
  "speaker",
  "interaction",
  "chunkType",
  "pausePromptLabel",
  "speechLevel",
  "language",
  "sectionType",
  "method",
  "contentType",
  "mimeType",
  "status",
  "storageKind",
  "pathname",
  "speechMode",
  "speechProvider",
  "isGenerationMock",
  "isSpeechMock",
  "methodType",
  "promptKind",
  "fromForm",
  "toForm",
  "mustPreserve",
  "schemaVersion",
  "diagnostics",
  "schemaFieldName",
  "requiredChecks",
  "forbiddenReviewFields",
  "messageRole",
  "contentType",
  "providerIdentifier",
  "errorType",
  "repairMode",
  "episodeMode",
  "episodeSynthesisOptions",
  "artifactStore",
  "podcastDrillAudioGenerator",
  "legacyGenerationFormatInput",
  "anchorVocabulary",
  "anchorGrammar",
  "cacheControl",
  "xAccelBuffering",
  "mockStageDelayMs",
  "onProgress",
  "episodeType",
  "japaneseRole",
  "reviewerMethod",
  "promptBuilder",
  "maxReviewAttempts",
  "unavailableErrorCode",
  "mockMaker",
  "dialogueLines",
  "stdio"
]);

const NORMALIZED_STRUCTURAL_FIELDS = new Map(
  [...STRUCTURAL_FIELD_NAMES].map((fieldName) => [fieldName.toLowerCase().replace(/[^a-z0-9]/gu, ""), fieldName])
);

const STRUCTURAL_FIELD_ALIASES = new Map([
  ["contenttype", "contentType"],
  ["mimetype", "mimeType"],
  ["acceptranges", "acceptRanges"],
  ["contentrange", "contentRange"],
  ["contentlength", "contentLength"],
  ["contentdisposition", "contentDisposition"],
  ["authorization", "authorization"],
  ["schemaversion", "schemaVersion"],
  ["formatversion", "formatVersion"],
  ["exercisekind", "exerciseKind"],
  ["sectionorder", "sectionType"],
  ["episodetype", "episode_type"],
  ["canonicalepisodetype", "episode_type"],
  ["mode", "generationMode"],
  ["schemafields", "schemaFieldName"],
  ["synthesissettingsversion", "formatVersion"],
  ["outputformat", "outputFormat"],
  ["storagekind", "storageKind"],
  ["speechmode", "speechMode"],
  ["speechprovider", "speechProvider"],
  ["isgenerationmock", "isGenerationMock"],
  ["isspeechmock", "isSpeechMock"],
  ["promptkind", "promptKind"],
  ["fromform", "fromForm"],
  ["toform", "toForm"],
  ["mustpreserve", "mustPreserve"],
  ["diagnostics", "diagnostics"],
  ["requiredchecks", "requiredChecks"],
  ["forbiddenreviewfields", "forbiddenReviewFields"],
  ["messagerole", "messageRole"],
  ["provideridentifier", "providerIdentifier"],
  ["errortype", "errorType"],
  ["repairmode", "repairMode"],
  ["errorcode", "errorCode"],
  ["event", "eventType"],
  ["cachecontrol", "cacheControl"],
  ["xaccelbuffering", "xAccelBuffering"],
  ["mockstagelayms", "mockStageDelayMs"],
  ["onprogress", "onProgress"],
  ["legacygenerationformatinput", "episode_type"],
  ["episodetype", "episode_type"],
  ["japaneserole", "role"],
  ["anchorvocabulary", "anchorVocabulary"],
  ["anchorgrammar", "anchorGrammar"],
  ["transienterrors", "errorType"],
  ["reviewermethod", "reviewerMethod"],
  ["promptbuilder", "promptBuilder"],
  ["maxreviewattempts", "maxReviewAttempts"],
  ["unavailableerrorcode", "errorCode"],
  ["mockmaker", "mockMaker"],
  ["dialoguelines", "dialogueLines"],
  ["stdio", "stdio"]
]);

const FIELD_ALLOWED_VALUES = {
  contentSource: new Set(["textbook_screenshot", "manual_grammar_point", "free_topic", "manual_vocabulary_list"]),
  practiceFormat: new Set([
    "auto",
    "transformation_drill",
    "progressive_sentence_drill",
    "dialogue_practice",
    "vocabulary_drill",
    "common_phrase_drill",
    "word_mastery_drill",
    "contrast_drill"
  ]),
  generationMode: new Set(["mock", "real", "scaffolding", "deterministic"]),
  episode_type: new Set([
    "podcast_drill",
    "dialogue_practice",
    "progressive_grammar_drill",
    "transformation_drill",
    "textbook_exercise_drill",
    "shadowing_marathon",
    "vocabulary_drill"
  ]),
  format: new Set(["podcast_drill", "episode_v1"]),
  role: new Set(["narrator_en", "speaker_male_ja", "speaker_female_ja", "A", "B"]),
  speaker: new Set(["A", "B"]),
  interaction: new Set(["listen", "repeat", "shadow", "answer", "think"]),
  chunkType: new Set(["sentence", "phrase"]),
  pausePromptLabel: new Set(["listen", "repeat", "shadow", "answer", "think"]),
  speechLevel: new Set(["丁寧", "ます", "masu", "polite", "普通", "辞書", "plain", "casual"]),
  language: new Set(["ja", "en"]),
  locale: new Set(["ja-JP"]),
  voice: new Set(["ja-JP-NanamiNeural"]),
  sectionType: new Set([
    "brief_intro",
    "progressive_sentences",
    "brief_outro",
    "transformation_practice",
    "vocabulary_practice",
    "introduction",
    "short_practice",
    "expanded_practice",
    "repeat_after",
    "shadowing",
    "natural_speed",
    "natural_dialogue_first",
    "guided_dialogue",
    "natural_dialogue_final",
    "setup",
    "phrase_warmup",
    "sentence_build",
    "controlled_variation",
    "mini_dialogue",
    "final_natural_pass",
    "vocabulary_warmup",
    "grammar_sandwich",
    "flowing_dialogue",
    "active_challenge",
    "outro_challenge"
  ]),
  schemaFieldName: new Set(["contentSource", "practiceFormat", "generationMode", "episode_type", "role", "interaction"]),
  formatVersion: new Set(["episode_v1", "textbook_exercise_analysis_v1", "1.0.0"]),
  exerciseKind: new Set(["form_transformation"]),
  method: new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  contentType: new Set([
    "audio/mpeg",
    "application/json",
    "text/plain",
    "text/html",
    "text/css",
    "application/javascript",
    "image/svg+xml",
    "image/x-icon",
    "image/png",
    "image/jpeg",
    "image/webp"
  ]),
  mimeType: new Set([
    "audio/mpeg",
    "application/json",
    "text/plain",
    "text/html",
    "text/css",
    "application/javascript",
    "image/svg+xml",
    "image/x-icon",
    "image/png",
    "image/jpeg",
    "image/webp"
  ]),
  outputFormat: new Set(["riff-24khz-16bit-mono-pcm"]),
  acceptRanges: new Set(["bytes"]),
  authorization: new Set(["Bearer"]),
  provider: new Set(["mock", "real", "azure_openai", "openai_compatible"]),
  htmlContentType: new Set(["text/html; charset=utf-8"]),
  cssContentType: new Set(["text/css; charset=utf-8"]),
  jsContentType: new Set(["application/javascript; charset=utf-8"]),
  jsonContentType: new Set(["application/json; charset=utf-8"]),
  textContentType: new Set(["text/plain; charset=utf-8"]),
  audioContentType: new Set(["audio/mpeg"]),
  svgContentType: new Set(["image/svg+xml"]),
  icoContentType: new Set(["image/x-icon"]),
  englishVoice: new Set(["en-US-JennyNeural"]),
  englishLocale: new Set(["en-US"]),
  japaneseVoice: new Set(["ja-JP-NanamiNeural", "ja-JP-KeitaNeural"]),
  japaneseLocale: new Set(["ja-JP"]),
  episodeMode: new Set(["podcast_drill_real", "podcast_drill_mock", "scaffolding"]),
  logLevel: new Set(["info", "error", "warn", "debug"]),
  error: new Set(["error", "artifact_cleanup_failed", "library_save_failed", "episode_preview", "podcast_drill", "real", "deterministic", "mock"]),
  episodeSynthesisOptions: new Set(["ja-JP-NanamiNeural", "ja-JP-KeitaNeural"]),
  mode: new Set(["real", "mock", "episode_preview", "podcast_drill"]),
  status: new Set(["ok", "error"]),
  storageKind: new Set(["episode_scaffold_preview", "episode_real_package"]),
  pathname: new Set(["/api/health", "/api/runtime-modes", "/api/library/lessons", "/artifacts/"]),
  speechMode: new Set(["real", "mock", "azure"]),
  speechProvider: new Set(["azure", "mock"]),
  generationMode: new Set(["mock", "real", "scaffolding", "deterministic"]),
  isGenerationMock: new Set(["true", "false"]),
  isSpeechMock: new Set(["true", "false"]),
  methodType: new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  promptKind: new Set(["pass1_generation", "ruby_annotation", "transformation_drill_linguistic_review", "textbook_exercise_analysis"]),
  fromForm: new Set(["polite", "plain", "casual", "formal", "masu", "dictionary", "丁寧", "ます", "普通", "辞書"]),
  toForm: new Set(["polite", "plain", "casual", "formal", "masu", "dictionary", "丁寧", "ます", "普通", "辞書"]),
  mustPreserve: new Set(["tense", "polarity", "voice", "aspect", "mood", "negation"]),
  schemaVersion: new Set(["textbook_exercise_analysis_v1", "episode_v1", "1.0.0"]),
  diagnostics: new Set(["MOCK_PASS1_GENERATION", "RUBY_ANNOTATION_REQUEST", "MOCK_RUBY_ANNOTATION", "MOCK_TRANSFORMATION_DRILL_REVIEW", "TRANSFORMATION_DRILL_LINGUISTIC_REVIEW_REQUEST", "PROMPT_TOPIC_LINE"]),
  requiredChecks: new Set(["fullReadingCorrect", "latinPronunciationsCorrect", "pronunciationsConsistent", "meaningAccurate", "collocationNatural", "exampleUsesIntendedSense", "exampleMeaningAligned", "naturalJapanese", "learnerLevelAppropriate", "topicRelevant", "requestedTermPreserved"]),
  forbiddenReviewFields: new Set(["wordJa", "readingKana", "pronunciations", "meaning", "example", "collocations"]),
  messageRole: new Set(["system", "user", "assistant"]),
  contentType: new Set(["text", "input_text", "input_image", "image_url"]),
  providerIdentifier: new Set(["REAL_PROVIDER_AZURE_OPENAI", "REAL_PROVIDER_OPENAI_COMPATIBLE"]),
  errorType: new Set(["AbortError", "TimeoutError", "NetworkError", "EPERM", "EBUSY", "ENOTEMPTY"]),
  cacheControl: new Set(["no-store"]),
  xAccelBuffering: new Set(["no"]),
  eventType: new Set(["milestone", "result", "episode_preview"]),
  anchorVocabulary: new Set(["anchor_vocab_example"]),
  anchorGrammar: new Set(["anchor_grammar_example"]),
  repairMode: new Set(["repair", "skip", "retry"])
};

const STRUCTURAL_LITERAL_ALLOWLIST = new Set([
  "",
  "string",
  "object",
  "number",
  "boolean",
  "undefined",
  "function",
  "null",
  "true",
  "false"
]);

const STRUCTURAL_REGEX_TOKEN_ALLOWLIST = new Set([
  "d",
  "D",
  "w",
  "W",
  "s",
  "S",
  "b",
  "B",
  "u",
  "p",
  "P",
  "x",
  "n",
  "r",
  "t",
  "v",
  "A",
  "Z",
  "id",
  "ids",
  "uuid",
  "json",
  "api",
  "http",
  "https",
  "www",
  "utf",
  "ascii",
  "unicode",
  "token",
  "tokens",
  "boundary",
  "boundaries",
  "script",
  "Script",
  "Hiragana",
  "Katakana",
  "Han",
  "Latin",
  "ruby",
  "rt",
  "rp",
  "ja",
  "word",
  "clear",
  "natural",
  "collocation",
  "example",
  "library",
  "lesson",
  "lessons",
  "play",
  "mp3",
  "txt",
  "bytes",
  "artifacts",
  "data",
  "base64"
]);

function normalizePath(filePath) {
  return filePath.split(path.sep).join("/");
}

function shouldExcludeRelativePath(relativePath) {
  const normalized = normalizePath(relativePath);
  return EXCLUDED_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function shouldScanFile(absolutePath, relativePath) {
  if (!ALLOWED_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) {
    return false;
  }
  return !shouldExcludeRelativePath(relativePath);
}

function collectFileCandidates(rootDir, inputPaths) {
  const candidates = [];

  function walkPath(targetPath) {
    const stat = fs.statSync(targetPath);
    const relativePath = normalizePath(path.relative(rootDir, targetPath));

    if (stat.isDirectory()) {
      if (relativePath && shouldExcludeRelativePath(`${relativePath}/`)) {
        return;
      }
      const entries = fs.readdirSync(targetPath, { withFileTypes: true });
      for (const entry of entries) {
        walkPath(path.join(targetPath, entry.name));
      }
      return;
    }

    if (!stat.isFile()) {
      return;
    }

    if (shouldScanFile(targetPath, relativePath)) {
      candidates.push({ absolute: targetPath, relative: relativePath });
    }
  }

  for (const scanPath of inputPaths) {
    const resolved = path.resolve(rootDir, scanPath);
    if (!fs.existsSync(resolved)) {
      continue;
    }
    walkPath(resolved);
  }

  return candidates;
}

function parseJavaScript(content, filePath) {
  const baseOptions = {
    ecmaVersion: "latest",
    locations: true
  };

  const parseAttempts = [
    { sourceType: "script" },
    { sourceType: "module" }
  ];

  let lastError = null;
  for (const attempt of parseAttempts) {
    const comments = [];
    try {
      const ast = acorn.parse(content, { ...baseOptions, ...attempt, onComment: comments });
      return { ast, comments };
    } catch (error) {
      lastError = error;
    }
  }

  const error = new Error(`Failed to parse ${filePath}: ${(lastError && lastError.message) || "unknown parse error"}`);
  error.code = "GENERICITY_PARSE_ERROR";
  throw error;
}

function getNodeLocation(node) {
  if (!node || !node.loc || !node.loc.start) {
    return { line: 1, column: 1 };
  }
  return { line: node.loc.start.line, column: node.loc.start.column + 1 };
}

function getStaticString(node) {
  if (!node) {
    return null;
  }

  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }

  if (node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked || "";
  }

  return null;
}

function resolveStaticString(node, constBindings, seen = new Set()) {
  const direct = getStaticString(node);
  if (direct !== null) {
    return direct;
  }

  if (!node || node.type !== "Identifier") {
    return null;
  }

  if (seen.has(node.name)) {
    return null;
  }

  const binding = constBindings.get(node.name);
  if (!binding || binding.kind !== "string") {
    return null;
  }

  seen.add(node.name);
  return binding.value;
}

function resolveStaticRegex(node, constBindings, seen = new Set()) {
  if (!node) {
    return null;
  }

  if (node.type === "Literal" && node.regex && typeof node.regex.pattern === "string") {
    return { pattern: node.regex.pattern, flags: node.regex.flags || "" };
  }

  if (node.type === "Identifier") {
    if (seen.has(node.name)) {
      return null;
    }
    const binding = constBindings.get(node.name);
    if (!binding || binding.kind !== "regex") {
      return null;
    }
    seen.add(node.name);
    return { pattern: binding.value.pattern, flags: binding.value.flags || "" };
  }

  if (
    node.type === "NewExpression"
    && node.callee
    && node.callee.type === "Identifier"
    && node.callee.name === "RegExp"
  ) {
    const pattern = resolveStaticString(node.arguments[0], constBindings, new Set(seen));
    if (pattern === null) {
      return null;
    }
    const flags = resolveStaticString(node.arguments[1], constBindings, new Set(seen)) || "";
    return { pattern, flags };
  }

  if (
    node.type === "CallExpression"
    && node.callee
    && node.callee.type === "Identifier"
    && node.callee.name === "RegExp"
  ) {
    const pattern = resolveStaticString(node.arguments[0], constBindings, new Set(seen));
    if (pattern === null) {
      return null;
    }
    const flags = resolveStaticString(node.arguments[1], constBindings, new Set(seen)) || "";
    return { pattern, flags };
  }

  return null;
}

function getRegexFromNode(node, constBindings = new Map()) {
  if (!node) {
    return null;
  }

  return resolveStaticRegex(node, constBindings);
}

function resolveFieldName(rawName) {
  if (typeof rawName !== "string") {
    return null;
  }

  const normalized = rawName.toLowerCase().replace(/[^a-z0-9]/gu, "");
  if (!normalized) {
    return null;
  }

  const directCandidates = [normalized, normalized.endsWith("s") ? normalized.slice(0, -1) : null].filter(Boolean);
  for (const candidate of directCandidates) {
    if (NORMALIZED_STRUCTURAL_FIELDS.has(candidate)) {
      return NORMALIZED_STRUCTURAL_FIELDS.get(candidate);
    }
    if (STRUCTURAL_FIELD_ALIASES.has(candidate)) {
      return STRUCTURAL_FIELD_ALIASES.get(candidate);
    }
  }

  const suffixCandidates = [
    ["sectionorder", "sectionType"],
    ["canonicaltypes", "episode_type"],
    ["roles", "role"],
    ["interactions", "interaction"],
    ["speechmarkers", "speechLevel"],
    ["diagnosticsfields", "diagnostics"],
    ["requiredchecks", "requiredChecks"],
    ["forbiddenreviewfields", "forbiddenReviewFields"],
    ["fields", "schemaFieldName"],
    ["keys", "schemaFieldName"]
  ];

  for (const [suffix, resolvedName] of suffixCandidates) {
    if (normalized.endsWith(suffix)) {
      return resolvedName;
    }
  }

  return null;
}

function extractFieldNames(node) {
  if (!node) {
    return [];
  }

  if (node.type === "Identifier") {
    const resolved = resolveFieldName(node.name);
    return resolved ? [resolved] : [node.name];
  }

  if (node.type === "MemberExpression") {
    const names = [];
    if (node.property) {
      if (!node.computed && node.property.type === "Identifier") {
        const resolvedProperty = resolveFieldName(node.property.name);
        names.push(resolvedProperty || node.property.name);
      } else {
        const computed = getStaticString(node.property);
        if (computed !== null) {
          const resolvedComputed = resolveFieldName(computed);
          names.push(resolvedComputed || computed);
        }
      }
    }
    names.push(...extractFieldNames(node.object));
    return names;
  }

  if (node.type === "VariableDeclarator") {
    return extractFieldNames(node.id);
  }

  if (node.type === "Property") {
    return extractFieldNames(node.key);
  }

  if (node.type === "CallExpression") {
    return extractFieldNames(node.callee);
  }

  return [];
}

function isFieldAllowedValue(fieldName, value) {
  const allowedSet = FIELD_ALLOWED_VALUES[fieldName];
  return Boolean(allowedSet && allowedSet.has(value));
}

function isFieldPatternAllowed(fieldName, value) {
  if (typeof value !== "string") {
    return false;
  }

  if (fieldName === "errorCode") {
    return /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u.test(value);
  }

  if (fieldName === "eventType") {
    return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(value);
  }

  if (fieldName === "schemaFieldName" || fieldName === "diagnostics") {
    return /^[a-z][a-zA-Z0-9_]*$/u.test(value);
  }

  if (fieldName === "reviewerMethod" || fieldName === "promptBuilder" || fieldName === "mockMaker") {
    return /^[a-z][a-zA-Z0-9]*$/u.test(value);
  }

  if (fieldName === "dialogueLines") {
    return /^\d+-\d+$/u.test(value);
  }

  if (fieldName === "stdio") {
    return value === "ignore" || value === "pipe";
  }

  return false;
}

function isStructuralFieldNameValue(value) {
  return typeof value === "string" && resolveFieldName(value) !== null;
}

function isIdentifierLikeField(fieldName) {
  return /(^id$|id$|_id$|idprefix$|sectionid$|stepid$|segmentid$|requestid$|lessonid$)/iu.test(String(fieldName || ""));
}

function isIdentifierLikeValue(value) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value);
}

function isFreeTextFieldName(fieldName) {
  return /(text|title|label|message|reason|description|meaning|prompt|answer|example|note|instruction|scenario(?:en|ja)?|focus(?:en|ja)?|dialoguelines|anchorvocabulary|anchorgrammar)$/iu.test(String(fieldName || ""));
}

function isAllowedByFieldContext(value, otherNode) {
  const fieldNames = extractFieldNames(otherNode);
  for (const fieldName of fieldNames) {
    if (isFieldAllowedValue(fieldName, value) || isFieldPatternAllowed(fieldName, value)) {
      return true;
    }
  }
  return false;
}

function isStructuralValuePattern(value) {
  if (typeof value !== "string") {
    return false;
  }

  // File extensions only: .txt, .mp3, .json (no prefix)
  if (/^\.[a-zA-Z0-9]{2,4}$/.test(value)) {
    return true;
  }

  // Specific file paths used in infrastructure: lesson.mp3, lesson.txt, script.txt, package.json
  const fileNames = ["lesson.mp3", "lesson.txt", "script.txt", "package.json", "japanese-shadowing-lesson.mp3", "japanese-shadowing-lesson.txt"];
  if (fileNames.includes(value)) {
    return true;
  }

  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(json|txt|mp3)$/u.test(value)) {
    return true;
  }

  // MIME type pattern: type/subtype with optional charset
  if (/^[a-zA-Z0-9][-a-zA-Z0-9]*\/[a-zA-Z0-9][-a-zA-Z0-9+.]*(\s*;\s*charset=[a-zA-Z0-9-]+)?$/.test(value)) {
    return true;
  }

  // Locale pattern: language-country (e.g., ja-JP, en-US)
  if (/^[a-z]{2}-[A-Z]{2}(-[a-zA-Z]+)?$/.test(value)) {
    return true;
  }

  // Voice name pattern: locale-Name format (e.g., ja-JP-NanamiNeural)
  if (/^[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+$/.test(value)) {
    return true;
  }

  // Base64 encoded data
  if (/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value) && value.length > 20) {
    return true;
  }

  return false;
}

function isStructuralLiteral(value, context = {}) {
  if (STRUCTURAL_LITERAL_ALLOWLIST.has(value)) {
    return true;
  }

  if (isStructuralFieldNameValue(value)) {
    return true;
  }

  if (isStructuralValuePattern(value)) {
    return true;
  }

  if (context.fieldName && isIdentifierLikeField(context.fieldName) && isIdentifierLikeValue(value)) {
    return true;
  }

  if (context.fieldName && isFreeTextFieldName(context.fieldName)) {
    return true;
  }

  if (context.otherNode && isAllowedByFieldContext(value, context.otherNode)) {
    return true;
  }

  if (context.fieldName && (isFieldAllowedValue(context.fieldName, value) || isFieldPatternAllowed(context.fieldName, value))) {
    return true;
  }

  return false;
}

function isCollectionCandidateString(value) {
  if (typeof value !== "string") {
    return false;
  }
  return value.trim().length > 0;
}

function resolveStaticArrayStrings(node, constBindings, seen = new Set()) {
  if (!node) {
    return null;
  }

  if (node.type === "Identifier") {
    if (seen.has(node.name)) {
      return null;
    }
    const binding = constBindings.get(node.name);
    if (!binding || binding.kind !== "array") {
      return null;
    }
    seen.add(node.name);
    return [...binding.value];
  }

  if (node.type !== "ArrayExpression") {
    return null;
  }

  const values = [];
  for (const element of node.elements) {
    const resolved = resolveStaticString(element, constBindings, new Set(seen));
    if (resolved === null) {
      return null;
    }
    values.push(resolved);
  }

  return values;
}

function resolveStaticObjectEntries(node, constBindings, seen = new Set()) {
  if (!node) {
    return null;
  }

  if (node.type === "Identifier") {
    if (seen.has(node.name)) {
      return null;
    }
    const binding = constBindings.get(node.name);
    if (!binding || binding.kind !== "object") {
      return null;
    }
    seen.add(node.name);
    return binding.value.map((entry) => ({ ...entry }));
  }

  if (node.type !== "ObjectExpression") {
    return null;
  }

  const entries = [];
  for (const property of node.properties) {
    if (!property || property.type !== "Property") {
      return null;
    }
    const key = nodeToKeyString(property.key);
    if (typeof key !== "string") {
      return null;
    }
    const value = resolveStaticString(property.value, constBindings, new Set(seen));
    if (value === null) {
      return null;
    }
    entries.push({ key, value });
  }
  return entries;
}

function collectConstBindings(ast) {
  const bindings = new Map();
  const pendingInitializers = new Map();

  walk.simple(ast, {
    VariableDeclaration(node) {
      if (node.kind !== "const") {
        return;
      }
      for (const declaration of node.declarations) {
        if (!declaration.id || declaration.id.type !== "Identifier" || !declaration.init) {
          continue;
        }
        pendingInitializers.set(declaration.id.name, declaration.init);
      }
    }
  });

  function resolveString(node, seen) {
    const direct = getStaticString(node);
    if (direct !== null) {
      return direct;
    }
    if (!node || node.type !== "Identifier") {
      return null;
    }
    const resolved = resolveBinding(node.name, seen);
    return resolved && resolved.kind === "string" ? resolved.value : null;
  }

  function resolveRegex(node, seen) {
    if (!node) {
      return null;
    }
    if (node.type === "Literal" && node.regex) {
      return { pattern: node.regex.pattern, flags: node.regex.flags || "" };
    }
    if (node.type === "Identifier") {
      const resolved = resolveBinding(node.name, seen);
      return resolved && resolved.kind === "regex" ? resolved.value : null;
    }
    if (node.type === "NewExpression" && node.callee && node.callee.type === "Identifier" && node.callee.name === "RegExp") {
      const pattern = resolveString(node.arguments[0], seen);
      if (pattern === null) {
        return null;
      }
      const flags = resolveString(node.arguments[1], seen) || "";
      return { pattern, flags };
    }
    return null;
  }

  function resolveArray(node, seen) {
    if (!node) {
      return null;
    }
    if (node.type === "Identifier") {
      const resolved = resolveBinding(node.name, seen);
      return resolved && resolved.kind === "array" ? [...resolved.value] : null;
    }
    if (node.type !== "ArrayExpression") {
      return null;
    }
    const values = [];
    for (const element of node.elements) {
      const value = resolveString(element, new Set(seen));
      if (value === null) {
        return null;
      }
      values.push(value);
    }
    return values;
  }

  function resolveObject(node, seen) {
    if (!node) {
      return null;
    }
    if (node.type === "Identifier") {
      const resolved = resolveBinding(node.name, seen);
      return resolved && resolved.kind === "object" ? resolved.value.map((entry) => ({ ...entry })) : null;
    }
    if (node.type !== "ObjectExpression") {
      return null;
    }
    const entries = [];
    for (const property of node.properties) {
      if (!property || property.type !== "Property") {
        return null;
      }
      const key = nodeToKeyString(property.key);
      if (typeof key !== "string") {
        return null;
      }
      const value = resolveString(property.value, new Set(seen));
      if (value === null) {
        return null;
      }
      entries.push({ key, value });
    }
    return entries;
  }

  function resolveInitializer(node, seen) {
    const stringValue = resolveString(node, seen);
    if (stringValue !== null) {
      return { kind: "string", value: stringValue };
    }

    const regexValue = resolveRegex(node, seen);
    if (regexValue) {
      return { kind: "regex", value: regexValue };
    }

    const arrayValue = resolveArray(node, seen);
    if (arrayValue) {
      return { kind: "array", value: arrayValue };
    }

    const objectValue = resolveObject(node, seen);
    if (objectValue) {
      return { kind: "object", value: objectValue };
    }

    return null;
  }

  function resolveBinding(name, seen = new Set()) {
    if (bindings.has(name)) {
      return bindings.get(name);
    }
    if (seen.has(name)) {
      return null;
    }
    const init = pendingInitializers.get(name);
    if (!init) {
      return null;
    }
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    const resolved = resolveInitializer(init, nextSeen);
    if (resolved) {
      bindings.set(name, resolved);
    }
    return resolved;
  }

  for (const name of pendingInitializers.keys()) {
    resolveBinding(name);
  }

  return bindings;
}

function tokenizeRegex(pattern) {
  let remaining = pattern;

  remaining = remaining.replace(/\\[pP]\{[^}]+\}/g, " ");
  remaining = remaining.replace(/\[(?:\\.|[^\]])*\]/g, " ");
  remaining = remaining.replace(/\\[dDsSwWbBAZfnrtv0]/g, " ");
  remaining = remaining.replace(/\\x[0-9A-Fa-f]{2}/g, " ");
  remaining = remaining.replace(/\\u\{[0-9A-Fa-f]+\}/g, " ");
  remaining = remaining.replace(/\\u[0-9A-Fa-f]{4}/g, " ");
  remaining = remaining.replace(/\\./g, " ");

  const tokens = remaining.match(/[A-Za-z][A-Za-z0-9_.-]*/g);
  return tokens || [];
}

function regexHasLexicalToken(pattern) {
  const tokens = tokenizeRegex(pattern);
  const lexical = tokens.filter((token) => !STRUCTURAL_REGEX_TOKEN_ALLOWLIST.has(token));
  return lexical.length > 0 ? lexical[0] : null;
}

function getMemberMethodName(node) {
  if (!node || node.type !== "MemberExpression") {
    return null;
  }

  if (!node.computed && node.property.type === "Identifier") {
    return node.property.name;
  }

  if (node.computed) {
    const computedName = getStaticString(node.property);
    if (computedName) {
      return computedName;
    }
  }

  return null;
}

function nodeToKeyString(node) {
  if (!node) {
    return null;
  }

  const staticString = getStaticString(node);
  if (staticString !== null) {
    return staticString;
  }

  if (node.type === "Identifier") {
    return node.name;
  }

  if (node.type === "Literal" && typeof node.value === "number") {
    return String(node.value);
  }

  return null;
}

function objectHasKey(node, keyName) {
  if (!node || node.type !== "ObjectExpression") {
    return false;
  }

  return node.properties.some((property) => {
    if (!property || property.type !== "Property") {
      return false;
    }
    return nodeToKeyString(property.key) === keyName;
  });
}

function resolveObjectPropertyFieldName(property, objectNode) {
  const rawFieldName = typeof nodeToKeyString(property.key) === "string" ? nodeToKeyString(property.key) : null;
  const resolvedFieldName = resolveFieldName(rawFieldName);
  if (resolvedFieldName) {
    return resolvedFieldName;
  }

  if (rawFieldName === "type") {
    if (objectHasKey(objectNode, "id") && objectHasKey(objectNode, "steps")) {
      return "sectionType";
    }
    if (objectHasKey(objectNode, "stage") && objectHasKey(objectNode, "elapsedMs")) {
      return "eventType";
    }
    if (objectHasKey(objectNode, "text") || objectHasKey(objectNode, "image_url") || objectHasKey(objectNode, "content")) {
      return "contentType";
    }
  }

  if (rawFieldName === "role" && objectHasKey(objectNode, "content")) {
    return "messageRole";
  }

  return rawFieldName;
}

function inferContextFieldName(contextNode, fieldName, ancestors) {
  const candidates = [];

  if (contextNode) {
    candidates.push(...extractFieldNames(contextNode));
  }

  if (fieldName) {
    const resolvedFieldName = resolveFieldName(fieldName);
    candidates.push(resolvedFieldName || fieldName);
  }

  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index];
    if (!ancestor) {
      continue;
    }
    if (
      ancestor.type === "CallExpression"
      && ancestor.callee
      && ancestor.callee.type === "Identifier"
      && ancestor.callee.name === "pickFirstNonEmptyString"
    ) {
      candidates.push("schemaFieldName");
    }
    if (ancestor.type === "VariableDeclarator") {
      candidates.push(...extractFieldNames(ancestor.id));
    }
    if (ancestor.type === "Property") {
      candidates.push(...extractFieldNames(ancestor.key));
    }
  }

  return candidates.find((candidate) => STRUCTURAL_FIELD_NAMES.has(candidate)) || null;
}

function addViolation(violations, filePath, node, rule, message) {
  const location = getNodeLocation(node);
  violations.push({
    filePath,
    line: location.line,
    column: location.column,
    rule,
    message,
    nodeStart: node.start || 0
  });
}

function isFunctionLikeNode(node) {
  return Boolean(node && (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression"));
}

function isPureApiExportPattern(node) {
  // Detect if object contains ONLY function references and identifier references.
  // This indicates it's an API export, not a lookup/decision table.
  if (!node || node.type !== "ObjectExpression" || !node.properties || node.properties.length === 0) {
    return false;
  }

  for (const property of node.properties) {
    if (!property || property.type !== "Property") {
      continue;
    }

    const valueNode = property.value;

    // Allow function values
    if (isFunctionLikeNode(valueNode)) {
      continue;
    }

    // Allow identifier references (e.g., exports of const functions)
    if (valueNode && valueNode.type === "Identifier") {
      continue;
    }

    // If we have any non-function, non-identifier value, it's not a pure API export
    return false;
  }

  return true;
}

function isStructuralConstantPattern(node) {
  // Detect if object is purely structural: 
  // 1. Enums where key and value match (case-insensitive), OR
  // 2. Exports where keys match identifier values (e.g., { check: check })
  if (!node || node.type !== "ObjectExpression" || !node.properties) {
    return false;
  }

  let allKeysStructural = true;

  for (const property of node.properties) {
    if (!property || property.type !== "Property") {
      continue;
    }

    const keyString = nodeToKeyString(property.key);
    const valueNode = property.value;
    const valueString = getStaticString(valueNode);

    // Enum pattern: value is string literal matching key name (case-insensitive)
    if (typeof keyString === "string" && typeof valueString === "string") {
      if (keyString.toUpperCase() === valueString.toUpperCase()) {
        continue;
      }
    }

    // API export pattern: value is identifier reference matching key name (case-insensitive)
    if (valueNode && valueNode.type === "Identifier" && typeof keyString === "string") {
      if (keyString.toLowerCase() === valueNode.name.toLowerCase()) {
        continue;
      }
    }

    // If we reach here, this property is non-structural
    allKeysStructural = false;
    break;
  }

  return allKeysStructural;
}

function shouldInspectObjectKeys(node, ancestors, functionIdentifiers = new Set()) {
  const parent = ancestors[ancestors.length - 2] || null;

  // Skip inspection if object is a structural constant pattern (enums, config objects)
  if (isStructuralConstantPattern(node)) {
    return false;
  }

  const hasFunctionValues = node.properties.some((property) => {
    if (!property || property.type !== "Property") {
      return false;
    }
    if (isFunctionLikeNode(property.value)) {
      return true;
    }
    return Boolean(
      property.value
      && property.value.type === "Identifier"
      && functionIdentifiers.has(property.value.name)
    );
  });

  if (hasFunctionValues) {
    return true;
  }

  if (parent && parent.type === "MemberExpression" && parent.object === node && parent.computed) {
    return true;
  }

  // For export declarations, skip inspection if it's a pure API export pattern
  if (parent && (parent.type === "ExportDefaultDeclaration" || parent.type === "ExportNamedDeclaration")) {
    if (isPureApiExportPattern(node)) {
      return false;
    }
    return true;
  }

  if (
    parent
    && parent.type === "CallExpression"
    && parent.callee
    && parent.callee.type === "MemberExpression"
    && parent.callee.object
    && parent.callee.object.type === "Identifier"
    && parent.callee.object.name === "Object"
    && getMemberMethodName(parent.callee) === "freeze"
  ) {
    return true;
  }

  if (
    parent
    && parent.type === "NewExpression"
    && parent.callee
    && parent.callee.type === "Identifier"
    && parent.callee.name === "Map"
  ) {
    return true;
  }

  return false;
}

function analyzeCollections(filePath, node, violations, constBindings, options = {}) {
  const checkObjectKeys = Boolean(options.checkObjectKeys);
  const contextNode = options.contextNode || null;
  const fieldName = options.fieldName || null;
  const ancestors = options.ancestors || [];
  const allowDataLiteral = Boolean(options.allowDataLiteral);
  const functionIdentifiers = options.functionIdentifiers || new Set();
  if (!node) {
    return;
  }

  if (node.type === "Identifier") {
    const resolvedArray = resolveStaticArrayStrings(node, constBindings);
    if (resolvedArray) {
      for (const value of resolvedArray) {
        if (isCollectionCandidateString(value) && !isStructuralLiteral(value, { otherNode: contextNode, fieldName, ancestors, filePath, allowDataLiteral })) {
          addViolation(violations, filePath, node, "lexical-collection-array", `Array contains lexical literal ${JSON.stringify(value)}.`);
        }
      }
      return;
    }

    const resolvedObject = resolveStaticObjectEntries(node, constBindings);
    if (resolvedObject) {
      for (const entry of resolvedObject) {
        const entryFieldName = resolveFieldName(entry.key) || entry.key;
        if (!isStructuralLiteral(entry.key, { otherNode: contextNode, fieldName, ancestors, filePath, allowDataLiteral })) {
          addViolation(violations, filePath, node, "lexical-collection-object", `Object key contains lexical literal ${JSON.stringify(entry.key)}.`);
        }
        if (
          isCollectionCandidateString(entry.value)
          && !isStructuralLiteral(entry.value, { fieldName: entryFieldName, otherNode: contextNode, ancestors, filePath, allowDataLiteral })
        ) {
          addViolation(violations, filePath, node, "lexical-collection-object", `Object value contains lexical literal ${JSON.stringify(entry.value)}.`);
        }
      }
    }
    return;
  }

  if (node.type === "ArrayExpression") {
    const contextField = inferContextFieldName(contextNode, fieldName, ancestors);
    for (const element of node.elements) {
      const value = resolveStaticString(element, constBindings);
      if (isCollectionCandidateString(value) && !isStructuralLiteral(value, { otherNode: contextNode, fieldName: contextField, ancestors, filePath, allowDataLiteral })) {
        addViolation(violations, filePath, element, "lexical-collection-array", `Array contains lexical literal ${JSON.stringify(value)}.`);
      }
    }
    return;
  }

  if (node.type === "ObjectExpression") {
    const isEnumPattern = isStructuralConstantPattern(node);

    for (const property of node.properties) {
      if (property.type !== "Property") {
        continue;
      }

      if (checkObjectKeys && shouldInspectObjectKeys(node, ancestors, functionIdentifiers)) {
        const keyValue = nodeToKeyString(property.key);
        if (
          typeof keyValue === "string"
          && !isStructuralLiteral(keyValue, { otherNode: contextNode, fieldName, ancestors, filePath, allowDataLiteral })
        ) {
          addViolation(violations, filePath, property.key, "lexical-collection-object", `Object key contains lexical literal ${JSON.stringify(keyValue)}.`);
        }
      }

      // Skip value analysis for enum patterns (key matches value)
      if (isEnumPattern) {
        continue;
      }

      const valueString = resolveStaticString(property.value, constBindings);
      const propertyFieldName = resolveObjectPropertyFieldName(property, node);
      if (
        isCollectionCandidateString(valueString)
        && !isStructuralLiteral(valueString, { otherNode: contextNode, fieldName: propertyFieldName, ancestors, filePath, allowDataLiteral })
      ) {
        addViolation(violations, filePath, property.value, "lexical-collection-object", `Object value contains lexical literal ${JSON.stringify(valueString)}.`);
      }
    }
    return;
  }

  if (
    node.type === "NewExpression"
    && node.callee
    && node.callee.type === "Identifier"
    && (node.callee.name === "Set" || node.callee.name === "Map")
  ) {
    const isMap = node.callee.name === "Map";
    const initializer = node.arguments[0];
    const resolvedArray = resolveStaticArrayStrings(initializer, constBindings);
    if (!resolvedArray) {
      return;
    }

    const contextField = inferContextFieldName(contextNode, fieldName, ancestors);
    for (const value of resolvedArray) {
      if (isCollectionCandidateString(value) && !isStructuralLiteral(value, { otherNode: contextNode, fieldName: contextField, ancestors, filePath, allowDataLiteral })) {
        addViolation(
          violations,
          filePath,
          initializer,
          isMap ? "lexical-collection-map" : "lexical-collection-set",
          `${isMap ? "Map" : "Set"} contains lexical literal ${JSON.stringify(value)}.`
        );
      }
    }
  }
}

function collectRawViolations(filePath, ast) {
  const violations = [];
  const dedupe = new Set();
  const constBindings = collectConstBindings(ast);
  const functionIdentifiers = new Set();

  walk.simple(ast, {
    FunctionDeclaration(node) {
      if (node.id && node.id.type === "Identifier") {
        functionIdentifiers.add(node.id.name);
      }
    },
    VariableDeclarator(node) {
      if (node.id && node.id.type === "Identifier" && isFunctionLikeNode(node.init)) {
        functionIdentifiers.add(node.id.name);
      }
    }
  });

  function pushUnique(node, rule, message) {
    const key = `${rule}:${node.start}:${node.end}`;
    if (dedupe.has(key)) {
      return;
    }
    dedupe.add(key);
    addViolation(violations, filePath, node, rule, message);
  }

  walk.ancestor(ast, {
    BinaryExpression(node, _state, ancestors) {
      if (!EQUALITY_OPERATORS.has(node.operator)) {
        return;
      }

      const leftString = resolveStaticString(node.left, constBindings);
      const rightString = resolveStaticString(node.right, constBindings);

      if (leftString !== null && !isStructuralLiteral(leftString, { otherNode: node.right, ancestors, filePath })) {
        pushUnique(node.left, "lexical-equality", `String literal used in equality comparison: ${JSON.stringify(leftString)}.`);
      }

      if (rightString !== null && !isStructuralLiteral(rightString, { otherNode: node.left, ancestors, filePath })) {
        pushUnique(node.right, "lexical-equality", `String literal used in equality comparison: ${JSON.stringify(rightString)}.`);
      }
    },

    SwitchCase(node) {
      const caseString = resolveStaticString(node.test, constBindings);
      if (caseString !== null && !isStructuralLiteral(caseString)) {
        pushUnique(node.test, "lexical-switch-case", `Switch case uses lexical literal ${JSON.stringify(caseString)}.`);
      }
    },

    CallExpression(node, _state, ancestors) {
      const method = getMemberMethodName(node.callee);

      if (STRING_METHODS.has(method)) {
        const arg = node.arguments[0];
        if (arg) {
          const literalArg = resolveStaticString(arg, constBindings);
          if (literalArg !== null && !isStructuralLiteral(literalArg, { otherNode: node.callee.object, ancestors, filePath })) {
            pushUnique(arg, "lexical-string-method", `${method}() uses lexical literal ${JSON.stringify(literalArg)}.`);
          }

          const argRegex = getRegexFromNode(arg, constBindings);
          if (argRegex) {
            const lexicalToken = regexHasLexicalToken(argRegex.pattern);
            if (lexicalToken) {
              pushUnique(arg, "lexical-regex-argument", `${method}() uses lexical regex token ${JSON.stringify(lexicalToken)} from /${argRegex.pattern}/${argRegex.flags}.`);
            }
          }
        }
      }

      if (
        node.callee
        && node.callee.type === "MemberExpression"
        && getMemberMethodName(node.callee) === "test"
      ) {
        const receiverRegex = getRegexFromNode(node.callee.object, constBindings);
        if (receiverRegex) {
          const lexicalToken = regexHasLexicalToken(receiverRegex.pattern);
          if (lexicalToken) {
            pushUnique(node.callee.object, "lexical-regex-test", `Regex test uses lexical token ${JSON.stringify(lexicalToken)} from /${receiverRegex.pattern}/${receiverRegex.flags}.`);
          }
        }
      }

      if (node.callee && node.callee.type === "Identifier" && node.callee.name === "RegExp") {
        const regex = getRegexFromNode(node, constBindings);
        if (regex) {
          const lexicalToken = regexHasLexicalToken(regex.pattern);
          if (lexicalToken) {
            pushUnique(node, "lexical-regexp-constructor", `RegExp constructor includes lexical token ${JSON.stringify(lexicalToken)} in /${regex.pattern}/${regex.flags}.`);
          }
        }
      }

      if (
        node.callee
        && node.callee.type === "MemberExpression"
        && node.callee.object
        && node.callee.object.type === "Identifier"
        && node.callee.object.name === "Object"
        && getMemberMethodName(node.callee) === "freeze"
        && node.arguments[0]
      ) {
        analyzeCollections(filePath, node.arguments[0], violations, constBindings, {
          checkObjectKeys: true,
          contextNode: node.callee,
          fieldName: null,
          ancestors,
          allowDataLiteral: true,
          functionIdentifiers
        });
      }

      for (const argNode of node.arguments) {
        if (argNode && (argNode.type === "ArrayExpression" || argNode.type === "ObjectExpression")) {
          analyzeCollections(filePath, argNode, violations, constBindings, {
            checkObjectKeys: argNode.type === "ObjectExpression",
            contextNode: node.callee,
            fieldName: null,
            ancestors,
            allowDataLiteral: true,
            functionIdentifiers
          });
        }
      }
    },

    Literal(node, _state, ancestors) {
      if (!node.regex) {
        return;
      }
      const lexicalToken = regexHasLexicalToken(node.regex.pattern || "");
      if (lexicalToken) {
        pushUnique(node, "lexical-regex-literal", `Regex literal includes lexical token ${JSON.stringify(lexicalToken)} in /${node.regex.pattern}/${node.regex.flags || ""}.`);
      }
    },

    NewExpression(node, _state, ancestors) {
      if (
        node.callee
        && node.callee.type === "Identifier"
        && node.callee.name === "RegExp"
      ) {
        const regex = getRegexFromNode(node, constBindings);
        if (regex) {
          const lexicalToken = regexHasLexicalToken(regex.pattern);
          if (lexicalToken) {
            pushUnique(node, "lexical-regexp-constructor", `RegExp constructor includes lexical token ${JSON.stringify(lexicalToken)} in /${regex.pattern}/${regex.flags}.`);
          }
        }
      }

      if (
        node.callee
        && node.callee.type === "Identifier"
        && (node.callee.name === "Set" || node.callee.name === "Map")
      ) {
        analyzeCollections(filePath, node, violations, constBindings, {
          checkObjectKeys: false,
          contextNode: node.callee,
          ancestors,
          allowDataLiteral: true,
          functionIdentifiers
        });
      }
    },

    ArrayExpression(node, _state, ancestors) {
      const parent = ancestors[ancestors.length - 2];
      if (
        parent
        && parent.type === "NewExpression"
        && parent.callee
        && parent.callee.type === "Identifier"
        && (parent.callee.name === "Set" || parent.callee.name === "Map")
      ) {
        return;
      }
      analyzeCollections(filePath, node, violations, constBindings, {
        checkObjectKeys: false,
        contextNode: parent,
        ancestors,
        allowDataLiteral: true,
        functionIdentifiers
      });
    },

    ObjectExpression(node, _state, ancestors) {
      const parent = ancestors[ancestors.length - 2];
      if (
        parent
        && parent.type === "CallExpression"
        && parent.callee
        && parent.callee.type === "MemberExpression"
        && parent.callee.object
        && parent.callee.object.type === "Identifier"
        && parent.callee.object.name === "Object"
        && getMemberMethodName(parent.callee) === "freeze"
      ) {
        return;
      }
      analyzeCollections(filePath, node, violations, constBindings, {
        checkObjectKeys: true,
        contextNode: parent,
        ancestors,
        allowDataLiteral: true,
        functionIdentifiers
      });
    },

    ReturnStatement(node) {
      if (!node.argument) {
        return;
      }
      if (node.argument.type === "ArrayExpression" || node.argument.type === "ObjectExpression") {
        analyzeCollections(filePath, node.argument, violations, constBindings, {
          checkObjectKeys: node.argument.type === "ObjectExpression",
          contextNode: node,
          fieldName: null,
          ancestors: [node],
          allowDataLiteral: true,
          functionIdentifiers
        });
      }
      if (
        node.argument.type === "CallExpression"
        && node.argument.callee
        && node.argument.callee.type === "MemberExpression"
        && node.argument.callee.object
        && node.argument.callee.object.type === "Identifier"
        && node.argument.callee.object.name === "Object"
        && getMemberMethodName(node.argument.callee) === "freeze"
        && node.argument.arguments[0]
      ) {
        analyzeCollections(filePath, node.argument.arguments[0], violations, constBindings, {
          checkObjectKeys: true,
          contextNode: node.argument.callee,
          fieldName: null,
          ancestors: [node],
          allowDataLiteral: true,
          functionIdentifiers
        });
      }
    }
  });

  return violations.sort((a, b) => (a.line - b.line) || (a.column - b.column) || (a.nodeStart - b.nodeStart));
}

function buildSuppressionState(filePath, comments) {
  const suppressions = [];
  const invalidSuppressions = [];

  for (const comment of comments) {
    if (!comment || typeof comment.value !== "string") {
      continue;
    }

    if (!comment.value.includes(SUPPRESSION_PREFIX)) {
      continue;
    }

    const full = comment.value.trim();
    const line = comment.loc && comment.loc.start ? comment.loc.start.line : 1;
    const column = comment.loc && comment.loc.start ? comment.loc.start.column + 1 : 1;
    const match = full.match(SUPPRESSION_PATTERN);

    if (!match) {
      invalidSuppressions.push({
        filePath,
        line,
        column,
        rule: "invalid-suppression",
        message: "Suppression must follow '// genericity-check: allow -- <architectural reason>'."
      });
      continue;
    }

    const reason = (match[1] || "").trim();
    const nonWhitespaceLength = reason.replace(/\s+/g, "").length;

    if (nonWhitespaceLength < MIN_SUPPRESSION_REASON_NON_WS) {
      invalidSuppressions.push({
        filePath,
        line,
        column,
        rule: "invalid-suppression",
        message: `Suppression reason must contain at least ${MIN_SUPPRESSION_REASON_NON_WS} non-whitespace characters.`
      });
      continue;
    }

    suppressions.push({
      filePath,
      line,
      column,
      reason,
      usedCount: 0
    });
  }

  return { suppressions, invalidSuppressions };
}

function applySuppressions(violations, suppressions) {
  const unsuppressed = [];

  for (const violation of violations) {
    const sameLine = suppressions.find((suppression) => suppression.usedCount === 0 && suppression.line === violation.line);
    const previousLine = suppressions.find((suppression) => suppression.usedCount === 0 && suppression.line === violation.line - 1);
    const twoLinesBack = suppressions.find((suppression) => suppression.usedCount === 0 && suppression.line === violation.line - 2);
    const threeLinesBack = suppressions.find((suppression) => suppression.usedCount === 0 && suppression.line === violation.line - 3);
    const selected = sameLine || previousLine || twoLinesBack || threeLinesBack;

    if (selected) {
      selected.usedCount += 1;
      continue;
    }

    unsuppressed.push(violation);
  }

  const unusedSuppressions = suppressions
    .filter((suppression) => suppression.usedCount === 0)
    .map((suppression) => ({
      filePath: suppression.filePath,
      line: suppression.line,
      column: suppression.column,
      rule: "unused-suppression",
      message: "Suppression does not match any violation on its line or nearby preceding lines."
    }));

  return { unsuppressed, unusedSuppressions };
}

function analyzeFile(fileInfo) {
  const content = fs.readFileSync(fileInfo.absolute, "utf8");

  let parsed;
  try {
    parsed = parseJavaScript(content, fileInfo.relative);
  } catch (error) {
    return {
      findings: [{
        filePath: fileInfo.relative,
        line: 1,
        column: 1,
        rule: "parse-error",
        message: error.message
      }]
    };
  }

  const rawViolations = collectRawViolations(fileInfo.relative, parsed.ast);
  const suppressionState = buildSuppressionState(fileInfo.relative, parsed.comments);
  const suppressionResult = applySuppressions(rawViolations, suppressionState.suppressions);

  return {
    findings: [
      ...suppressionState.invalidSuppressions,
      ...suppressionResult.unusedSuppressions,
      ...suppressionResult.unsuppressed
    ]
  };
}

function parseCliArgs(argv) {
  const paths = [];
  let rootDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--path" && i + 1 < argv.length) {
      paths.push(argv[i + 1]);
      i += 1;
      continue;
    }
    if (token === "--root" && i + 1 < argv.length) {
      rootDir = argv[i + 1];
      i += 1;
    }
  }
  return { paths, rootDir };
}

function runGenericityCheck(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const scanPaths = Array.isArray(options.scanPaths) && options.scanPaths.length > 0
    ? options.scanPaths
    : DEFAULT_SCAN_PATHS;

  const files = collectFileCandidates(rootDir, scanPaths);
  const findings = [];

  for (const fileInfo of files) {
    const analysis = analyzeFile(fileInfo);
    findings.push(...analysis.findings);
  }

  findings.sort((a, b) => {
    if (a.filePath !== b.filePath) {
      return a.filePath.localeCompare(b.filePath);
    }
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    if (a.column !== b.column) {
      return a.column - b.column;
    }
    return a.rule.localeCompare(b.rule);
  });

  return {
    rootDir,
    scannedFileCount: files.length,
    findings,
    ok: findings.length === 0
  };
}

function printResults(result) {
  if (result.ok) {
    process.stdout.write(`Genericity check passed. Scanned ${result.scannedFileCount} file(s).\n`);
    return;
  }

  process.stdout.write("Genericity policy violations:\n");
  for (const finding of result.findings) {
    process.stdout.write(`- ${finding.filePath}:${finding.line}:${finding.column} [${finding.rule}] ${finding.message}\n`);
  }
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const result = runGenericityCheck({ scanPaths: args.paths, rootDir: args.rootDir });
  printResults(result);
  process.exit(result.ok ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = {
  runGenericityCheck,
  isStructuralLiteral,
  regexHasLexicalToken
};
