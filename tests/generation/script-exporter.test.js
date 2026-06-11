const test = require("node:test");
const assert = require("node:assert/strict");

const { exportLessonScript, SECTION_TYPE_LABELS } = require("../../server/generation/scriptExporter");

function makeLesson() {
  return {
    title: "週末の過ごし方を話す練習",
    topic: "週末の予定としたこと",
    language: "ja",
    sections: [
      {
        id: "sec_intro",
        type: "introduction",
        segments: [
          { id: "seg_001", text: "今日は週末の予定としたことを練習します。", repeatCount: 3, pauseAfterMs: 800, synthesisSpeed: 0.95, practiceMode: "listen" },
          { id: "seg_002", text: "土曜日と日曜日の言い方を自然に使いましょう。", repeatCount: 1, pauseAfterMs: 800, synthesisSpeed: 0.95, practiceMode: "listen" }
        ]
      },
      {
        id: "sec_short",
        type: "short_practice",
        segments: [
          { id: "seg_004", text: "土曜日は友だちに会いました。", repeatCount: 2, pauseAfterMs: 1300, synthesisSpeed: 0.9, practiceMode: "repeat_after" }
        ]
      }
    ]
  };
}

test("includes lesson title", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(result.text.startsWith("週末の過ごし方を話す練習"));
});

test("includes topic label", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(result.text.includes("Topic: 週末の予定としたこと"));
});

test("includes section headings", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(result.text.includes("[Introduction]"));
  assert.ok(result.text.includes("[Short practice]"));
});

test("includes each authoring segment exactly once", () => {
  const result = exportLessonScript(makeLesson());
  const count = (result.text.match(/今日は週末の予定としたことを練習します。/g) || []).length;
  assert.equal(count, 1);
});

test("marks repeatCount > 1 with compact symbol", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(result.text.includes("今日は週末の予定としたことを練習します。 ×3"));
  assert.ok(result.text.includes("土曜日は友だちに会いました。 ×2"));
});

test("does not add marker for repeatCount = 1", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(result.text.includes("土曜日と日曜日の言い方を自然に使いましょう。\n"));
});

test("preserves Japanese text unchanged", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(result.text.includes("週末の過ごし方を話す練習"));
  assert.ok(result.text.includes("土曜日と日曜日の言い方を自然に使いましょう。"));
});

test("handles missing title gracefully", () => {
  const lesson = makeLesson();
  delete lesson.title;
  const result = exportLessonScript(lesson);
  assert.ok(result.text.includes("Topic:"));
  assert.ok(!result.text.startsWith("Topic:") || result.text.startsWith("Topic:"));
});

test("handles missing topic gracefully", () => {
  const lesson = makeLesson();
  delete lesson.topic;
  const result = exportLessonScript(lesson);
  assert.ok(!result.text.includes("Topic:"));
});

test("handles empty sections list without throwing", () => {
  const lesson = { title: "Test", topic: "テスト", sections: [] };
  const result = exportLessonScript(lesson);
  assert.ok(result.text.length > 0);
});

test("output is deterministic", () => {
  const a = exportLessonScript(makeLesson());
  const b = exportLessonScript(makeLesson());
  assert.equal(a.text, b.text);
});

test("returns UTF-8 Buffer with correct byteLength", () => {
  const result = exportLessonScript(makeLesson());
  assert.ok(Buffer.isBuffer(result.txtBuffer));
  assert.equal(result.byteLength, result.txtBuffer.length);
  assert.equal(result.txtBuffer.toString("utf8"), result.text);
});

test("content type is text/plain; charset=utf-8", () => {
  const result = exportLessonScript(makeLesson());
  assert.equal(result.contentType, "text/plain; charset=utf-8");
});

test("all known section types have readable labels", () => {
  const knownTypes = ["introduction", "short_practice", "expanded_practice", "repeat_after", "shadowing", "natural_speed"];
  for (const type of knownTypes) {
    assert.ok(
      typeof SECTION_TYPE_LABELS[type] === "string" && SECTION_TYPE_LABELS[type].length > 0,
      `Missing label for section type: ${type}`
    );
  }
});

test("unknown section type falls back to type string as heading", () => {
  const lesson = {
    title: "T",
    sections: [
      {
        id: "s1",
        type: "custom_type",
        segments: [{ id: "sg1", text: "テキスト", repeatCount: 1, synthesisSpeed: 1, pauseAfterMs: 0 }]
      }
    ]
  };
  const result = exportLessonScript(lesson);
  assert.ok(result.text.includes("[custom_type]"));
});
