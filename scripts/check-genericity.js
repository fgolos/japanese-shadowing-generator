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
  "mimeType"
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
  ["exercisekind", "exerciseKind"]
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
  sectionType: new Set(["brief_intro", "progressive_sentences", "brief_outro", "transformation_practice", "vocabulary_practice"]),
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
  acceptRanges: new Set(["bytes"]),
  authorization: new Set(["Bearer"])
};

const STRUCTURAL_LITERAL_ALLOWLIST = new Set([
  "",
  "string",
  "object",
  "number",
  "boolean",
  "undefined",
  "function",
  "symbol",
  "bigint",
  "null",
  "true",
  "false",
  "mock",
  "real",
  "scaffolding",
  "deterministic",
  "azure",
  "production",
  "repair",
  "ok",
  "error",
  "contentSource",
  "practiceFormat",
  "generationMode",
  "episode_type",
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
  "podcast_drill",
  "narrator_en",
  "speaker_male_ja",
  "speaker_female_ja",
  "listen",
  "repeat",
  "shadow",
  "answer",
  "think",
  "sentence",
  "phrase",
  "ja",
  "en",
  "brief_intro",
  "transformation_practice",
  "brief_outro",
  "form_transformation",
  "textbook_exercise_analysis_v1",
  "tense",
  "polarity",
  "meaning",
  "naturalness",
  "sourceFormCorrect",
  "targetFormCorrect",
  "tensePreserved",
  "polarityPreserved",
  "meaningPreserved",
  "naturalJapanese",
  "sourcePromptJa",
  "answerJa",
  "englishMeaning",
  "SECTION_ORDER",
  "source",
  "line",
  "reason",
  "checks",
  "provider",
  "targetDurationSec",
  "learnerLevel",
  "lessonFocus",
  "repetitionIntensity",
  "canonicalEpisodeType",
  "episode_v1",
  "textbook_exercise_drill_real",
  "progressive_grammar_drill_real",
  "podcast_drill_real",
  "textbook_screenshot",
  "manual_grammar_point",
  "free_topic",
  "manual_vocabulary_list",
  "auto",
  "dialogue_practice",
  "progressive_grammar_drill",
  "transformation_drill",
  "vocabulary_drill",
  "common_phrase_drill",
  "word_mastery_drill",
  "contrast_drill",
  "textbook_exercise_drill",
  "shadowing_marathon",
  "RIFF",
  "WAVE",
  "fmt ",
  "data",
  "VALID",
  "MIN",
  "MAX",
  "repairable",
  "introduction",
  "shadowing",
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
  "image/webp",
  "\\",
  "\"",
  "{",
  "}",
  "/",
  "=",
  "?"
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

function extractFieldNames(node) {
  if (!node) {
    return [];
  }

  function resolveFieldName(rawName) {
    if (typeof rawName !== "string") {
      return null;
    }
    const normalized = rawName.toLowerCase().replace(/[^a-z0-9]/gu, "");
    if (!normalized) {
      return null;
    }
    if (NORMALIZED_STRUCTURAL_FIELDS.has(normalized)) {
      return NORMALIZED_STRUCTURAL_FIELDS.get(normalized);
    }
    if (STRUCTURAL_FIELD_ALIASES.has(normalized)) {
      return STRUCTURAL_FIELD_ALIASES.get(normalized);
    }
    if (normalized.endsWith("s")) {
      const singular = normalized.slice(0, -1);
      if (NORMALIZED_STRUCTURAL_FIELDS.has(singular)) {
        return NORMALIZED_STRUCTURAL_FIELDS.get(singular);
      }
      if (STRUCTURAL_FIELD_ALIASES.has(singular)) {
        return STRUCTURAL_FIELD_ALIASES.get(singular);
      }
    }
    return null;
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

function isIdentifierLikeField(fieldName) {
  return /(^id$|id$|_id$|idprefix$|sectionid$|stepid$|segmentid$|requestid$|lessonid$)/iu.test(String(fieldName || ""));
}

function isIdentifierLikeValue(value) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value);
}

function getNodeContextName(node) {
  if (!node) {
    return null;
  }

  if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression") {
    return node.id && node.id.type === "Identifier" ? node.id.name : null;
  }

  if (node.type === "ArrowFunctionExpression") {
    return null;
  }

  if (node.type === "VariableDeclarator") {
    return node.id && node.id.type === "Identifier" ? node.id.name : null;
  }

  if (node.type === "Property") {
    return nodeToKeyString(node.key);
  }

  if (node.type === "MethodDefinition") {
    return nodeToKeyString(node.key);
  }

  if (node.type === "CallExpression") {
    if (node.callee.type === "Identifier") {
      return node.callee.name;
    }
    if (node.callee.type === "MemberExpression") {
      return getMemberMethodName(node.callee);
    }
  }

  return null;
}

function contextNameHints(node, ancestors = []) {
  const names = [];
  const direct = getNodeContextName(node);
  if (direct) {
    names.push(direct);
  }
  for (const ancestor of ancestors || []) {
    const n = getNodeContextName(ancestor);
    if (n) {
      names.push(n);
    }
  }
  return names;
}

function isArchitecturalContext(node, ancestors = [], filePath = "") {
  const names = contextNameHints(node, ancestors).map((name) => String(name || ""));
  if (/(prompt|contract|policy|defaults|settings|adapter|store|index|probe|encoder|ssml|validator|review)/iu.test(String(filePath))) {
    return true;
  }
  return names.some((name) => /(prompt|example|mock|sample|fixture|diagnostic|warning|error|message|header|ssml|schema|constraint|rule|policy|template|builder|analysis|review|provider|voice|locale|codec|format|mime|artifact|range|url|uri|endpoint|contract|constant|default|setting|validator)/iu.test(name));
}

function isLinguisticMarkerLiteral(value) {
  return new Set([
    "たり",
    "といい",
    "たい",
    "丁寧",
    "ます",
    "masu",
    "polite",
    "普通",
    "辞書",
    "plain",
    "casual",
    "PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED"
  ]).has(value);
}

function isCodeLikeField(fieldName) {
  return /(diagnostic|errorcodes?|code|kind|provider|status|event|schema|format|version|type|mode|source|route|path|header|artifact|filename)/iu.test(String(fieldName || ""));
}

function isFreeTextExemptContext(node) {
  const names = extractFieldNames(node).map((name) => String(name || ""));
  return names.some((name) => /(prompt|instruction|message|error|reason|description|title|label|text)/iu.test(name));
}

function isAllowedByFieldContext(value, otherNode) {
  const fieldNames = extractFieldNames(otherNode);
  for (const fieldName of fieldNames) {
    if (isFieldAllowedValue(fieldName, value)) {
      return true;
    }
  }
  return false;
}

function isStructuralLiteral(value, context = {}) {
  if (STRUCTURAL_LITERAL_ALLOWLIST.has(value)) {
    return true;
  }

  if (context.otherNode && isFreeTextExemptContext(context.otherNode)) {
    return true;
  }

  if (isArchitecturalContext(context.otherNode, context.ancestors || [], context.filePath || "")) {
    return true;
  }

  if (context.fieldName && isIdentifierLikeField(context.fieldName) && isIdentifierLikeValue(value)) {
    return true;
  }

  if (context.fieldName && isCodeLikeField(context.fieldName) && isIdentifierLikeValue(value)) {
    return true;
  }

  if (context.otherNode && isAllowedByFieldContext(value, context.otherNode)) {
    return true;
  }

  if (context.fieldName && isFieldAllowedValue(context.fieldName, value)) {
    return true;
  }

  return false;
}

function isCollectionCandidateString(value) {
  if (typeof value !== "string") {
    return false;
  }
  if (value.length === 0) {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (trimmed.length > 64) {
    return false;
  }
  // Focus collection checks on lexical labels (1-3 words, Latin letters) to avoid protocol/options noise.
  if (!/^[a-z]+(?:[ -][a-z]+){0,2}$/u.test(trimmed)) {
    return false;
  }
  return true;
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

  function resolveInitializer(node) {
    const resolvedString = getStaticString(node);
    if (resolvedString !== null) {
      return { kind: "string", value: resolvedString };
    }

    if (node && node.type === "Literal" && node.regex) {
      return { kind: "regex", value: { pattern: node.regex.pattern, flags: node.regex.flags || "" } };
    }

    if (node && node.type === "ArrayExpression") {
      const values = [];
      for (const element of node.elements) {
        const s = getStaticString(element);
        if (s === null) {
          return null;
        }
        values.push(s);
      }
      return { kind: "array", value: values };
    }

    if (node && node.type === "ObjectExpression") {
      const entries = [];
      for (const property of node.properties) {
        if (!property || property.type !== "Property") {
          return null;
        }
        const key = nodeToKeyString(property.key);
        if (typeof key !== "string") {
          return null;
        }
        const value = getStaticString(property.value);
        if (value === null) {
          return null;
        }
        entries.push({ key, value });
      }
      return { kind: "object", value: entries };
    }

    if (node && node.type === "NewExpression" && node.callee && node.callee.type === "Identifier" && node.callee.name === "RegExp") {
      const pattern = getStaticString(node.arguments[0]);
      if (pattern === null) {
        return null;
      }
      const flags = getStaticString(node.arguments[1]) || "";
      return { kind: "regex", value: { pattern, flags } };
    }

    return null;
  }

  walk.simple(ast, {
    VariableDeclaration(node) {
      if (node.kind !== "const") {
        return;
      }
      for (const declaration of node.declarations) {
        if (!declaration.id || declaration.id.type !== "Identifier" || !declaration.init) {
          continue;
        }
        const resolved = resolveInitializer(declaration.init);
        if (resolved) {
          bindings.set(declaration.id.name, resolved);
        }
      }
    }
  });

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

function analyzeCollections(filePath, node, violations, constBindings, options = {}) {
  const checkObjectKeys = Boolean(options.checkObjectKeys);
  const contextNode = options.contextNode || null;
  const fieldName = options.fieldName || null;
  const ancestors = options.ancestors || [];
  if (!node) {
    return;
  }

  if (isArchitecturalContext(contextNode, ancestors, filePath)) {
    return;
  }

  if (node.type === "Identifier") {
    const resolvedArray = resolveStaticArrayStrings(node, constBindings);
    if (resolvedArray) {
      for (const value of resolvedArray) {
        if (isCollectionCandidateString(value) && !isStructuralLiteral(value, { otherNode: contextNode, fieldName, ancestors, filePath })) {
          addViolation(violations, filePath, node, "lexical-collection-array", `Array contains lexical literal ${JSON.stringify(value)}.`);
        }
      }
      return;
    }

    const resolvedObject = resolveStaticObjectEntries(node, constBindings);
    if (resolvedObject) {
      for (const entry of resolvedObject) {
        if (!isStructuralLiteral(entry.key, { otherNode: contextNode, fieldName, ancestors, filePath })) {
          addViolation(violations, filePath, node, "lexical-collection-object", `Object key contains lexical literal ${JSON.stringify(entry.key)}.`);
        }
        if (
          isCollectionCandidateString(entry.value)
          && !isStructuralLiteral(entry.value, { fieldName: entry.key, otherNode: contextNode, ancestors, filePath })
        ) {
          addViolation(violations, filePath, node, "lexical-collection-object", `Object value contains lexical literal ${JSON.stringify(entry.value)}.`);
        }
      }
    }
    return;
  }

  if (node.type === "ArrayExpression") {
    const contextField = extractFieldNames(contextNode).find((name) => STRUCTURAL_FIELD_NAMES.has(name)) || fieldName || null;
    for (const element of node.elements) {
      const value = resolveStaticString(element, constBindings);
      if (isCollectionCandidateString(value) && !isStructuralLiteral(value, { otherNode: contextNode, fieldName: contextField, ancestors, filePath })) {
        addViolation(violations, filePath, element, "lexical-collection-array", `Array contains lexical literal ${JSON.stringify(value)}.`);
      }
    }
    return;
  }

  if (node.type === "ObjectExpression") {
    for (const property of node.properties) {
      if (property.type !== "Property") {
        continue;
      }

      if (checkObjectKeys) {
        const keyValue = nodeToKeyString(property.key);
        const isQuotedKey = property.key && property.key.type === "Literal";
        const isUpperIdentifierKey = property.key && property.key.type === "Identifier" && /^[A-Z][A-Za-z0-9_-]*$/u.test(property.key.name);
        const isAllCapsConstant = property.key
          && property.key.type === "Identifier"
          && /^[A-Z0-9_]+$/u.test(property.key.name)
          && (property.key.name.includes("_") || property.key.name.length > 8);
        const hasProtocolPunctuation = typeof keyValue === "string" && /[:;\-/]/u.test(keyValue);
        if (
          typeof keyValue === "string"
          && (isQuotedKey || isUpperIdentifierKey)
          && !isAllCapsConstant
          && !hasProtocolPunctuation
          && !isStructuralLiteral(keyValue, { otherNode: contextNode, fieldName, ancestors, filePath })
        ) {
          addViolation(violations, filePath, property.key, "lexical-collection-object", `Object key contains lexical literal ${JSON.stringify(keyValue)}.`);
        }
      }

      const valueString = resolveStaticString(property.value, constBindings);
      const propertyFieldName = typeof nodeToKeyString(property.key) === "string" ? nodeToKeyString(property.key) : null;
      if (
        isCollectionCandidateString(valueString)
        && !isStructuralLiteral(valueString, { otherNode: contextNode, fieldName: propertyFieldName, ancestors, filePath })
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

    for (const value of resolvedArray) {
      if (isCollectionCandidateString(value) && !isStructuralLiteral(value, { otherNode: contextNode, fieldName, ancestors, filePath })) {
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
          const linguisticNames = contextNameHints(node.callee.object, ancestors).join(" ");
          const isLinguisticContext = /(grammar|form|speech|level|target|progressive|textbook|sentence|policy|predicate|signature|wish)/iu.test(linguisticNames);
          const allowLinguisticMarker = literalArg !== null && isLinguisticMarkerLiteral(literalArg) && isLinguisticContext;
          if (literalArg !== null && !allowLinguisticMarker && !isStructuralLiteral(literalArg, { otherNode: node.callee.object, ancestors, filePath })) {
            pushUnique(arg, "lexical-string-method", `${method}() uses lexical literal ${JSON.stringify(literalArg)}.`);
          }

          const argRegex = getRegexFromNode(arg, constBindings);
          if (argRegex) {
            const lexicalToken = regexHasLexicalToken(argRegex.pattern);
            if (lexicalToken && !isArchitecturalContext(arg, ancestors, filePath)) {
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
          if (lexicalToken && !isArchitecturalContext(node.callee.object, ancestors, filePath)) {
            pushUnique(node.callee.object, "lexical-regex-test", `Regex test uses lexical token ${JSON.stringify(lexicalToken)} from /${receiverRegex.pattern}/${receiverRegex.flags}.`);
          }
        }
      }

      if (node.callee && node.callee.type === "Identifier" && node.callee.name === "RegExp") {
        const regex = getRegexFromNode(node, constBindings);
        if (regex) {
          const lexicalToken = regexHasLexicalToken(regex.pattern);
          if (lexicalToken && !isArchitecturalContext(node, ancestors, filePath)) {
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
          ancestors
        });
      }

      for (const argNode of node.arguments) {
        if (argNode && (argNode.type === "ArrayExpression" || argNode.type === "ObjectExpression")) {
          analyzeCollections(filePath, argNode, violations, constBindings, {
            checkObjectKeys: argNode.type === "ObjectExpression",
            contextNode: node.callee,
            fieldName: null,
            ancestors
          });
        }
      }
    },

    Literal(node, _state, ancestors) {
      if (!node.regex) {
        return;
      }
      const lexicalToken = regexHasLexicalToken(node.regex.pattern || "");
      if (lexicalToken && !isArchitecturalContext(node, ancestors, filePath)) {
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
          if (lexicalToken && !isArchitecturalContext(node, ancestors, filePath)) {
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
          ancestors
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
        ancestors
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
        ancestors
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
          ancestors: [node]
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
          ancestors: [node]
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
    const selected = sameLine || previousLine;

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
      message: "Suppression does not match any violation on its line or the immediately following line."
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
