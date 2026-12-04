"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { resolveRuntimeMode, buildEffectiveEnv, RuntimeModeError, MODE_LABELS } = require("../../server/config/runtimeMode");
const { createAppServer } = require("../../server/index");
const { createCloudFixture, ownerHeaders, studyHeaders, commitPending } = require("./support/cloudFixture");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createStudyContextStore } = require("../../server/studyContextStore");

// APP_MODE: one setting for the whole application, derived once and used by every service.

const MOCK = { plannerMode: "mock", generationMode: "mock", speechMode: "mock" };
const LIVE = { plannerMode: "ai", generationMode: "real", speechMode: "real" };
const modesOf = (result) => ({ plannerMode: result.plannerMode, generationMode: result.generationMode, speechMode: result.speechMode });

test("nothing set means the safe demo mode", () => {
  for (const env of [{}, undefined, null, { APP_MODE: "  " }, { EPISODE_PLANNER_MODE: "", GENERATION_MODE: " ", SPEECH_MODE: "" }]) {
    const result = resolveRuntimeMode(env);
    assert.equal(result.ok, true);
    assert.equal(result.appMode, "mock");
    assert.equal(result.source, "default");
    assert.deepEqual(modesOf(result), MOCK);
    assert.equal(result.speechProvider, "mock");
  }
});

test("APP_MODE=mock and APP_MODE=live resolve all three services together, case and spaces ignored", () => {
  const mock = resolveRuntimeMode({ APP_MODE: " Mock " });
  assert.deepEqual([mock.ok, mock.appMode, mock.source], [true, "mock", "APP_MODE"]);
  assert.deepEqual(modesOf(mock), MOCK);
  assert.deepEqual(mock.effectiveEnv, { EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" });
  assert.equal(mock.label, "Демо (без платных вызовов)");
  assert.match(mock.warning, /синтетический/);

  const live = resolveRuntimeMode({ APP_MODE: "LIVE" });
  assert.deepEqual([live.ok, live.appMode], [true, "live"]);
  assert.deepEqual(modesOf(live), LIVE);
  assert.equal(live.speechProvider, "azure");
  assert.equal(live.label, "Рабочий (Azure)");
  assert.equal(live.warning, "");
  assert.deepEqual(live.effectiveEnv, { EPISODE_PLANNER_MODE: "ai", GENERATION_MODE: "real", SPEECH_MODE: "real" });
});

test("invalid values fail closed with a Russian, actionable message", () => {
  for (const env of [
    { APP_MODE: "production" },
    { APP_MODE: "mock", EPISODE_PLANNER_MODE: "gpt" },
    { GENERATION_MODE: "azure-ish" },
    { SPEECH_MODE: "loud" }
  ]) {
    const result = resolveRuntimeMode(env);
    assert.equal(result.ok, false, JSON.stringify(env));
    assert.match(result.errors[0].message, /APP_MODE=mock или APP_MODE=live|Допустимо/);
  }
  assert.equal(resolveRuntimeMode({ APP_MODE: "production" }).errors[0].code, "APP_MODE_INVALID");
});

test("a legacy variable that contradicts APP_MODE refuses to start, naming the variable", () => {
  const cases = [
    [{ APP_MODE: "mock", SPEECH_MODE: "real" }, "SPEECH_MODE"],
    [{ APP_MODE: "mock", SPEECH_MODE: "azure" }, "SPEECH_MODE"],
    [{ APP_MODE: "mock", EPISODE_PLANNER_MODE: "ai" }, "EPISODE_PLANNER_MODE"],
    [{ APP_MODE: "mock", GENERATION_MODE: "real" }, "GENERATION_MODE"],
    [{ APP_MODE: "live", SPEECH_MODE: "mock" }, "SPEECH_MODE"],
    [{ APP_MODE: "live", EPISODE_PLANNER_MODE: "mock" }, "EPISODE_PLANNER_MODE"]
  ];
  for (const [env, name] of cases) {
    const result = resolveRuntimeMode(env);
    assert.equal(result.ok, false, JSON.stringify(env));
    assert.equal(result.errors[0].code, "RUNTIME_MODE_CONTRADICTION");
    assert.ok(result.errors[0].message.includes(name));
    assert.match(result.errors[0].message, /ALLOW_MODE_OVERRIDES=1/);
  }
  // Redundant but equal old variables are harmless.
  assert.equal(resolveRuntimeMode({ APP_MODE: "mock", SPEECH_MODE: "mock", GENERATION_MODE: "mock" }).ok, true);
  assert.equal(resolveRuntimeMode({ APP_MODE: "live", SPEECH_MODE: "azure", GENERATION_MODE: "real", EPISODE_PLANNER_MODE: "ai" }).appMode, "live");
});

test("a deliberate developer override is allowed only with ALLOW_MODE_OVERRIDES=1 and is reported as custom", () => {
  const result = resolveRuntimeMode({ APP_MODE: "mock", SPEECH_MODE: "real", ALLOW_MODE_OVERRIDES: "1" });
  assert.equal(result.ok, true);
  assert.equal(result.appMode, "custom");
  assert.deepEqual(result.overrides, ["SPEECH_MODE"]);
  assert.deepEqual(modesOf(result), { plannerMode: "mock", generationMode: "mock", speechMode: "real" });
  assert.equal(result.label, MODE_LABELS.custom);
  assert.match(result.warning, /платной/);
  for (const flag of ["0", "no", "", "2"]) {
    assert.equal(resolveRuntimeMode({ APP_MODE: "mock", SPEECH_MODE: "real", ALLOW_MODE_OVERRIDES: flag }).ok, false, flag);
  }
  assert.equal(resolveRuntimeMode({ APP_MODE: "mock", SPEECH_MODE: "real", ALLOW_MODE_OVERRIDES: "true" }).ok, true);
});

test("old variables alone: all mock or all live are understood, anything mixed or incomplete is refused", () => {
  const mock = resolveRuntimeMode({ EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" });
  assert.deepEqual([mock.ok, mock.appMode, mock.source], [true, "mock", "legacy"]);
  assert.match(mock.notes[0], /APP_MODE=mock/);
  assert.equal(resolveRuntimeMode({ EPISODE_PLANNER_MODE: "mock" }).appMode, "mock", "unset ones default to mock");

  const live = resolveRuntimeMode({ EPISODE_PLANNER_MODE: "ai", GENERATION_MODE: "real", SPEECH_MODE: "azure" });
  assert.deepEqual([live.ok, live.appMode, live.source], [true, "live", "legacy"]);
  assert.deepEqual(modesOf(live), LIVE);

  for (const env of [
    { SPEECH_MODE: "azure" },
    { EPISODE_PLANNER_MODE: "ai" },
    { GENERATION_MODE: "real" },
    { EPISODE_PLANNER_MODE: "ai", GENERATION_MODE: "real" },
    { EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "real" },
    { EPISODE_PLANNER_MODE: "ai", GENERATION_MODE: "mock", SPEECH_MODE: "mock" }
  ]) {
    const result = resolveRuntimeMode(env);
    assert.equal(result.ok, false, JSON.stringify(env));
    assert.equal(result.errors[0].code, "RUNTIME_MODE_AMBIGUOUS");
    assert.match(result.errors[0].message, /APP_MODE=mock или APP_MODE=live/);
  }
  const developer = resolveRuntimeMode({ EPISODE_PLANNER_MODE: "ai", ALLOW_MODE_OVERRIDES: "1" });
  assert.deepEqual([developer.ok, developer.appMode], [true, "custom"]);
});

test("live readiness mirrors what the real providers need, and names only the settings that are missing", () => {
  const missingOf = (env) => resolveRuntimeMode(env).missingLiveConfig.map((entry) => [entry.label, entry.variables]);
  const azureModel = { MODEL_PROVIDER: "azure_openai", AZURE_OPENAI_ENDPOINT: "https://example.invalid", AZURE_OPENAI_API_KEY: "k", AZURE_OPENAI_DEPLOYMENT: "d" };

  // A key and a region are not enough for Azure Speech: the voice is required too.
  assert.deepEqual(
    missingOf({ APP_MODE: "live", ...azureModel, AZURE_SPEECH_KEY: "k", AZURE_SPEECH_REGION: "westeurope" }),
    [["озвучка (Azure Speech)", ["AZURE_SPEECH_VOICE"]]]
  );
  // Nothing about speech set: key, voice and region/endpoint are all listed.
  assert.deepEqual(
    missingOf({ APP_MODE: "live", ...azureModel }),
    [["озвучка (Azure Speech)", ["AZURE_SPEECH_KEY", "AZURE_SPEECH_VOICE", "AZURE_SPEECH_REGION или AZURE_SPEECH_ENDPOINT"]]]
  );
  // An explicit endpoint replaces the region; blank values count as missing.
  assert.deepEqual(
    missingOf({ APP_MODE: "live", ...azureModel, AZURE_SPEECH_KEY: "k", AZURE_SPEECH_VOICE: " ", AZURE_SPEECH_ENDPOINT: "https://e.invalid" }),
    [["озвучка (Azure Speech)", ["AZURE_SPEECH_VOICE"]]]
  );
  // The model check follows MODEL_PROVIDER, as the real provider does (its default is openai_compatible).
  const speechOk = { AZURE_SPEECH_KEY: "k", AZURE_SPEECH_VOICE: "v", AZURE_SPEECH_REGION: "r" };
  assert.deepEqual(
    missingOf({ APP_MODE: "live", ...speechOk, AZURE_OPENAI_API_KEY: "k" }),
    [["модель (совместимый API)", ["MODEL_BASE_URL", "MODEL_API_KEY", "MODEL_NAME"]]]
  );
  assert.deepEqual(
    missingOf({ APP_MODE: "live", ...speechOk, MODEL_PROVIDER: "azure_openai", AZURE_OPENAI_API_KEY: "k" }),
    [["модель (Azure OpenAI)", ["AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_DEPLOYMENT"]]]
  );
  assert.deepEqual(missingOf({ APP_MODE: "live", ...speechOk, MODEL_PROVIDER: "nope" }).map((entry) => entry[1]), [["MODEL_PROVIDER"]]);

  // A developer mix is only checked for the services that are really live.
  assert.deepEqual(missingOf({ APP_MODE: "mock", GENERATION_MODE: "real", ALLOW_MODE_OVERRIDES: "1" }).map((entry) => entry[0]), ["модель (совместимый API)"]);
  assert.deepEqual(missingOf({ APP_MODE: "mock", SPEECH_MODE: "real", ALLOW_MODE_OVERRIDES: "1" }).map((entry) => entry[0]), ["озвучка (Azure Speech)"]);
  assert.deepEqual(missingOf({ APP_MODE: "mock" }), [], "the demo needs no provider settings");
});

test("the report names missing live settings but never contains a value or a secret", () => {
  const SECRET = "super-secret-key-value-123";
  const complete = resolveRuntimeMode({
    APP_MODE: "live", MODEL_PROVIDER: "azure_openai",
    AZURE_OPENAI_ENDPOINT: "https://example.invalid", AZURE_OPENAI_API_KEY: SECRET, AZURE_OPENAI_DEPLOYMENT: "d",
    AZURE_SPEECH_KEY: SECRET, AZURE_SPEECH_VOICE: "ja-JP-NanamiNeural", AZURE_SPEECH_REGION: "westeurope"
  });
  assert.deepEqual(complete.missingLiveConfig, []);
  const incomplete = resolveRuntimeMode({ APP_MODE: "live", MODEL_PROVIDER: "azure_openai", AZURE_OPENAI_API_KEY: SECRET });
  assert.equal(incomplete.ok, true);
  assert.equal(incomplete.missingLiveConfig.length, 2);
  assert.equal(resolveRuntimeMode({ APP_MODE: "mock" }).missingLiveConfig.length, 0, "the demo needs no provider settings");
  for (const result of [complete, incomplete, resolveRuntimeMode({ APP_MODE: "mock", AZURE_OPENAI_API_KEY: SECRET, SPEECH_MODE: "real" })]) {
    assert.ok(!JSON.stringify(result).includes(SECRET));
  }
  const refused = resolveRuntimeMode({ APP_MODE: "mock", SPEECH_MODE: "real", AZURE_SPEECH_KEY: SECRET });
  assert.ok(!JSON.stringify(refused).includes(SECRET));
});

test("the effective environment carries the resolved modes over the originals and keeps everything else", () => {
  const env = { APP_MODE: "mock", PORT: "3000", AZURE_SPEECH_KEY: "k", SPEECH_MODE: "mock" };
  const effective = buildEffectiveEnv(env, resolveRuntimeMode(env));
  assert.deepEqual([effective.EPISODE_PLANNER_MODE, effective.GENERATION_MODE, effective.SPEECH_MODE], ["mock", "mock", "mock"]);
  assert.equal(effective.PORT, "3000");
  assert.equal(effective.AZURE_SPEECH_KEY, "k");
  assert.equal(env.GENERATION_MODE, undefined, "the original environment is not mutated");
});

// --- the running server ---------------------------------------------------------------

async function withServer(env, fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-mode-"));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const cloud = await createCloudFixture(base, libraryStore);
  const server = createAppServer({
    ...cloud,
    env,
    artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts"), env }),
    libraryStore,
    studyContextStore: createStudyContextStore({ filePath: path.join(base, "study-context.json") })
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(origin, base, cloud.service);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(base, { recursive: true, force: true });
  }
}

async function generate(origin, extra) {
  const response = await fetch(`${origin}/api/generate-episode`, {
    method: "POST",
    headers: await ownerHeaders(Number(new URL(origin).port)),
    body: JSON.stringify({ input: { text: "Practice ～たら: если пойдёт дождь, я останусь дома.", images: [] }, practiceFormat: "active_production_drill", ...extra })
  });
  return { status: response.status, body: await response.json() };
}

// Replace the global fetch (the only way the model and speech providers leave the process)
// with a recorder, so a test can prove whether anything tried to leave.
async function recordingOutbound(fn) {
  const original = global.fetch;
  const outbound = [];
  global.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith("http://127.0.0.1")) {
      return original(url, init);
    }
    outbound.push(target);
    return { ok: false, status: 503, headers: { get: () => null }, text: async () => "stubbed", json: async () => ({}) };
  };
  try {
    return await fn(outbound);
  } finally {
    global.fetch = original;
  }
}

test("the server refuses to start with a contradictory or ambiguous configuration", () => {
  for (const env of [{ APP_MODE: "mock", SPEECH_MODE: "real" }, { SPEECH_MODE: "azure" }, { APP_MODE: "banana" }]) {
    assert.throws(() => createAppServer({ env }), (error) => error instanceof RuntimeModeError && error.errors.length > 0);
  }
});

test("GET /api/runtime-modes reports the one resolved mode for mock, live and a developer override", async () => {
  await withServer({ APP_MODE: "mock" }, async (origin) => {
    const body = await (await fetch(`${origin}/api/runtime-modes`)).json();
    assert.deepEqual([body.appMode, body.appModeLabel], ["mock", "Демо (без платных вызовов)"]);
    assert.deepEqual([body.plannerMode, body.generationMode, body.speechMode, body.speechProvider], ["mock", "mock", "mock", "mock"]);
    assert.deepEqual([body.isPlannerMock, body.isGenerationMock, body.isSpeechMock], [true, true, true]);
    assert.match(body.modeWarning, /синтетический/);
  });
  await withServer({ APP_MODE: "live", AZURE_OPENAI_API_KEY: "x" }, async (origin) => {
    const body = await (await fetch(`${origin}/api/runtime-modes`)).json();
    assert.deepEqual([body.appMode, body.appModeLabel], ["live", "Рабочий (Azure)"]);
    assert.deepEqual([body.plannerMode, body.generationMode, body.speechMode, body.speechProvider], ["ai", "real", "real", "azure"]);
    assert.equal(body.missingLiveConfig.length, 2, "names of what is missing, never values");
    assert.ok(body.missingLiveConfig.every((line) => /[A-Z_]{6,}/.test(line)), "each line names the missing variables");
    assert.ok(!JSON.stringify(body).includes('"x"'));
  });
  await withServer({ APP_MODE: "mock", SPEECH_MODE: "real", ALLOW_MODE_OVERRIDES: "1" }, async (origin) => {
    const body = await (await fetch(`${origin}/api/runtime-modes`)).json();
    assert.deepEqual([body.appMode, body.modeOverrides], ["custom", ["SPEECH_MODE"]]);
  });
});

test("mock mode runs the mock planner, generator and speech: a full episode is saved with zero outbound calls", async () => {
  await recordingOutbound(async (outbound) => {
    await withServer({ APP_MODE: "mock", AZURE_OPENAI_API_KEY: "would-be-paid", AZURE_SPEECH_KEY: "would-be-paid" }, async (origin, _base, service) => {
      const result = await generate(origin);
      assert.equal(result.status, 200);
      await commitPending(service);
      assert.equal(result.body.status, "ok");
      const lessons = (await (await fetch(`${origin}/api/library/episodes`)).json()).episodes;
      assert.equal(lessons.length, 1);
      assert.equal(result.body.diagnostics.speechMode, "mock");
      assert.equal(result.body.diagnostics.generationMode, "mock");
      assert.equal(lessons[0].studyReady, false, "a mock episode is never study material");
      assert.equal(lessons[0].audioKind, "test_audio");
    });
    assert.deepEqual(outbound, [], "no model or speech request left the process");
  });
});

test("the legacy mock triple behaves exactly like APP_MODE=mock", async () => {
  await recordingOutbound(async (outbound) => {
    await withServer({ EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock" }, async (origin) => {
      assert.equal((await generate(origin)).status, 200);
    });
    assert.deepEqual(outbound, []);
  });
});

test("live mode really builds the real services: the planner and the generator try to reach the provider", async () => {
  await recordingOutbound(async (outbound) => {
    await withServer({
      APP_MODE: "live",
      MODEL_PROVIDER: "azure_openai",
      AZURE_OPENAI_ENDPOINT: "https://live-test.invalid",
      AZURE_OPENAI_API_KEY: "test-key",
      AZURE_OPENAI_DEPLOYMENT: "test-deployment",
      AZURE_SPEECH_KEY: "test-key",
      AZURE_SPEECH_REGION: "westeurope"
    }, async (origin) => {
      const result = await generate(origin);
      assert.notEqual(result.status, 200, "the stubbed provider fails, so nothing is saved");
      assert.equal((await (await fetch(`${origin}/api/library/episodes`)).json()).episodes.length, 0);
    });
    assert.ok(outbound.some((url) => url.startsWith("https://live-test.invalid")), `expected a provider call, saw: ${outbound.join(", ")}`);
  });
});

test("the badge and the services agree under a developer override: speech real, everything else mock", async () => {
  await recordingOutbound(async (outbound) => {
    await withServer({
      APP_MODE: "mock", SPEECH_MODE: "real", ALLOW_MODE_OVERRIDES: "1", AZURE_SPEECH_KEY: "test-key", AZURE_SPEECH_REGION: "westeurope"
    }, async (origin) => {
      const body = await (await fetch(`${origin}/api/runtime-modes`)).json();
      assert.deepEqual([body.plannerMode, body.generationMode, body.speechMode], ["mock", "mock", "real"]);
      await generate(origin);
    });
    assert.ok(outbound.every((url) => /speech\.microsoft\.com|westeurope/.test(url)), `only speech may leave: ${outbound.join(", ")}`);
    assert.ok(outbound.length > 0, "the real speech service is what was selected");
  });
});
