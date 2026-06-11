const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveSpeakableTextForPlaybackStep,
  SPEAKABLE_TEXT_ERROR_CODE
} = require("../../server/generation/episodeSpeakableTextResolver");

const TEXT_BASE = "\u4eca\u65e5\u306f\u5929\u6c17\u304c\u3044\u3044\u3067\u3059\u3002";
const KANA_BASE = "\u304d\u3087\u3046\u306f\u3066\u3093\u304d\u304c\u3044\u3044\u3067\u3059\u3002";
const SPEECH_BASE = "\u304d\u3087\u3046\u306f\u3066\u3093\u304d\u304c\u3044\u3044\u3067\u3059";

function buildStep(overrides) {
  return {
    role: "speaker_male_ja",
    text: TEXT_BASE,
    speechText: null,
    pronunciation_kana: null,
    ...(overrides || {})
  };
}

test("speechText wins over pronunciation_kana and text", () => {
  const resolved = resolveSpeakableTextForPlaybackStep(
    buildStep({
      speechText: `  ${SPEECH_BASE}  `,
      pronunciation_kana: KANA_BASE
    })
  );

  assert.equal(resolved, SPEECH_BASE);
});

test("pronunciation_kana is used for Japanese speaker roles", () => {
  const resolved = resolveSpeakableTextForPlaybackStep(
    buildStep({
      speechText: "",
      pronunciation_kana: `  ${KANA_BASE}  `
    })
  );

  assert.equal(resolved, KANA_BASE);
});

test("pronunciation_kana is not used for narrator_en", () => {
  const resolved = resolveSpeakableTextForPlaybackStep(
    buildStep({
      role: "narrator_en",
      speechText: "",
      pronunciation_kana: KANA_BASE
    })
  );

  assert.equal(resolved, TEXT_BASE);
});

test("text is used as fallback", () => {
  const resolved = resolveSpeakableTextForPlaybackStep(
    buildStep({
      speechText: null,
      pronunciation_kana: null,
      text: `  ${TEXT_BASE}  `
    })
  );

  assert.equal(resolved, TEXT_BASE);
});

test("empty and whitespace speechText and pronunciation_kana are ignored", () => {
  const resolved = resolveSpeakableTextForPlaybackStep(
    buildStep({
      speechText: "   ",
      pronunciation_kana: "\t\n",
      text: `  ${TEXT_BASE}  `
    })
  );

  assert.equal(resolved, TEXT_BASE);
});

test("missing or empty final text fails clearly", () => {
  assert.throws(
    () => resolveSpeakableTextForPlaybackStep(buildStep({
      speechText: "  ",
      pronunciation_kana: "\t",
      text: ""
    })),
    (error) => {
      assert.equal(error && error.code, SPEAKABLE_TEXT_ERROR_CODE);
      return /text resolution failed/i.test(String(error && error.message));
    }
  );
});
