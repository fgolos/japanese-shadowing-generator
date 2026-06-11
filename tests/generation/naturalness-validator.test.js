const test = require("node:test");
const assert = require("node:assert/strict");
const {
  reviewNaturalness,
  reviewRepeatedEndings,
  reviewPunctuation,
  reviewSegmentLength,
  reviewTextbookMarkers,
  reviewNaturalSpeedIntroduction
} = require("../../server/generation/validators/naturalnessValidator");

function buildLessonFixture() {
  return {
    title: "Test Lesson",
    topic: "テスト",
    sections: [
      {
        type: "introduction",
        id: "intro",
        segments: [
          { id: "intro_1", text: "今日は文法を勉強します。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "intro_2", text: "～ている文法について学びます。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "short_practice",
        id: "short",
        segments: [
          { id: "sp_1", text: "彼は毎日走ります。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "expanded_practice",
        id: "expanded",
        segments: [
          { id: "exp_1", text: "彼は毎日走っています。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "repeat_after",
        id: "repeat",
        segments: [
          { id: "rep_1", text: "毎日走っています。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "shadowing",
        id: "shadow",
        segments: [
          { id: "sh_1", text: "毎日走ります。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "natural_speed",
        id: "natural",
        segments: [
          { id: "ns_1", text: "明日は公園へ行きます。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      }
    ]
  };
}

test("reviewNaturalness returns object with warningCodes and findings", () => {
  const lesson = buildLessonFixture();
  const result = reviewNaturalness(lesson);

  assert.ok(typeof result === "object");
  assert.ok(Array.isArray(result.warningCodes));
  assert.ok(Array.isArray(result.findings));
  assert.ok(typeof result.caveat === "string");
});

test("reviewNaturalness with null or undefined lesson returns empty warnings", () => {
  const resultNull = reviewNaturalness(null);
  const resultUndefined = reviewNaturalness(undefined);

  assert.deepEqual(resultNull.warningCodes, []);
  assert.deepEqual(resultUndefined.warningCodes, []);
});

test("repeated masu endings flag as NATURALNESS_REPEATED_MASU_ENDINGS", () => {
  const lesson = buildLessonFixture();
  // Add segments with excessive ます endings
  for (let i = 0; i < 5; i++) {
    lesson.sections[0].segments.push({
      id: `extra_${i}`,
      text: `これは${i}です。テストします。`,
      chunkType: "sentence",
      repeatCount: 1,
      pauseAfterMs: 500,
      synthesisSpeed: 1,
      practiceMode: "listen"
    });
  }

  const result = reviewNaturalness(lesson);
  assert.ok(result.warningCodes.includes("NATURALNESS_REPEATED_MASU_ENDINGS"));
  const finding = result.findings.find(f => f.code === "NATURALNESS_REPEATED_MASU_ENDINGS");
  assert.ok(finding);
  assert.equal(finding.severity, "review");
});

test("low ending variation flags as NATURALNESS_LOW_ENDING_VARIATION", () => {
  const lesson = {
    title: "Low Variation",
    topic: "test",
    sections: [
      {
        type: "introduction",
        id: "intro",
        segments: [
          { id: "1", text: "これはテストです。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "2", text: "あれもテストです。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "3", text: "それもテストです。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "4", text: "あたらしいテストです。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "5", text: "さらにテストです。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "6", text: "もっとテストです。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "short_practice",
        id: "short",
        segments: [{ id: "sp1", text: "test", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }]
      },
      {
        type: "expanded_practice",
        id: "expanded",
        segments: [{ id: "ep1", text: "test", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }]
      },
      {
        type: "repeat_after",
        id: "repeat",
        segments: [{ id: "rep1", text: "test", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }]
      },
      {
        type: "shadowing",
        id: "shadow",
        segments: [{ id: "sh1", text: "test", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }]
      },
      {
        type: "natural_speed",
        id: "natural",
        segments: [{ id: "ns1", text: "test", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }]
      }
    ]
  };

  const result = reviewNaturalness(lesson);
  assert.ok(result.warningCodes.includes("NATURALNESS_LOW_ENDING_VARIATION"));
});

test("missing punctuation in many segments flags as NATURALNESS_MISSING_PUNCTUATION", () => {
  // More than half of all segments (>10 chars) must lack Japanese punctuation
  const lesson = {
    title: "No Punctuation",
    topic: "test",
    sections: [
      {
        type: "introduction",
        id: "intro",
        segments: [
          { id: "1", text: "これはとても長いテストの文章でございます", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "2", text: "こちらもとても長いテストの文章でございます", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "short_practice",
        id: "short",
        segments: [
          { id: "sp1", text: "練習のための文章ですが句読点がありません", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "expanded_practice",
        id: "expanded",
        segments: [
          { id: "ep1", text: "展開練習のための文章ですが句読点がありません", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "repeat_after",
        id: "repeat",
        segments: [
          { id: "rep1", text: "繰り返し練習の文章ですが句読点がありません", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "shadowing",
        id: "shadow",
        segments: [
          { id: "sh1", text: "シャドーイング練習の文章ですが句読点がありません", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "natural_speed",
        id: "natural",
        segments: [
          { id: "ns1", text: "自然なスピードで話す文章ですが句読点がありません", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      }
    ]
  };
  // 6 total segments, all > 10 chars, none with Japanese punctuation => ratio = 1.0 > 0.5
  const result = reviewNaturalness(lesson);
  assert.ok(result.warningCodes.includes("NATURALNESS_MISSING_PUNCTUATION"));
});

test("overly long segments flag as NATURALNESS_OVERLY_LONG_SEGMENTS", () => {
  const lesson = buildLessonFixture();
  // Add long segments to short_practice section (non-intro, threshold = 120)
  // Use 125 chars, reliably > 120
  const longText = "あ".repeat(125);
  lesson.sections[1].segments.push({ id: "long_1", text: longText, chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" });
  lesson.sections[1].segments.push({ id: "long_2", text: longText, chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" });
  lesson.sections[1].segments.push({ id: "long_3", text: longText, chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" });

  const result = reviewNaturalness(lesson);
  assert.ok(result.warningCodes.includes("NATURALNESS_OVERLY_LONG_SEGMENTS"));
});

test("textbook markers flag as NATURALNESS_TEXTBOOK_MARKERS", () => {
  const lesson = buildLessonFixture();
  lesson.sections[0].segments[0].text = "これは～たり～たり文法を練習するための例文です。";
  lesson.sections[0].segments[1].text = "別の例：～ている形を使います。";
  lesson.sections[1].segments[0].text = "さらに～ないという形も学ぶことが大切です。";

  const result = reviewNaturalness(lesson);
  assert.ok(result.warningCodes.includes("NATURALNESS_TEXTBOOK_MARKERS"));
});

test("abrupt natural_speed with novel vocabulary flags as NATURALNESS_ABRUPT_NATURAL_SPEED", () => {
  const lesson = buildLessonFixture();
  // Reset natural_speed with mostly new vocabulary
  lesson.sections[5].segments[0] = {
    id: "ns_1",
    text: "明日は友達とテニスをして映画館へ行きます。その後レストランで食事します。",
    chunkType: "sentence",
    repeatCount: 1,
    pauseAfterMs: 500,
    synthesisSpeed: 1,
    practiceMode: "listen"
  };

  const result = reviewNaturalness(lesson);
  assert.ok(result.warningCodes.includes("NATURALNESS_ABRUPT_NATURAL_SPEED"));
});

test("coherent lesson with natural punctuation produces fewer warnings", () => {
  const lesson = {
    title: "Coherent",
    topic: "test",
    sections: [
      {
        type: "introduction",
        id: "intro",
        segments: [
          { id: "1", text: "今日は走る話です。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" },
          { id: "2", text: "毎日走ります。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "short_practice",
        id: "short",
        segments: [
          { id: "sp1", text: "彼は毎日走ります。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "expanded_practice",
        id: "expanded",
        segments: [
          { id: "ep1", text: "彼は毎日走っています。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "repeat_after",
        id: "repeat",
        segments: [
          { id: "rep1", text: "毎日走っています。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "shadowing",
        id: "shadow",
        segments: [
          { id: "sh1", text: "毎日走ります。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      },
      {
        type: "natural_speed",
        id: "natural",
        segments: [
          { id: "ns1", text: "毎日走っています。", chunkType: "sentence", repeatCount: 1, pauseAfterMs: 500, synthesisSpeed: 1, practiceMode: "listen" }
        ]
      }
    ]
  };

  const result = reviewNaturalness(lesson);
  // With good structure, warnings should be minimal
  assert.ok(result.warningCodes.length < 3);
});
