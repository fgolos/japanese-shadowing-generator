"use strict";

// The shared transcript code (scripts/transcript-core.js, issue #57): what both the local episode page and the
// Learning App's player draw and check. Pure data in, DOM out; no player, no network.

const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const core = require("../scripts/transcript-core.js");
const lessonModel = require("../scripts/lesson-view-model.js");

const RUBY = "<ruby>雨<rt>あめ</rt></ruby>が<ruby>降<rt>ふ</rt></ruby>ったら";

const step = (overrides) => ({ id: "a", role: "speaker_female_ja", interaction: "repeat", text: "x", repeatCount: 1, pauseAfterMs: 0, ...overrides });
const inst = (sourceStepId, startMs, speechEndMs, endMs) => ({ sourceStepId, startMs, speechEndMs, endMs });

function dom() {
  const window = new JSDOM("<!doctype html><body><div id=\"root\"></div></body>").window;
  return { window, root: window.document.getElementById("root") };
}

function modelOf(sections, instances) {
  const lesson = lessonModel.normalizeEpisodePreviewLesson({ title: "T", sections });
  return lessonModel.buildTranscriptRenderModel(lesson, instances);
}

// ---------------------------------------------------------------------------------------------------------------
// Timings
// ---------------------------------------------------------------------------------------------------------------

test("timing records are kept only when they name a line and their numbers are finite and in order", () => {
  const result = core.sanitizeSyncInstances([
    inst("a", 0, 500, 1000),
    inst("a", 1000, 1500, 2000),
    { sourceSegmentId: "b", startMs: 2000, endMs: 3000 },          // old field name, no speech end: the end of speech is the end
    inst("", 3000, 3100, 3200),                                      // names no line
    inst("c", "3000", 3100, 3200),                                   // a number as text
    inst("c", 3000, 3500, 3200),                                     // speech ends after the record
    inst("c", 3300, 3200, 3400),                                     // speech ends before it starts
    inst("c", 3000, 3000, 3000),                                     // no duration
    inst("c", -1, 0, 5),
    inst("c", Infinity, Infinity, Infinity),
    inst("c", 1500, 1600, 1700),                                     // starts before the one before it
    null, 7, "x"
  ]);
  assert.deepEqual(result.instances.map((entry) => [entry.sourceStepId, entry.startMs, entry.speechEndMs, entry.endMs]), [["a", 0, 500, 1000], ["a", 1000, 1500, 2000], ["b", 2000, 3000, 3000]]);
  assert.equal(result.dropped, 11);
  assert.equal(result.valid, false);
  assert.equal(core.sanitizeSyncInstances([inst("a", 0, 1, 2)]).valid, true);
  assert.deepEqual(core.sanitizeSyncInstances("nope"), { instances: [], dropped: 0, valid: false });
  assert.deepEqual(core.sanitizeSyncInstances([]).valid, false, "no records is not a usable timeline");
});

test("an absurd amount of timing data is cut, and the cut is counted", () => {
  const many = Array.from({ length: core.LIMITS.instances + 25 }, (_, index) => inst("a", index * 10, index * 10 + 5, index * 10 + 9));
  const result = core.sanitizeSyncInstances(many);
  assert.equal(result.instances.length, core.LIMITS.instances);
  assert.equal(result.dropped, 25);
});

test("the line being spoken, the learner's pause after it, and which repetition it is", () => {
  const instances = [inst("a", 0, 2000, 4500), inst("a", 4500, 6500, 9000), inst("b", 9000, 11000, 11000)];
  assert.deepEqual(core.computeActive(instances, 1000), { id: "a", inPause: false, index: 0 });
  assert.deepEqual(core.computeActive(instances, 3000), { id: "a", inPause: true, index: 0 });
  assert.deepEqual(core.computeActive(instances, 5000), { id: "a", inPause: false, index: 1 }, "a repeated line changes state between repetitions");
  assert.deepEqual(core.computeActive(instances, 8000), { id: "a", inPause: true, index: 1 });
  assert.deepEqual(core.computeActive(instances, 10000), { id: "b", inPause: false, index: 2 });
  assert.deepEqual(core.computeActive(instances, 11000), { id: null, inPause: false, index: -1 }, "after the last record there is no active line");
  assert.deepEqual(core.computeActive(instances, NaN), { id: null, inPause: false, index: -1 });
  assert.deepEqual(core.computeActive([], 5), { id: null, inPause: false, index: -1 });
});

test("repetition progress: pending, speaking, the learner's turn, done", () => {
  const instances = [inst("a", 0, 1000, 2000), inst("a", 2000, 3000, 4000)];
  const progress = (ms) => core.buildRepeatProgressForSources(instances, ms, ["a"], 2);
  assert.deepEqual(progress(500), { completed: 0, activeIndex: 0, activeInPause: false });
  assert.deepEqual(progress(1500), { completed: 0, activeIndex: 0, activeInPause: true });
  assert.deepEqual(progress(2500), { completed: 1, activeIndex: 1, activeInPause: false });
  assert.deepEqual(progress(3500), { completed: 1, activeIndex: 1, activeInPause: true });
  assert.deepEqual(progress(4500), { completed: 2, activeIndex: -1, activeInPause: false });
});

test("timings that do not fit the audio are recognised: the text was made again, or the file replaced", () => {
  const instances = [inst("a", 0, 1000, 26000)];
  assert.equal(core.timingsFitAudio(instances, 26), true);
  assert.equal(core.timingsFitAudio(instances, 26 + core.STALE_TOLERANCE_MS / 1000), true, "within the tolerance");
  assert.equal(core.timingsFitAudio(instances, 26 + core.STALE_TOLERANCE_MS / 1000 + 1), false);
  assert.equal(core.timingsFitAudio(instances, 4), false);
  assert.equal(core.timingsFitAudio(instances, NaN), true, "nothing to compare yet");
  assert.equal(core.timingsFitAudio([], 100), true);
});

// ---------------------------------------------------------------------------------------------------------------
// The payload from the server
// ---------------------------------------------------------------------------------------------------------------

const payload = (overrides) => ({
  status: "ok", title: "T", kind: "real", hasSync: true,
  episode: { sections: [{ id: "s", type: "progressive_sentences", steps: [step({ id: "a", text: RUBY }), step({ id: "b", role: "narrator_ru", interaction: "listen", text: "Привет" })] }] },
  sync: { durationMs: 9000, instances: [inst("a", 0, 1000, 2000), inst("b", 2000, 3000, 3000)] },
  ...overrides
});

test("a good payload comes through; anything else is refused with a reason", () => {
  const clean = core.sanitizeTranscriptPayload(payload());
  assert.deepEqual([clean.ok, clean.title, clean.hasSync, clean.syncDamaged, clean.instances.length], [true, "T", true, false, 2]);
  assert.equal(clean.episode.sections[0].steps[0].text, RUBY, "the markup is kept; it is made safe when drawn");

  for (const bad of [null, undefined, "text", 5, [], {}, { status: "error" }, { status: "ok" }, { status: "ok", episode: "x" }, { status: "ok", episode: null }]) {
    assert.deepEqual(core.sanitizeTranscriptPayload(bad), { ok: false, reason: "malformed" }, JSON.stringify(bad));
  }
  assert.deepEqual(core.sanitizeTranscriptPayload({ status: "ok", episode: { sections: [] } }), { ok: false, reason: "no_text" });
  assert.deepEqual(core.sanitizeTranscriptPayload({ status: "ok", episode: { sections: [{ steps: [{ id: "", text: "x" }, { id: "a", text: 7 }, null] }] } }), { ok: false, reason: "no_text" });
});

test("a payload's text is bounded and its identifiers are plain, so nothing in it can become markup or a class name", () => {
  const long = "あ".repeat(core.LIMITS.textLength + 500);
  const clean = core.sanitizeTranscriptPayload(payload({
    episode: { sections: [{ id: "x\"><img src=x onerror=alert(1)>", type: "evil type", steps: [
      step({ id: "a", role: "speaker_female_ja evil", interaction: "repeat\" onclick=\"x", text: long, repeatCount: 9999, pauseAfterMs: -5, requestedPauseAfterMs: "soon", actualPauseAfterMs: 1e99 }),
      step({ id: "b".repeat(core.LIMITS.idLength + 1), text: "dropped: the id is too long" }),
      step({ id: "c\u0000", text: "dropped: control character" }),
      step({ id: "d", role: "narrator_ja", interaction: "listen/repeat", text: "ok", repeatCount: 3 })
    ] }] },
    sync: { instances: [inst("a", 0, 1, 2), inst("zzz", 2, 3, 4)] }
  }));
  const section = clean.episode.sections[0];
  assert.equal(section.id.includes("<"), false);
  assert.equal(section.type, "section", "a type that is not an identifier becomes a neutral one");
  assert.deepEqual(section.steps.map((entry) => entry.id), ["a", "d"]);
  const [first, second] = section.steps;
  assert.deepEqual([first.role, first.interaction, first.repeatCount, first.pauseAfterMs, first.requestedPauseAfterMs, first.actualPauseAfterMs], [null, null, 1, null, null, null]);
  assert.equal(first.text.length, core.LIMITS.textLength);
  assert.deepEqual([second.role, second.interaction, second.repeatCount], ["narrator_ja", "listen/repeat", 3]);
  assert.deepEqual(clean.instances.map((entry) => entry.sourceStepId), ["a"], "a timing record for a line that does not exist is dropped");
  assert.equal(clean.syncDamaged, true, "and the timings are reported as damaged");
});

test("timings that all point at nothing mean damaged timings, not 'no timings'; hasSync:false is honoured", () => {
  const damaged = core.sanitizeTranscriptPayload(payload({ sync: { instances: [inst("ghost", 0, 1, 2)] } }));
  assert.deepEqual([damaged.ok, damaged.instances.length, damaged.syncDamaged], [true, 0, true]);
  const none = core.sanitizeTranscriptPayload(payload({ hasSync: false, sync: null }));
  assert.deepEqual([none.ok, none.hasSync, none.instances.length, none.syncDamaged], [true, false, 0, false]);
});

test("the size of a transcript is bounded in sections and in steps", () => {
  const sections = Array.from({ length: core.LIMITS.sections + 10 }, (_, index) => ({ id: "s" + index, type: "t", steps: [step({ id: "a" + index })] }));
  assert.equal(core.sanitizeEpisodeText({ sections }).sections.length, core.LIMITS.sections);
  const steps = Array.from({ length: core.LIMITS.stepsPerSection + 10 }, (_, index) => step({ id: "a" + index }));
  assert.equal(core.sanitizeEpisodeText({ sections: [{ id: "s", type: "t", steps }] }).stepCount, core.LIMITS.stepsPerSection);
});

// ---------------------------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------------------------

test("furigana is drawn as ruby; any other markup is only ever text", () => {
  const { window, root } = dom();
  const draw = (text) => { root.textContent = ""; core.renderSafeRubyText(root, text); return root; };

  assert.deepEqual([...draw(RUBY).querySelectorAll("ruby")].map((ruby) => [ruby.childNodes[0].textContent, ruby.querySelector("rt").textContent]), [["雨", "あめ"], ["降", "ふ"]]);

  const hostile = draw("<img src=x onerror=\"window.pwned=1\"><script>window.pwned=2</script><a href=\"javascript:window.pwned=3\">x</a><ruby>漢<rt onclick=\"window.pwned=4\" style=\"x\">かん</rt></ruby><iframe src=\"//evil\"></iframe><svg onload=\"window.pwned=5\"></svg>");
  assert.equal(hostile.querySelectorAll("img, script, a, iframe, svg, [onclick], [style], [onerror], [onload]").length, 0);
  assert.equal(hostile.querySelectorAll("ruby").length, 1);
  assert.equal(hostile.querySelector("rt").attributes.length, 0, "attributes are not copied");
  assert.equal(window.pwned, undefined, "nothing ran");
  assert.match(hostile.textContent, /window\.pwned=2/, "the text inside a refused element is still shown, as text");

  assert.equal(draw("<rt>loose</rt> and <rp>(</rp>").querySelectorAll("rt, rp").length, 0, "a reading outside ruby is text");
  assert.equal(draw("<ruby>漢<rt>か</ruby>").querySelectorAll("ruby").length, 1, "an unfinished tag is repaired, not trusted");
  assert.equal(draw("<<ruby>><rt>").textContent.length > 0, true);
  assert.equal(draw(null).textContent, "");
  assert.equal(draw("plain 日本語").children.length, 0);
});

test("the transcript is drawn by section, one button per line, with who speaks and a dot per repetition", () => {
  const { root } = dom();
  const sections = [
    { id: "s1", type: "brief_intro", steps: [step({ id: "n", role: "narrator_ru", interaction: "listen", text: "Привет" })] },
    { id: "s2", type: "progressive_sentences", steps: [step({ id: "a", text: RUBY, repeatCount: 2, pauseAfterMs: 2000 })] }
  ];
  const pressed = [];
  core.renderTranscript(root, modelOf(sections, [inst("n", 0, 1000, 1000), inst("a", 1000, 2000, 4000), inst("a", 4000, 5000, 7000)]), {
    deriveSectionLabel: lessonModel.deriveSectionLabel,
    onSelect: (line) => pressed.push(line.sourceSegmentId)
  });

  assert.deepEqual([...root.querySelectorAll(".section-heading")].map((heading) => heading.textContent), ["Вступление", "Предложения по нарастанию"]);
  const buttons = [...root.querySelectorAll(".segment-button")];
  assert.deepEqual(buttons.map((button) => button.dataset.segmentId), ["n", "a"]);
  assert.deepEqual([...root.querySelectorAll(".segment-role-icon")].map((icon) => icon.textContent), ["RU", "F"]);
  assert.equal(root.querySelectorAll('.segment-repeat-dots[data-segment-id="a"] .segment-repeat-dot').length, 2);
  assert.equal(root.querySelectorAll('.segment-repeat-dots[data-segment-id="n"]').length, 0, "a line that is only heard has no dots");
  assert.equal(buttons[1].getAttribute("aria-label"), "Фраза: " + RUBY + ". Женский голос. Повторов: 2");
  buttons[1].click();
  assert.deepEqual(pressed, ["a"]);
});

test("the highlight, the call to repeat and the dots follow the position; lines are pressable only when the timings know them", () => {
  const { root } = dom();
  const instances = [inst("n", 0, 1000, 1000), inst("a", 1000, 2000, 4000), inst("a", 4000, 5000, 7000)];
  const sections = [{ id: "s", type: "t", steps: [step({ id: "n", role: "narrator_ru", interaction: "listen", text: "Привет", pauseAfterMs: 0 }), step({ id: "a", text: "x", repeatCount: 2, pauseAfterMs: 2000 }), step({ id: "orphan", text: "no timing for this one" })] }];
  core.renderTranscript(root, modelOf(sections, instances), {});
  const state = (ms) => {
    const active = core.computeActive(instances, ms);
    core.updateHighlight(root, instances, ms, active);
    return {
      active: [...root.querySelectorAll(".segment-button.active")].map((button) => button.dataset.segmentId),
      call: [...root.querySelectorAll(".segment-button.active-call")].map((button) => button.dataset.segmentId),
      current: [...root.querySelectorAll('[aria-current="true"]')].length,
      dots: [...root.querySelectorAll('.segment-repeat-dots[data-segment-id="a"] .segment-repeat-dot')].map((dot) => ["is-pending", "is-active", "is-active-pause", "is-done"].find((name) => dot.classList.contains(name)))
    };
  };
  assert.deepEqual(state(500), { active: ["n"], call: [], current: 1, dots: ["is-pending", "is-pending"] });
  assert.deepEqual(state(1500), { active: ["a"], call: [], current: 1, dots: ["is-active", "is-pending"] });
  assert.deepEqual(state(3000), { active: ["a"], call: ["a"], current: 1, dots: ["is-active-pause", "is-pending"] });
  assert.deepEqual(state(4500), { active: ["a"], call: [], current: 1, dots: ["is-done", "is-active"] });
  assert.deepEqual(state(6000), { active: ["a"], call: ["a"], current: 1, dots: ["is-done", "is-active-pause"] });
  assert.deepEqual(state(9000), { active: [], call: [], current: 0, dots: ["is-done", "is-done"] });
  assert.deepEqual(state(500).dots, ["is-pending", "is-pending"], "going back undoes it");

  core.setLinesEnabled(root, instances, true);
  assert.deepEqual([...root.querySelectorAll(".segment-button")].map((button) => [button.dataset.segmentId, button.disabled]), [["n", false], ["a", false], ["orphan", true]]);
  core.setLinesEnabled(root, instances, false);
  assert.ok([...root.querySelectorAll(".segment-button")].every((button) => button.disabled));
});
