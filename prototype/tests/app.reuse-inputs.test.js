const test = require("node:test");
const assert = require("node:assert/strict");

const app = require("../scripts/app.js");

// Mapping an episode's saved source inputs onto the one-image create form.

const IMAGE_A = { mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
const IMAGE_B = { mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,BBBB" };
const IMAGE_C = { mimeType: "image/webp", dataUrl: "data:image/webp;base64,CCCC" };

function savedInputs(overrides) {
  return {
    schemaVersion: 1,
    input: { text: "買い物の練習", images: [] },
    practiceFormat: "auto",
    practiceLength: "normal",
    ...overrides
  };
}

test("text-only, image-only, and combined inputs prefill the form without limitations", () => {
  assert.deepEqual(app.buildReusedInputsFormModel(savedInputs()), {
    text: "買い物の練習",
    image: null,
    practiceFormat: "auto",
    practiceLength: "normal",
    savedImageCount: 0,
    limitations: []
  });

  assert.deepEqual(app.buildReusedInputsFormModel(savedInputs({ input: { text: "", images: [IMAGE_A] } })), {
    text: "",
    image: IMAGE_A,
    practiceFormat: "auto",
    practiceLength: "normal",
    savedImageCount: 1,
    limitations: []
  });

  const combined = app.buildReusedInputsFormModel(
    savedInputs({ input: { text: "買い物の練習", images: [IMAGE_B] }, practiceLength: "long" })
  );
  assert.equal(combined.text, "買い物の練習");
  assert.deepEqual(combined.image, IMAGE_B);
  assert.equal(combined.practiceLength, "long");
  assert.deepEqual(combined.limitations, []);
});

test("the requested practice format is restored as saved, including Auto", () => {
  assert.equal(app.buildReusedInputsFormModel(savedInputs({ practiceFormat: "auto" })).practiceFormat, "auto");
  assert.equal(
    app.buildReusedInputsFormModel(savedInputs({ practiceFormat: "vocabulary_drill" })).practiceFormat,
    "vocabulary_drill"
  );
});

test("more saved images than the editor supports are reported, not dropped silently", () => {
  const two = app.buildReusedInputsFormModel(savedInputs({ input: { text: "", images: [IMAGE_A, IMAGE_B] } }));
  assert.deepEqual(two.image, IMAGE_A);
  assert.equal(two.savedImageCount, 2);
  assert.equal(two.limitations.length, 1);
  assert.match(two.limitations[0], /saved with 2 images/);
  assert.match(two.limitations[0], /Image 2 is not included/);

  const three = app.buildReusedInputsFormModel(
    savedInputs({ input: { text: "", images: [IMAGE_A, IMAGE_B, IMAGE_C] } })
  );
  assert.deepEqual(three.image, IMAGE_A);
  assert.equal(three.savedImageCount, 3);
  assert.match(three.limitations[0], /Images 2\u20133 are not included/);
  assert.match(three.limitations[0], /All 3 images stay saved with the original episode/);
});

test("a saved format or length the form cannot select falls back with an explicit notice", () => {
  const model = app.buildReusedInputsFormModel(
    savedInputs({ practiceFormat: "retired_format", practiceLength: "epic" }),
    { availablePracticeFormats: ["auto", "vocabulary_drill"] }
  );

  assert.equal(model.practiceFormat, "auto");
  assert.equal(model.practiceLength, "normal");
  assert.equal(model.limitations.length, 2);
  assert.match(model.limitations[0], /"retired_format" is not available in this form, so Auto is selected/);
  assert.match(model.limitations[1], /"epic" is not available in this form, so Normal is selected/);
});
