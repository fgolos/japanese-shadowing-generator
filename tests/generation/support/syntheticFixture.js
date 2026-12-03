"use strict";

// A synthetic catalog record (a plain tone, not a lesson) for listener tests. It is seeded into a local
// Supabase mock only; no real project holds one.

const crypto = require("node:crypto");
const SYNTHETIC_ID = "33333333-3333-4333-8333-333333333333";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const sha256Of = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

// Topic lists stay empty on purpose: no invented grammar claims.
function syntheticRow({ sha256, bytes, durationSec }) {
  return {
    episode_id: SYNTHETIC_ID,
    active_revision: sha256,
    owner_id: OWNER_ID,
    title: "Тестовый тон (синтетика, не урок)",
    goal: null,
    intent: "free_practice",
    lesson_number: null,
    current_topic_ids: [],
    review_topic_ids: [],
    requested_topic_ids: [],
    coverage_basis: "synthetic",
    coverage_verified: false,
    duration_sec: durationSec || null,
    created_at: new Date().toISOString(),
    published_at: new Date().toISOString(),
    audio_path: `${OWNER_ID}/${SYNTHETIC_ID}/${sha256}/audio.mp3`,
    audio_bytes: bytes
  };
}

// Seed through the local mock's fixture hook, never through an API the app cannot write.
function seedSynthetic({ config, audio, durationSec }) {
  if (!config || typeof config.seedLibraryEpisode !== "function") {
    throw new Error("Synthetic Cloud Library fixtures require the local Supabase mock.");
  }
  const row = syntheticRow({ sha256: sha256Of(audio), bytes: audio.length, durationSec });
  config.seedLibraryEpisode(row, audio);
  return { id: row.episode_id, path: row.audio_path, bytes: row.audio_bytes, object: "seeded", row: "seeded" };
}

module.exports = { seedSynthetic, syntheticRow, SYNTHETIC_ID };
