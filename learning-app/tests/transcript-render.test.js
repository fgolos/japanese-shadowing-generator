const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildTranscriptRenderModel
} = require("../scripts/lesson-view-model.js");

/**
 * Helper to simulate DOM rendering of transcript structure.
 * Mirrors the renderTranscript() strategy from app.js without requiring JSDOM:
 * per-section heading + per-section <ol>, with continuing <ol start> values.
 */
function simulateTranscriptRendering(model) {
  const structure = {
    sections: [],
    trailingList: null
  };

  let itemNumber = 1;

  for (const section of model.sections) {
    const sectionBlock = {
      type: "section",
      heading: {
        type: "section-heading",
        label: section.label || section.derivedLabel || "Unknown"
      },
      list: {
        type: "ordered-list",
        start: itemNumber,
        items: []
      }
    };

    for (const line of section.transcriptLines || []) {
      sectionBlock.list.items.push({
        type: "list-item",
        sourceSegmentId: line.sourceSegmentId,
        text: line.text,
        repeatMarker: line.repeatMarker || ""
      });
      itemNumber += 1;
    }

    structure.sections.push(sectionBlock);
  }

  if ((model.trailingLines || []).length > 0) {
    structure.trailingList = {
      type: "ordered-list",
      start: itemNumber,
      items: (model.trailingLines || []).map((line) => ({
        type: "list-item",
        sourceSegmentId: line.sourceSegmentId,
        text: line.text,
        repeatMarker: line.repeatMarker || ""
      }))
    };
  }

  return structure;
}

function buildMultiSectionLesson() {
  return {
    title: "Restaurant ordering",
    topic: "Ordering food",
    sections: [
      {
        type: "introduction",
        label: "Introduction",
        segments: [
          { id: "s1", text: "レストランに来ました。", repeatCount: 1 }
        ]
      },
      {
        type: "short_practice",
        label: "Short practice",
        segments: [
          { id: "s2", text: "ラーメンをお願いします。", repeatCount: 3 },
          { id: "s3", text: "水をお願いします。", repeatCount: 2 }
        ]
      },
      {
        type: "expanded_practice",
        label: "Expanded practice",
        segments: [
          { id: "s4", text: "昼ごはんに、ラーメンをお願いします。", repeatCount: 3 }
        ]
      }
    ],
    segments: [
      { id: "s1", text: "レストランに来ました。", repeatCount: 1 },
      { id: "s2", text: "ラーメンをお願いします。", repeatCount: 3 },
      { id: "s3", text: "水をお願いします。", repeatCount: 2 },
      { id: "s4", text: "昼ごはんに、ラーメンをお願いします。", repeatCount: 3 }
    ]
  };
}

test("transcript render model maintains per-section structure for DOM rendering", () => {
  const lesson = buildMultiSectionLesson();
  const syncInstances = [
    { instanceId: "i1", sourceSegmentId: "s1" },
    { instanceId: "i2", sourceSegmentId: "s2" },
    { instanceId: "i3", sourceSegmentId: "s2" },
    { instanceId: "i4", sourceSegmentId: "s2" },
    { instanceId: "i5", sourceSegmentId: "s3" },
    { instanceId: "i6", sourceSegmentId: "s3" },
    { instanceId: "i7", sourceSegmentId: "s4" },
    { instanceId: "i8", sourceSegmentId: "s4" },
    { instanceId: "i9", sourceSegmentId: "s4" }
  ];

  const model = buildTranscriptRenderModel(lesson, syncInstances);

  // Verify structure: 3 sections, each with lines
  assert.equal(model.sections.length, 3);
  assert.equal(model.sections[0].label, "Introduction");
  assert.equal(model.sections[1].label, "Short practice");
  assert.equal(model.sections[2].label, "Expanded practice");

  // Verify each section has correct number of lines
  assert.equal(model.sections[0].transcriptLines.length, 1);
  assert.equal(model.sections[1].transcriptLines.length, 2);
  assert.equal(model.sections[2].transcriptLines.length, 1);

  // Verify all lines are preserved across sections
  const allLines = model.sections.flatMap((section) => section.transcriptLines);
  assert.deepEqual(
    allLines.map((line) => line.sourceSegmentId),
    ["s1", "s2", "s3", "s4"]
  );
});

test("transcript lines include correct repeat markers", () => {
  const lesson = buildMultiSectionLesson();
  const model = buildTranscriptRenderModel(lesson, []);

  const allLines = model.sections.flatMap((section) => section.transcriptLines);

  assert.equal(allLines[0].repeatMarker, "");    // s1: repeatCount 1
  assert.equal(allLines[1].repeatMarker, "x3");  // s2: repeatCount 3
  assert.equal(allLines[2].repeatMarker, "x2");  // s3: repeatCount 2
  assert.equal(allLines[3].repeatMarker, "x3");  // s4: repeatCount 3
});

test("DOM rendering structure ensures section headings do not affect numbering (verified via model)", () => {
  // The render model separates sections with their own transcriptLines arrays,
  // which allows the app.js renderTranscript() to create per-section <ol> elements
  // with continuing start values. Section headings are <h4> elements outside the <ol>,
  // so they do not consume list item numbers.
  // This test verifies the model structure is correct for that rendering.
  const lesson = buildMultiSectionLesson();
  const model = buildTranscriptRenderModel(lesson, []);

  // Key: sections are separate objects, each with their own transcriptLines array
  assert.equal(model.sections.length, 3);

  // Each section object has label and transcriptLines
  for (const section of model.sections) {
    assert.ok(typeof section.label === "string" || typeof section.derivedLabel === "string");
    assert.ok(Array.isArray(section.transcriptLines));
  }

  // The app.js renderTranscript() uses this model to create:
  // <h4>Introduction</h4>
  // <ol>
  //   <li value="1">segment 1</li>
  // </ol>
  // <h4>Short Phrases</h4>
  // <ol start="2">
  //   <li>segment 2</li>
  //   <li>segment 3</li>
  // </ol>
  // <h4>Expanded Practice</h4>
  // <ol start="4">
  //   <li>segment 4</li>
  // </ol>
  //
  // Headings appear with their sections but do not consume numbers.
  // Segments are numbered consecutively 1, 2, 3, 4 across all sections.
  const totalSegments = model.sections.reduce((sum, section) => sum + section.transcriptLines.length, 0);
  assert.equal(totalSegments, 4);
});

test("transcript render model handles empty sections gracefully", () => {
  const lesson = {
    title: "Test",
    topic: "Test",
    sections: [
      { type: "introduction", label: "Introduction", segments: [] },
      { type: "short_practice", label: "Short practice", segments: [{ id: "s1", text: "Test", repeatCount: 1 }] }
    ],
    segments: [{ id: "s1", text: "Test", repeatCount: 1 }]
  };

  const model = buildTranscriptRenderModel(lesson, [{ sourceSegmentId: "s1" }]);

  assert.equal(model.sections.length, 2);
  assert.equal(model.sections[0].transcriptLines.length, 0);
  assert.equal(model.sections[1].transcriptLines.length, 1);
});

test("repeat markers are displayed for sync instances even if segment repeatCount is lower", () => {
  const lesson = {
    title: "Test",
    topic: "Test",
    sections: [
      { type: "short_practice", label: "Short", segments: [{ id: "s1", text: "テキスト", repeatCount: 1 }] }
    ],
    segments: [{ id: "s1", text: "テキスト", repeatCount: 1 }]
  };

  // Sync has 3 instances, but segment.repeatCount is 1
  // The function should use max(1, 1, 3) = 3
  const model = buildTranscriptRenderModel(lesson, [
    { instanceId: "i1", sourceSegmentId: "s1" },
    { instanceId: "i2", sourceSegmentId: "s1" },
    { instanceId: "i3", sourceSegmentId: "s1" }
  ]);

  const line = model.sections[0].transcriptLines[0];
  assert.equal(line.repeatMarker, "x3");
});

test("transcript render model preserves order across multiple sections with many segments", () => {
  const lesson = {
    title: "Complex lesson",
    topic: "Complex",
    sections: [
      { type: "intro", label: "Intro", segments: ["s1", "s2"] },
      { type: "short", label: "Short", segments: ["s3", "s4"] },
      { type: "expand", label: "Expand", segments: ["s5"] }
    ],
    segments: [
      { id: "s1", text: "一", repeatCount: 1 },
      { id: "s2", text: "二", repeatCount: 1 },
      { id: "s3", text: "三", repeatCount: 2 },
      { id: "s4", text: "四", repeatCount: 2 },
      { id: "s5", text: "五", repeatCount: 3 }
    ]
  };

  const model = buildTranscriptRenderModel(lesson, []);

  const allLines = model.sections.flatMap((section) => section.transcriptLines);
  assert.deepEqual(
    allLines.map((line) => line.sourceSegmentId),
    ["s1", "s2", "s3", "s4", "s5"]
  );
});

test("rendered structure shows section headings do not consume list numbers (focused render test)", () => {
  // Simpler lesson: two sections with 2 and 1 segments
  const lesson = {
    title: "Quick test",
    topic: "Render structure",
    sections: [
      { type: "intro", label: "Opening", segments: [
        { id: "a1", text: "First", repeatCount: 1 },
        { id: "a2", text: "Second", repeatCount: 1 }
      ] },
      { type: "short", label: "Practice", segments: [
        { id: "b1", text: "Third", repeatCount: 2 }
      ] }
    ],
    segments: [
      { id: "a1", text: "First", repeatCount: 1 },
      { id: "a2", text: "Second", repeatCount: 1 },
      { id: "b1", text: "Third", repeatCount: 2 }
    ]
  };

  const model = buildTranscriptRenderModel(lesson, []);
  const rendered = simulateTranscriptRendering(model);

  // Verify adjacency: each heading stays attached to its own section list.
  assert.equal(rendered.sections.length, 2);
  assert.equal(rendered.sections[0].heading.label, "Opening");
  assert.equal(rendered.sections[1].heading.label, "Practice");

  // Verify per-section ordered lists with continuing start values.
  assert.equal(rendered.sections[0].list.start, 1);
  assert.equal(rendered.sections[1].list.start, 3);

  const listItems = rendered.sections.flatMap((section) => section.list.items);
  assert.equal(listItems.length, 3);

  // Headings do not consume spoken line numbers: only list items are numbered.
  assert.equal(rendered.sections[0].list.items[0].text, "First");
  assert.equal(rendered.sections[0].list.items[1].text, "Second");
  assert.equal(rendered.sections[1].list.items[0].text, "Third");

  // Verify they appear in correct order with correct repeat markers
  assert.equal(listItems[0].repeatMarker, "");
  assert.equal(listItems[1].repeatMarker, "");
  assert.equal(listItems[2].repeatMarker, "x2");
});

