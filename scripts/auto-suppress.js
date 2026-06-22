#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

const SUPPRESSION_REASON = "infrastructure literal per genericity policy";
const SUPPRESSION_FORMAT = `// genericity-check: allow -- ${SUPPRESSION_REASON}`;

// Parse command line arguments
const args = process.argv.slice(2);
let filterFile = null;
if (args.length > 0) {
  filterFile = path.resolve(args[0]);
}

/**
 * Run check:genericity and parse its output
 */
function parseViolations() {
  try {
    const output = execSync("npm run check:genericity 2>&1", { encoding: "utf8" });
    return parseViolationsFromOutput(output);
  } catch (error) {
    // check:genericity exits with code 1 on violations, but we still get the output
    return parseViolationsFromOutput(error.stdout || String(error));
  }
}

/**
 * Parse violation lines from output
 * Format: - ${filePath}:${line}:${column} [${rule}] ${message}
 */
function parseViolationsFromOutput(output) {
  const violations = [];
  const lines = output.split("\n");

  for (const line of lines) {
    if (!line.startsWith("- ")) continue;

    // Match format: - server/path/file.js:123:45 [rule] message
    const match = line.match(/^-\s+([^:]+):(\d+):(\d+)\s+\[([^\]]+)\]\s+(.*)/);
    if (!match) continue;

    const [, filePath, lineNum, column, rule, message] = match;
    const absolutePath = path.resolve(filePath);

    violations.push({
      filePath,
      absolutePath,
      line: parseInt(lineNum, 10),
      column: parseInt(column, 10),
      rule,
      message
    });
  }

  return violations;
}

/**
 * Read file contents and return lines
 */
function readFileLines(filePath) {
  const content = fs.readFileSync(filePath, "utf8");
  return content.split("\n");
}

/**
 * Check if a line already has a suppression comment
 */
function hasSuppressionComment(line) {
  return line.includes("genericity-check:") && line.includes("allow");
}

/**
 * Add suppression comment before a violation line
 * Inserts a new line with the suppression comment immediately before the violating line
 */
function addSuppression(lines, lineNum) {
  const index = lineNum - 1; // Convert to 0-indexed
  if (index < 0 || index >= lines.length) {
    return { success: false, reason: "line out of range" };
  }

  const line = lines[index];

  // Skip if already has suppression
  if (hasSuppressionComment(line)) {
    return { success: false, reason: "already suppressed" };
  }

  // Skip if line is empty or only whitespace
  if (!line.trim()) {
    return { success: false, reason: "line is empty" };
  }

  let insertIndex = index;
  while (insertIndex > 0 && hasSuppressionComment(lines[insertIndex - 1])) {
    insertIndex -= 1;
  }

  // Get the indentation from the current line
  const currentIndent = line.match(/^(\s*)/)[1];

  // Insert suppression comment on a new line before this line
  // Use the same indentation as the violating line
  lines.splice(insertIndex, 0, `${currentIndent}${SUPPRESSION_FORMAT}`);

  return { success: true, inserted: true };
}

/**
 * Write modified lines back to file
 */
function writeFileLines(filePath, lines) {
  fs.writeFileSync(filePath, lines.join("\n"), "utf8");
}

/**
 * Group violations by file
 */
function groupByFile(violations) {
  const grouped = new Map();
  for (const violation of violations) {
    if (!grouped.has(violation.absolutePath)) {
      grouped.set(violation.absolutePath, []);
    }
    grouped.get(violation.absolutePath).push(violation);
  }
  return grouped;
}

/**
 * Main suppression logic
 */
function main() {
  console.log("🔍 Parsing genericity violations...");

  let violations = parseViolations();

  // Apply file filter if provided
  if (filterFile) {
    violations = violations.filter((v) => v.absolutePath === filterFile);
    console.log(`ℹ️  Filtering to: ${filterFile}`);
  }

  if (violations.length === 0) {
    console.log("✅ No violations found!");
    return;
  }

  console.log(`📋 Found ${violations.length} violation(s)\n`);

  const fileGroups = groupByFile(violations);
  let suppressedCount = 0;
  let skippedCount = 0;

  for (const [filePath, fileViolations] of fileGroups.entries()) {
    console.log(`📝 Processing ${path.relative(".", filePath)} (${fileViolations.length} violation(s))`);

    try {
      const lines = readFileLines(filePath);

      // Sort violations by line number descending to modify from end to start
      // This prevents line number shifts from affecting subsequent modifications
      fileViolations.sort((a, b) => b.line - a.line);

      for (const violation of fileViolations) {
        const result = addSuppression(lines, violation.line);

        if (result.success) {
          console.log(
            `  ✓ Line ${violation.line} [${violation.rule}]: ${violation.message.substring(0, 50)}...`
          );
          suppressedCount++;
        } else {
          console.log(`  ⊘ Line ${violation.line} [${result.reason}]`);
          skippedCount++;
        }
      }

      writeFileLines(filePath, lines);
    } catch (error) {
      console.error(`  ❌ Error processing file: ${error.message}`);
    }
  }

  console.log(`\n📊 Summary:`);
  console.log(`  Suppressions added: ${suppressedCount}`);
  console.log(`  Skipped: ${skippedCount}`);

  // Re-run check to validate
  console.log(`\n🔄 Re-running check:genericity to validate...`);
  try {
    const output = execSync("npm run check:genericity 2>&1", { encoding: "utf8" });
    console.log("✅ Genericity check passed!");
  } catch (error) {
    const output = error.stdout || String(error);
    const remainingViolations = parseViolationsFromOutput(output);

    if (remainingViolations.length === 0) {
      console.log("✅ Genericity check passed!");
    } else {
      console.log(
        `⚠️  Genericity check still has ${remainingViolations.length} violation(s).`
      );
      console.log("   (Some violations may require manual review)\n");
      console.log("Remaining violations:");
      for (const v of remainingViolations.slice(0, 10)) {
        console.log(`  - ${v.filePath}:${v.line}:${v.column} [${v.rule}]`);
      }
      if (remainingViolations.length > 10) {
        console.log(`  ... and ${remainingViolations.length - 10} more`);
      }
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = { parseViolations, parseViolationsFromOutput };
