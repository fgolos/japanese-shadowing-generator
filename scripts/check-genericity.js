"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_SCAN_PATHS = ["server/generation", "server/index.js"];
const ALLOWED_EXTENSIONS = new Set([".js", ".cjs", ".mjs"]);
const EXCLUDED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "runtime",
  "docs",
  "manual-tests",
  "prototype",
  "tests"
]);
const SUPPRESSION_PREFIX = "genericity-check: allow";
const VALID_SUPPRESSION_PATTERN = /genericity-check:\s*allow\s*--\s*(\S.*)$/;
const TYPEOF_AND_PROTOCOL_ALLOWLIST = new Set([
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
  "audio",
  "data",
  "fmt",
  "fm",
  "aborterror",
  "listen",
  "repeat",
  "shadow",
  "answer",
  "think",
  "phrase",
  "sentence",
  "valid",
  "invalid",
  "production",
  "repair",
  "polite",
  "plain",
  "casual",
  "masu",
  "targetdurationsec",
  "learnerlevel",
  "lessonfocus",
  "repetitionintensity",
  "generationmode",
  "contentsource",
  "practiceformat",
  "canonicalepisodetype",
  "scaffolding",
  "checks",
  "provider",
  "reason"
]);

function normalizePath(filePath) {
  return filePath.split(path.sep).join("/");
}

function isPromptExamplePath(relativePath) {
  const normalized = relativePath.toLowerCase();
  if (normalized.includes("prompt") && normalized.includes("example")) {
    return true;
  }
  if (normalized.includes("fixtures/") && normalized.includes("prompt")) {
    return true;
  }
  return false;
}

function shouldIgnoreDirectory(dirName) {
  return EXCLUDED_DIRECTORIES.has(dirName);
}

function shouldScanFile(absolutePath, relativePath) {
  if (!ALLOWED_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) {
    return false;
  }

  const normalized = normalizePath(relativePath).toLowerCase();
  if (
    normalized.startsWith("tests/")
    || normalized.startsWith("docs/")
    || normalized.startsWith("manual-tests/")
    || normalized.startsWith("prototype/")
    || normalized.startsWith("runtime/")
  ) {
    return false;
  }

  if (normalized.endsWith(".d.js")) {
    return false;
  }

  if (isPromptExamplePath(normalized)) {
    return false;
  }

  return true;
}

function collectFileCandidates(rootDir, inputPaths) {
  const candidates = [];

  function walk(targetPath) {
    const stats = fs.statSync(targetPath);
    if (stats.isFile()) {
      const rel = normalizePath(path.relative(rootDir, targetPath));
      if (shouldScanFile(targetPath, rel)) {
        candidates.push({ absolute: targetPath, relative: rel });
      }
      return;
    }

    const entries = fs.readdirSync(targetPath, { withFileTypes: true });
    for (const entry of entries) {
      const child = path.join(targetPath, entry.name);
      if (entry.isDirectory()) {
        if (shouldIgnoreDirectory(entry.name)) {
          continue;
        }
        walk(child);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const rel = normalizePath(path.relative(rootDir, child));
      if (shouldScanFile(child, rel)) {
        candidates.push({ absolute: child, relative: rel });
      }
    }
  }

  for (const value of inputPaths) {
    const resolved = path.resolve(rootDir, value);
    if (!fs.existsSync(resolved)) {
      continue;
    }
    walk(resolved);
  }

  return candidates;
}

function lineColumnFromIndex(content, index) {
  const head = content.slice(0, index);
  const lines = head.split("\n");
  return {
    line: lines.length,
    column: lines[lines.length - 1].length + 1
  };
}

function readLines(content) {
  return content.split(/\r?\n/);
}

function isLexicalLiteral(value) {
  const literal = String(value || "").trim();
  if (!literal) {
    return false;
  }

  if (literal.length < 3) {
    return false;
  }

  const lower = literal.toLowerCase();
  if (TYPEOF_AND_PROTOCOL_ALLOWLIST.has(lower)) {
    return false;
  }

  if (/[a-z][A-Z]/.test(literal)) {
    return false;
  }

  if (/error$/i.test(literal)) {
    return false;
  }

  // Structural constants usually carry protocol punctuation or separators.
  if (/[\/_:.\d]/.test(literal)) {
    return false;
  }

  if (/^[A-Z][A-Z\d-]*$/.test(literal)) {
    return false;
  }

  if (!/^[\p{L}\s'-]+$/u.test(literal)) {
    return false;
  }

  return true;
}

function suppressionState(lineText) {
  if (!lineText.includes(SUPPRESSION_PREFIX)) {
    return { hasSuppression: false, valid: false };
  }
  const match = lineText.match(VALID_SUPPRESSION_PATTERN);
  return {
    hasSuppression: true,
    valid: Boolean(match),
    reason: match ? match[1].trim() : ""
  };
}

function maybePushViolation(violations, lineText, violation) {
  const suppression = suppressionState(lineText);
  if (suppression.hasSuppression && suppression.valid) {
    return;
  }
  violations.push(violation);
}

function collectInvalidSuppressions(lines, relativePath) {
  const invalid = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (!raw.includes(SUPPRESSION_PREFIX)) {
      continue;
    }
    const state = suppressionState(raw);
    if (!state.valid || !state.reason) {
      invalid.push({
        filePath: relativePath,
        line: i + 1,
        column: raw.indexOf(SUPPRESSION_PREFIX) + 1,
        message: "Suppression requires a non-empty reason after '--'."
      });
    }
  }
  return invalid;
}

function collectEqualityViolations(content, lines, relativePath) {
  const violations = [];
  const rightSidePattern = /(===|!==|==|!=)\s*(["'`])((?:\\.|(?!\2).)*)\2/g;
  const leftSidePattern = /(["'`])((?:\\.|(?!\1).)*)\1\s*(===|!==|==|!=)/g;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const lineText = lines[lineIndex];

    let match = rightSidePattern.exec(lineText);
    while (match) {
      const literal = match[3];
      if (isLexicalLiteral(literal)) {
        maybePushViolation(violations, lineText, {
          filePath: relativePath,
          line: lineIndex + 1,
          column: match.index + 1,
          rule: "lexical-equality",
          message: `Literal lexical comparison uses '${literal}'.`
        });
      }
      match = rightSidePattern.exec(lineText);
    }

    match = leftSidePattern.exec(lineText);
    while (match) {
      const literal = match[2];
      if (isLexicalLiteral(literal)) {
        maybePushViolation(violations, lineText, {
          filePath: relativePath,
          line: lineIndex + 1,
          column: match.index + 1,
          rule: "lexical-equality",
          message: `Literal lexical comparison uses '${literal}'.`
        });
      }
      match = leftSidePattern.exec(lineText);
    }
  }

  return violations;
}

function collectStringMethodViolations(lines, relativePath) {
  const violations = [];
  const pattern = /\.(includes|startsWith|endsWith)\(\s*(["'`])((?:\\.|(?!\2).)*)\2\s*\)/g;
  const lexicalContextPattern = /(topic|vocab|vocabulary|term|keyword|word|phrase|glossary|lexical|lemma)/i;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const lineText = lines[lineIndex];
    let match = pattern.exec(lineText);
    while (match) {
      const method = match[1];
      const literal = match[3];
      if (isLexicalLiteral(literal) && lexicalContextPattern.test(lineText)) {
        maybePushViolation(violations, lineText, {
          filePath: relativePath,
          line: lineIndex + 1,
          column: match.index + 1,
          rule: "lexical-string-method",
          message: `Literal '${literal}' passed to ${method}().`
        });
      }
      match = pattern.exec(lineText);
    }
  }

  return violations;
}

function collectSwitchViolations(lines, relativePath) {
  const violations = [];
  const pattern = /^\s*case\s+(["'`])((?:\\.|(?!\1).)*)\1\s*:/;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const lineText = lines[lineIndex];
    const match = pattern.exec(lineText);
    if (!match) {
      continue;
    }
    const literal = match[2];
    if (!isLexicalLiteral(literal)) {
      continue;
    }
    maybePushViolation(violations, lineText, {
      filePath: relativePath,
      line: lineIndex + 1,
      column: match.index + 1,
      rule: "lexical-switch-case",
      message: `Switch case uses lexical literal '${literal}'.`
    });
  }

  return violations;
}

function extractQuotedLiterals(block) {
  const values = [];
  const pattern = /(["'`])((?:\\.|(?!\1).)*)\1/g;
  let match = pattern.exec(block);
  while (match) {
    values.push(match[2]);
    match = pattern.exec(block);
  }
  return values;
}

function collectCollectionViolations(content, lines, relativePath) {
  const violations = [];

  const setPattern = /new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)/g;
  let match = setPattern.exec(content);
  while (match) {
    const literals = extractQuotedLiterals(match[1]);
    const lexical = literals.find(isLexicalLiteral);
    if (lexical) {
      const pos = lineColumnFromIndex(content, match.index);
      const lineText = lines[pos.line - 1] || "";
      maybePushViolation(violations, lineText, {
        filePath: relativePath,
        line: pos.line,
        column: pos.column,
        rule: "lexical-hardcoded-set",
        message: `Set initializer contains lexical literal '${lexical}'.`
      });
    }
    match = setPattern.exec(content);
  }

  const mapPattern = /new\s+Map\s*\(\s*\[([\s\S]*?)\]\s*\)/g;
  match = mapPattern.exec(content);
  while (match) {
    const literals = extractQuotedLiterals(match[1]);
    const lexical = literals.find(isLexicalLiteral);
    if (lexical) {
      const pos = lineColumnFromIndex(content, match.index);
      const lineText = lines[pos.line - 1] || "";
      maybePushViolation(violations, lineText, {
        filePath: relativePath,
        line: pos.line,
        column: pos.column,
        rule: "lexical-hardcoded-map",
        message: `Map initializer contains lexical literal '${lexical}'.`
      });
    }
    match = mapPattern.exec(content);
  }

  const arrayPattern = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\[([\s\S]*?)\]/g;
  match = arrayPattern.exec(content);
  while (match) {
    const variable = match[1];
    if (!/(topic|vocab|vocabulary|term|keyword|word|phrase|lex|lookup|map|dictionary|dict|glossary)/i.test(variable)) {
      match = arrayPattern.exec(content);
      continue;
    }
    const literals = extractQuotedLiterals(match[2]);
    const lexical = literals.find(isLexicalLiteral);
    if (lexical) {
      const pos = lineColumnFromIndex(content, match.index);
      const lineText = lines[pos.line - 1] || "";
      maybePushViolation(violations, lineText, {
        filePath: relativePath,
        line: pos.line,
        column: pos.column,
        rule: "lexical-hardcoded-array",
        message: `Array '${variable}' contains lexical literal '${lexical}'.`
      });
    }
    match = arrayPattern.exec(content);
  }

  const objectPattern = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\{([\s\S]*?)\}\s*;/g;
  match = objectPattern.exec(content);
  while (match) {
    const variable = match[1];
    if (!/(lookup|map|dictionary|dict|index|vocab|vocabulary|topic|term|keyword|glossary)/i.test(variable)) {
      match = objectPattern.exec(content);
      continue;
    }

    const body = match[2];
    const literals = extractQuotedLiterals(body);
    const identifierKeyPattern = /^\s*([A-Za-z][A-Za-z0-9]*)\s*:/gm;
    let idKey = identifierKeyPattern.exec(body);
    while (idKey) {
      literals.push(idKey[1]);
      idKey = identifierKeyPattern.exec(body);
    }

    const lexical = literals.find(isLexicalLiteral);
    if (lexical) {
      const pos = lineColumnFromIndex(content, match.index);
      const lineText = lines[pos.line - 1] || "";
      maybePushViolation(violations, lineText, {
        filePath: relativePath,
        line: pos.line,
        column: pos.column,
        rule: "lexical-hardcoded-object",
        message: `Lookup object '${variable}' contains lexical literal '${lexical}'.`
      });
    }

    match = objectPattern.exec(content);
  }

  return violations;
}

function regexContainsLexicalBranch(regexBody) {
  if (!regexBody || regexBody.includes("\\p{")) {
    return false;
  }

  const tokens = regexBody.split(/[^A-Za-z]+/).filter((token) => token.length >= 3);
  if (tokens.length < 1) {
    return false;
  }

  if (/\b(topic|vocab|vocabulary|grammar|phrase|word)\b/i.test(regexBody)) {
    return true;
  }

  const alphaAlternation = /\b[a-z]{3,}\|[a-z]{3,}\b/i;
  return alphaAlternation.test(regexBody) && tokens.length >= 2;
}

function collectRegexBranchViolations(lines, relativePath) {
  const violations = [];
  const regexLiteralPattern = /\/((?:\\.|[^/])+?)\/[dgimsuvy]*/g;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const lineText = lines[lineIndex];
    if (!/(if\s*\(|else\s+if\s*\(|switch\s*\(|case\s+)/.test(lineText)) {
      continue;
    }

    let match = regexLiteralPattern.exec(lineText);
    while (match) {
      const regexBody = match[1];
      if (regexContainsLexicalBranch(regexBody)) {
        maybePushViolation(violations, lineText, {
          filePath: relativePath,
          line: lineIndex + 1,
          column: match.index + 1,
          rule: "lexical-regex-branch",
          message: `Regex branch appears topic/vocabulary specific: /${regexBody}/`
        });
      }
      match = regexLiteralPattern.exec(lineText);
    }
  }

  return violations;
}

function analyzeFile(fileInfo) {
  const content = fs.readFileSync(fileInfo.absolute, "utf8");
  const lines = readLines(content);

  const invalidSuppressions = collectInvalidSuppressions(lines, fileInfo.relative);
  const violations = [
    ...collectEqualityViolations(content, lines, fileInfo.relative),
    ...collectStringMethodViolations(lines, fileInfo.relative),
    ...collectSwitchViolations(lines, fileInfo.relative),
    ...collectCollectionViolations(content, lines, fileInfo.relative),
    ...collectRegexBranchViolations(lines, fileInfo.relative)
  ];

  return { invalidSuppressions, violations };
}

function runGenericityCheck(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const scanPaths = Array.isArray(options.scanPaths) && options.scanPaths.length > 0
    ? options.scanPaths
    : DEFAULT_SCAN_PATHS;

  const files = collectFileCandidates(rootDir, scanPaths);
  const violations = [];
  const invalidSuppressions = [];

  for (const fileInfo of files) {
    const result = analyzeFile(fileInfo);
    violations.push(...result.violations);
    invalidSuppressions.push(...result.invalidSuppressions);
  }

  return {
    rootDir,
    scannedFileCount: files.length,
    violations,
    invalidSuppressions,
    ok: violations.length === 0 && invalidSuppressions.length === 0
  };
}

function parseCliArgs(argv) {
  const paths = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--path" && i + 1 < argv.length) {
      paths.push(argv[i + 1]);
      i += 1;
    }
  }
  return { paths };
}

function printResults(result) {
  if (result.ok) {
    process.stdout.write(`Genericity check passed. Scanned ${result.scannedFileCount} file(s).\n`);
    return;
  }

  if (result.invalidSuppressions.length > 0) {
    process.stdout.write("Invalid genericity suppression comments:\n");
    for (const item of result.invalidSuppressions) {
      process.stdout.write(`- ${item.filePath}:${item.line}:${item.column} ${item.message}\n`);
    }
  }

  if (result.violations.length > 0) {
    process.stdout.write("Genericity policy violations:\n");
    for (const item of result.violations) {
      process.stdout.write(`- ${item.filePath}:${item.line}:${item.column} [${item.rule}] ${item.message}\n`);
    }
  }
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const result = runGenericityCheck({ scanPaths: args.paths });
  printResults(result);
  process.exit(result.ok ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = {
  runGenericityCheck,
  isLexicalLiteral
};
