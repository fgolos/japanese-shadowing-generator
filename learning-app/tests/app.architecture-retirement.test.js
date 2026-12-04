"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Browser-side retirement assertions for the legacy generation and player paths.

function readAppSource() {
  return fs.readFileSync(path.join(__dirname, "..", "scripts", "app.js"), "utf8");
}

function readIndexHtml() {
  return fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
}

function readLegacyStyles() {
  return fs.readFileSync(path.join(__dirname, "..", "styles", "main.css"), "utf8");
}

function readLegacySurfaceAudit() {
  return fs.readFileSync(path.join(__dirname, "..", "..", "docs", "LEGACY_SURFACE_AUDIT.md"), "utf8");
}

test("index.html does not load the retired generationModelConfig.js script", () => {
  const html = readIndexHtml();
  assert.equal(html.includes("generationModelConfig.js"), false);
});

test("app.js no longer references CONTENT_SOURCES", () => {
  const source = readAppSource();
  assert.equal(/CONTENT_SOURCES/.test(source), false);
});

test("app.js no longer defines or calls buildGenerationRequestPayload", () => {
  const source = readAppSource();
  assert.equal(/buildGenerationRequestPayload/.test(source), false);
});

test("app.js no longer accesses GenerationModelConfig", () => {
  const source = readAppSource();
  assert.equal(/GenerationModelConfig/.test(source), false);
});

test("the browser generates only through the universal pipeline: new episodes and in-place regeneration", () => {
  const source = readAppSource();
  // New episodes go to the universal endpoint.
  assert.match(source, /fetch\("\/api\/generate-episode\?streamProgress=1"/);
  // Regenerating an episode sends the same universal request to that episode's
  // regenerate route, which runs the same pipeline.
  assert.match(source, /"\/api\/library\/lessons\/" \+ encodeURIComponent\(regenerateLessonId\) \+ "\/regenerate\?streamProgress=1&rev="/);
  assert.doesNotMatch(source, /"\/api\/library\/lessons\/" \+ encodeURIComponent\(regenerateLessonId\) \+ "\/regenerate\?streamProgress=1"/);
  // The retired legacy generation endpoint is never fetched.
  assert.equal(source.includes("/api/generate-lesson"), false);
});

test("the legacy shell stylesheet contains no retired standalone-player rules", () => {
  assert.doesNotMatch(
    readLegacyStyles(),
    /route-episode|#playView|\.play-header|\.play-content|\.player-wrap|\.controls-row|\.transport|\.play-pause-btn|\.round-button|\.seek-row|\.speed-btn|\.player-options|\.autoplay-toggle|\.episode-actions-group|\.episode-title-input|\.developer-review/
  );
});

test("the legacy generator shell has no dormant episode-player handlers or controls", () => {
  const source = readAppSource();
  const html = readIndexHtml();

  assert.doesNotMatch(source, /loadLibraryLesson|startEpisodeRenameEdit|toggleEpisodeFavorite|showEpisodeDeleteConfirm|restorePreviousVersionOfCurrentEpisode|onGlobalKeyDown/);
  assert.doesNotMatch(source, /episode(Rename|ReuseInputs|RestorePrevious|Favorite|Delete)Btn|backToLibraryFromPlayBtn|playNewBtn|loadLibraryLesson|startEpisodeRenameEdit|toggleEpisodeFavorite|showEpisodeDeleteConfirm|restorePreviousVersionOfCurrentEpisode|onGlobalKeyDown/);
  assert.doesNotMatch(source, /formatPlaybackRate|applyAutoplayPreference|applyFollowTranscriptPreference|renderDeveloperReviewPanel|incrementLibraryLessonPlayCount|deleteLibraryLesson/);
  assert.doesNotMatch(source, /currentLoadedLibraryLessonId|pendingStartSeconds|autoplayOnOpen|manualScrollIntent/);
  assert.doesNotMatch(html, /id="(?:playView|lessonAudio|playerWrap|seekBar|speedBtn|autoplayToggle|episodeRenameBtn|episodeReuseInputsBtn|episodeRestorePreviousBtn|episodeFavoriteBtn|episodeDeleteBtn)"/);
});

test("the legacy surface audit records deferred owner decisions and the separate player follow-up", () => {
  const audit = readLegacySurfaceAudit();
  for (const surface of ["/app/", "/ux-preview/", "#112"]) {
    assert.ok(audit.includes(surface), `audit should account for ${surface}`);
  }
  assert.match(audit, /separate owner decision/i);
});

test("the v1 to v2 library migration utility is absent", () => {
  const repoRoot = path.join(__dirname, "..", "..");
  assert.equal(fs.existsSync(path.join(repoRoot, "scripts", "migrate-library-v1-to-v2.js")), false);

  const audit = readLegacySurfaceAudit();
  assert.match(audit, /removed.*migrate-library-v1-to-v2\.js/i);
});
