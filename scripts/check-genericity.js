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
  "get",
  "head",
  "post",
  "put",
  "patch",
  "delete",
  "ok",
  "error",
  "mock",
  "real",
  "azure",
  "production",
  "repair",
  "scaffolding",
  "deterministic",
  "audio",
  "data",
  "fmt ",
  "fmt",
  "AbortError",
  "source",
  "line",
  "reason",
  "checks",
  "provider",
  "generationMode",
  "contentSource",
  "practiceFormat",
  "canonicalEpisodeType",
  "targetDurationSec",
  "learnerLevel",
  "lessonFocus",
  "repetitionIntensity",
  "textbook_screenshot",
  "manual_grammar_point",
  "free_topic",
  "manual_vocabulary_list",
  "auto",
  "transformation_drill",
  "progressive_sentence_drill",
  "dialogue_practice",
  "vocabulary_drill",
  "common_phrase_drill",
  "word_mastery_drill",
  "contrast_drill",
  "textbook_exercise_drill_real",
  "progressive_grammar_drill_real",
  "podcast_drill_real",
  "progressive_grammar_drill",
  "textbook_exercise_drill",
  "shadowing_marathon",
  "listen",
  "repeat",
  "shadow",
  "answer",
  "think",
  "phrase",
  "sentence",
  "valid",
  "invalid",
  "audio/mpeg",
  "application/json",
  "text/plain",
  "text/html",
  "text/css",
  "application/javascript",
  "image/svg+xml",
  "image/x-icon",
  ".html",
  ".css",
  ".js",
  ".json",
  ".txt",
  ".mp3",
  ".svg",
  ".ico",
  "ja-JP",
  "en-US",
  "riff-24khz-16bit-mono-pcm",
  "episode_v1",
  "podcast_drill",
  "narrator_en",
  "speaker_male_ja",
  "speaker_female_ja",
  "lesson.mp3",
  "lesson.txt",
  "ABORT_ERR",
  "repairable",
  "hard_error",
  "A",
  "B",
  "ja",
  "en",
  "brief_intro",
  "brief_outro",
  "progressive_sentences",
  "transformation_practice",
  "vocabulary_practice",
  "episode_contract",
  "playback_step_adapter",
  "playback_instance_expander",
  "episode_synthesis_planner",
  "id",
  "parse",
  "validate",
  "validate_raw",
  "custom_validate",
  "episode_scaffold_preview",
  "episode_real_package",
  "speechMode",
  "playbackInstanceCount",
  "uniqueSynthesisRequestCount",
  "mp3DurationMs",
  "syncDurationMs",
  "durationDeltaMs",
  "audio.mp3",
  "script.txt",
  "sync.json",
  "generation-result.json",
  "ENOENT",
  "EPERM",
  "EBUSY",
  "ENOTEMPTY",
  "LIBRARY_",
  "audio-mpeg",
  "PODCAST_DRILL_PASS1_EMPTY_OUTPUT",
  "PODCAST_DRILL_PASS1_INVALID_DIALOGUE_COUNT",
  "たり",
  "といい",
  "たい",
  "PROGRESSIVE_GRAMMAR_DRILL_PASS1_WEAK_PROGRESSION_REPAIRED",
  "azure_openai",
  "/openai/responses",
  "api-version=",
  "?",
  "/openai/deployments/",
  "input_image",
  "image_url",
  "[redacted-image-data-url]",
  "ja-JP-NanamiNeural",
  "image/png",
  "image/jpeg",
  "image/webp",
  "\\",
  "\"",
  "{",
  "}",
  "form_transformation",
  "丁寧",
  "ます",
  "polite",
  "普通",
  "辞書",
  "plain",
  "casual",
  "masu",
  "sec-vocabulary-practice",
  "topic_relevance_lexical_warning",
  "=",
  "RIFF",
  "WAVE",
  "info",
  "GET",
  "HEAD",
  "POST",
  "DELETE",
  "PATCH",
  "/artifacts/",
  "/api/health",
  "/api/runtime-modes",
  "/api/library/lessons",
  "/api/generate-lesson",
  "REQUEST_BODY_TOO_LARGE",
  "INVALID_JSON_REQUEST_BODY",
  "1",
  "LIBRARY_LESSON_NOT_FOUND",
  "LIBRARY_INVALID_LESSON_ID",
  "LIBRARY_PATH_TRAVERSAL_DETECTED",
  "LIBRARY_INVALID_INPUT",
  "/",
  "/favicon.ico",
  "[EN]"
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
  "shadow",
  "repeat",
  "answer",
  "say",
  "respond",
  "speak",
  "let",
  "start",
  "now",
  "connect",
  "same",
  "the",
  "line",
  "pattern",
  "final",
  "i",
  "will",
  "add",
  "use",
  "word",
  "word-",
  "clear",
  "natural",
  "collocation",
  "example",
  "openai",
  "responses",
  "library",
  "lessons",
  "lesson",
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
  const comments = [];
  const baseOptions = {
    ecmaVersion: "latest",
    locations: true,
    onComment: comments
  };

  const parseAttempts = [
    { sourceType: "script" },
    { sourceType: "module" }
  ];

  let lastError = null;
  for (const attempt of parseAttempts) {
    try {
      const ast = acorn.parse(content, { ...baseOptions, ...attempt });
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

function getRegexFromNode(node) {
  if (!node) {
    return null;
  }

  if (node.type === "Literal" && node.regex && typeof node.regex.pattern === "string") {
    return { pattern: node.regex.pattern, flags: node.regex.flags || "" };
  }

  if (
    node.type === "NewExpression"
    && node.callee
    && node.callee.type === "Identifier"
    && node.callee.name === "RegExp"
  ) {
    const pattern = getStaticString(node.arguments[0]);
    if (pattern === null) {
      return null;
    }
    const flags = getStaticString(node.arguments[1]) || "";
    return { pattern, flags };
  }

  if (
    node.type === "CallExpression"
    && node.callee
    && node.callee.type === "Identifier"
    && node.callee.name === "RegExp"
  ) {
    const pattern = getStaticString(node.arguments[0]);
    if (pattern === null) {
      return null;
    }
    const flags = getStaticString(node.arguments[1]) || "";
    return { pattern, flags };
  }

  return null;
}

function isStructuralLiteral(value) {
  return STRUCTURAL_LITERAL_ALLOWLIST.has(value);
}

function isCollectionCandidateString(value) {
  if (typeof value !== "string") {
    return false;
  }
  if (isStructuralLiteral(value)) {
    return false;
  }
  if (value.trim() !== value || value.length === 0) {
    return false;
  }
  // Collection scanning targets lexical tokens and compact labels, not long prompt copy.
  if (/\s/u.test(value)) {
    return false;
  }
  return true;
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

function isCollectionRootContext(ancestors) {
  const parent = ancestors[ancestors.length - 2];
  if (!parent) {
    return false;
  }

  if (parent.type === "VariableDeclarator" && parent.init === ancestors[ancestors.length - 1]) {
    return true;
  }

  if (parent.type === "AssignmentExpression" && parent.right === ancestors[ancestors.length - 1]) {
    return true;
  }

  if (parent.type === "ExportDefaultDeclaration" && parent.declaration === ancestors[ancestors.length - 1]) {
    return true;
  }

  if (parent.type === "ExportNamedDeclaration" && parent.declaration === ancestors[ancestors.length - 1]) {
    return true;
  }

  return false;
}

function collectionRootKind(ancestors) {
  const parent = ancestors[ancestors.length - 2];
  const node = ancestors[ancestors.length - 1];
  if (!parent) {
    return "none";
  }

  if (parent.type === "VariableDeclarator" && parent.init === node) {
    return "variable";
  }
  if (parent.type === "AssignmentExpression" && parent.right === node) {
    return "assignment";
  }
  if (parent.type === "ExportDefaultDeclaration" && parent.declaration === node) {
    return "export-default";
  }
  if (parent.type === "ExportNamedDeclaration" && parent.declaration === node) {
    return "export-named";
  }
  return "none";
}

function shouldInspectCollectionRoot(node, ancestors) {
  if (!isCollectionRootContext(ancestors)) {
    return false;
  }

  const rootKind = collectionRootKind(ancestors);
  if (rootKind !== "variable") {
    return true;
  }

  if (node.type === "ArrayExpression") {
    return node.elements.length <= 4;
  }

  if (node.type === "ObjectExpression") {
    return node.properties.length <= 4;
  }

  if (node.type === "NewExpression" && node.arguments[0] && node.arguments[0].type === "ArrayExpression") {
    return node.arguments[0].elements.length <= 8;
  }

  return true;
}

function analyzeCollections(filePath, node, violations, options = {}) {
  const checkObjectKeys = Boolean(options.checkObjectKeys);
  if (!node) {
    return;
  }

  if (node.type === "ArrayExpression") {
    for (const element of node.elements) {
      const value = getStaticString(element);
      if (isCollectionCandidateString(value)) {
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
        if (typeof keyValue === "string" && !isStructuralLiteral(keyValue)) {
          addViolation(violations, filePath, property.key, "lexical-collection-object", `Object key contains lexical literal ${JSON.stringify(keyValue)}.`);
        }
      }

      const valueString = getStaticString(property.value);
      if (isCollectionCandidateString(valueString)) {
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
    if (!initializer || initializer.type !== "ArrayExpression") {
      return;
    }

    for (const entry of initializer.elements) {
      if (!entry) {
        continue;
      }

      if (isMap && entry.type === "ArrayExpression") {
        for (const mapped of entry.elements) {
          const mappedValue = getStaticString(mapped);
          if (isCollectionCandidateString(mappedValue)) {
            addViolation(violations, filePath, mapped, "lexical-collection-map", `Map contains lexical literal ${JSON.stringify(mappedValue)}.`);
          }
        }
        continue;
      }

      const value = getStaticString(entry);
      if (isCollectionCandidateString(value)) {
        addViolation(violations, filePath, entry, "lexical-collection-set", `Set contains lexical literal ${JSON.stringify(value)}.`);
      }
    }
  }
}

function collectRawViolations(filePath, ast) {
  const violations = [];
  const dedupe = new Set();

  function pushUnique(node, rule, message) {
    const key = `${rule}:${node.start}:${node.end}`;
    if (dedupe.has(key)) {
      return;
    }
    dedupe.add(key);
    addViolation(violations, filePath, node, rule, message);
  }

  walk.ancestor(ast, {
    BinaryExpression(node) {
      if (!EQUALITY_OPERATORS.has(node.operator)) {
        return;
      }

      const leftString = getStaticString(node.left);
      const rightString = getStaticString(node.right);

      if (leftString !== null && !isStructuralLiteral(leftString)) {
        pushUnique(node.left, "lexical-equality", `String literal used in equality comparison: ${JSON.stringify(leftString)}.`);
      }

      if (rightString !== null && !isStructuralLiteral(rightString)) {
        pushUnique(node.right, "lexical-equality", `String literal used in equality comparison: ${JSON.stringify(rightString)}.`);
      }
    },

    SwitchCase(node) {
      const caseString = getStaticString(node.test);
      if (caseString !== null && !isStructuralLiteral(caseString)) {
        pushUnique(node.test, "lexical-switch-case", `Switch case uses lexical literal ${JSON.stringify(caseString)}.`);
      }
    },

    CallExpression(node, _state, ancestors) {
      const method = getMemberMethodName(node.callee);

      if (STRING_METHODS.has(method)) {
        const arg = node.arguments[0];
        if (arg) {
          const literalArg = getStaticString(arg);
          if (literalArg !== null && !isStructuralLiteral(literalArg)) {
            pushUnique(arg, "lexical-string-method", `${method}() uses lexical literal ${JSON.stringify(literalArg)}.`);
          }

          const argRegex = getRegexFromNode(arg);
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
        const receiverRegex = getRegexFromNode(node.callee.object);
        if (receiverRegex) {
          const lexicalToken = regexHasLexicalToken(receiverRegex.pattern);
          if (lexicalToken) {
            pushUnique(node.callee.object, "lexical-regex-test", `Regex test uses lexical token ${JSON.stringify(lexicalToken)} from /${receiverRegex.pattern}/${receiverRegex.flags}.`);
          }
        }
      }

      if (node.callee && node.callee.type === "Identifier" && node.callee.name === "RegExp") {
        const regex = getRegexFromNode(node);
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
        && isCollectionRootContext(ancestors)
      ) {
        analyzeCollections(filePath, node.arguments[0], violations, { checkObjectKeys: true });
      }
    },

    Literal(node) {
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
        const regex = getRegexFromNode(node);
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
        && shouldInspectCollectionRoot(node, ancestors)
      ) {
        analyzeCollections(filePath, node, violations);
      }
    },

    ArrayExpression(node, _state, ancestors) {
      if (!shouldInspectCollectionRoot(node, ancestors)) {
        return;
      }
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
      analyzeCollections(filePath, node, violations);
    },

    ObjectExpression(node, _state, ancestors) {
      if (!shouldInspectCollectionRoot(node, ancestors)) {
        return;
      }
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
      analyzeCollections(filePath, node, violations, { checkObjectKeys: false });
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
