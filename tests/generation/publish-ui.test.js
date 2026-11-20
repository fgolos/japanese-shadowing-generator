"use strict";

// The desktop "publish to iPhone" API (issue #46), on the REAL app server with a local mock of Supabase,
// synthetic episodes and temporary folders. Nothing here uploads real audio or touches a real library.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { createAppServer } = require("../../server/index");
const { createLibraryStore } = require("../../server/generation/libraryStore");
const { createArtifactStore } = require("../../server/generation/artifactStore");
const { createApprovalStore } = require("../../server/publication/approvalStore");
const { approveEpisode, STATUS, inspectEpisodes } = require("../../server/publication/publicationPackage");
const { createPublishService } = require("../../server/cloudPublish/uiService");
const { checkLocalRequest, LOOPBACK_ADDRESSES } = require("../../server/cloudPublish/uiGuard");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");
const { seedSynthetic } = require("../../server/cloudPoc/checks");
const { startMockSupabase } = require("./support/mockSupabase");

const study = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, getMinnaCatalog());
const PASSWORD = "owner-password-1";
const mp3 = (seed, length = 3000) => Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from(Array.from({ length }, (_, i) => (i * seed) % 251))]);

function pkg({ title, audio, speech = "azure", generation = "real" }) {
  return {
    storageKind: "episode_real_package", formatVersion: "episode_v1", episodeType: "podcast_drill",
    generationResult: { kind: "episode_v1", formatVersion: "episode_v1", episode: { format: "podcast_drill", episode_type: "active_production_drill", title, topic: title, language: "ja", sections: [{ id: "s", type: "setup", steps: [{ id: "a", role: "narrator_ru", text: "TRANSCRIPT-MARKER", repeatCount: 1, pauseAfterMs: 0 }] }] } },
    settings: {}, diagnostics: { generationMode: generation, speechMode: speech },
    validationMeta: { requestedTopic: title, calculatedEstimatedDurationSec: 60 }, requestId: `req-${title}`,
    sourceInputs: { input: { text: "PRIVATE-SOURCE-MARKER", images: [] }, practiceFormat: "active_production_drill", practiceLength: "normal" },
    sync: { sampleRate: 8000, durationMs: 1000, instances: [{ sourceStepId: "a", startMs: 0, speechEndMs: 900, endMs: 60000 }] },
    scriptText: "TRANSCRIPT-MARKER", audioBuffer: audio, study
  };
}

async function withWorld(fn, { mockOptions, config = {} } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "publish-ui-"));
  const libraryRoot = path.join(base, "library");
  const libraryStore = createLibraryStore({ libraryRoot });
  const mock = await startMockSupabase(mockOptions);
  await seedSynthetic({ config: mock.config, audio: mp3(5, 800), durationSec: 20 });
  mock.writes.length = 0;
  const env = {
    ...process.env, EPISODE_PLANNER_MODE: "mock", GENERATION_MODE: "mock", SPEECH_MODE: "mock",
    SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test",
    CLOUD_LISTENER_URL: "https://listener.example.test", PUBLICATION_ROOT: path.join(base, "publication"), ...config
  };
  const server = createAppServer({
    env, libraryStore, artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    studyContextStore: require("../../server/studyContextStore").createStudyContextStore({ filePath: path.join(base, "study.json") })
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const approvalStore = createApprovalStore({ env, libraryRoot });
  const world = {
    base, libraryRoot, libraryStore, approvalStore, mock, port, server, password: PASSWORD, token: null,
    origin: `http://127.0.0.1:${port}`,
    // A request the way the app's own page makes it; `headers` overrides or (with undefined) removes.
    call(method, url, { body, headers = {} } = {}) {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const base = { host: `127.0.0.1:${port}`, origin: world.origin, "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { "content-type": "application/json" }), ...(world.token ? { "x-publish-token": world.token } : {}) };
      const finalHeaders = { ...base, ...headers };
      for (const key of Object.keys(finalHeaders)) if (finalHeaders[key] === undefined) delete finalHeaders[key];
      if (payload !== undefined) finalHeaders["content-length"] = Buffer.byteLength(payload);
      return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: finalHeaders, setHost: false }, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); resolve({ status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }); });
        });
        req.on("error", reject);
        if (payload !== undefined) req.write(payload);
        req.end();
      });
    },
    async start() { const config = await world.call("GET", "/api/publish/config"); world.token = config.json.token; return config; },
    async episode(title, audio = mp3(7), { approve = true } = {}) {
      const id = (await libraryStore.saveLessonPackage(pkg({ title, audio }))).lessonId;
      if (approve) await approveEpisode({ libraryStore, approvalStore, lessonId: id });
      return id;
    },
    status: async (id) => (await world.call("GET", `/api/publish/episodes/${id}`)).json.episode,
    plan: (id, extra = {}) => world.call("POST", "/api/publish/plan", { body: { lessonId: id, password: world.password, ...extra } }),
    async finish(jobId) {
      for (let i = 0; i < 400; i += 1) {
        const job = (await world.call("GET", `/api/publish/jobs/${jobId}`)).json.job;
        if (job.state !== "running") return job;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      assert.fail("the job did not finish");
    },
    async publish(id) {
      const planned = await world.plan(id);
      assert.equal(planned.status, 200, planned.text);
      const started = await world.call("POST", "/api/publish/jobs", { body: { sessionId: planned.json.plan.sessionId, planId: planned.json.plan.planId, kind: "apply" } });
      assert.equal(started.status, 202, started.text);
      return { planned, job: await world.finish(started.json.jobId) };
    },
    cloudIds: () => [...mock.episodes.keys()].sort(),
    allText: [],
    uiDir: () => path.join(base, "publication", "ui")
  };
  try {
    await world.start();
    await fn(world);
  } finally {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections && server.closeAllConnections(); });
    await mock.close();
    // The server's close handler is still removing its package copy; retry if Windows says the folder is busy.
    await fsp.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

const listUiDir = (world) => (fs.existsSync(world.uiDir()) ? fs.readdirSync(world.uiDir()) : []);

// ---- the guard: who may call these endpoints ------------------------------------------------------------

const fakeReq = (overrides = {}) => ({
  socket: { remoteAddress: "127.0.0.1" },
  headers: { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin", "content-type": "application/json", "x-publish-token": "tok" },
  ...overrides,
  ...(overrides.headers ? { headers: { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin", "content-type": "application/json", "x-publish-token": "tok", ...overrides.headers } } : {})
});
const verdict = (req, write = true) => checkLocalRequest(req, { needsToken: true, token: "tok", isWrite: write });

test("the guard accepts only the app's own page on this PC and fails closed on everything else", () => {
  assert.deepEqual(verdict(fakeReq()), { ok: true });
  assert.equal(verdict(fakeReq({ socket: { remoteAddress: "192.168.1.50" } })).reason, "not_loopback", "another machine");
  assert.equal(verdict(fakeReq({ socket: { remoteAddress: "::ffff:192.168.1.50" } })).reason, "not_loopback");
  assert.equal(verdict(fakeReq({ socket: {} })).reason, "not_loopback", "an unknown peer is refused");
  assert.equal(verdict({ headers: fakeReq().headers }).reason, "not_loopback", "no socket at all");
  for (const address of LOOPBACK_ADDRESSES) assert.equal(verdict(fakeReq({ socket: { remoteAddress: address } })).ok, true, address);
  for (const host of ["evil.example", "localhost.evil.example", "127.0.0.1.evil.example", "evil@localhost", "localhost:3000@evil", "", "192.168.1.5:3000", "localhost/../x"]) {
    assert.equal(verdict(fakeReq({ headers: { host, origin: `http://${host}` } })).reason, "bad_host", `host ${host}`);
  }
  for (const header of ["x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip", "via"]) {
    assert.equal(verdict(fakeReq({ headers: { [header]: "1.2.3.4" } })).reason, "proxied", header);
  }
  assert.equal(verdict(fakeReq({ headers: { "sec-fetch-site": "cross-site" } })).reason, "cross_site");
  assert.equal(verdict(fakeReq({ headers: { "sec-fetch-site": "same-site" } })).reason, "cross_site", "another localhost port is same-site, not same-origin");
  assert.equal(verdict(fakeReq({ headers: { origin: "http://localhost:8080" } })).reason, "bad_origin", "another local port");
  assert.equal(verdict(fakeReq({ headers: { origin: "https://evil.example" } })).reason, "bad_origin");
  assert.equal(verdict(fakeReq({ headers: { origin: "null" } })).reason, "bad_origin");
  const noOrigin = fakeReq(); delete noOrigin.headers.origin;
  assert.equal(verdict(noOrigin).reason, "no_origin", "a state-changing request must name its origin");
  assert.equal(verdict(fakeReq({ headers: { "content-type": "text/plain" } })).reason, "not_json", "no form-style requests");
  assert.equal(verdict(fakeReq({ headers: { "content-type": "application/x-www-form-urlencoded" } })).reason, "not_json");
  assert.equal(verdict(fakeReq({ headers: { "x-publish-token": "other" } })).reason, "bad_token");
  assert.equal(verdict(fakeReq({ headers: { "x-publish-token": "" } })).reason, "bad_token");
  const noToken = fakeReq(); delete noToken.headers["x-publish-token"];
  assert.equal(verdict(noToken).reason, "bad_token");
  const read = fakeReq(); delete read.headers.origin; delete read.headers["content-type"];
  assert.equal(verdict(read, false).ok, true, "a plain read may omit Origin (the token still applies)");
});

test("over real HTTP: a wrong Host, origin, content type or token is refused before anything happens", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("A");
    const authBefore = world.mock.log.length;
    const attempts = [
      { headers: { host: "evil.example" } },
      { headers: { host: "localhost.evil.example:3000", origin: "http://localhost.evil.example:3000" } },
      { headers: { origin: "https://evil.example" } },
      { headers: { origin: undefined } },
      { headers: { "sec-fetch-site": "cross-site" } },
      { headers: { "content-type": "text/plain" } },
      { headers: { "x-publish-token": undefined } },
      { headers: { "x-publish-token": "0".repeat(64) } },
      { headers: { "x-forwarded-for": "8.8.8.8" } }
    ];
    for (const attempt of attempts) {
      const response = await world.plan(id, { password: PASSWORD, ...{} }).catch(() => null);
      assert.equal(response.status, 200, "the same call is fine without the bad header");
      await world.call("POST", "/api/publish/cancel", { body: { sessionId: response.json.plan.sessionId } });
      const refused = await world.call("POST", "/api/publish/plan", { body: { lessonId: id, password: PASSWORD }, ...attempt });
      assert.equal(refused.status, 403, JSON.stringify(attempt));
      assert.equal(refused.json.code, "PUBLISH_FORBIDDEN");
      assert.doesNotMatch(refused.text, new RegExp(world.token));
    }
    const reads = ["/api/publish/episodes/" + id, "/api/publish/jobs/abc"];
    for (const url of reads) {
      assert.equal((await world.call("GET", url, { headers: { "x-publish-token": undefined } })).status, 403, `${url} needs the token`);
      assert.equal((await world.call("GET", url, { headers: { host: "evil.example" } })).status, 403);
    }
    // The config (and so the token) is not readable from another host either.
    assert.equal((await world.call("GET", "/api/publish/config", { headers: { host: "evil.example" } })).status, 403);
    assert.equal((await world.call("GET", "/api/publish/config", { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    // The refused ones never reached Supabase: only the 9 deliberate good sign-ins above did.
    assert.equal(world.mock.log.slice(authBefore).filter((line) => line === "POST /auth/v1/token").length, attempts.length);
    assert.deepEqual(world.mock.writes, []);
  });
});

test("the token changes with every server start and is not in any other response", async () => {
  let first;
  await withWorld(async (world) => { first = world.token; assert.match(first, /^[0-9a-f]{64}$/); const page = await world.call("GET", "/app/", { headers: {} }); assert.ok(!page.text.includes(first)); });
  await withWorld(async (world) => assert.notEqual(world.token, first));
});

// ---- configuration --------------------------------------------------------------------------------------

test("the config says what is missing in plain terms and never returns the publishable key or any password", async () => {
  await withWorld(async (world) => {
    const config = (await world.call("GET", "/api/publish/config")).json;
    assert.equal(config.configured, true);
    assert.equal(config.email, "owner@example.test");
    assert.equal(config.destinationHost, new URL(world.mock.url).host);
    assert.equal(config.listenerUrl, "https://listener.example.test");
    assert.doesNotMatch(JSON.stringify(config), new RegExp(`${world.mock.publishableKey}|${PASSWORD}`));
  });
  await withWorld(async (world) => {
    const config = (await world.call("GET", "/api/publish/config")).json;
    assert.deepEqual([config.configured, config.missing], [false, ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "CLOUD_PUBLISH_EMAIL"]]);
    const refused = await world.plan("11111111-2222-4333-8444-555555555555");
    assert.equal(refused.status, 412);
    assert.match(refused.json.userMessage, /\.env/);
  }, { config: { SUPABASE_URL: "", SUPABASE_PUBLISHABLE_KEY: "", CLOUD_PUBLISH_EMAIL: "" } });
  await withWorld(async (world) => {
    const config = (await world.call("GET", "/api/publish/config")).json;
    assert.equal(config.configured, false, "a secret key is not accepted as configuration");
  }, { config: { SUPABASE_PUBLISHABLE_KEY: "sb_secret_abcdefghijklmnopqrstuv" } });
});

// ---- status and approval --------------------------------------------------------------------------------

test("status shows what the phone would see, only allow-listed details, and refuses test audio and unknown ids", async () => {
  await withWorld(async (world) => {
    const real = await world.episode("Real", mp3(3), { approve: false });
    const tone = (await world.libraryStore.saveLessonPackage(pkg({ title: "Tone", audio: mp3(9), speech: "mock", generation: "mock" }))).lessonId;
    const view = await world.status(real);
    assert.deepEqual([view.state, view.title, view.metadata.lessonNumber, view.metadata.requestedTopicIds], ["not_approved", "Real", 25, ["mn-25-tara", "mn-25-temo"]]);
    assert.match(view.revision, /^[0-9a-f]{16}$/);
    assert.ok(view.bytes > 3000 && view.sizeText);
    assert.doesNotMatch(JSON.stringify(view), /TRANSCRIPT-MARKER|PRIVATE-SOURCE-MARKER|req-|sourceInputs|diagnostics/);
    assert.equal((await world.status(tone)).state, "not_study_ready");
    assert.equal((await world.call("GET", "/api/publish/episodes/not-an-id")).status, 400);
    assert.equal((await world.call("GET", "/api/publish/episodes/11111111-2222-4333-8444-555555555555")).status, 404);
  });
});

test("approval is explicit, covers exactly what was reviewed, and is refused if the episode changed meanwhile", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real", mp3(3), { approve: false });
    const other = await world.episode("Other", mp3(9), { approve: false });
    const view = await world.status(id);
    const approve = (body) => world.call("POST", "/api/publish/approve", { body: { lessonId: id, ...body } });

    assert.equal((await approve({ revision: "0".repeat(16), metadataHash: view.metadataHash })).status, 409, "a different recording than the one reviewed");
    assert.equal((await approve({ revision: view.revision, metadataHash: "x" })).status, 409, "different details than the ones reviewed");
    assert.equal((await approve({})).status, 409);
    assert.equal((await world.status(id)).state, "not_approved", "nothing was approved by a refused request");

    // The episode is renamed after the owner looked at it: the stale review does not approve the new title.
    await world.libraryStore.updateLesson(id, { displayName: "Renamed" });
    const stale = await approve({ revision: view.revision, metadataHash: view.metadataHash });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, "PUBLISH_REVIEW_STALE");
    assert.equal((await world.status(id)).state, "not_approved");

    const fresh = await world.status(id);
    const done = await approve({ revision: fresh.revision, metadataHash: fresh.metadataHash });
    assert.equal(done.status, 200, done.text);
    assert.equal(done.json.episode.state, "approved");
    assert.equal(done.json.episode.title, "Renamed");
    assert.equal((await world.status(other)).state, "not_approved", "no other episode was approved");

    // A later rename needs a new approval, shown as such.
    await world.libraryStore.updateLesson(id, { displayName: "Renamed again" });
    const changed = await world.status(id);
    assert.deepEqual([changed.state, changed.changes], ["needs_reapproval", ["title"]]);
    assert.deepEqual(world.mock.writes, [], "approving touches no cloud");
  });
});

test("test audio and the synthetic tone can never be approved from the screen", async () => {
  await withWorld(async (world) => {
    const tone = (await world.libraryStore.saveLessonPackage(pkg({ title: "Tone", audio: mp3(9), speech: "mock", generation: "mock" }))).lessonId;
    const view = await world.status(tone);
    const refused = await world.call("POST", "/api/publish/approve", { body: { lessonId: tone, revision: view.revision || "0".repeat(16), metadataHash: view.metadataHash } });
    assert.equal(refused.status, 409);
    assert.match(refused.json.userMessage, /тестовая запись/i);
    assert.equal(Object.keys((await world.approvalStore.read()).approvals).length, 0);
  });
});

// ---- plan: read-only ------------------------------------------------------------------------------------

test("a plan needs a current approval, signs in as the owner only, and changes nothing in the cloud", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real", mp3(3), { approve: false });
    const logStart = world.mock.log.length;
    const noApproval = await world.plan(id);
    assert.equal(noApproval.status, 409);
    assert.equal(noApproval.json.code, "PUBLISH_NEEDS_APPROVAL");
    assert.equal(world.mock.log.slice(logStart).filter((line) => line.startsWith("POST /auth")).length, 0, "no sign-in before approval");

    const view = await world.status(id);
    await world.call("POST", "/api/publish/approve", { body: { lessonId: id, revision: view.revision, metadataHash: view.metadataHash } });

    world.password = "wrong-password";
    const wrong = await world.plan(id);
    assert.equal(wrong.status, 401);
    assert.doesNotMatch(wrong.text, /wrong-password/);
    world.password = "stranger-password-1";
    const stranger = await world.plan(id, {});
    assert.equal(stranger.status, 401, "the e-mail is fixed by the configuration: the stranger's password does not open the owner account");

    world.password = PASSWORD;
    const planned = await world.plan(id);
    assert.equal(planned.status, 200, planned.text);
    const plan = planned.json.plan;
    assert.deepEqual([plan.entry.action, plan.entry.title, plan.audioLeavesPc, plan.nothingToDo, plan.blockers], ["new", "Real", true, false, []]);
    assert.equal(plan.destination, new URL(world.mock.url).host);
    assert.ok(plan.uploadBytes > 3000 && plan.uploadText);
    assert.equal(plan.protectedRecords, 1, "the synthetic test tone is protected and untouched");
    assert.match(plan.planId, /^[0-9a-f]{12}$/);
    assert.deepEqual(world.mock.writes, [], "planning wrote nothing");
    assert.doesNotMatch(planned.text, new RegExp(`${PASSWORD}|${world.mock.publishableKey}|eyJ`), "no password, key or token in the answer");
    assert.equal(listUiDir(world).length, 1, "one package copy for the one chosen episode");
    await world.call("POST", "/api/publish/cancel", { body: { sessionId: plan.sessionId } });
    assert.deepEqual(listUiDir(world), [], "cancelling removes the package copy");
    assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "and signs out");
  });
});

test("passwords are rate-limited: five failures lock further attempts for a while, even with the right password", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    world.password = "wrong-password";
    for (let i = 0; i < 5; i += 1) assert.equal((await world.plan(id)).status, 401);
    world.password = PASSWORD;
    const locked = await world.plan(id);
    assert.equal(locked.status, 429);
    assert.match(locked.json.userMessage, /Слишком много неудачных попыток/);
  });
});

// ---- apply ------------------------------------------------------------------------------------------------

test("publishing sends only the chosen episode, uploads before the catalog row, verifies it, and ends the session", async () => {
  await withWorld(async (world) => {
    const chosen = await world.episode("Chosen", mp3(3));
    const other = await world.episode("Other approved", mp3(9));
    const { planned, job } = await world.publish(chosen);
    assert.equal(job.state, "done", JSON.stringify(job));
    assert.deepEqual([job.result.applied, job.result.verified, job.result.checked, job.result.problems], [true, true, 1, []]);
    assert.deepEqual(job.steps.filter((s) => s !== "final_check"), ["uploaded", "verified_upload", "catalog_added"]);
    assert.equal(job.steps.at(-1), "final_check");

    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", chosen].sort(), "the other approved episode was NOT published");
    assert.ok(!world.cloudIds().includes(other));
    const row = world.mock.episodes.get(chosen);
    assert.equal(row.audio_path, `episodes/${chosen}/${row.revision}.mp3`);
    assert.equal(world.mock.objects.get(row.audio_path).length, (await world.status(chosen)).bytes);

    const order = world.mock.writes.map((w) => (w.path.startsWith("/storage/") ? "storage" : "catalog"));
    assert.deepEqual(order, ["storage", "catalog"], "bytes before the pointer");
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE" && w.upsert !== "true"), "no delete, no overwrite");
    assert.ok(world.mock.episodes.has("poc-synthetic-tone"), "the synthetic fixture is preserved");

    assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "the owner session was ended");
    assert.deepEqual(listUiDir(world), [], "the package copy is removed");
    // The session is gone: the same plan cannot be used again.
    const again = await world.call("POST", "/api/publish/jobs", { body: { sessionId: planned.json.plan.sessionId, planId: planned.json.plan.planId, kind: "apply" } });
    assert.equal(again.status, 409);
    assert.equal((await world.status(chosen)).state, "approved");
  });
});

test("publishing needs the exact reviewed plan: a different plan id or session starts nothing", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const planned = await world.plan(id);
    const { sessionId, planId } = planned.json.plan;
    for (const body of [
      { sessionId, planId: "0".repeat(12), kind: "apply" }, { sessionId, planId: "", kind: "apply" }, { sessionId: "f".repeat(48), planId, kind: "apply" },
      { sessionId: "", planId, kind: "apply" }, { sessionId, planId, kind: "delete" }, { sessionId, planId, kind: "unpublish" }
    ]) {
      const refused = await world.call("POST", "/api/publish/jobs", { body });
      assert.ok([400, 409].includes(refused.status), JSON.stringify(body));
    }
    assert.deepEqual(world.mock.writes, []);
    // A plan made for one episode cannot be used for another episode's screen.
    const other = await world.episode("Other");
    assert.equal((await world.plan(other, { sessionId, password: undefined })).status, 409, "the session belongs to the first episode");
    assert.deepEqual(world.mock.writes, []);
  });
});

test("another sign-in (even with a wrong password) never tears down a publication that is uploading", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const planned = await world.plan(id);
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    const gate = { match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/"), times: 1, hold };
    world.mock.faults.push(gate);
    const started = await world.call("POST", "/api/publish/jobs", { body: { sessionId: planned.json.plan.sessionId, planId: planned.json.plan.planId, kind: "apply" } });
    assert.equal(started.status, 202);
    for (let i = 0; i < 200 && !gate.entered; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(gate.entered, "the upload is in flight");

    const other = await world.episode("Another", mp3(11));
    for (const password of ["wrong-password", world.password]) {
      const refused = await world.plan(other, { password });
      assert.equal(refused.status, 409, refused.text);
      assert.equal(refused.json.code, "PUBLISH_BUSY");
    }
    assert.equal(listUiDir(world).length, 1, "the running publication keeps its package copy");
    assert.ok([...world.mock.refreshTokens.values()].some((entry) => !entry.revoked), "its session is still signed in");

    release();
    const job = await world.finish(started.json.jobId);
    assert.deepEqual([job.state, job.result.verified], ["done", true]);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", id].sort(), "only the chosen episode was published");
  });
});

test("two plans at once are refused instead of interleaving, and a plan during a plan leaves no orphaned package copy", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const first = await world.plan(id);
    const [a, b] = await Promise.all([
      world.plan(id, { sessionId: first.json.plan.sessionId, password: undefined }),
      world.plan(id, { sessionId: first.json.plan.sessionId, password: undefined })
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal(listUiDir(world).length, 1, "exactly one package copy, none orphaned");
    const ok = [a, b].find((r) => r.status === 200);
    const started = await world.call("POST", "/api/publish/jobs", { body: { sessionId: ok.json.plan.sessionId, planId: ok.json.plan.planId, kind: "apply" } });
    assert.equal((await world.finish(started.json.jobId)).state, "done");
  });
});

test("approval is bound to the exact inspection it is written from: a change between review and write approves nothing", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real", mp3(7), { approve: false });
    const reviewed = await world.status(id);
    const { approveEpisode: approve } = require("../../server/publication/publicationPackage");
    await assert.rejects(
      approve({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id, beforeApprove: (row) => { if (row.revision !== "0".repeat(16)) throw new Error("changed in between"); } }),
      /changed in between/
    );
    assert.equal((await world.status(id)).state, "not_approved", "nothing was written");
    // The screen path: reviewed revision and details must equal what is approved.
    const approved = await world.call("POST", "/api/publish/approve", { body: { lessonId: id, revision: reviewed.revision, metadataHash: reviewed.metadataHash } });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.episode.revision, reviewed.revision);
  });
});

test("a second publish of the same, already published episode finds nothing to do and can verify it", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    const writes = world.mock.writes.length;
    const planned = await world.plan(id);
    assert.equal(planned.json.plan.nothingToDo, true);
    assert.equal(planned.json.plan.entry.action, "unchanged");
    assert.equal(planned.json.plan.audioLeavesPc, false);
    const started = await world.call("POST", "/api/publish/jobs", { body: { sessionId: planned.json.plan.sessionId, planId: planned.json.plan.planId, kind: "verify" } });
    const job = await world.finish(started.json.jobId);
    assert.deepEqual([job.state, job.result.verified, job.result.applied], ["done", true, false]);
    assert.equal(world.mock.writes.length, writes, "nothing was written");
  });
});

test("a changed title is a details-only update: no audio is sent again", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    await world.libraryStore.updateLesson(id, { displayName: "Renamed" });
    const view = await world.status(id);
    await world.call("POST", "/api/publish/approve", { body: { lessonId: id, revision: view.revision, metadataHash: view.metadataHash } });
    const writes = world.mock.writes.length;
    const { planned, job } = await world.publish(id);
    assert.equal(planned.json.plan.entry.action, "metadata_only");
    assert.equal(planned.json.plan.audioLeavesPc, false);
    assert.equal(job.state, "done");
    assert.equal(world.mock.episodes.get(id).title, "Renamed");
    assert.equal(world.mock.writes.slice(writes).filter((w) => w.path.startsWith("/storage/")).length, 0);
  });
});

test("a plan goes stale if the cloud, the approval or the episode changes before the click, and nothing is changed", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const start = async () => { const planned = await world.plan(id); return { planned, go: () => world.call("POST", "/api/publish/jobs", { body: { sessionId: planned.json.plan.sessionId, planId: planned.json.plan.planId, kind: "apply" } }) }; };

    // 1. someone else changed the cloud
    let { planned, go } = await start();
    world.mock.episodes.set("00000000-0000-4000-8000-000000000099", { id: "00000000-0000-4000-8000-000000000099", revision: "a".repeat(16), audio_path: "episodes/x/y.mp3", title: "Someone else", audio_bytes: 10 });
    let job = await world.finish((await go()).json.jobId);
    assert.deepEqual([job.state, job.error.code], ["error", "PUBLISH_STALE_PLAN"]);
    assert.deepEqual(world.mock.writes, []);
    world.mock.episodes.delete("00000000-0000-4000-8000-000000000099");

    // 2. the approval is revoked before the click
    ({ planned, go } = await start());
    await world.approvalStore.revoke(id);
    job = await world.finish((await go()).json.jobId);
    assert.equal(job.state, "error");
    assert.match(job.error.code, /PUBLISH_(PROVENANCE|STALE_PLAN)/);
    assert.deepEqual(world.mock.writes, [], "no byte left the PC");
    assert.equal((await world.plan(id)).status, 409, "and a new plan asks for approval again");
    await approveEpisode({ libraryStore: world.libraryStore, approvalStore: world.approvalStore, lessonId: id });

    // 3. the recording itself is replaced before the click
    ({ planned, go } = await start());
    await world.libraryStore.replaceLessonPackage(id, pkg({ title: "Real", audio: mp3(33) }));
    job = await world.finish((await go()).json.jobId);
    assert.equal(job.state, "error");
    assert.deepEqual(world.mock.writes, []);
    assert.equal((await world.status(id)).state, "needs_reapproval");
  });
});

test("a lost connection mid-upload leaves no catalog row; a retry without the password finishes the job", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const planned = await world.plan(id);
    world.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/"), times: 1, drop: true });
    const started = await world.call("POST", "/api/publish/jobs", { body: { sessionId: planned.json.plan.sessionId, planId: planned.json.plan.planId, kind: "apply" } });
    const job = await world.finish(started.json.jobId);
    assert.deepEqual([job.state, job.error.code], ["error", "PUBLISH_NETWORK"]);
    assert.ok(!world.cloudIds().includes(id), "nothing points at missing bytes");

    // Retry: the session is still open, so a new plan needs no password (and is not a second sign-in).
    const signIns = world.mock.log.filter((line) => line === "POST /auth/v1/token").length;
    const retry = await world.plan(id, { sessionId: planned.json.plan.sessionId, password: undefined });
    assert.equal(retry.status, 200, retry.text);
    const again = await world.call("POST", "/api/publish/jobs", { body: { sessionId: retry.json.plan.sessionId, planId: retry.json.plan.planId, kind: "apply" } });
    const done = await world.finish(again.json.jobId);
    assert.deepEqual([done.state, done.result.verified], ["done", true]);
    assert.equal(world.mock.log.filter((line) => line === "POST /auth/v1/token").length, signIns, "no second sign-in");
    assert.ok(world.cloudIds().includes(id));
  });
});

test("audio that does not read back identically is never pointed at", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    world.mock.leaks.corruptDownload = true;
    const { job } = await world.publish(id);
    assert.deepEqual([job.state, job.error.code], ["error", "PUBLISH_VERIFY_FAILED"]);
    assert.ok(!world.cloudIds().includes(id));
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE"), "and nothing is deleted to clean up");
  });
});

test("an unreachable or unavailable cloud gives a Russian message and an unchanged library", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const before = JSON.stringify([...await inspectEpisodes({ libraryStore: world.libraryStore, approvalStore: world.approvalStore })].map((r) => [r.id, r.status, r.revision]));
    world.mock.faults.push({ match: (method, p) => p.startsWith("/auth/v1/token"), times: 1, drop: true });
    const down = await world.plan(id);
    assert.equal(down.status, 502);
    assert.equal(down.json.code, "PUBLISH_NETWORK");
    assert.match(down.json.userMessage, /Нет связи с Supabase/);
    assert.equal(JSON.stringify([...await inspectEpisodes({ libraryStore: world.libraryStore, approvalStore: world.approvalStore })].map((r) => [r.id, r.status, r.revision])), before);
  });
});

test("the screen has no way to delete, overwrite or unpublish anything in the cloud", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    for (const url of ["/api/publish/unpublish", "/api/publish/delete", "/api/publish/gc"]) {
      assert.equal((await world.call("POST", url, { body: { lessonId: id } })).status, 404);
    }
    for (const method of ["DELETE", "PUT", "PATCH"]) {
      const refused = await world.call(method, `/api/publish/episodes/${id}`, { body: {} });
      assert.ok([404, 405].includes(refused.status), `${method} -> ${refused.status}`);
    }
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE"));
    assert.ok(world.cloudIds().includes(id) && world.cloudIds().includes("poc-synthetic-tone"));
  });
});

// ---- sessions and secrets ---------------------------------------------------------------------------------

test("a sign-in session expires after inactivity and the package copy goes with it", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "publish-ui-ttl-"));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const approvalStore = createApprovalStore({ libraryRoot: path.join(base, "library") });
  const mock = await startMockSupabase();
  try {
    await seedSynthetic({ config: mock.config, audio: mp3(5, 800) });
    let time = Date.now();
    const service = createPublishService({
      libraryStore, approvalStore, now: () => time,
      env: { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test" }
    });
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real", audio: mp3(3) }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const planned = await service.plan({ lessonId: id, password: PASSWORD });
    time += 16 * 60 * 1000;
    await assert.rejects(service.plan({ lessonId: id, sessionId: planned.sessionId }), (error) => error.code === "PUBLISH_SESSION");
    assert.throws(() => service.startJob({ sessionId: planned.sessionId, planId: planned.planId, kind: "apply" }), (error) => error.code === "PUBLISH_SESSION");
    await service.closeAll();
  } finally {
    await mock.close();
    await fsp.rm(base, { recursive: true, force: true });
  }
});

// ---- lifecycle: sessions and job records of long-running work -------------------------------------------
// A service with short timers and the mock Supabase hold gate: work is held far longer than either timer.

const TTL = 120;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, what) => { for (let i = 0; i < 400; i += 1) { if (await check()) return; await sleep(10); } assert.fail(`timed out: ${what}`); };

async function withShortTimers(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "publish-ui-life-"));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const approvalStore = createApprovalStore({ libraryRoot: path.join(base, "library") });
  const mock = await startMockSupabase();
  const uiDir = path.join(base, "publication", "ui");
  try {
    await seedSynthetic({ config: mock.config, audio: mp3(5, 800) });
    const service = createPublishService({
      libraryStore, approvalStore, sessionTtlMs: TTL, jobKeepMs: TTL,
      env: { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test" }
    });
    const id = (await libraryStore.saveLessonPackage(pkg({ title: "Real", audio: mp3(3) }))).lessonId;
    await approveEpisode({ libraryStore, approvalStore, lessonId: id });
    const hold = (match) => {
      let release;
      const gate = { match, times: 1, hold: new Promise((resolve) => { release = resolve; }) };
      mock.faults.push(gate);
      return { gate, release, entered: () => until(() => gate.entered, "the request to reach the hold gate") };
    };
    const upload = (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/");
    const signedIn = () => [...mock.refreshTokens.values()].filter((entry) => !entry.revoked).length;
    const packages = () => (fs.existsSync(uiDir) ? fs.readdirSync(uiDir).length : 0);
    await fn({ service, mock, id, hold, upload, signedIn, packages, base });
    await service.closeAll();
  } finally {
    await mock.close();
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test("an uploading publication keeps its sign-in and package past the idle timeout, refuses cancel, and is cleaned up after success", async () => {
  await withShortTimers(async ({ service, id, hold, upload, signedIn, packages }) => {
    const planned = await service.plan({ lessonId: id, password: PASSWORD });
    const gate = hold(upload);
    const { jobId } = service.startJob({ sessionId: planned.sessionId, planId: planned.planId, kind: "apply" });
    await gate.entered();
    await sleep(TTL * 4); // far beyond the idle timeout
    assert.equal(signedIn(), 1, "still signed in");
    assert.equal(packages(), 1, "the package copy is still there");
    assert.equal(service.job(jobId).state, "running");
    await assert.rejects(service.cancel(planned.sessionId), (error) => error.code === "PUBLISH_BUSY");
    assert.equal(signedIn(), 1, "a refused cancel ends nothing");
    assert.equal(packages(), 1);

    gate.release();
    await until(() => service.job(jobId).state !== "running", "the job to finish");
    const job = service.job(jobId);
    assert.deepEqual([job.state, job.result.verified], ["done", true], JSON.stringify(job));
    await until(() => signedIn() === 0 && packages() === 0, "cleanup after success");
  });
});

test("a failed job keeps its session for a retry until the normal idle timeout, which then cleans it up", async () => {
  await withShortTimers(async ({ service, mock, id, upload, signedIn, packages }) => {
    const planned = await service.plan({ lessonId: id, password: PASSWORD });
    mock.faults.push({ match: upload, times: 1, drop: true });
    const { jobId } = service.startJob({ sessionId: planned.sessionId, planId: planned.planId, kind: "apply" });
    await until(() => service.job(jobId).state === "error", "the job to fail");
    assert.equal(service.job(jobId).error.code, "PUBLISH_NETWORK");
    assert.equal(signedIn(), 1, "the session survives a failed job");

    // Within the idle timeout the retry works without a password (this also restarts the idle clock).
    await sleep(TTL / 3);
    const retry = await service.plan({ lessonId: id, sessionId: planned.sessionId });
    const again = service.startJob({ sessionId: retry.sessionId, planId: retry.planId, kind: "apply" });
    await until(() => service.job(again.jobId).state !== "running", "the retry to finish");
    assert.equal(service.job(again.jobId).state, "done");
    await until(() => signedIn() === 0 && packages() === 0, "cleanup after the verified retry");
  });
});

test("a failed job that is not retried expires: sign-out and package removal happen after the idle timeout, not before", async () => {
  await withShortTimers(async ({ service, mock, id, upload, signedIn, packages }) => {
    const planned = await service.plan({ lessonId: id, password: PASSWORD });
    mock.faults.push({ match: upload, times: 1, drop: true });
    const { jobId } = service.startJob({ sessionId: planned.sessionId, planId: planned.planId, kind: "apply" });
    await until(() => service.job(jobId).state === "error", "the job to fail");
    assert.equal(signedIn(), 1);
    assert.equal(packages(), 1);
    await until(() => signedIn() === 0 && packages() === 0, "idle expiry");
    await assert.rejects(service.plan({ lessonId: id, sessionId: planned.sessionId }), (error) => error.code === "PUBLISH_SESSION");
  });
});

test("planning is protected like publishing: the idle timeout cannot end a session mid-plan, and cancel is refused until it finishes", async () => {
  await withShortTimers(async ({ service, mock, id, hold, signedIn, packages }) => {
    const first = await service.plan({ lessonId: id, password: PASSWORD });
    const gate = hold((method, p) => method === "GET" && p === "/rest/v1/episodes");
    const replanning = service.plan({ lessonId: id, sessionId: first.sessionId });
    await gate.entered();
    await sleep(TTL * 4);
    assert.equal(signedIn(), 1, "the session survived the idle timeout during the plan");
    assert.equal(packages(), 1);
    await assert.rejects(service.cancel(first.sessionId), (error) => error.code === "PUBLISH_BUSY");
    gate.release();
    const second = await replanning;
    assert.equal(second.sessionId, first.sessionId);
    const started = service.startJob({ sessionId: second.sessionId, planId: second.planId, kind: "apply" });
    await until(() => service.job(started.jobId).state !== "running", "the job to finish");
    assert.equal(service.job(started.jobId).state, "done");
    void mock;
  });
});

test("cancel on an idle session still ends it at once, and a session is cleaned up when idle time runs out", async () => {
  await withShortTimers(async ({ service, id, signedIn, packages }) => {
    const planned = await service.plan({ lessonId: id, password: PASSWORD });
    await service.cancel(planned.sessionId);
    assert.deepEqual([signedIn(), packages()], [0, 0]);

    const idle = await service.plan({ lessonId: id, password: PASSWORD });
    assert.equal(signedIn(), 1);
    await until(() => signedIn() === 0 && packages() === 0, "idle expiry");
    await assert.rejects(service.plan({ lessonId: id, sessionId: idle.sessionId }), (error) => error.code === "PUBLISH_SESSION");
  });
});

test("a long-running job stays available for polling; its result is kept only after it finishes, then cleaned up", async () => {
  await withShortTimers(async ({ service, id, hold, upload }) => {
    const planned = await service.plan({ lessonId: id, password: PASSWORD });
    const gate = hold(upload);
    const { jobId } = service.startJob({ sessionId: planned.sessionId, planId: planned.planId, kind: "apply" });
    await gate.entered();
    await sleep(TTL * 5); // five times the retention period, with the job still running
    assert.equal(service.job(jobId).state, "running", "a running job is never reported as unknown");

    gate.release();
    await until(() => service.job(jobId).state !== "running", "the job to finish");
    assert.equal(service.job(jobId).state, "done", "the result is available right after the job ends");
    await until(() => { try { service.job(jobId); return false; } catch (error) { return error.code === "PUBLISH_SESSION"; } }, "the finished record to be cleaned up");
  });
});

test("a failed job record is also kept for a while after it ends and then cleaned up", async () => {
  await withShortTimers(async ({ service, mock, id, upload }) => {
    const planned = await service.plan({ lessonId: id, password: PASSWORD });
    mock.faults.push({ match: upload, times: 1, drop: true });
    const { jobId } = service.startJob({ sessionId: planned.sessionId, planId: planned.planId, kind: "apply" });
    await until(() => service.job(jobId).state === "error", "the job to fail");
    assert.equal(service.job(jobId).error.code, "PUBLISH_NETWORK");
    await until(() => { try { service.job(jobId); return false; } catch (error) { return error.code === "PUBLISH_SESSION"; } }, "the failed record to be cleaned up");
  });
});

test("the password is used once: not in any file, response, URL, header, log line or the saved plan", async () => {
  await withWorld(async (world) => {
    const secret = "very-unusual-owner-password-Q7";
    world.mock.users.get("owner@example.test").password = secret;
    world.password = secret;
    const id = await world.episode("Real");
    const logs = [];
    const realWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, ...rest) => { logs.push(String(chunk)); return realWrite(chunk, ...rest); };
    let planned;
    let job;
    try {
      ({ planned, job } = await world.publish(id));
      await world.plan(id, { password: "another-secret-attempt-Z9" });
    } finally {
      process.stdout.write = realWrite;
    }
    assert.equal(job.state, "done");
    const everything = [world.mock.rawUrls.join("\n"), logs.join("\n"), planned.text, JSON.stringify(job)];
    // every file the app wrote under the temp folder (plans, packages, approvals, library index)
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    for (const file of walk(world.base).filter((f) => !f.endsWith(".mp3") && !f.endsWith(".bin"))) everything.push(fs.readFileSync(file, "utf8"));
    for (const text of everything) {
      assert.ok(!text.includes(secret) && !text.includes("another-secret-attempt-Z9"), "the password was written somewhere");
      assert.doesNotMatch(text, /eyJ[\w-]+\.[\w-]+\.[\w-]+/, "no access token either");
    }
  });
});

test("the publish code never starts a process, never reads a password from the environment or storage, and never talks to a model", () => {
  const root = path.join(__dirname, "..", "..");
  const files = ["server/cloudPublish/uiService.js", "server/cloudPublish/uiRoutes.js", "server/cloudPublish/uiGuard.js"];
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(source, /child_process|(?<![.\w])(spawn|exec|execFile|execSync)\(/, `${file}: no subprocess (no password in arguments)`);
    assert.doesNotMatch(source, /process\.env\.[A-Z_]*(PASSWORD|TOKEN)|AZURE|OPENAI|service_role|SERVICE_ROLE/i, `${file}: no secrets from the environment`);
    assert.doesNotMatch(source, /writeFile|appendFile|localStorage|console\.(log|error|info)/, `${file}: nothing is written or logged`);
  }
});
