"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { loadCorpus, normalizeCase, resolveImagePath } = require("../src/corpusLoader");

const FIXTURE_NAMES = [
  "grammar-nagara",
  "travel-vocabulary",
  "polite-to-plain",
  "present-to-past",
  "affirmative-to-negative",
  "mixed-transformation"
];

const FIXTURES_DIR = path.join(__dirname, "..", "fixtures");
const SOURCE_DIR = path.join(FIXTURES_DIR, "source");
const IMAGES_DIR = path.join(FIXTURES_DIR, "images");
const BASELINE_CORPUS = path.join(__dirname, "..", "corpus", "phase6-baseline.json");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Read a PNG's IHDR width/height (big-endian 32-bit at byte offsets 16 and 20).
function readPngDimensions(buffer) {
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return { width, height };
}

function inputModeOf(normalized) {
  const hasText = typeof normalized.text === "string" && normalized.text.trim().length > 0;
  const hasImages = Array.isArray(normalized.imagePaths) && normalized.imagePaths.length > 0;
  if (hasText && hasImages) return "text_plus_image";
  if (hasImages) return "image_only";
  return "text_only";
}

test("all six SVG sources exist", () => {
  for (const name of FIXTURE_NAMES) {
    const svgPath = path.join(SOURCE_DIR, `${name}.svg`);
    assert.ok(fs.existsSync(svgPath), `missing SVG: ${name}.svg`);
  }
});

test("all six PNG renderings exist with a valid signature, size, and dimensions", () => {
  for (const name of FIXTURE_NAMES) {
    const pngPath = path.join(IMAGES_DIR, `${name}.png`);
    assert.ok(fs.existsSync(pngPath), `missing PNG: ${name}.png`);
    const buffer = fs.readFileSync(pngPath);
    assert.ok(buffer.length > 2000, `PNG too small (likely empty): ${name}.png`);
    assert.ok(buffer.subarray(0, 8).equals(PNG_SIGNATURE), `bad PNG signature: ${name}.png`);
    const { width, height } = readPngDimensions(buffer);
    assert.ok(width >= 1000, `PNG width ${width} < 1000: ${name}.png`);
    assert.ok(height >= 1200, `PNG height ${height} < 1200: ${name}.png`);
  }
});

test("the baseline corpus loads and every enabled image path resolves on disk", () => {
  const loaded = loadCorpus(BASELINE_CORPUS);
  assert.equal(loaded.ok, true, `corpus failed to load: ${(loaded.errors || []).join("; ")}`);
  const normalizedCases = loaded.corpus.cases.map((c) => normalizeCase(loaded.corpus, c));
  for (const normalized of normalizedCases) {
    if (!normalized.enabled) continue;
    for (const rel of normalized.imagePaths) {
      const resolved = resolveImagePath(loaded.corpusDir, rel);
      assert.ok(fs.existsSync(resolved), `image path does not resolve: ${rel}`);
    }
  }
});

test("the baseline corpus has the exact standard input-mode coverage", () => {
  const loaded = loadCorpus(BASELINE_CORPUS);
  assert.equal(loaded.ok, true);
  const normalizedCases = loaded.corpus.cases.map((c) => normalizeCase(loaded.corpus, c));
  const enabled = normalizedCases.filter((c) => c.enabled);

  // 24 cases in the file; the 8 retired-format ones (4 of them image-based) are disabled since issue #36.
  assert.equal(normalizedCases.length, 24);
  assert.equal(enabled.length, 16);

  const counts = { text_only: 0, image_only: 0, text_plus_image: 0 };
  for (const normalized of enabled) {
    counts[inputModeOf(normalized)] += 1;
  }
  assert.equal(counts.text_only, 14);
  assert.equal(counts.image_only, 2);
  assert.equal(counts.text_plus_image, 0);
});

test("every enabled transformation_drill case has a source image", () => {
  const loaded = loadCorpus(BASELINE_CORPUS);
  assert.equal(loaded.ok, true);
  const normalizedCases = loaded.corpus.cases.map((c) => normalizeCase(loaded.corpus, c));
  for (const normalized of normalizedCases) {
    if (!normalized.enabled) continue;
    if (normalized.practiceFormat !== "transformation_drill") continue;
    assert.ok(
      normalized.imagePaths.length >= 1,
      `transformation_drill ${normalized.id} must have at least one image`
    );
  }
});

test("no enabled baseline case references private-assets", () => {
  const loaded = loadCorpus(BASELINE_CORPUS);
  assert.equal(loaded.ok, true);
  const normalizedCases = loaded.corpus.cases.map((c) => normalizeCase(loaded.corpus, c));
  for (const normalized of normalizedCases) {
    if (!normalized.enabled) continue;
    for (const rel of normalized.imagePaths) {
      assert.doesNotMatch(rel, /private-assets/, `case ${normalized.id} references private-assets`);
    }
  }
});

test("every image-bearing baseline case is tagged synthetic-fixture", () => {
  const loaded = loadCorpus(BASELINE_CORPUS);
  assert.equal(loaded.ok, true);
  const normalizedCases = loaded.corpus.cases.map((c) => normalizeCase(loaded.corpus, c));
  const imageCases = normalizedCases.filter((c) => c.enabled && c.imagePaths.length > 0);
  assert.equal(imageCases.length, 2);
  for (const normalized of imageCases) {
    assert.ok(
      normalized.tags.includes("synthetic-fixture"),
      `image case ${normalized.id} is missing the synthetic-fixture tag`
    );
  }
});
