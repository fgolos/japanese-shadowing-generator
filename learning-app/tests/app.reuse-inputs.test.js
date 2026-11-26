const test = require("node:test");
const assert = require("node:assert/strict");

const app = require("../scripts/app.js");

// Mapping an episode's saved source inputs onto the create form, and deciding
// which newly offered image files can join the ones already attached.

function imageOfSize(mimeType, byteLength) {
  return { mimeType, dataUrl: `data:${mimeType};base64,${Buffer.alloc(byteLength, 7).toString("base64")}` };
}

const IMAGE_A = imageOfSize("image/png", 30);
const IMAGE_B = imageOfSize("image/jpeg", 40);
const IMAGE_C = imageOfSize("image/webp", 50);
const MEGABYTE = 1024 * 1024;

function savedInputs(overrides) {
  return {
    schemaVersion: 1,
    input: { text: "買い物の練習", images: [] },
    practiceFormat: "auto",
    practiceLength: "long",
    ...overrides
  };
}

function loadedImages(model) {
  return model.images.map((image) => ({ mimeType: image.mimeType, dataUrl: image.dataUrl }));
}

test("text-only, image-only, and combined inputs prefill the form without limitations", () => {
  assert.deepEqual(app.buildReusedInputsFormModel(savedInputs({ practiceLength: "long" })), {
    text: "買い物の練習",
    images: [],
    practiceFormat: "auto",
    savedImageCount: 0,
    limitations: []
  });

  const imageOnly = app.buildReusedInputsFormModel(savedInputs({ input: { text: "", images: [IMAGE_A] }, practiceLength: "long" }));
  assert.equal(imageOnly.text, "");
  assert.deepEqual(imageOnly.images, [{ ...IMAGE_A, byteLength: 30 }]);
  assert.deepEqual(imageOnly.limitations, []);

  const combined = app.buildReusedInputsFormModel(
    savedInputs({ input: { text: "買い物の練習", images: [IMAGE_B] }, practiceLength: "long" })
  );
  assert.equal(combined.text, "買い物の練習");
  assert.deepEqual(loadedImages(combined), [IMAGE_B]);
  assert.equal("practiceLength" in combined, false);
  assert.deepEqual(combined.limitations, []);
});

test("a saved short or normal length is not restored: the notice explains new episodes are long (issue #82)", () => {
  for (const [saved, label] of [["short", "«Короткое»"], ["normal", "«Обычное»"]]) {
    const model = app.buildReusedInputsFormModel(savedInputs({ practiceLength: saved }));
    assert.equal("practiceLength" in model, false, `${saved} is not restored into the form`);
    assert.equal(model.limitations.length, 1, saved);
    assert.ok(model.limitations[0].includes(label), saved);
    assert.match(model.limitations[0], /каждое новое занятие создаётся длинным/);
  }

  // A saved long length matches the new behaviour, so there is nothing to explain.
  const long = app.buildReusedInputsFormModel(savedInputs({ practiceLength: "long" }));
  assert.deepEqual(long.limitations, []);

  // An episode saved without any length also needs no notice.
  const absent = savedInputs();
  delete absent.practiceLength;
  assert.deepEqual(app.buildReusedInputsFormModel(absent).limitations, []);
});

test("several saved images are all loaded, in their saved order", () => {
  const model = app.buildReusedInputsFormModel(
    savedInputs({ input: { text: "", images: [IMAGE_C, IMAGE_A, IMAGE_B] } })
  );

  assert.deepEqual(loadedImages(model), [IMAGE_C, IMAGE_A, IMAGE_B]);
  assert.deepEqual(model.images.map((image) => image.byteLength), [50, 30, 40]);
  assert.equal(model.savedImageCount, 3);
  assert.deepEqual(model.limitations, []);
});

test("the requested practice format is restored as saved, including Auto", () => {
  assert.equal(app.buildReusedInputsFormModel(savedInputs({ practiceFormat: "auto" })).practiceFormat, "auto");
  assert.equal(
    app.buildReusedInputsFormModel(savedInputs({ practiceFormat: "vocabulary_drill" })).practiceFormat,
    "vocabulary_drill"
  );
});

test("more saved images than the form holds are reported, not dropped silently", () => {
  const images = Array.from({ length: app.REFERENCE_IMAGE_MAX_COUNT + 2 }, (_unused, index) =>
    imageOfSize("image/png", 10 + index));
  const model = app.buildReusedInputsFormModel(savedInputs({ input: { text: "", images } }));

  // The leading images are kept, unbroken and in order.
  assert.deepEqual(loadedImages(model), images.slice(0, app.REFERENCE_IMAGE_MAX_COUNT));
  assert.equal(model.savedImageCount, 8);
  assert.equal(model.limitations.length, 1);
  assert.match(model.limitations[0], /сохранено картинок: 8/);
  assert.match(model.limitations[0], /помещается не больше 6 картинок/);
  assert.match(model.limitations[0], /Загружены только картинки 1\u20136/);
  assert.match(model.limitations[0], /Картинки 7\u20138 не включены/);
});

test("saved images over the total size limit are reported from the first that does not fit", () => {
  const big = imageOfSize("image/png", 9 * MEGABYTE);
  const small = imageOfSize("image/jpeg", 100);
  const model = app.buildReusedInputsFormModel(savedInputs({ input: { text: "", images: [big, big, big, small] } }));

  // The third 9 MB image would exceed 20 MB. Loading stops there rather than
  // skipping ahead to the small one, so the loaded images stay a leading run.
  assert.equal(model.images.length, 2);
  assert.equal(model.limitations.length, 1);
  assert.match(model.limitations[0], /сохранено картинок: 4/);
  assert.match(model.limitations[0], /не больше 20 МБ картинок в сумме/);
  assert.match(model.limitations[0], /Загружены только картинки 1\u20132/);
  assert.match(model.limitations[0], /Картинки 3\u20134 не включены/);
});

test("a saved format or length the form cannot select falls back with an explicit notice", () => {
  const model = app.buildReusedInputsFormModel(
    savedInputs({ practiceFormat: "retired_format", practiceLength: "epic" }),
    { availablePracticeFormats: ["auto", "vocabulary_drill"] }
  );

  assert.equal(model.practiceFormat, "auto");
  assert.equal("practiceLength" in model, false);
  assert.equal(model.limitations.length, 2);
  assert.match(model.limitations[0], /«retired_format» недоступен в этой форме, поэтому выбран режим «Авто»/);
  assert.match(model.limitations[1], /«epic», но длина больше не выбирается: каждое новое занятие создаётся длинным/);
});

test("new image files are added until a limit is reached, and every rejection names the file and the reason", () => {
  const attached = [{ byteLength: 3 * MEGABYTE }, { byteLength: 3 * MEGABYTE }, { byteLength: 3 * MEGABYTE + 1 }];
  const plan = app.planReferenceImageAdditions(attached, [
    { name: "page-4.png", type: "image/png", size: 3 * MEGABYTE },
    { name: "notes.pdf", type: "application/pdf", size: 1000 },
    { name: "huge.png", type: "image/png", size: 5 * MEGABYTE },
    { name: "page-5.jpg", type: "image/jpeg", size: 4 * MEGABYTE },
    { name: "page-6.webp", type: "image/webp", size: 4 * MEGABYTE },
    { name: "tiny.png", type: "image/png", size: 100 },
    { name: "one-too-many.png", type: "image/png", size: 100 }
  ]);

  // 9 MB and one byte attached. page-4 and page-5 fit (16 MB and a byte); page-6
  // would take the total one byte past 20 MB and is refused; tiny still fits as
  // the sixth image; the next file is one over the count limit.
  assert.deepEqual(plan.acceptedIndexes, [0, 3, 5]);
  assert.deepEqual(plan.rejections, [
    "Файл \u00abnotes.pdf\u00bb не добавлен. Поддерживаются только картинки PNG, JPEG и WebP.",
    "Файл \u00abhuge.png\u00bb не добавлен. Картинка слишком большая. Выберите файл поменьше.",
    "Файл \u00abpage-6.webp\u00bb не добавлен. Все приложенные картинки вместе не должны превышать 20 МБ.",
    "Файл \u00abone-too-many.png\u00bb не добавлен. Можно приложить не больше 6 картинок."
  ]);
});

test("adding to an empty form accepts up to the count limit in the order offered", () => {
  const files = Array.from({ length: app.REFERENCE_IMAGE_MAX_COUNT + 1 }, (_unused, index) => ({
    name: `page-${index + 1}.png`,
    type: "image/png",
    size: 1000
  }));
  const plan = app.planReferenceImageAdditions([], files);

  assert.deepEqual(plan.acceptedIndexes, [0, 1, 2, 3, 4, 5]);
  assert.equal(plan.rejections.length, 1);
  assert.match(plan.rejections[0], /page-7\.png/);
});

test("failures the user can act on are explained in plain language", () => {
  assert.deepEqual(app.describeKnownGenerationFailures(["PLANNED_ORCHESTRATION_EXECUTION_FAILED"]), []);
  assert.deepEqual(app.describeKnownGenerationFailures(undefined), []);

  const scenario = app.describeKnownGenerationFailures([
    "PLANNED_ORCHESTRATION_EXECUTION_FAILED",
    "PODCAST_DRILL_PASS1_INVALID_SCENARIO_RU"
  ]);
  assert.equal(scenario.length, 1);
  assert.match(scenario[0], /служебной подписи к сценарию/);
  assert.match(scenario[0], /менять темы не нужно/);
  assert.doesNotMatch(scenario[0], /выберите меньше тем/);

  // A dropped connection during generation is not a planning failure.
  const network = app.describeKnownGenerationFailures([
    "PLANNED_ORCHESTRATION_EXECUTION_FAILED",
    "PLANNED_EXECUTION_GENERATION_FAILED",
    "PROVIDER_ERROR"
  ]);
  assert.equal(network.length, 1);
  assert.match(network[0], /Не удалось связаться с сервисом генерации/);
  assert.doesNotMatch(network[0], /составить план/);

  const [tooLarge] = app.describeKnownGenerationFailures([
    "PLANNED_ORCHESTRATION_PLANNING_FAILED",
    "EPISODE_PLANNER_PROVIDER_INPUT_TOO_LARGE"
  ]);
  assert.match(tooLarge, /больше, чем принимает планировщик/);
});
