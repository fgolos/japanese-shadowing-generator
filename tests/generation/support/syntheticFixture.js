"use strict";

// A synthetic catalog record (a plain tone, not a lesson) for tests and the smoke harness. It stands in for a
// record the publisher did not create, which sync, unpublish and gc must never touch. It is seeded into a local
// Supabase mock only; no real project holds one.

const crypto = require("node:crypto");
const lite = require("../../../listener/js/supabase-lite.js");

const { BUCKET } = lite;
const SYNTHETIC_ID = "poc-synthetic-tone";

const encodePath = (p) => String(p).split("/").map(encodeURIComponent).join("/");
const sha256Of = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

// Topic lists stay empty on purpose: no invented grammar claims.
function syntheticRow({ sha256, bytes, durationSec }) {
  const revision = sha256.slice(0, 16);
  return {
    id: SYNTHETIC_ID,
    revision,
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
    audio_path: `episodes/${SYNTHETIC_ID}/${revision}.mp3`,
    audio_bytes: bytes,
    audio_sha256: sha256
  };
}

// Owner-session upload of the fixture and its catalog row. Idempotent: an object or row that already exists is left alone.
async function seedSynthetic({ config, fetchImpl, audio, durationSec }) {
  const doFetch = fetchImpl || fetch.bind(globalThis);
  const client = lite.createClient({ url: config.url, publishableKey: config.publishableKey, fetchImpl: doFetch });
  await client.signIn(config.ownerEmail, config.ownerPassword);
  const token = (await client.getSession()).access_token;
  const row = syntheticRow({ sha256: sha256Of(audio), bytes: audio.length, durationSec });
  const headers = { apikey: config.publishableKey, Authorization: `Bearer ${token}` };

  const upload = await doFetch(`${client.baseUrl}/storage/v1/object/${BUCKET}/${encodePath(row.audio_path)}`, {
    method: "POST", headers: { ...headers, "Content-Type": "audio/mpeg", "x-upsert": "false" }, body: audio
  });
  const uploadText = upload.ok ? "" : await upload.text();
  const uploaded = upload.ok ? "uploaded" : (upload.status === 409 || /already exists|Duplicate/i.test(uploadText)) ? "already present" : null;
  if (!uploaded) throw new Error(`Upload was refused (${upload.status}). Is the owner row set and the write migration applied?`);

  const insert = await doFetch(`${client.baseUrl}/rest/v1/episodes`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(row)
  });
  const inserted = insert.ok ? "inserted" : insert.status === 409 ? "already present" : null;
  if (!inserted) throw new Error(`Catalog insert was refused (${insert.status}).`);
  await client.signOut();
  return { id: row.id, path: row.audio_path, bytes: row.audio_bytes, object: uploaded, row: inserted };
}

module.exports = { seedSynthetic, syntheticRow, SYNTHETIC_ID };
