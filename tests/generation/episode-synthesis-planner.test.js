const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildEpisodeSynthesisPlan,
  EPISODE_SYNTHESIS_PLAN_ERROR_CODE
} = require("../../server/generation/episodeSynthesisPlanner");

function buildOptions() {
  return {
    defaults: {
      locale: "ja-JP",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      synthesisSettingsVersion: 1
    },
    roleVoiceMap: {
      narrator_en: {
        voice: "en-US-JennyNeural",
        locale: "en-US"
      },
      speaker_male_ja: {
        voice: "ja-JP-KeitaNeural"
      },
      speaker_female_ja: {
        voice: "ja-JP-NanamiNeural"
      }
    }
  };
}

function buildInstances() {
  return [
    {
      instanceId: "step-1__1",
      role: "speaker_male_ja",
      speakableText: "same text",
      synthesisSpeed: 1
    },
    {
      instanceId: "step-1__2",
      role: "speaker_male_ja",
      speakableText: "same text",
      synthesisSpeed: 1
    },
    {
      instanceId: "step-2__1",
      role: "narrator_en",
      speakableText: "same text",
      synthesisSpeed: 1
    }
  ];
}

test("one request for one instance", () => {
  const plan = buildEpisodeSynthesisPlan([
    {
      instanceId: "only__1",
      role: "speaker_female_ja",
      speakableText: "single",
      synthesisSpeed: 0.95
    }
  ], buildOptions());

  assert.equal(plan.synthesisRequests.length, 1);
  assert.equal(plan.instanceToSynthesis.length, 1);
  assert.equal(plan.synthesisRequests[0].role, "speaker_female_ja");
});

test("repeated instances with same synthesis identity dedupe", () => {
  const plan = buildEpisodeSynthesisPlan(buildInstances(), buildOptions());

  const sameRoleRequest = plan.synthesisRequests.find((item) => item.role === "speaker_male_ja");
  assert.equal(plan.synthesisRequests.length, 2);
  assert.deepEqual(sameRoleRequest.playbackInstanceIds, ["step-1__1", "step-1__2"]);
});

test("same text and speed but different role does not dedupe", () => {
  const plan = buildEpisodeSynthesisPlan(buildInstances(), buildOptions());

  assert.equal(plan.synthesisRequests.length, 2);
  assert.ok(plan.synthesisRequests.some((item) => item.role === "speaker_male_ja"));
  assert.ok(plan.synthesisRequests.some((item) => item.role === "narrator_en"));
});

test("role voice mapping changes synthesis identity", () => {
  const instances = [
    {
      instanceId: "a__1",
      role: "speaker_male_ja",
      speakableText: "same text",
      synthesisSpeed: 1
    },
    {
      instanceId: "b__1",
      role: "speaker_male_ja",
      speakableText: "same text",
      synthesisSpeed: 1
    }
  ];

  const optionsA = buildOptions();
  const optionsB = buildOptions();
  optionsB.roleVoiceMap.speaker_male_ja.voice = "ja-JP-NanamiNeural";

  const planA = buildEpisodeSynthesisPlan(instances, optionsA);
  const planB = buildEpisodeSynthesisPlan(instances, optionsB);

  assert.notEqual(planA.synthesisRequests[0].synthesisKey, planB.synthesisRequests[0].synthesisKey);
});

test("instanceToSynthesis maps every instance", () => {
  const instances = buildInstances();
  const plan = buildEpisodeSynthesisPlan(instances, buildOptions());

  assert.equal(plan.instanceToSynthesis.length, instances.length);
  assert.deepEqual(
    plan.instanceToSynthesis.map((item) => item.instanceId),
    ["step-1__1", "step-1__2", "step-2__1"]
  );
  assert.ok(plan.instanceToSynthesis.every((item) => typeof item.role === "string" && item.role.length > 0));
});

test("invalid duplicate instance id fails", () => {
  const instances = [
    {
      instanceId: "dup__1",
      role: "speaker_male_ja",
      speakableText: "one",
      synthesisSpeed: 1
    },
    {
      instanceId: "dup__1",
      role: "speaker_male_ja",
      speakableText: "two",
      synthesisSpeed: 1
    }
  ];

  assert.throws(
    () => buildEpisodeSynthesisPlan(instances, buildOptions()),
    (error) => {
      assert.equal(error && error.code, EPISODE_SYNTHESIS_PLAN_ERROR_CODE);
      return /duplicate instanceId/i.test(String(error && error.message));
    }
  );
});

test("missing role voice mapping fails", () => {
  const options = buildOptions();
  delete options.roleVoiceMap.speaker_male_ja;

  assert.throws(
    () => buildEpisodeSynthesisPlan([
      {
        instanceId: "step-1__1",
        role: "speaker_male_ja",
        speakableText: "same text",
        synthesisSpeed: 1
      }
    ], options),
    (error) => {
      assert.equal(error && error.code, EPISODE_SYNTHESIS_PLAN_ERROR_CODE);
      return /missing voice mapping/i.test(String(error && error.message));
    }
  );
});

test("empty speakableText fails", () => {
  assert.throws(
    () => buildEpisodeSynthesisPlan([
      {
        instanceId: "step-1__1",
        role: "speaker_male_ja",
        speakableText: "   ",
        synthesisSpeed: 1
      }
    ], buildOptions()),
    (error) => {
      assert.equal(error && error.code, EPISODE_SYNTHESIS_PLAN_ERROR_CODE);
      return /empty speakableText/i.test(String(error && error.message));
    }
  );
});
