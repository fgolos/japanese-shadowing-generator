const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildSpeechSsml,
  synthesisSpeedToProsodyRate
} = require("../../server/generation/speechSsmlBuilder");

test("valid Japanese text is preserved in SSML", () => {
  const ssml = buildSpeechSsml({
    text: "今日は練習します。",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP"
  });

  assert.ok(ssml.includes("今日は練習します。"));
  assert.ok(ssml.includes("<speak"));
  assert.ok(ssml.includes("<voice name=\"ja-JP-NanamiNeural\""));
});

test("XML escaping is applied", () => {
  const ssml = buildSpeechSsml({
    text: "<a>&\"'",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP"
  });

  assert.ok(ssml.includes("&lt;a&gt;&amp;&quot;&apos;"));
});

test("voice and locale are included", () => {
  const ssml = buildSpeechSsml({
    text: "テスト",
    synthesisSpeed: 1,
    voice: "ja-JP-KeitaNeural",
    locale: "ja-JP"
  });

  assert.ok(ssml.includes("xml:lang=\"ja-JP\""));
  assert.ok(ssml.includes("voice name=\"ja-JP-KeitaNeural\""));
});

test("synthesis speed maps to expected prosody rate", () => {
  assert.equal(synthesisSpeedToProsodyRate(0.75), "-25%");
  assert.equal(synthesisSpeedToProsodyRate(0.9), "-10%");
  assert.equal(synthesisSpeedToProsodyRate(1), "+0%");
  assert.equal(synthesisSpeedToProsodyRate(1.1), "+10%");
  assert.equal(synthesisSpeedToProsodyRate(1.25), "+25%");
});

test("SSML does not include pause tags", () => {
  const ssml = buildSpeechSsml({
    text: "間を入れない",
    synthesisSpeed: 1,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP"
  });

  assert.equal(ssml.includes("<break"), false);
});

test("invalid speed is rejected", () => {
  assert.throws(
    () => buildSpeechSsml({
      text: "テスト",
      synthesisSpeed: 1.3,
      voice: "ja-JP-NanamiNeural",
      locale: "ja-JP"
    }),
    (error) => error && error.code === "SSML_BUILD_FAILED"
  );
});

test("empty text is rejected", () => {
  assert.throws(
    () => buildSpeechSsml({
      text: "   ",
      synthesisSpeed: 1,
      voice: "ja-JP-NanamiNeural",
      locale: "ja-JP"
    }),
    (error) => error && error.code === "SSML_BUILD_FAILED"
  );
});

test("output is deterministic", () => {
  const input = {
    text: "同じ入力",
    synthesisSpeed: 1.05,
    voice: "ja-JP-NanamiNeural",
    locale: "ja-JP"
  };

  const a = buildSpeechSsml(input);
  const b = buildSpeechSsml(input);
  assert.equal(a, b);
});
