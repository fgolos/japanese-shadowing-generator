"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = process.cwd();
const ALLOWED_EXTENSIONS = new Set([".js", ".json", ".md", ".txt", ".html", ".css"]);
const IGNORED_DIRECTORIES = new Set(["node_modules", ".git", "runtime", "coverage", "dist", "build"]);
const MARKERS = [
  "\u0433\u0403",
  "\u0433\u0402",
  "\u0433\u040b",
  "\u0433\u201a",
  "\u0433\u0192",
  "\u043f\u0405",
  "\u0436\u2014",
  "\u0438\u00aa",
  "\u0420\u0456\u0420\u0453",
  "\u0420\u0456\u0420\u0403",
  "\u0420\u2116\u0420\u201a",
  "\u0420\u00b6",
  "\u0420\u0491",
  "\u0420\u0435",
  "\u0421\u0459",
  "\u0412\u00b1",
  "\u0432\u2122",
  "\u0432\u20ac"
];

function shouldIgnoreDirectory(dirName) {
  return IGNORED_DIRECTORIES.has(dirName);
}

function shouldScanFile(filePath) {
  return ALLOWED_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function getLineColumn(content, index) {
  const before = content.slice(0, index);
  const lines = before.split("\n");
  const line = lines.length;
  const column = lines[lines.length - 1].length + 1;
  return { line, column };
}

function buildExcerpt(content, index, markerLength) {
  const windowSize = 40;
  const start = Math.max(0, index - windowSize);
  const end = Math.min(content.length, index + markerLength + windowSize);
  const raw = content.slice(start, end).replace(/\r?\n/g, " ");
  return raw;
}

function walkDirectory(dirPath, results) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      if (shouldIgnoreDirectory(entry.name)) {
        continue;
      }
      walkDirectory(fullPath, results);
      continue;
    }

    if (!entry.isFile() || !shouldScanFile(fullPath)) {
      continue;
    }

    const content = fs.readFileSync(fullPath, "utf8");
    for (const marker of MARKERS) {
      let index = content.indexOf(marker);
      while (index !== -1) {
        const position = getLineColumn(content, index);
        results.push({
          filePath: path.relative(ROOT, fullPath).split(path.sep).join("/"),
          marker,
          line: position.line,
          column: position.column,
          excerpt: buildExcerpt(content, index, marker.length)
        });
        index = content.indexOf(marker, index + marker.length);
      }
    }
  }
}

function main() {
  const suspicious = [];
  walkDirectory(ROOT, suspicious);

  if (suspicious.length === 0) {
    process.stdout.write("No suspicious mojibake markers found.\n");
    process.exit(0);
  }

  process.stdout.write("Suspicious mojibake markers found:\n");
  for (const item of suspicious) {
    process.stdout.write(`- ${item.filePath}:${item.line}:${item.column} marker=${item.marker} excerpt="${item.excerpt}"\n`);
  }
  process.exit(1);
}

main();
