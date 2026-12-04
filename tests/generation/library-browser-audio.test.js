"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { sha256Hex } = require("../../server/cloudLibrary/cloudLibraryStore");
const { startMockSupabase } = require("./support/mockSupabase");
const { seedSynthetic } = require("./support/syntheticFixture");
const { createClient } = require("../../listener/js/supabase-lite");

test("the browser fixture's signed URL serves seekable ranges of the committed MP3", async () => {
  const mock = await startMockSupabase();
  const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
  seedSynthetic({ config: mock.config, audio: bytes, durationSec: 1 });
  const client = createClient({ url: mock.url, publishableKey: mock.publishableKey });
  try {
    await client.signIn("owner@example.test", "owner-password-1");
    const [row] = await client.listEpisodes();
    const { url } = await client.signAudio(row.audio_path);
    const full = await fetch(url);
    assert.equal(full.status, 200);
    const audio = Buffer.from(await full.arrayBuffer());
    assert.equal(sha256Hex(audio), sha256Hex(bytes));
    const last = audio.length - 1;
    for (const [header, start, end] of [["bytes=0-", 0, last], ["bytes=8-15", 8, 15], ["bytes=-8", last - 7, last],
      [`bytes=${last}-${last + 1}`, last, last]]) {
      const partial = await fetch(url, { headers: { Range: header } });
      assert.equal(partial.status, 206, header);
      assert.equal(partial.headers.get("accept-ranges"), "bytes");
      assert.equal(partial.headers.get("content-range"), `bytes ${start}-${end}/${audio.length}`);
      assert.equal(Number(partial.headers.get("content-length")), end - start + 1);
      assert.deepEqual(Buffer.from(await partial.arrayBuffer()), audio.subarray(start, end + 1));
    }
    const head = await fetch(url, { method: "HEAD", headers: { Range: "bytes=0-1" } });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get("content-length")), audio.length);
    assert.equal(head.headers.get("content-range"), null);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const invalid = await fetch(url, { headers: { Range: `bytes=${audio.length}-` } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("content-range"), `bytes */${audio.length}`);
  } finally { await mock.close(); }
});
