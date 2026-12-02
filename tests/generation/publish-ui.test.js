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
const { createPersistentSessionStore } = require("../../server/cloudPublish/persistentSession");
const { checkLocalRequest, LOOPBACK_ADDRESSES } = require("../../server/cloudPublish/uiGuard");
const { getMinnaCatalog } = require("../../server/minnaCatalog");
const { buildStudyMetadata } = require("../../server/generation/studySelection");
const { seedSynthetic } = require("./support/syntheticFixture");
const { startMockSupabase } = require("./support/mockSupabase");

const study = buildStudyMetadata({ studySelection: { lessonNumber: 25, topicIds: ["mn-25-tara", "mn-25-temo"] } }, getMinnaCatalog());
const PASSWORD = "owner-password-1";
const mp3 = (seed, length = 3000) => Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from(Array.from({ length }, (_, i) => (i * seed) % 251))]);

function testPersistentStore(filePath, mock, now = () => mock.clock.now) {
  const options = {
    filePath,
    projectUrl: mock.url,
    ownerEmail: "owner@example.test",
    now,
    protect: async (target, record) => {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, JSON.stringify(record), "utf8");
    },
    unprotect: async (target) => {
      try {
        return JSON.parse(await fsp.readFile(target, "utf8"));
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    }
  };
  return { create: () => createPersistentSessionStore(options), options };
}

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

async function withWorld(fn, { mockOptions, config = {}, persistentStore: injectedPersistentStore, serviceOptions = {} } = {}) {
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
  const sessionStoreFactory = testPersistentStore(path.join(base, "owner-session.dpapi"), mock);
  const persistentStore = injectedPersistentStore || sessionStoreFactory.create();
  const publishService = createPublishService({
    libraryStore,
    approvalStore: createApprovalStore({ env, libraryRoot }),
    env,
    now: () => mock.clock.now,
    persistentStore,
    ...serviceOptions
  });
  const server = createAppServer({
    env, libraryStore, artifactStore: createArtifactStore({ artifactRoot: path.join(base, "artifacts") }),
    studyContextStore: require("../../server/studyContextStore").createStudyContextStore({ filePath: path.join(base, "study.json") }),
    publishService
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const approvalStore = createApprovalStore({ env, libraryRoot });
  const world = {
    base, libraryRoot, libraryStore, approvalStore, mock, port, server, publishService, persistentStore, env, password: PASSWORD, token: null,
    newPersistentStore: () => sessionStoreFactory.create(),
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
    login: (password = world.password, remember = false) => world.call("POST", "/api/publish/login", { body: { password, remember } }),
    logout: () => world.call("POST", "/api/publish/logout", { body: {} }),
    cloud: async () => {
      const response = await world.call("GET", "/api/publish/cloud-status");
      if (!response.json || !response.json.session) {
        throw new Error(`Cloud status returned ${response.status}: ${response.text}`);
      }
      return response.json;
    },
    refresh: async () => (await world.call("POST", "/api/publish/refresh-status", { body: {} })).json,
    // The owner signs in once; later plans reuse that sign-in. A failed sign-in is the answer, as the screen would see it.
    async plan(id, extra = {}) {
      if (!(await world.cloud()).session.signedIn) {
        const login = await world.login();
        if (login.status !== 200) return login;
      }
      return world.call("POST", "/api/publish/plan", { body: { lessonId: id, ...extra } });
    },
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
      const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "apply" } });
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
    assert.equal((await world.login()).status, 200);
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
    const endpoints = [
      ["/api/publish/plan", { lessonId: id }],
      ["/api/publish/login", { password: PASSWORD }],
      ["/api/publish/logout", {}],
      ["/api/publish/refresh-status", {}],
      ["/api/publish/cancel", { operationId: "a".repeat(48) }]
    ];
    for (const attempt of attempts) {
      const response = await world.plan(id);
      assert.equal(response.status, 200, "the same call is fine without the bad header");
      await world.call("POST", "/api/publish/cancel", { body: { operationId: response.json.plan.operationId } });
      for (const [url, body] of endpoints) {
        const refused = await world.call("POST", url, { body, ...attempt });
        assert.equal(refused.status, 403, `${url} ${JSON.stringify(attempt)}`);
        assert.equal(refused.json.code, "PUBLISH_FORBIDDEN");
        assert.doesNotMatch(refused.text, new RegExp(world.token));
      }
    }
    assert.equal((await world.cloud()).session.signedIn, true, "none of the refused calls (not even logout) touched the sign-in");
    const reads = ["/api/publish/episodes/" + id, "/api/publish/jobs/abc", "/api/publish/cloud-status"];
    for (const url of reads) {
      assert.equal((await world.call("GET", url, { headers: { "x-publish-token": undefined } })).status, 403, `${url} needs the token`);
      assert.equal((await world.call("GET", url, { headers: { host: "evil.example" } })).status, 403);
      assert.equal((await world.call("GET", url, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    }
    // The config (and so the token) is not readable from another host either.
    assert.equal((await world.call("GET", "/api/publish/config", { headers: { host: "evil.example" } })).status, 403);
    assert.equal((await world.call("GET", "/api/publish/config", { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    // The refused ones never reached Supabase: the single password sign-in above is the only one.
    assert.equal(world.mock.log.slice(authBefore).filter((line) => line === "POST /auth/v1/token").length, 1);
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

test("a plan needs a signed-in owner and a current approval, and changes nothing in the cloud", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real", mp3(3), { approve: false });
    const logStart = world.mock.log.length;
    const unsigned = await world.call("POST", "/api/publish/plan", { body: { lessonId: id } });
    assert.deepEqual([unsigned.status, unsigned.json.code], [409, "PUBLISH_SESSION"], "no sign-in, no plan");
    assert.equal(world.mock.log.slice(logStart).length, 0, "and nothing was asked of Supabase");

    world.password = "wrong-password";
    const wrong = await world.login();
    assert.equal(wrong.status, 401);
    assert.doesNotMatch(wrong.text, /wrong-password/);
    world.password = "stranger-password-1";
    assert.equal((await world.login()).status, 401, "the e-mail is fixed by the configuration: the stranger's password does not open the owner account");
    assert.equal((await world.cloud()).session.signedIn, false);
    world.password = PASSWORD;
    assert.equal((await world.login()).status, 200);

    const noApproval = await world.plan(id);
    assert.equal(noApproval.status, 409);
    assert.equal(noApproval.json.code, "PUBLISH_NEEDS_APPROVAL");
    const view = await world.status(id);
    await world.call("POST", "/api/publish/approve", { body: { lessonId: id, revision: view.revision, metadataHash: view.metadataHash } });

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
    await world.call("POST", "/api/publish/cancel", { body: { operationId: plan.operationId } });
    assert.deepEqual(listUiDir(world), [], "cancelling removes the package copy");
    assert.equal((await world.cloud()).session.signedIn, true, "but the owner stays signed in for the next episode");
    assert.ok([...world.mock.refreshTokens.values()].some((entry) => !entry.revoked));
    assert.equal((await world.logout()).status, 200);
    assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "only logout signs out");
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

test("publishing sends only the chosen episode, uploads before the catalog row, verifies it, and keeps the sign-in", async () => {
  await withWorld(async (world) => {
    const chosen = await world.episode("Chosen", mp3(3));
    const other = await world.episode("Other approved", mp3(9));
    const { planned, job } = await world.publish(chosen);
    assert.equal(job.state, "done", JSON.stringify(job));
    assert.deepEqual([job.result.applied, job.result.verified, job.result.checked, job.result.problems], [true, true, 1, []]);
    assert.deepEqual(job.steps.filter((s) => s !== "final_check"), ["uploaded", "verified_upload", "catalog_added", "text_published"]);
    assert.equal(job.steps.at(-1), "final_check");
    assert.equal(job.result.textPublished, 1);

    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", chosen].sort(), "the other approved episode was NOT published");
    assert.ok(!world.cloudIds().includes(other));
    const row = world.mock.episodes.get(chosen);
    assert.equal(row.audio_path, `episodes/${chosen}/${row.revision}.mp3`);
    assert.equal(world.mock.objects.get(row.audio_path).length, (await world.status(chosen)).bytes);
    assert.deepEqual([...world.mock.transcripts.keys()], [`${chosen}|${row.revision}`], "the text of the chosen episode only");

    const order = world.mock.writes.map((w) => (w.path.startsWith("/storage/") ? "storage" : w.path.includes("transcripts") ? "text" : "catalog"));
    assert.deepEqual(order, ["storage", "catalog", "text"], "bytes before the pointer, the text after its catalog row");
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE" && w.upsert !== "true"), "no delete, no overwrite");
    assert.ok(world.mock.episodes.has("poc-synthetic-tone"), "the synthetic fixture is preserved");

    assert.ok([...world.mock.refreshTokens.values()].some((entry) => !entry.revoked), "the owner stays signed in for the next episode");
    assert.equal((await world.cloud()).session.signedIn, true);
    assert.deepEqual(listUiDir(world), [], "the package copy is removed");
    // The finished plan is gone: it cannot be used again.
    const again = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "apply" } });
    assert.equal(again.status, 409);
    assert.equal((await world.status(chosen)).state, "approved");
  });
});

test("publishing needs the exact reviewed plan: a different plan id or session starts nothing", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const planned = await world.plan(id);
    const { operationId, planId } = planned.json.plan;
    for (const body of [
      { operationId, planId: "0".repeat(12), kind: "apply" }, { operationId, planId: "", kind: "apply" }, { operationId: "f".repeat(48), planId, kind: "apply" },
      { operationId: "", planId, kind: "apply" }, { operationId, planId, kind: "delete" }, { operationId, planId, kind: "unpublish" }
    ]) {
      const refused = await world.call("POST", "/api/publish/jobs", { body });
      assert.ok([400, 409].includes(refused.status), JSON.stringify(body));
    }
    assert.deepEqual(world.mock.writes, []);
    // A plan made for one episode cannot be used for another episode's screen.
    const other = await world.episode("Other");
    assert.equal((await world.plan(other, { operationId, password: undefined })).status, 409, "the session belongs to the first episode");
    assert.deepEqual(world.mock.writes, []);
  });
});

test("while a publication is uploading, another plan and a logout are refused, and a login changes nothing", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const planned = await world.plan(id);
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    const gate = { match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/"), times: 1, hold };
    world.mock.faults.push(gate);
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "apply" } });
    assert.equal(started.status, 202);
    for (let i = 0; i < 200 && !gate.entered; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(gate.entered, "the upload is in flight");

    const other = await world.episode("Another", mp3(11));
    const refusedPlan = await world.plan(other);
    assert.deepEqual([refusedPlan.status, refusedPlan.json.code], [409, "PUBLISH_BUSY"]);
    const refusedLogout = await world.logout();
    assert.deepEqual([refusedLogout.status, refusedLogout.json.code], [409, "PUBLISH_BUSY"]);
    const signIns = world.mock.log.filter((line) => line === "POST /auth/v1/token").length;
    assert.equal((await world.login("a-wrong-password")).status, 200, "already signed in: a second login is a no-op");
    assert.equal(world.mock.log.filter((line) => line === "POST /auth/v1/token").length, signIns, "and asks Supabase for nothing");
    const view = (await world.cloud()).session;
    assert.deepEqual([view.signedIn, view.busy, view.idleExpiresAt], [true, true, null], "the screen sees it busy");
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
      world.plan(id, { operationId: first.json.plan.operationId, password: undefined }),
      world.plan(id, { operationId: first.json.plan.operationId, password: undefined })
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal(listUiDir(world).length, 1, "exactly one package copy, none orphaned");
    const ok = [a, b].find((r) => r.status === 200);
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: ok.json.plan.operationId, planId: ok.json.plan.planId, kind: "apply" } });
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
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "verify" } });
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

test("an episode published before text existed shows as changed (text); a text-only plan sends no audio and the card turns published", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    assert.equal((await world.refresh()).episodes[id].state, "published");

    world.mock.transcripts.clear(); // the cloud as it was before the text feature
    const stale = await world.refresh();
    assert.deepEqual([stale.episodes[id].state, stale.episodes[id].differs], ["different", ["text"]]);

    const writes = world.mock.writes.length;
    const { planned, job } = await world.publish(id);
    const plan = planned.json.plan;
    assert.equal(plan.entry.action, "text_only");
    assert.deepEqual(plan.entry.changes, ["text"]);
    assert.equal(plan.audioLeavesPc, false);
    assert.deepEqual([plan.text.action, plan.text.leavesPc, plan.text.lines, plan.text.hasSync], ["new", true, 1, true]);
    assert.equal(job.state, "done", JSON.stringify(job));
    assert.equal(job.result.textPublished, 1);
    assert.ok(job.steps.includes("text_published"));
    assert.equal(job.result.verified, true);
    assert.deepEqual(world.mock.writes.slice(writes).map((w) => `${w.method} ${w.path}`), ["POST /rest/v1/episode_transcripts"], "only the text was written");
    assert.equal((await world.refresh()).episodes[id].state, "published");
    // The plan and the plan view never carry the text itself.
    assert.doesNotMatch(JSON.stringify(planned.json), /TRANSCRIPT-MARKER/);
  });
});

test("a published text the library can no longer vouch for is shown as changed, not as published", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    assert.equal((await world.refresh()).episodes[id].state, "published");
    const original = world.libraryStore.readLessonTranscript;
    world.libraryStore.readLessonTranscript = async () => { throw new Error("unreadable"); };
    try {
      const status = await world.refresh();
      assert.deepEqual([status.episodes[id].state, status.episodes[id].differs], ["different", ["text_unverified"]]);
      const planned = await world.plan(id);
      assert.equal(planned.json.plan.text.action, "unverifiable");
      assert.equal(planned.json.plan.nothingToDo, true);
    } finally {
      world.libraryStore.readLessonTranscript = original;
    }
  });
});

test("removing an episode from the cloud also removes its text", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    assert.equal(world.mock.transcripts.size, 1);
    const planned = await world.call("POST", "/api/publish/unpublish-plan", { body: { lessonId: id, allowEmptyCatalog: true } });
    assert.equal(planned.json.plan.textCount, 1, JSON.stringify(planned.json));
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "unpublish", confirmation: "УДАЛИТЬ" } });
    const job = await world.finish(started.json.jobId);
    assert.equal(job.state, "done", JSON.stringify(job));
    assert.equal(job.result.verified, true);
    assert.equal(world.mock.transcripts.size, 0);
  });
});

test("a plan goes stale if the cloud, the approval or the episode changes before the click, and nothing is changed", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const start = async () => { const planned = await world.plan(id); return { planned, go: () => world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "apply" } }) }; };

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
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "apply" } });
    const job = await world.finish(started.json.jobId);
    assert.deepEqual([job.state, job.error.code], ["error", "PUBLISH_NETWORK"]);
    assert.ok(!world.cloudIds().includes(id), "nothing points at missing bytes");

    // Retry: the session is still open, so a new plan needs no password (and is not a second sign-in).
    const signIns = world.mock.log.filter((line) => line === "POST /auth/v1/token").length;
    const retry = await world.plan(id, { operationId: planned.json.plan.operationId, password: undefined });
    assert.equal(retry.status, 200, retry.text);
    const again = await world.call("POST", "/api/publish/jobs", { body: { operationId: retry.json.plan.operationId, planId: retry.json.plan.planId, kind: "apply" } });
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

test("the screen still has no delete-everything, garbage-collection or overwrite route; the only removal is one episode, with its own plan", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    for (const url of ["/api/publish/unpublish", "/api/publish/delete", "/api/publish/gc", "/api/publish/unpublish-all"]) {
      assert.equal((await world.call("POST", url, { body: { lessonId: id } })).status, 404, url);
    }
    for (const method of ["DELETE", "PUT", "PATCH"]) {
      for (const url of [`/api/publish/episodes/${id}`, "/api/publish/unpublish-plan", "/api/publish/jobs"]) {
        const refused = await world.call(method, url, { body: { lessonId: id } });
        assert.ok([404, 405].includes(refused.status), `${method} ${url} -> ${refused.status}`);
      }
    }
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE"));
    assert.ok(world.cloudIds().includes(id) && world.cloudIds().includes("poc-synthetic-tone"));
  });
});

// ---- sessions and secrets ---------------------------------------------------------------------------------

// (idle and absolute expiry of the owner sign-in are tested in the lifecycle section below)

// ---- one owner sign-in for the whole app run -------------------------------------------------------------

test("desktop remembered login can publish and refresh the status", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Remembered");
    assert.equal((await world.login(world.password, true)).status, 200);
    assert.equal((await world.refresh()).check.fresh, true);
    const planned = await world.plan(id);
    assert.equal(planned.status, 200, planned.text);
  });
});

test("desktop remembered login keeps one 30-day deadline beyond the temporary-session windows", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const firstView = (await world.cloud()).session;
    const deadline = world.persistentStore.getRememberUntil();
    assert.ok(deadline > world.mock.clock.now && deadline <= world.mock.clock.now + 30 * 24 * 60 * 60 * 1000);
    assert.equal(Date.parse(firstView.maxExpiresAt), deadline, "the UI exposes the actual remembered deadline");

    world.mock.clock.advance(9 * 60 * 60 * 1000);
    assert.equal((await world.cloud()).session.signedIn, true, "the old idle and absolute windows do not end a remembered session");
    const identity = await world.publishService.getCloudLibraryIdentity();
    assert.ok(identity.expiresAt > world.mock.clock.now, "canonical library identity remains valid after the old eight-hour window");
    assert.ok(identity.expiresAt <= deadline, "the canonical identity is capped by the same 30-day deadline");
    assert.equal(world.persistentStore.getRememberUntil(), deadline, "refresh does not extend the remembered period");

    world.mock.clock.advance(30 * 24 * 60 * 60 * 1000 - 9 * 60 * 60 * 1000);
    assert.equal((await world.cloud()).session.signedIn, false, "the session ends at the original 30-day deadline");
    assert.equal(await world.persistentStore.get(), null, "an expired encrypted record is discarded");
    assert.equal((await world.logout()).status, 200);
  });
});

test("a remembered desktop session restores after restart only after owner verification", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const saved = await world.persistentStore.get();
    assert.ok(saved && saved.refresh_token);
    await world.publishService.closeAll();

    const restarted = restartedService(world);
    try {
      const restored = await restarted.cloudStatus();
      assert.equal(restored.session.signedIn, true);
      assert.equal(restored.session.maxExpiresAt, new Date(world.persistentStore.getRememberUntil()).toISOString());
      assert.ok(world.mock.log.includes("GET /rest/v1/app_owner"), "restoring rechecks the owner row");
      assert.equal((await restarted.logout()).signedIn, false);
      assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked));
    } finally {
      await restarted.closeAll();
    }
  });
});

test("the first canonical identity read restores the remembered owner after restart without a status request", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const passwordSignIns = world.mock.rawUrls.filter((url) => url.includes("grant_type=password")).length;
    await world.publishService.closeAll();

    const restarted = restartedService(world);
    try {
      const identity = await restarted.getCloudLibraryIdentity();
      assert.ok(identity.projectId && identity.ownerId && identity.sessionEpoch);
      assert.ok(identity.expiresAt > world.mock.clock.now);
      assert.ok(world.mock.log.includes("GET /rest/v1/app_owner"), "canonical identity access verifies the owner on restore");
      assert.equal(world.mock.rawUrls.filter((url) => url.includes("grant_type=password")).length, passwordSignIns, "restore does not ask for another password");
    } finally {
      await restarted.closeAll();
    }
  });
});

test("owner-scoped operations restore the remembered owner before using it after restart", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    await world.publishService.closeAll();
    let consentRequest = false;
    const restarted = restartedService(world, world.newPersistentStore(), {
      fetchImpl: async (url, init) => {
        if (new URL(url).pathname === "/rest/v1/rpc/accept_library_consent") {
          consentRequest = true;
          return new Response(JSON.stringify([{ schema_version: 1, accepted_at: "2026-01-02T03:04:05.000Z" }]), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        return fetch(url, init);
      }
    });
    try {
      const result = await restarted.acceptCloudLibraryConsent(["private_episode_audio"]);
      assert.deepEqual(result, { accepted: true, acceptedAt: "2026-01-02T03:04:05.000Z" });
      assert.equal(consentRequest, true);
      assert.ok(world.mock.log.includes("GET /rest/v1/app_owner"), "owner-scoped access verifies the restored account");
    } finally {
      await restarted.closeAll();
    }
  });
});

test("a definitively rejected remembered session is cleared even when remote revocation fails", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const saved = await world.persistentStore.get();
    const persistentStore = {
      enable: () => world.persistentStore.enable(),
      get: async () => ({ ...saved, user: { ...saved.user, id: "22222222-2222-4222-8222-222222222222" } }),
      set: (...args) => world.persistentStore.set(...args),
      clear: (...args) => world.persistentStore.clear(...args),
      getRememberUntil: () => world.persistentStore.getRememberUntil()
    };
    const restarted = restartedService(world, persistentStore);
    world.mock.faults.push({
      match: (method, p) => method === "POST" && p === "/auth/v1/logout",
      times: 1,
      status: 503
    });

    try {
      await assert.rejects(restarted.cloudStatus(), (error) => error.code === "PUBLISH_REMOTE_SIGNOUT");
      assert.equal(await world.persistentStore.get(), null, "definitively rejected credentials are cleared despite failed remote revocation");
    } finally {
      await restarted.closeAll();
    }
  });
});

test("a transient owner-check response preserves a rotated remembered session for retry", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const saved = await world.persistentStore.get();
    world.mock.clock.advance(9 * 60 * 60 * 1000);
    const restarted = restartedService(world);
    try {
      world.mock.faults.push({
        match: (method, p) => method === "GET" && p === "/rest/v1/app_owner",
        times: 1,
        status: 503
      });

      const unavailable = await restarted.cloudStatus();
      assert.deepEqual(
        [unavailable.session.signedIn, unavailable.session.restoreUnavailable],
        [false, true],
        "an unavailable owner check is not treated as a definitive invalid session"
      );
      const preserved = await world.newPersistentStore().get();
      assert.notEqual(preserved.refresh_token, saved.refresh_token, "the consumed refresh token is replaced before the owner check is retried");
      assert.equal(preserved.rememberUntil, saved.rememberUntil, "refresh does not extend the fixed remembered deadline");
      assert.ok([...world.mock.refreshTokens.values()].some((entry) => !entry.revoked), "the remote session was not logged out");
      assert.equal((await restarted.cloudStatus()).session.signedIn, true, "restore succeeds when the owner check recovers");
    } finally {
      await restarted.closeAll();
    }
  });
});

test("a concurrent status request cannot restore a previous session during a remembered login", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    await world.publishService.closeAll();

    const restarted = restartedService(world);
    let releaseSignIn;
    const signInGate = new Promise((resolve) => { releaseSignIn = resolve; });
    const signInFault = {
      match: (method, p) => method === "POST" && p === "/auth/v1/token",
      times: 1,
      hold: signInGate
    };
    try {
      world.mock.faults.push({
        match: (method, p) => method === "GET" && p === "/rest/v1/app_owner",
        times: 1,
        status: 503
      });
      assert.equal((await restarted.cloudStatus()).session.restoreUnavailable, true);

      world.mock.faults.push({
        match: (method, p) => method === "GET" && p === "/rest/v1/app_owner",
        times: 1,
        status: 503
      });
      world.mock.faults.push(signInFault);
      const login = restarted.login({ password: world.password, remember: true });
      await until(() => signInFault.entered, "the replacement password sign-in to pause");

      const duringLogin = await restarted.cloudStatus();
      releaseSignIn();
      const completedLogin = await login;
      assert.equal(duringLogin.session.signedIn, false, "a status request cannot install the old owner over the login in progress");
      assert.equal(completedLogin.signedIn, true);
    } finally {
      releaseSignIn();
      await restarted.closeAll();
    }
  });
});

test("a token that expires during owner verification is rotated before a transient restore is retried", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const saved = await world.persistentStore.get();
    const restarted = restartedService(world);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fault = {
      match: (method, p) => method === "GET" && p === "/rest/v1/app_owner",
      times: 1,
      status: 503,
      hold: gate
    };
    world.mock.faults.push(fault);
    try {
      const restoring = restarted.cloudStatus();
      await until(() => fault.entered, "the owner check to pause");
      world.mock.clock.advance(60 * 60 * 1000 + 1);
      release();

      const unavailable = await restoring;
      assert.equal(unavailable.session.restoreUnavailable, true, "the temporary owner outage is reported");
      const preserved = await world.newPersistentStore().get();
      assert.notEqual(preserved.refresh_token, saved.refresh_token, "the refresh token consumed after the owner check is saved");
      assert.equal(preserved.rememberUntil, saved.rememberUntil, "refresh keeps the original fixed deadline");
      assert.equal((await restarted.cloudStatus()).session.signedIn, true, "a later owner check restores the session");
    } finally {
      release();
      await restarted.closeAll();
    }
  });
});

test("a remembered deadline that passes while a rotated token is saved is discarded", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const deadline = world.persistentStore.getRememberUntil();
    const store = world.newPersistentStore();
    const originalSet = store.set.bind(store);
    let writeEntered = false;
    let releaseWrite;
    const writeGate = new Promise((resolve) => { releaseWrite = resolve; });
    store.set = async (session, options) => {
      const result = await originalSet(session, options);
      if (options && options.refresh) {
        writeEntered = true;
        await writeGate;
      }
      return result;
    };
    const restarted = restartedService(world, store);
    let releaseOwner;
    const ownerGate = new Promise((resolve) => { releaseOwner = resolve; });
    const fault = {
      match: (method, p) => method === "GET" && p === "/rest/v1/app_owner",
      times: 1,
      status: 503,
      hold: ownerGate
    };
    world.mock.faults.push(fault);
    try {
      const restoring = restarted.cloudStatus();
      await until(() => fault.entered, "the owner check to pause");
      world.mock.clock.advance(60 * 60 * 1000 + 1);
      releaseOwner();
      await until(() => writeEntered, "the rotated protected-session write to pause");
      world.mock.clock.advance(deadline - world.mock.clock.now + 1);
      releaseWrite();

      const unavailable = await restoring;
      assert.equal(unavailable.session.signedIn, false);
      assert.equal(await world.newPersistentStore().get(), null, "an expired deadline cannot survive the asynchronous write");
      assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "the expired remote session is ended");
    } finally {
      releaseOwner();
      releaseWrite();
      await restarted.closeAll();
    }
  });
});

test("a deadline that expires during outage-path refresh revokes the rotated remote session", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const deadline = world.persistentStore.getRememberUntil();
    const restarted = restartedService(world);
    let releaseOwner;
    const ownerGate = new Promise((resolve) => { releaseOwner = resolve; });
    const ownerFault = {
      match: (method, p) => method === "GET" && p === "/rest/v1/app_owner",
      times: 1,
      status: 503,
      hold: ownerGate
    };
    let releaseRefresh;
    const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
    const refreshFault = {
      match: (method, p) => method === "POST" && p === "/auth/v1/token",
      times: 1,
      hold: refreshGate
    };
    world.mock.faults.push(ownerFault, refreshFault);
    try {
      const restoring = restarted.cloudStatus();
      await until(() => ownerFault.entered, "the owner check to pause");
      world.mock.clock.advance(60 * 60 * 1000 + 1);
      releaseOwner();
      await until(() => refreshFault.entered, "the outage-path token refresh to pause");
      world.mock.clock.advance(deadline - world.mock.clock.now + 1);
      releaseRefresh();

      const unavailable = await restoring;
      assert.equal(unavailable.session.signedIn, false);
      assert.equal(unavailable.session.restoreUnavailable, false, "expired is not reported as retryable");
      assert.equal(await world.newPersistentStore().get(), null, "the expired protected record is removed");
      assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "the rotated remote session is revoked");
    } finally {
      releaseOwner();
      releaseRefresh();
      await restarted.closeAll();
    }
  });
});

test("a remembered session that expires during owner verification is not restored", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const deadline = world.persistentStore.getRememberUntil();
    const restarted = restartedService(world);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const fault = { match: (method, p) => method === "GET" && p === "/rest/v1/app_owner", times: 1, hold: gate };
    world.mock.faults.push(fault);
    try {
      const restoring = restarted.cloudStatus();
      await until(() => fault.entered, "the owner check to pause");
      world.mock.clock.advance(deadline - world.mock.clock.now + 1);
      release();

      const result = await restoring;
      assert.equal(result.session.signedIn, false);
      assert.equal(await world.newPersistentStore().get(), null, "the expired protected record is removed");
      assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "the expired Supabase session is ended");
    } finally {
      release();
      await restarted.closeAll();
    }
  });
});

test("a transient refresh failure preserves the remembered desktop session without reporting logout", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const saved = await world.persistentStore.get();
    world.mock.clock.advance(9 * 60 * 60 * 1000);
    world.mock.faults.push({ match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, drop: true });

    await assert.rejects(world.publishService.getCloudLibraryIdentity(), (error) => error.code === "PUBLISH_NETWORK");
    assert.equal((await world.cloud()).session.signedIn, true);
    assert.deepEqual(await world.persistentStore.get(), saved, "transient failures do not erase or rotate the protected copy");
  });
});

test("a transient HTTP refresh response preserves the remembered desktop session", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const saved = await world.persistentStore.get();
    await world.publishService.closeAll();
    world.mock.clock.advance(9 * 60 * 60 * 1000);

    const restarted = restartedService(world);
    try {
      world.mock.faults.push({ match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 1, status: 408 });
      const unavailable = await restarted.cloudStatus();
      assert.deepEqual(
        [unavailable.session.signedIn, unavailable.session.restoreUnavailable],
        [false, true],
        "a timeout response is retryable, not proof that the session is invalid"
      );
      assert.deepEqual(await world.newPersistentStore().get(), saved, "the protected record remains available for retry");
      assert.equal((await restarted.cloudStatus()).session.signedIn, true, "restore succeeds when Supabase responds");
    } finally {
      await restarted.closeAll();
    }
  });
});

test("offline restore and a failed explicit sign-in preserve the remembered desktop session", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    const saved = await world.persistentStore.get();
    await world.publishService.closeAll();
    world.mock.clock.advance(9 * 60 * 60 * 1000);

    const restarted = restartedService(world);
    try {
      world.mock.faults.push({ match: (method, p) => method === "POST" && p === "/auth/v1/token", times: 2, drop: true });
      const offline = await restarted.cloudStatus();
      assert.equal(offline.session.signedIn, false);
      assert.equal(offline.session.restoreUnavailable, true, "offline restore is not reported as signed out");
      assert.deepEqual(await world.persistentStore.get(), saved, "offline restore preserves the protected record");

      await assert.rejects(restarted.login({ password: "incorrect-password", remember: true }), (error) => error.code === "PUBLISH_AUTH");
      assert.deepEqual(await world.persistentStore.get(), saved, "a failed login attempt does not erase the existing record");
      assert.equal((await restarted.cloudStatus()).session.signedIn, true, "the remembered session can still restore when the connection returns");
    } finally {
      await restarted.closeAll();
    }
  });
});

test("a definitive revoked refresh clears the remembered desktop session", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    for (const entry of world.mock.refreshTokens.values()) entry.revoked = true;
    world.mock.clock.advance(9 * 60 * 60 * 1000);

    await assert.rejects(world.publishService.getCloudLibraryIdentity(), (error) => error.code === "PUBLISH_SESSION");
    await until(async () => (await world.persistentStore.get()) === null, "the revoked protected session to be cleared");
    assert.equal((await world.cloud()).session.signedIn, false);
  });
});

test("desktop temporary login is not remembered and explicit logout ends it", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, false)).status, 200);
    assert.equal((await world.cloud()).session.signedIn, true);
    assert.equal((await world.logout()).status, 200);
    assert.equal((await world.cloud()).session.signedIn, false);
  });
});

test("desktop login persists only after the account passes the owner check", async () => {
  await withWorld(async (world) => {
    const writes = [];
    const store = {
      enable() {},
      async clear() {},
      async get() { return null; },
      getRememberUntil() { return Date.now() + 30 * 24 * 60 * 60 * 1000; },
      async set(session, options) {
        writes.push({ session, options, lastRequest: world.mock.log[world.mock.log.length - 1] });
        return true;
      }
    };
    const ownerCheckService = createPublishService({
      libraryStore: world.libraryStore,
      approvalStore: world.approvalStore,
      env: world.env,
      now: () => world.mock.clock.now,
      persistentStore: store
    });
    world.mock.faults.push({
      match: (method, p) => method === "GET" && p === "/rest/v1/app_owner",
      status: 200,
      times: 1,
      body: [{ user_id: "22222222-2222-4222-8222-222222222222" }]
    });
    await assert.rejects(ownerCheckService.login({ password: PASSWORD, remember: true }), /owner/i);
    assert.deepEqual(writes, [], "a non-owner session is never persisted");

    await ownerCheckService.login({ password: PASSWORD, remember: true });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].lastRequest, "GET /rest/v1/app_owner", "persistence follows successful owner verification");
    await ownerCheckService.closeAll();
  });
});

test("an unreadable remembered record can be replaced by an explicit owner-verified login", async () => {
  await withWorld(async (world) => {
    let failFirstRead = true;
    let clears = 0;
    let saved = null;
    const store = {
      enable() {},
      async clear() { clears += 1; saved = null; },
      async get() {
        if (failFirstRead) {
          failFirstRead = false;
          throw Object.assign(new Error("synthetic DPAPI failure"), { code: "PUBLISH_STORAGE" });
        }
        return saved;
      },
      getRememberUntil() { return world.mock.clock.now + 30 * 24 * 60 * 60 * 1000; },
      async set(session) { saved = session; return true; }
    };
    const service = createPublishService({
      libraryStore: world.libraryStore,
      approvalStore: world.approvalStore,
      env: world.env,
      now: () => world.mock.clock.now,
      persistentStore: store
    });

    const session = await service.login({ password: PASSWORD, remember: true });
    assert.equal(session.signedIn, true);
    assert.equal(clears, 1, "the unreadable record is removed before the explicit sign-in");
    assert.ok(world.mock.log.includes("GET /rest/v1/app_owner"), "the new session still passes the owner check");
    await service.logout();
    assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked));
  });
});

test("logout fences a login waiting to clear an unreadable remembered record", async () => {
  let entered;
  let release;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  let clears = 0;
  const store = {
    enable() {},
    async clear() { clears += 1; },
    async get() {
      entered();
      await gate;
      throw Object.assign(new Error("synthetic DPAPI failure"), { code: "PUBLISH_STORAGE" });
    },
    getRememberUntil() { return null; },
    async set() { return true; }
  };
  await withWorld(async (world) => {
    const passwordSignInsBefore = world.mock.rawUrls.filter((url) => url.includes("grant_type=password")).length;
    const service = createPublishService({
      libraryStore: world.libraryStore,
      approvalStore: world.approvalStore,
      env: world.env,
      now: () => world.mock.clock.now,
      persistentStore: store
    });
    const login = service.login({ password: PASSWORD, remember: true });
    await started;
    assert.equal((await service.logout()).signedIn, false);
    release();
    await assert.rejects(login, (error) => error.code === "PUBLISH_AUTH");
    assert.equal(clears, 2, "logout and the interrupted restore both remove the unreadable record");
    assert.equal(world.mock.rawUrls.filter((url) => url.includes("grant_type=password")).length, passwordSignInsBefore, "the fenced login never reaches Auth");
  });
});

test("sign-in is explicit and visible, exposes no secrets, and logout ends it at Supabase", async () => {
  await withWorld(async (world) => {
    assert.deepEqual((await world.cloud()).session, { signedIn: false, email: null, busy: false, idleExpiresAt: null, maxExpiresAt: null, restoreUnavailable: false });
    const login = await world.login();
    assert.equal(login.status, 200);
    const session = login.json.session;
    assert.deepEqual([session.signedIn, session.email, session.busy], [true, "owner@example.test", false]);
    assert.ok(Date.parse(session.idleExpiresAt) > Date.now() && Date.parse(session.maxExpiresAt) > Date.parse(session.idleExpiresAt), "bounded idle and absolute lifetimes");
    assert.doesNotMatch(login.text, new RegExp(`${PASSWORD}|${world.mock.publishableKey}|eyJ`));
    for (const key of world.mock.refreshTokens.keys()) assert.ok(!login.text.includes(key));

    const logout = await world.logout();
    assert.deepEqual([logout.status, logout.json.session.signedIn], [200, false]);
    assert.ok([...world.mock.refreshTokens.values()].every((entry) => entry.revoked), "the Supabase session was ended, not just forgotten");
    assert.equal((await world.logout()).status, 200, "logging out twice is harmless");
    assert.equal((await world.call("POST", "/api/publish/refresh-status", { body: {} })).status, 200, "a refresh while signed out is not an error");
    assert.equal((await world.call("POST", "/api/publish/plan", { body: { lessonId: await world.episode("X") } })).json.code, "PUBLISH_SESSION");
  });
});

test("a failed remote logout clears the remembered session and reports that Supabase may retain it", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    world.mock.faults.push({
      match: (method, p) => method === "POST" && p === "/auth/v1/logout",
      times: 1,
      status: 503
    });

    const response = await world.logout();
    assert.equal(response.status, 502);
    assert.equal(response.json.code, "PUBLISH_REMOTE_SIGNOUT");
    assert.equal(await world.persistentStore.get(), null, "local remembered credentials are cleared immediately");
    assert.equal(world.publishService.session().signedIn, false);
    assert.ok([...world.mock.refreshTokens.values()].some((entry) => !entry.revoked), "the failed remote revocation is not reported as success");
  });
});

test("a failed local clear and remote logout report both remaining session risks", async () => {
  await withWorld(async (world) => {
    assert.equal((await world.login(world.password, true)).status, 200);
    world.persistentStore.clear = async () => {
      throw Object.assign(new Error("synthetic protected-storage failure"), { code: "PUBLISH_STORAGE" });
    };
    world.mock.faults.push({
      match: (method, p) => method === "POST" && p === "/auth/v1/logout",
      times: 1,
      status: 503
    });

    const response = await world.logout();
    assert.equal(response.status, 502);
    assert.equal(response.json.code, "PUBLISH_LOGOUT_INCOMPLETE");
    assert.match(response.json.userMessage, /Не удалось удалить запомненный вход/);
    assert.match(response.json.userMessage, /Supabase не подтвердил выход/);
    assert.ok(await world.persistentStore.get(), "protected credentials may remain when clearing fails");
    assert.equal(world.publishService.session().signedIn, false);
    assert.ok([...world.mock.refreshTokens.values()].some((entry) => !entry.revoked), "the remote session may remain active");
  });
});

test("one sign-in serves several episodes in turn; each still needs its own approval and reviewed plan", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("First", mp3(3));
    const b = await world.episode("Second", mp3(9));
    const unapproved = await world.episode("Unapproved", mp3(13), { approve: false });
    const passwordSignIns = () => world.mock.rawUrls.filter((url) => url.includes("grant_type=password")).length;
    const before = passwordSignIns();

    const first = await world.publish(a);
    assert.equal(first.job.state, "done", JSON.stringify(first.job));
    const second = await world.publish(b);
    assert.equal(second.job.state, "done", JSON.stringify(second.job));
    assert.equal(passwordSignIns(), before + 1, "exactly one password sign-in for both episodes");
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", a, b].sort());

    // The first episode's finished plan cannot be used for anything now, and an unapproved episode is still refused while signed in.
    const reuse = await world.call("POST", "/api/publish/jobs", { body: { operationId: first.planned.json.plan.operationId, planId: first.planned.json.plan.planId, kind: "apply" } });
    assert.equal(reuse.status, 409);
    const refused = await world.plan(unapproved);
    assert.deepEqual([refused.status, refused.json.code], [409, "PUBLISH_NEEDS_APPROVAL"]);
    assert.ok(!world.cloudIds().includes(unapproved));

    // Verifying the earlier episode needs no password either.
    const again = await world.plan(a);
    assert.equal(again.json.plan.nothingToDo, true);
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: again.json.plan.operationId, planId: again.json.plan.planId, kind: "verify" } });
    const verified = await world.finish(started.json.jobId);
    assert.deepEqual([verified.state, verified.result.verified], ["done", true]);
    assert.equal(passwordSignIns(), before + 1);
    assert.ok(world.mock.writes.every((w) => w.method !== "DELETE" && w.upsert !== "true"));
  });
});

test("a plan made for one episode cannot be started as another episode, and switching episodes drops the earlier package copy", async () => {
  await withWorld(async (world) => {
    const a = await world.episode("First", mp3(3));
    const b = await world.episode("Second", mp3(9));
    const planA = (await world.plan(a)).json.plan;
    const planB = (await world.plan(b)).json.plan;
    assert.equal(listUiDir(world).length, 1, "only the latest reviewed plan keeps a package copy");
    const old = await world.call("POST", "/api/publish/jobs", { body: { operationId: planA.operationId, planId: planA.planId, kind: "apply" } });
    assert.equal(old.status, 409);
    const wrongPlan = await world.call("POST", "/api/publish/jobs", { body: { operationId: planB.operationId, planId: planA.planId, kind: "apply" } });
    assert.equal(wrongPlan.status, 409);
    assert.deepEqual(world.mock.writes, []);
  });
});

test("parallel sign-ins and refreshes from two tabs cause one sign-in and one catalog read", async () => {
  await withWorld(async (world) => {
    const signIns = () => world.mock.rawUrls.filter((url) => url.includes("grant_type=password")).length;
    const before = signIns();
    const results = await Promise.all([world.login(), world.login()]);
    assert.ok(results.some((r) => r.status === 200));
    assert.ok(results.every((r) => [200, 409].includes(r.status)));
    assert.equal(signIns(), before + 1);
    const catalogReads = () => world.mock.log.filter((line) => line === "GET /rest/v1/episodes").length;
    const reads = catalogReads();
    const [x, y] = await Promise.all([world.refresh(), world.refresh()]);
    assert.equal(catalogReads(), reads + 1, "overlapping refreshes share one catalog read");
    assert.equal(x.check.fresh && y.check.fresh, true);
  });
});

// ---- cloud status of the local episodes -------------------------------------------------------------------

test("cloud status compares every local episode with ONE authenticated catalog read: published, different, not published, not for the cloud", async () => {
  await withWorld(async (world) => {
    const published = await world.episode("Published", mp3(3));
    const renamed = await world.episode("Will be renamed", mp3(5));
    const replaced = await world.episode("Will be replaced", mp3(7));
    const local = await world.episode("Only here", mp3(11), { approve: false });
    const tone = (await world.libraryStore.saveLessonPackage(pkg({ title: "Tone", audio: mp3(2), speech: "mock", generation: "mock" }))).lessonId;
    const states = async () => Object.fromEntries(Object.entries((await world.cloud()).episodes).map(([id, e]) => [id, e.state]));

    // Before any check: honest "unknown", never "not published".
    const initial = await world.cloud();
    assert.deepEqual([initial.check.fresh, initial.check.at, initial.check.error], [false, null, null]);
    assert.deepEqual(await states(), { [published]: "unknown", [renamed]: "unknown", [replaced]: "unknown", [local]: "unknown", [tone]: "not_publishable" });

    for (const id of [published, renamed, replaced]) assert.equal((await world.publish(id)).job.state, "done");
    await world.libraryStore.updateLesson(renamed, { displayName: "Renamed since" });
    await world.libraryStore.replaceLessonPackage(replaced, pkg({ title: "Will be replaced", audio: mp3(77) }));

    const catalogReads = () => world.mock.log.filter((line) => line === "GET /rest/v1/episodes").length;
    const logBefore = world.mock.log.length;
    const reads = catalogReads();
    const status = await world.refresh();
    assert.equal(catalogReads(), reads + 1, "one catalog request for the whole library, not one per episode");
    assert.equal(world.mock.log.slice(logBefore).filter((line) => line.startsWith("GET /storage")).length, 0, "no audio is touched by a status refresh");
    assert.deepEqual(world.mock.writes.filter((w) => w.method === "DELETE"), []);
    assert.equal(status.check.fresh, true);
    assert.match(status.check.at, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(await states(), { [published]: "published", [renamed]: "different", [replaced]: "different", [local]: "not_published", [tone]: "not_publishable" });
    assert.deepEqual(status.episodes[renamed].differs, ["title"]);
    assert.ok(status.episodes[replaced].differs.includes("audio"));

    // Reading the status again asks Supabase for nothing.
    const quiet = world.mock.log.length;
    await world.cloud();
    assert.equal(world.mock.log.length, quiet);
  });
});

test("a publication updates the status at once, without a manual refresh", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.login();
    assert.equal((await world.refresh()).episodes[id].state, "not_published");
    const { job } = await world.publish(id);
    assert.equal(job.state, "done");
    const after = await world.cloud();
    assert.equal(after.episodes[id].state, "published");
    assert.equal(after.check.fresh, true);
  });
});

test("without a live check the last result is kept but labelled historical, and a failed refresh never looks live", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    const live = await world.cloud();
    assert.deepEqual([live.episodes[id].state, live.check.fresh], ["published", true]);

    world.mock.faults.push({ match: (method, p) => method === "GET" && p === "/rest/v1/episodes", times: 1, drop: true });
    const failed = await world.refresh();
    assert.deepEqual([failed.check.fresh, failed.check.error], [false, "PUBLISH_NETWORK"]);
    assert.equal(failed.check.at, live.check.at, "the time shown is that of the last good check");
    assert.equal(failed.episodes[id].state, "published", "the old result is still shown, as historical");
    assert.equal(failed.session.signedIn, true, "a network failure does not end the sign-in");

    const recovered = await world.refresh();
    assert.deepEqual([recovered.check.fresh, recovered.check.error], [true, null]);
    assert.ok(Date.parse(recovered.check.at) >= Date.parse(live.check.at));

    const out = await world.logout();
    assert.equal(out.status, 200);
    const signedOut = await world.cloud();
    assert.deepEqual([signedOut.session.signedIn, signedOut.check.fresh, signedOut.check.at], [false, false, recovered.check.at]);
    assert.equal(signedOut.episodes[id].state, "published", "still shown, but never as live");
    const quiet = world.mock.log.length;
    const refreshed = await world.refresh();
    assert.deepEqual([refreshed.session.signedIn, refreshed.check.fresh], [false, false]);
    assert.equal(world.mock.log.length, quiet, "a refresh while signed out asks Supabase for nothing");

    // A new login alone is not a live check either: the old snapshot belongs to the earlier sign-in.
    await world.login();
    assert.equal((await world.cloud()).check.fresh, false);
    assert.equal((await world.refresh()).check.fresh, true);
  });
});

test("a failed publication keeps the sign-in and the status truthful; the retry needs no password", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const planned = await world.plan(id);
    await world.refresh();
    world.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/"), times: 1, drop: true });
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "apply" } });
    assert.equal((await world.finish(started.json.jobId)).error.code, "PUBLISH_NETWORK");
    const after = await world.cloud();
    assert.equal(after.session.signedIn, true);
    assert.equal(after.episodes[id].state, "not_published", "nothing points at missing audio");
    const retry = await world.plan(id, { operationId: planned.json.plan.operationId });
    const again = await world.call("POST", "/api/publish/jobs", { body: { operationId: retry.json.plan.operationId, planId: retry.json.plan.planId, kind: "apply" } });
    assert.equal((await world.finish(again.json.jobId)).state, "done");
    assert.equal((await world.cloud()).episodes[id].state, "published");
  });
});

test("a job that fails after the cloud may have changed re-reads the catalog, or else the status stops being live", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const planned = await world.plan(id);
    assert.equal((await world.refresh()).check.fresh, true);
    // Applying recomputes the plan from the catalog; this read and the re-read after the failure both fail.
    world.mock.faults.push({ match: (method, p) => method === "GET" && p === "/rest/v1/episodes", times: 2, drop: true });
    const started = await world.call("POST", "/api/publish/jobs", { body: { operationId: planned.json.plan.operationId, planId: planned.json.plan.planId, kind: "apply" } });
    assert.equal((await world.finish(started.json.jobId)).error.code, "PUBLISH_NETWORK");
    const after = await world.cloud();
    assert.deepEqual([after.check.fresh, after.check.error], [false, "PUBLISH_NETWORK"], "the old result is not presented as live");
    assert.equal((await world.refresh()).check.fresh, true, "a refresh makes it live again");

    // When the re-read works, the status is simply corrected.
    const second = await world.plan(id, { operationId: planned.json.plan.operationId });
    world.mock.faults.push({ match: (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/"), times: 1, drop: true });
    const again = await world.call("POST", "/api/publish/jobs", { body: { operationId: second.json.plan.operationId, planId: second.json.plan.planId, kind: "apply" } });
    assert.equal((await world.finish(again.json.jobId)).state, "error");
    const reread = await world.cloud();
    assert.deepEqual([reread.check.fresh, reread.episodes[id].state], [true, "not_published"]);
  });
});

// ---- token refresh -----------------------------------------------------------------------------------------

test("the access token is refreshed inside the sign-in without a password, and a lost refresh ends the sign-in cleanly", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const passwordSignIns = () => world.mock.rawUrls.filter((url) => url.includes("grant_type=password")).length;
    const refreshes = () => world.mock.rawUrls.filter((url) => url.includes("grant_type=refresh_token")).length;
    assert.equal((await world.login()).status, 200);
    const signIns = passwordSignIns();
    await sleep(1600); // the 31 s access token is now inside the 30 s refresh margin
    const ok = await world.refresh();
    assert.equal(ok.check.fresh, true, JSON.stringify(ok.check));
    assert.ok(refreshes() >= 1, "the token was refreshed");
    assert.equal(passwordSignIns(), signIns, "with no password");

    for (const entry of world.mock.refreshTokens.values()) entry.revoked = true; // Supabase ended the session elsewhere
    await sleep(1600);
    const lost = await world.refresh();
    assert.equal(lost.session.signedIn, false, "the sign-in ended instead of failing in odd ways");
    const plan = await world.call("POST", "/api/publish/plan", { body: { lessonId: id } });
    assert.deepEqual([plan.status, plan.json.code], [409, "PUBLISH_SESSION"]);
    assert.match(plan.json.userMessage, /Войдите заново/);
    assert.equal((await world.login()).status, 200, "and a new sign-in works");
  }, { mockOptions: { accessTokenSeconds: 31 } });
});

// ---- lifecycle: the owner sign-in, plans and job records ----------------------------------------------------
// A service with short timers and the mock Supabase hold gate: work is held far longer than the timers.

const TTL = 300;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, what) => { for (let i = 0; i < 600; i += 1) { if (await check()) return; await sleep(10); } assert.fail(`timed out: ${what}`); };

async function withShortTimers(fn, timers = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "publish-ui-life-"));
  const libraryStore = createLibraryStore({ libraryRoot: path.join(base, "library") });
  const approvalStore = createApprovalStore({ libraryRoot: path.join(base, "library") });
  const mock = await startMockSupabase();
  const uiDir = path.join(base, "publication", "ui");
  try {
    await seedSynthetic({ config: mock.config, audio: mp3(5, 800) });
    let offset = 0; // real time plus what a test fast-forwards
    const service = createPublishService({
      libraryStore, approvalStore, now: () => Date.now() + offset, ownerIdleMs: TTL, operationTtlMs: TTL, jobKeepMs: TTL, ...timers,
      persistentStore: testPersistentStore(path.join(base, "owner-session.dpapi"), mock, () => Date.now() + offset).create(),
      env: { SUPABASE_URL: mock.url, SUPABASE_PUBLISHABLE_KEY: mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test" }
    });
    const approved = async (title, seed) => {
      const id = (await libraryStore.saveLessonPackage(pkg({ title, audio: mp3(seed) }))).lessonId;
      await approveEpisode({ libraryStore, approvalStore, lessonId: id });
      return id;
    };
    const id = await approved("Real", 3);
    const hold = (match) => {
      let release;
      const gate = { match, times: 1, hold: new Promise((resolve) => { release = resolve; }) };
      mock.faults.push(gate);
      return { gate, release, entered: () => until(() => gate.entered, "the request to reach the hold gate") };
    };
    const upload = (method, p) => method === "POST" && p.startsWith("/storage/v1/object/listening-audio/episodes/");
    const signedIn = () => [...mock.refreshTokens.values()].filter((entry) => !entry.revoked).length;
    const packages = () => (fs.existsSync(uiDir) ? fs.readdirSync(uiDir).length : 0);
    const signIn = () => service.login({ password: PASSWORD });
    await fn({ service, mock, id, approved, hold, upload, signedIn, packages, signIn, base, advance: (ms) => { offset += ms; } });
    await service.closeAll();
  } finally {
    await mock.close();
    await fsp.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

test("the owner sign-in ends after its idle time and after its absolute lifetime, even with activity in between", async () => {
  const minute = 60 * 1000;
  await withShortTimers(async ({ service, id, signIn, advance, signedIn, packages }) => {
    await signIn();
    assert.equal(service.session().signedIn, true);
    advance(25 * minute);
    const first = await service.plan({ lessonId: id }); // activity restarts the idle clock
    advance(25 * minute); // 50 minutes after sign-in, 25 after the last activity
    const second = await service.plan({ lessonId: id, operationId: first.operationId });
    assert.equal(service.session().signedIn, true);
    advance(11 * minute); // 61 minutes: past the absolute lifetime although only 11 minutes idle
    assert.equal(service.session().signedIn, false);
    await assert.rejects(service.plan({ lessonId: id, operationId: second.operationId }), (error) => error.code === "PUBLISH_SESSION");
    assert.throws(() => service.startJob({ operationId: second.operationId, planId: second.planId, kind: "apply" }), (error) => error.code === "PUBLISH_SESSION");
    await until(() => signedIn() === 0, "expiry to sign out");
    await until(() => packages() === 0, "expiry to remove the package copy");

    await signIn();
    advance(31 * minute); // idle expiry
    assert.equal(service.session().signedIn, false);
    await assert.rejects(service.plan({ lessonId: id }), (error) => error.code === "PUBLISH_SESSION");
    await until(() => signedIn() === 0, "idle expiry to sign out");
  }, { ownerIdleMs: 30 * 60 * 1000, ownerMaxMs: 60 * 60 * 1000, operationTtlMs: 15 * 60 * 1000 });
});

test("an uploading publication keeps its sign-in and package past the idle timeout, refuses cancel and logout, and is cleaned up after success", async () => {
  await withShortTimers(async ({ service, id, signIn, hold, upload, signedIn, packages }) => {
    await signIn();
    const planned = await service.plan({ lessonId: id });
    const gate = hold(upload);
    const { jobId } = service.startJob({ operationId: planned.operationId, planId: planned.planId, kind: "apply" });
    await gate.entered();
    await sleep(TTL * 4); // far beyond the idle timeout
    assert.equal(signedIn(), 1, "still signed in");
    assert.equal(packages(), 1, "the package copy is still there");
    assert.equal(service.job(jobId).state, "running");
    assert.equal(service.session().busy, true);
    await assert.rejects(service.cancel(planned.operationId), (error) => error.code === "PUBLISH_BUSY");
    await assert.rejects(service.logout(), (error) => error.code === "PUBLISH_BUSY");
    assert.equal(signedIn(), 1, "a refused cancel or logout ends nothing");
    assert.equal(packages(), 1);

    gate.release();
    await until(() => service.job(jobId).state !== "running", "the job to finish");
    const job = service.job(jobId);
    assert.deepEqual([job.state, job.result.verified], ["done", true], JSON.stringify(job));
    await until(() => packages() === 0, "the package copy to be removed after success");
    assert.equal(service.session().signedIn, true, "the sign-in stays for the next episode");
    await until(() => signedIn() === 0, "the idle timeout, counted from the end of the work");
  });
});

test("the absolute lifetime cannot end a sign-in under a running job; it ends right after the job", async () => {
  await withShortTimers(async ({ service, id, signIn, hold, upload, signedIn, packages }) => {
    await signIn();
    const planned = await service.plan({ lessonId: id });
    const gate = hold(upload);
    const { jobId } = service.startJob({ operationId: planned.operationId, planId: planned.planId, kind: "apply" });
    await gate.entered();
    await sleep(TTL * 4); // far beyond the absolute lifetime
    assert.deepEqual([signedIn(), packages(), service.job(jobId).state], [1, 1, "running"]);
    gate.release();
    await until(() => service.job(jobId).state !== "running", "the job to finish");
    const job = service.job(jobId);
    assert.deepEqual([job.state, job.result.verified], ["done", true], JSON.stringify(job));
    await until(() => signedIn() === 0 && packages() === 0, "the sign-in to end once the job is over");
    assert.equal(service.session().signedIn, false);
  }, { ownerIdleMs: 60 * 1000, ownerMaxMs: TTL });
});

test("a failed job keeps its operation and the sign-in for a retry until the normal idle timeout", async () => {
  await withShortTimers(async ({ service, mock, id, upload, signIn, signedIn, packages }) => {
    await signIn();
    const planned = await service.plan({ lessonId: id });
    mock.faults.push({ match: upload, times: 1, drop: true });
    const { jobId } = service.startJob({ operationId: planned.operationId, planId: planned.planId, kind: "apply" });
    await until(() => service.job(jobId).state === "error", "the job to fail");
    assert.equal(service.job(jobId).error.code, "PUBLISH_NETWORK");
    assert.equal(signedIn(), 1, "the sign-in survives a failed job");
    assert.equal(packages(), 1);

    await sleep(TTL / 3); // within the idle timeout, the retry works without a password
    const retry = await service.plan({ lessonId: id, operationId: planned.operationId });
    const again = service.startJob({ operationId: retry.operationId, planId: retry.planId, kind: "apply" });
    await until(() => service.job(again.jobId).state !== "running", "the retry to finish");
    assert.equal(service.job(again.jobId).state, "done");
    await until(() => packages() === 0, "the package copy to go after the verified retry");
  });
});

test("a failed job that is not retried expires: sign-out and package removal come after the idle timeout, not before", async () => {
  await withShortTimers(async ({ service, mock, id, upload, signIn, signedIn, packages }) => {
    await signIn();
    const planned = await service.plan({ lessonId: id });
    mock.faults.push({ match: upload, times: 1, drop: true });
    const { jobId } = service.startJob({ operationId: planned.operationId, planId: planned.planId, kind: "apply" });
    await until(() => service.job(jobId).state === "error", "the job to fail");
    assert.equal(signedIn(), 1);
    assert.equal(packages(), 1);
    await until(() => signedIn() === 0 && packages() === 0, "idle expiry");
    await assert.rejects(service.plan({ lessonId: id, operationId: planned.operationId }), (error) => error.code === "PUBLISH_SESSION");
  });
});

test("planning is protected like publishing: the idle timeout cannot end a sign-in mid-plan, and cancel and logout are refused until it finishes", async () => {
  await withShortTimers(async ({ service, id, signIn, hold, signedIn, packages }) => {
    await signIn();
    const first = await service.plan({ lessonId: id });
    const gate = hold((method, p) => method === "GET" && p === "/rest/v1/episodes");
    const replanning = service.plan({ lessonId: id, operationId: first.operationId });
    await gate.entered();
    await sleep(TTL * 4);
    assert.equal(signedIn(), 1, "the sign-in survived the idle timeout during the plan");
    assert.equal(packages(), 1);
    await assert.rejects(service.cancel(first.operationId), (error) => error.code === "PUBLISH_BUSY");
    await assert.rejects(service.logout(), (error) => error.code === "PUBLISH_BUSY");
    gate.release();
    const second = await replanning;
    assert.equal(second.operationId, first.operationId);
    const started = service.startJob({ operationId: second.operationId, planId: second.planId, kind: "apply" });
    await until(() => service.job(started.jobId).state !== "running", "the job to finish");
    assert.equal(service.job(started.jobId).state, "done");
  });
});

test("a status refresh keeps the sign-in busy while it runs, so logout is refused and expiry waits", async () => {
  await withShortTimers(async ({ service, signIn, hold, signedIn }) => {
    await signIn();
    const gate = hold((method, p) => method === "GET" && p === "/rest/v1/episodes");
    const refreshing = service.refreshStatuses();
    await gate.entered();
    await sleep(TTL * 3);
    assert.equal(signedIn(), 1);
    await assert.rejects(service.logout(), (error) => error.code === "PUBLISH_BUSY");
    gate.release();
    const status = await refreshing;
    assert.equal(status.check.fresh, true);
  });
});

test("cancel on an idle operation removes its package at once but keeps the sign-in; the sign-in ends when idle time runs out", async () => {
  await withShortTimers(async ({ service, id, signIn, signedIn, packages }) => {
    await signIn();
    const planned = await service.plan({ lessonId: id });
    await service.cancel(planned.operationId);
    assert.deepEqual([signedIn(), packages()], [1, 0]);

    await service.logout();
    assert.equal(signedIn(), 0, "an explicit logout signs out at once");

    await signIn();
    assert.equal(signedIn(), 1);
    await until(() => signedIn() === 0, "idle expiry");
    assert.equal(service.session().signedIn, false);
  });
});

test("a long-running job stays available for polling; its result is kept only after it finishes, then cleaned up", async () => {
  await withShortTimers(async ({ service, id, signIn, hold, upload }) => {
    await signIn();
    const planned = await service.plan({ lessonId: id });
    const gate = hold(upload);
    const { jobId } = service.startJob({ operationId: planned.operationId, planId: planned.planId, kind: "apply" });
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
  await withShortTimers(async ({ service, mock, id, upload, signIn }) => {
    await signIn();
    const planned = await service.plan({ lessonId: id });
    mock.faults.push({ match: upload, times: 1, drop: true });
    const { jobId } = service.startJob({ operationId: planned.operationId, planId: planned.planId, kind: "apply" });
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
      await world.logout();
      world.password = "another-secret-attempt-Z9";
      assert.equal((await world.login()).status, 401);
    } finally {
      process.stdout.write = realWrite;
    }
    assert.equal(job.state, "done");
    const everything = [world.mock.rawUrls.join("\n"), logs.join("\n"), planned.text, JSON.stringify(job), JSON.stringify(await world.cloud())];
    // every file the app wrote under the temp folder (plans, packages, approvals, library index)
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    for (const file of walk(world.base).filter((f) => !f.endsWith(".mp3") && !f.endsWith(".bin"))) everything.push(fs.readFileSync(file, "utf8"));
    const refreshTokens = [...world.mock.refreshTokens.keys()];
    assert.ok(refreshTokens.length > 0);
    for (const text of everything) {
      assert.ok(!text.includes(secret) && !text.includes("another-secret-attempt-Z9"), "the password was written somewhere");
      assert.doesNotMatch(text, /eyJ[\w-]+\.[\w-]+\.[\w-]+/, "no access token either");
      for (const token of refreshTokens) assert.ok(!text.includes(token), "no refresh token either");
    }
  });
});

// ---- unpublish ONE episode (issue #52) ------------------------------------------------------------------------
// Always the mock Supabase and a disposable library. Nothing here can reach a real project.

const CONFIRM = "УДАЛИТЬ";
const OLD_REVISIONS = ["1111111111111111", "2222222222222222"];
const removalPlan = (world, id, extra = {}) => world.call("POST", "/api/publish/unpublish-plan", { body: { lessonId: id, ...extra } });
const startRemoval = (world, plan, extra = {}) => world.call("POST", "/api/publish/jobs", { body: { operationId: plan.operationId, planId: plan.planId, kind: "unpublish", confirmation: CONFIRM, ...extra } });

async function planRemoval(world, id, extra) {
  if (!(await world.cloud()).session.signedIn) assert.equal((await world.login()).status, 200);
  const planned = await removalPlan(world, id, extra);
  assert.equal(planned.status, 200, planned.text);
  return planned.json.plan;
}

async function removeNow(world, id, extra) {
  const plan = await planRemoval(world, id, extra);
  const started = await startRemoval(world, plan);
  assert.equal(started.status, 202, started.text);
  return { plan, job: await world.finish(started.json.jobId) };
}

// Older revisions of an episode's audio, which a changed recording leaves behind in Storage.
function addOldRevisions(world, id) {
  for (const revision of OLD_REVISIONS) addObject(world, `episodes/${id}/${revision}.mp3`, mp3(13, 500));
}

// A fixed creation time: the plan hashes the listing, so an object that "looks newer" on every read would make every plan stale.
function addObject(world, objectPath, bytes) {
  world.mock.objects.set(objectPath, bytes);
  world.mock.objectMeta.set(objectPath, { createdAt: "2026-01-01T00:00:00.000Z" });
}

// Everything local that must survive a cloud removal: the library files and the approvals.
function fingerprint(world) {
  const hash = require("node:crypto").createHash("sha256");
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      if (fs.statSync(file).isDirectory()) walk(file); else hash.update(path.relative(world.libraryRoot, file)).update(fs.readFileSync(file));
    }
  };
  walk(world.libraryRoot);
  if (fs.existsSync(world.approvalStore.filePath)) hash.update(fs.readFileSync(world.approvalStore.filePath));
  return hash.digest("hex");
}

const deletes = (world) => world.mock.writes.filter((w) => w.method === "DELETE");
const objectPathsOf = (world, id) => [...world.mock.objects.keys()].filter((p) => p.startsWith(`episodes/${id}/`)).sort();

// A second published episode, so that removing the chosen one is not the "last published episode" case.
async function publishKeeper(world) {
  const keeper = await world.episode("Keeper", mp3(21));
  await world.publish(keeper);
  return keeper;
}

test("removing one episode takes out its catalog row first and ALL its audio revisions, and nothing else, and leaves the local library as it was", async () => {
  await withWorld(async (world) => {
    const chosen = await world.episode("Chosen", mp3(3));
    const other = await world.episode("Other", mp3(9));
    await world.publish(chosen);
    await world.publish(other);
    addOldRevisions(world, chosen);
    addObject(world, "episodes/not-a-managed-folder/keep.mp3", mp3(2, 100)); // an unmanaged folder is never touched
    const row = world.mock.episodes.get(chosen);
    const keptObjects = [...world.mock.objects.keys()].filter((p) => !p.startsWith(`episodes/${chosen}/`)).sort();
    const before = fingerprint(world);
    const approvalBefore = await world.status(chosen);

    world.mock.writes.length = 0;
    const plan = await planRemoval(world, chosen);
    assert.deepEqual(world.mock.writes, [], "a plan is read-only");
    assert.equal(plan.id, chosen);
    assert.equal(plan.title, "Chosen");
    assert.equal(plan.destination, new URL(world.mock.url).host);
    assert.equal(plan.revision, row.revision);
    assert.equal(plan.hasCatalogRow, true);
    assert.deepEqual([plan.audio.total, plan.audio.current, plan.audio.old, plan.audio.sizeKnown], [3, 1, 2, true]);
    assert.equal(plan.audio.bytes, [...objectPathsOf(world, chosen)].reduce((sum, p) => sum + world.mock.objects.get(p).length, 0));
    assert.deepEqual([plan.emptiesCatalog, plan.allowEmptyCatalog, plan.nothingToDo, plan.blockers], [false, false, false, []]);

    const started = await startRemoval(world, plan);
    assert.equal(started.status, 202, started.text);
    const job = await world.finish(started.json.jobId);
    assert.equal(job.state, "done", JSON.stringify(job));
    assert.deepEqual(job.result, { removed: true, nothingToDo: false, verified: true, rowsRemoved: 1, objectsRemoved: 3 });
    assert.deepEqual(job.steps, ["row_removed", "object_removed", "object_removed", "object_removed", "final_check"]);

    const sent = deletes(world);
    assert.equal(sent.length, 4);
    assert.equal(sent[0].path, "/rest/v1/episodes", "the catalog row goes first");
    assert.ok(sent.slice(1).every((w) => w.path.startsWith(`/storage/v1/object/listening-audio/episodes/${chosen}/`)), "then only this episode's audio");
    assert.ok(world.mock.writes.every((w) => w.method === "DELETE"), "no upload, no overwrite, no other change");
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", other].sort());
    assert.deepEqual([...world.mock.objects.keys()].sort(), keptObjects, "every other object, including the unmanaged one, is untouched");

    assert.equal(fingerprint(world), before, "the local library and its approvals are byte-for-byte unchanged");
    assert.deepEqual(await world.status(chosen), approvalBefore, "still approved, same revision");
    assert.equal((await world.status(chosen)).state, "approved");
    const status = await world.cloud();
    assert.deepEqual([status.episodes[chosen].state, status.episodes[other].state, status.check.fresh], ["not_published", "published", true]);
    assert.equal((await world.cloud()).session.signedIn, true, "the owner stays signed in");

    // The finished plan cannot be run again, and the same episode can be published again the ordinary way.
    assert.equal((await startRemoval(world, plan)).status, 409);
    const again = await world.publish(chosen);
    assert.deepEqual([again.job.state, again.job.result.verified], ["done", true]);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", chosen, other].sort());
  });
});

test("the removal runs only after the exact confirmation word, and a wrong one starts nothing", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    await publishKeeper(world);
    const plan = await planRemoval(world, id);
    world.mock.writes.length = 0;
    for (const confirmation of ["", "DELETE", "УДАЛИТЬ!", "да", undefined, 5, {}, "x".repeat(100)]) {
      const refused = await startRemoval(world, plan, { confirmation });
      assert.deepEqual([refused.status, refused.json.code], [400, "PUBLISH_NOT_CONFIRMED"], JSON.stringify(confirmation));
    }
    assert.equal(deletes(world).length, 0);
    assert.ok(world.mock.episodes.has(id));
    const ok = await startRemoval(world, plan, { confirmation: " удалить " }); // case and spaces do not matter
    const finished = await world.finish(ok.json.jobId);
    assert.equal(finished.state, "done", JSON.stringify(finished));
    assert.ok(!world.mock.episodes.has(id));
  });
});

test("a removal plan is not a publication plan, and neither can be started as the other", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    const syncPlan = (await world.plan(id)).json.plan;
    const removal = await planRemoval(world, id); // replaces the idle publication plan
    world.mock.writes.length = 0;
    for (const body of [
      { operationId: removal.operationId, planId: removal.planId, kind: "apply" },
      { operationId: removal.operationId, planId: removal.planId, kind: "verify" },
      { operationId: syncPlan.operationId, planId: syncPlan.planId, kind: "unpublish", confirmation: CONFIRM }
    ]) {
      const refused = await world.call("POST", "/api/publish/jobs", { body });
      assert.ok([400, 409].includes(refused.status), JSON.stringify(body));
    }
    const wrongKind = await removalPlan(world, id, { operationId: syncPlan.operationId });
    assert.deepEqual([wrongKind.status, wrongKind.json.code], [409, "PUBLISH_SESSION"]);
    assert.equal((await world.call("POST", "/api/publish/jobs", { body: { operationId: removal.operationId, planId: "0".repeat(12), kind: "unpublish", confirmation: CONFIRM } })).status, 409, "the plan id must be the reviewed one");
    assert.deepEqual(world.mock.writes, []);
    assert.ok(world.mock.episodes.has(id));
  });
});

test("a plan that went stale (the cloud changed after it was reviewed) deletes nothing; a new plan shows the change and then works", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    await publishKeeper(world);
    const plan = await planRemoval(world, id);
    addObject(world, `episodes/${id}/3333333333333333.mp3`, mp3(17, 400)); // appeared after the review
    world.mock.writes.length = 0;
    const started = await startRemoval(world, plan);
    assert.equal(started.status, 202);
    const job = await world.finish(started.json.jobId);
    assert.equal(job.state, "error");
    assert.equal(job.error.code, "PUBLISH_STALE_PLAN");
    assert.deepEqual(job.steps, []);
    assert.deepEqual(world.mock.writes, [], "nothing was deleted");
    assert.ok(world.mock.episodes.has(id));

    const fresh = await planRemoval(world, id, { operationId: plan.operationId }); // a retry on the same operation
    assert.equal(fresh.audio.total, 2, "the new plan sees the extra object");
    assert.notEqual(fresh.planId, plan.planId);
    assert.equal((await startRemoval(world, plan)).status, 409, "the old plan id no longer starts anything");
    const done = await world.finish((await startRemoval(world, fresh)).json.jobId);
    assert.deepEqual([done.state, done.result.verified, done.result.objectsRemoved], ["done", true, 2]);
    assert.deepEqual(objectPathsOf(world, id), []);
  });
});

test("the last published episode is protected: it needs a separate, explicit choice, and the synthetic test record stays either way", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Only one");
    await world.publish(id);
    world.mock.writes.length = 0;
    const blocked = await planRemoval(world, id);
    assert.deepEqual([blocked.emptiesCatalog, blocked.allowEmptyCatalog, blocked.blockers.map((b) => b.kind)], [true, false, ["empties_catalog"]]);
    const refused = await startRemoval(world, blocked);
    assert.equal(refused.status, 202);
    const job = await world.finish(refused.json.jobId);
    assert.deepEqual([job.state, job.error.code], ["error", "PUBLISH_BLOCKED"]);
    assert.deepEqual(world.mock.writes, [], "nothing was removed");
    assert.ok(world.mock.episodes.has(id));

    // Only a real `true` counts as the owner's choice.
    for (const allowEmptyCatalog of ["true", 1, "yes", {}]) {
      const plan = (await removalPlan(world, id, { operationId: blocked.operationId, allowEmptyCatalog })).json.plan;
      assert.equal(plan.allowEmptyCatalog, false, JSON.stringify(allowEmptyCatalog));
    }
    const allowed = await planRemoval(world, id, { operationId: blocked.operationId, allowEmptyCatalog: true });
    assert.deepEqual([allowed.emptiesCatalog, allowed.allowEmptyCatalog, allowed.blockers], [true, true, []]);
    const done = await world.finish((await startRemoval(world, allowed)).json.jobId);
    assert.deepEqual([done.state, done.result.verified], ["done", true]);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone"], "the synthetic record stays");
  });
});

test("only a published, managed, local real episode can be chosen; the synthetic record and malformed ids are refused before the cloud is touched", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    const scaffold = (await world.libraryStore.saveLessonPackage({ ...pkg({ title: "Test tone", audio: mp3(4), speech: "mock", generation: "mock" }) })).lessonId;
    const unknown = "00000000-0000-4000-8000-0000000000aa";
    world.mock.writes.length = 0;
    const readsBefore = world.mock.log.length;
    await world.login();
    const cases = [
      ["poc-synthetic-tone", 400], ["../etc/passwd", 400], [id.toUpperCase(), 400], ["", 400], [id + "x", 400], ["a".repeat(70), 400],
      [unknown, 404], [scaffold, 400]
    ];
    for (const [lessonId, status] of cases) {
      const refused = await removalPlan(world, lessonId);
      assert.equal(refused.status, status, `${lessonId} -> ${refused.text}`);
    }
    assert.equal((await world.call("POST", "/api/publish/unpublish-plan", { body: { lessonId: ["x"] } })).status, 400);
    assert.equal((await world.call("POST", "/api/publish/unpublish-plan", { body: {} })).status, 400);
    assert.deepEqual(world.mock.writes, []);
    assert.ok(world.mock.episodes.has("poc-synthetic-tone") && world.mock.episodes.has(id));
    // None of the refusals asked Supabase anything (the episode checks are local).
    assert.deepEqual(world.mock.log.slice(readsBefore).filter((line) => line.startsWith("GET /rest/v1/episodes") || line.startsWith("POST /storage")), []);
  });
});

test("extra fields in the request cannot widen the removal: only the chosen episode is planned and removed", async () => {
  await withWorld(async (world) => {
    const chosen = await world.episode("Chosen", mp3(3));
    const other = await world.episode("Other", mp3(9));
    await world.publish(chosen);
    await world.publish(other);
    const otherObjects = objectPathsOf(world, other);
    const plan = await planRemoval(world, chosen, { ids: [other], lessonIds: [other], all: true, prefix: "episodes/" });
    assert.equal(plan.id, chosen);
    const started = await startRemoval(world, plan, { lessonId: other, ids: [other] });
    assert.equal((await world.finish(started.json.jobId)).state, "done");
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", other].sort());
    assert.deepEqual(objectPathsOf(world, other), otherObjects);
  });
});

test("without a live sign-in nothing is planned or removed, and a sign-in that ends before the click removes nothing", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    const plan = await planRemoval(world, id);
    await world.logout();
    world.mock.writes.length = 0;
    const late = await startRemoval(world, plan);
    assert.deepEqual([late.status, late.json.code], [409, "PUBLISH_SESSION"]);
    assert.match(late.json.userMessage, /Войдите заново/);
    const noSession = await removalPlan(world, id);
    assert.deepEqual([noSession.status, noSession.json.code], [409, "PUBLISH_SESSION"]);
    assert.deepEqual(world.mock.writes, []);
    assert.ok(world.mock.episodes.has(id));
  });
});

test("when the Supabase sign-in is lost, the removal stops with an ended sign-in, nothing is deleted, and a new sign-in recovers", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    await publishKeeper(world);
    const plan = await planRemoval(world, id);
    for (const entry of world.mock.refreshTokens.values()) entry.revoked = true; // Supabase ended the session elsewhere
    await sleep(1600); // the 31 s access token is inside its refresh margin
    world.mock.writes.length = 0;
    const started = await startRemoval(world, plan);
    assert.equal(started.status, 202);
    const job = await world.finish(started.json.jobId);
    assert.deepEqual([job.state, job.error.code], ["error", "PUBLISH_SESSION"]);
    assert.deepEqual(world.mock.writes, [], "nothing was deleted");
    assert.equal((await world.cloud()).session.signedIn, false, "the sign-in ended cleanly, not as a password problem");
    assert.ok(world.mock.episodes.has(id));
    const next = await removeNow(world, id);
    assert.equal(next.job.state, "done");
  }, { mockOptions: { accessTokenSeconds: 31 } });
});

test("an unexpected Supabase error before the first deletion changes nothing and a retry finishes", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    const keeper = await publishKeeper(world);
    addOldRevisions(world, id);
    const plan = await planRemoval(world, id);
    world.mock.faults.push({ match: (method, p) => method === "DELETE" && p === "/rest/v1/episodes", times: 1, status: 500 });
    const started = await startRemoval(world, plan);
    const failed = await world.finish(started.json.jobId);
    assert.deepEqual([failed.state, failed.error.code], ["error", "PUBLISH_HTTP"]);
    assert.deepEqual(failed.steps, []);
    assert.ok(world.mock.episodes.has(id));
    assert.equal(objectPathsOf(world, id).length, 3, "no audio was touched");
    assert.equal((await world.cloud()).episodes[id].state, "published", "the status was re-read and is still true");

    const fresh = await planRemoval(world, id, { operationId: plan.operationId });
    const done = await world.finish((await startRemoval(world, fresh)).json.jobId);
    assert.deepEqual([done.state, done.result.verified], ["done", true]);
    assert.deepEqual([...world.cloudIds()], ["poc-synthetic-tone", keeper].sort());
    assert.deepEqual(objectPathsOf(world, id), []);
  });
});

test("a failure after the catalog row is gone is reported as partial; the re-plan sees only what is left and finishes safely", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const other = await world.episode("Other", mp3(9));
    await world.publish(id);
    await world.publish(other);
    addOldRevisions(world, id);
    const plan = await planRemoval(world, id);
    // The connection drops on the first storage deletion, after the catalog row was already removed.
    world.mock.faults.push({ match: (method, p) => method === "DELETE" && p.startsWith("/storage/"), times: 1, drop: true });
    const failed = await world.finish((await startRemoval(world, plan)).json.jobId);
    assert.deepEqual([failed.state, failed.error.code], ["error", "PUBLISH_NETWORK"]);
    assert.deepEqual(failed.steps, ["row_removed"], "the job tells exactly what was done");
    assert.ok(!world.mock.episodes.has(id), "catalog first: the phone no longer lists it");
    assert.equal(objectPathsOf(world, id).length, 3, "the audio is still there");
    assert.equal((await world.cloud()).episodes[id].state, "not_published", "the status already tells the truth");
    assert.ok(world.mock.episodes.has(other));

    const fresh = await planRemoval(world, id, { operationId: plan.operationId });
    assert.deepEqual([fresh.hasCatalogRow, fresh.audio.total, fresh.nothingToDo], [false, 3, false], "the new plan is only about what is left");
    const done = await world.finish((await startRemoval(world, fresh)).json.jobId);
    assert.equal(done.state, "done");
    assert.deepEqual(done.steps, ["object_removed", "object_removed", "object_removed", "final_check"], "the row is not removed twice");
    assert.deepEqual([done.result.rowsRemoved, done.result.objectsRemoved, done.result.verified], [0, 3, true]);
    assert.deepEqual(objectPathsOf(world, id), []);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone", other].sort());

    // A third try finds nothing to do and deletes nothing.
    world.mock.writes.length = 0;
    const empty = await planRemoval(world, id);
    assert.equal(empty.nothingToDo, true);
    const nothing = await world.finish((await startRemoval(world, empty)).json.jobId);
    assert.deepEqual([nothing.state, nothing.result.removed, nothing.result.nothingToDo, nothing.result.verified], ["done", false, true, true]);
    assert.deepEqual(world.mock.writes, []);
  });
});

test("an audio object that a catalog row points at is never removed, even if the reviewed plan named it", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const other = await world.episode("Other", mp3(9));
    await world.publish(id);
    await world.publish(other);
    const plan = await planRemoval(world, id);
    const mine = world.mock.episodes.get(id);
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    const gate = { match: (method, p) => method === "DELETE" && p === "/rest/v1/episodes", times: 1, hold };
    world.mock.faults.push(gate);
    const started = await startRemoval(world, plan);
    for (let i = 0; i < 200 && !gate.entered; i += 1) await sleep(10);
    assert.ok(gate.entered, "the apply re-checked the plan and is about to remove the row");
    // After that re-check, another catalog row starts pointing at this episode's audio file.
    world.mock.episodes.set(other, { ...world.mock.episodes.get(other), audio_path: mine.audio_path });
    release();
    const job = await world.finish(started.json.jobId);
    assert.deepEqual([job.state, job.error.code], ["error", "PUBLISH_PRECONDITION"]);
    assert.deepEqual(job.steps, ["row_removed"], "only the row was removed; the audio the catalog points at survived");
    assert.ok(world.mock.objects.has(mine.audio_path));
    assert.ok(world.mock.episodes.has(other));
  });
});

test("hostile requests to the removal endpoints are refused before anything happens", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    await world.publish(id);
    await publishKeeper(world);
    const plan = await planRemoval(world, id);
    world.mock.writes.length = 0;
    const attempts = [
      { headers: { host: "evil.example" } },
      { headers: { host: "localhost.evil.example:3000", origin: "http://localhost.evil.example:3000" } },
      { headers: { origin: "https://evil.example" } },
      { headers: { origin: undefined } },
      { headers: { "sec-fetch-site": "cross-site" } },
      { headers: { "content-type": "text/plain" } },
      { headers: { "content-type": "application/x-www-form-urlencoded" } },
      { headers: { "x-publish-token": undefined } },
      { headers: { "x-publish-token": "0".repeat(64) } },
      { headers: { "x-forwarded-for": "8.8.8.8" } }
    ];
    const requests = [
      ["/api/publish/unpublish-plan", { lessonId: id }],
      ["/api/publish/jobs", { operationId: plan.operationId, planId: plan.planId, kind: "unpublish", confirmation: CONFIRM }]
    ];
    for (const attempt of attempts) {
      for (const [url, body] of requests) {
        const refused = await world.call("POST", url, { body, ...attempt });
        assert.equal(refused.status, 403, `${url} ${JSON.stringify(attempt)}`);
        assert.equal(refused.json.code, "PUBLISH_FORBIDDEN");
        assert.doesNotMatch(refused.text, new RegExp(world.token));
      }
    }
    // A removal is never reachable through a plain read, and the reviewed plan is still intact afterwards.
    assert.equal((await world.call("GET", "/api/publish/unpublish-plan")).status, 404);
    assert.deepEqual(world.mock.writes, []);
    assert.ok(world.mock.episodes.has(id));
    const done = await world.finish((await startRemoval(world, plan)).json.jobId);
    assert.equal(done.state, "done", "the untouched plan still works for the real page");
  });
});

test("while a removal is running, another plan, a second job and a logout are refused", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const other = await world.episode("Other", mp3(9));
    await world.publish(id);
    await world.publish(other);
    const plan = await planRemoval(world, id);
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    const gate = { match: (method, p) => method === "DELETE" && p === "/rest/v1/episodes", times: 1, hold };
    world.mock.faults.push(gate);
    const started = await startRemoval(world, plan);
    assert.equal(started.status, 202);
    for (let i = 0; i < 200 && !gate.entered; i += 1) await sleep(10);
    assert.ok(gate.entered, "the deletion is in flight");
    assert.equal((await removalPlan(world, other)).json.code, "PUBLISH_BUSY");
    assert.equal((await startRemoval(world, plan)).json.code, "PUBLISH_BUSY");
    assert.equal((await world.logout()).json.code, "PUBLISH_BUSY");
    assert.equal((await world.call("POST", "/api/publish/cancel", { body: { operationId: plan.operationId } })).json.code, "PUBLISH_BUSY");
    release();
    assert.equal((await world.finish(started.json.jobId)).state, "done");
    assert.ok(world.mock.episodes.has(other), "the other episode was never touched");
  });
});

test("the owner sign-in that ends while a removal plan waits removes nothing (service level)", async () => {
  await withShortTimers(async ({ service, mock, id, signIn }) => {
    await signIn();
    const plan = await service.planUnpublish({ lessonId: id });
    assert.equal(plan.nothingToDo, true, "this episode is not in the cloud: the plan says so");
    await sleep(TTL * 2);
    assert.throws(() => service.startJob({ operationId: plan.operationId, planId: plan.planId, kind: "unpublish", confirmation: CONFIRM }), (error) => error.code === "PUBLISH_SESSION");
    assert.deepEqual(mock.writes.filter((w) => w.method === "DELETE"), []);
  });
});

// ---- resuming an interrupted removal (PR #54 review) ---------------------------------------------------------------
// "Not published" only means the catalog has no row. These tests leave audio behind and come back for it later.

// The second Storage deletion fails: the catalog row and one file are gone, the other files are left behind.
const failSecondStorageDelete = (world) => {
  let seen = 0;
  world.mock.faults.push({ match: (method, p) => method === "DELETE" && p.startsWith("/storage/") && (seen += 1) === 2, times: 1, drop: true });
};

// A service as a restarted app would have it: no sign-in, no plan, no job and no catalog read in memory.
function restartedService(world, persistentStore = world.newPersistentStore(), serviceOptions = {}) {
  return createPublishService({
    libraryStore: world.libraryStore, approvalStore: world.approvalStore,
    env: { SUPABASE_URL: world.mock.url, SUPABASE_PUBLISHABLE_KEY: world.mock.publishableKey, CLOUD_PUBLISH_EMAIL: "owner@example.test" },
    now: () => world.mock.clock.now,
    persistentStore,
    ...serviceOptions
  });
}

async function finishServiceJob(service, jobId) {
  await until(() => service.job(jobId).state !== "running", "the job to finish");
  return service.job(jobId);
}

test("an interrupted removal is resumed after a restart: the plan names only the files that are left, and finishing it touches nothing else", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Real");
    const other = await world.episode("Other", mp3(9));
    await world.publish(id);
    await world.publish(other);
    addOldRevisions(world, id);
    const keptObjects = [...world.mock.objects.keys()].filter((p) => !p.startsWith(`episodes/${id}/`)).sort();
    const otherRow = JSON.stringify(world.mock.episodes.get(other));
    const syntheticRow = JSON.stringify(world.mock.episodes.get("poc-synthetic-tone"));
    const local = fingerprint(world);

    const plan = await planRemoval(world, id);
    assert.equal(plan.audio.files.length, 3);
    failSecondStorageDelete(world);
    const failed = await world.finish((await startRemoval(world, plan)).json.jobId);
    assert.deepEqual([failed.state, failed.error.code], ["error", "PUBLISH_NETWORK"]);
    assert.deepEqual(failed.steps, ["row_removed", "object_removed"]);
    const left = objectPathsOf(world, id);
    assert.equal(left.length, 2, "two audio files are stranded");
    assert.ok(!world.mock.episodes.has(id));
    // The owner closes the dialog (the reviewed plan is dropped) and the app is restarted.
    await world.call("POST", "/api/publish/cancel", { body: { operationId: plan.operationId } });

    const service = restartedService(world);
    try {
      assert.equal((await service.cloudStatus()).episodes[id].state, "unknown", "nothing is remembered across the restart");
      await assert.rejects(service.planUnpublish({ lessonId: id }), (error) => error.code === "PUBLISH_SESSION", "and nothing is checked without a sign-in");
      await service.login({ password: PASSWORD });
      const status = await service.refreshStatuses();
      assert.deepEqual([status.episodes[id].state, status.check.fresh], ["not_published", true], "the catalog says not published, although audio is still stored");

      world.mock.writes.length = 0;
      const resumed = await service.planUnpublish({ lessonId: id });
      assert.deepEqual(world.mock.writes, [], "the check is read-only");
      assert.deepEqual([resumed.id, resumed.hasCatalogRow, resumed.revision, resumed.nothingToDo], [id, false, null, false]);
      assert.deepEqual([resumed.audio.total, resumed.audio.current, resumed.audio.sizeKnown], [2, 0, true]);
      assert.deepEqual(resumed.audio.files.map((file) => file.name).sort(), left.map((p) => path.posix.basename(p)), "exactly the files that are left, by name");
      assert.ok(resumed.audio.files.every((file) => file.current === false && typeof file.sizeText === "string"));
      assert.equal(resumed.audio.bytes, left.reduce((sum, p) => sum + world.mock.objects.get(p).length, 0));
      assert.deepEqual([resumed.emptiesCatalog, resumed.blockers], [false, []]);

      // The same confirmation as any removal: nothing starts without the word.
      assert.throws(() => service.startJob({ operationId: resumed.operationId, planId: resumed.planId, kind: "unpublish", confirmation: "" }), (error) => error.code === "PUBLISH_NOT_CONFIRMED");
      assert.deepEqual(world.mock.writes, []);
      const { jobId } = service.startJob({ operationId: resumed.operationId, planId: resumed.planId, kind: "unpublish", confirmation: CONFIRM });
      const done = await finishServiceJob(service, jobId);
      assert.equal(done.state, "done", JSON.stringify(done));
      assert.deepEqual(done.result, { removed: true, nothingToDo: false, verified: true, rowsRemoved: 0, objectsRemoved: 2 });
      assert.deepEqual(done.steps, ["object_removed", "object_removed", "final_check"]);

      assert.deepEqual(world.mock.writes.map((w) => `${w.method} ${decodeURIComponent(w.path)}`).sort(), left.map((p) => `DELETE /storage/v1/object/listening-audio/${p}`), "only the stranded files were removed, and no catalog row");
      assert.deepEqual(objectPathsOf(world, id), []);
      assert.ok(!world.mock.episodes.has(id));
      assert.deepEqual([...world.mock.objects.keys()].sort(), keptObjects, "every other object is untouched");
      assert.equal(JSON.stringify(world.mock.episodes.get(other)), otherRow, "the unrelated episode is untouched");
      assert.equal(JSON.stringify(world.mock.episodes.get("poc-synthetic-tone")), syntheticRow, "the synthetic record is untouched");
      assert.equal(fingerprint(world), local, "local audio, metadata and approvals are byte-for-byte unchanged");
      assert.equal((await world.status(id)).state, "approved");
      assert.equal((await service.cloudStatus()).episodes[id].state, "not_published");
    } finally {
      await service.closeAll();
    }
  });
});

test("checking an episode with no catalog row and no stored audio is a harmless no-op", async () => {
  await withWorld(async (world) => {
    const published = await world.episode("Published", mp3(3));
    const never = await world.episode("Never published", mp3(9));
    await world.publish(published);
    const cloudBefore = JSON.stringify([[...world.mock.episodes.entries()], [...world.mock.objects.keys()]]);
    const local = fingerprint(world);
    world.mock.writes.length = 0;

    const plan = await planRemoval(world, never);
    assert.deepEqual([plan.id, plan.nothingToDo, plan.hasCatalogRow, plan.audio.total, plan.audio.files, plan.blockers], [never, true, false, 0, [], []]);
    const job = await world.finish((await startRemoval(world, plan)).json.jobId);
    assert.deepEqual([job.state, job.result.removed, job.result.nothingToDo, job.result.verified, job.result.objectsRemoved], ["done", false, true, true, 0]);
    assert.deepEqual(job.steps, ["final_check"]);
    assert.deepEqual(world.mock.writes, [], "nothing was written or deleted");
    assert.equal(JSON.stringify([[...world.mock.episodes.entries()], [...world.mock.objects.keys()]]), cloudBefore);
    assert.equal(fingerprint(world), local);
    assert.equal((await world.cloud()).episodes[published].state, "published");
  });
});

test("leftover audio of the only episode can be cleaned up: with its row already gone, the last-episode guard has nothing to protect", async () => {
  await withWorld(async (world) => {
    const id = await world.episode("Only one");
    await world.publish(id);
    addOldRevisions(world, id);
    const plan = await planRemoval(world, id, { allowEmptyCatalog: true }); // the owner's explicit choice for the last episode
    failSecondStorageDelete(world);
    const failed = await world.finish((await startRemoval(world, plan)).json.jobId);
    assert.deepEqual([failed.state, failed.steps], ["error", ["row_removed", "object_removed"]]);
    await world.call("POST", "/api/publish/cancel", { body: { operationId: plan.operationId } });

    const resumed = await planRemoval(world, id); // no allowEmptyCatalog: no published episode is being removed any more
    assert.deepEqual([resumed.hasCatalogRow, resumed.audio.total, resumed.emptiesCatalog, resumed.blockers], [false, 2, false, []]);
    const done = await world.finish((await startRemoval(world, resumed)).json.jobId);
    assert.deepEqual([done.state, done.result.verified, done.result.objectsRemoved], ["done", true, 2]);
    assert.deepEqual(objectPathsOf(world, id), []);
    assert.deepEqual(world.cloudIds(), ["poc-synthetic-tone"]);
    assert.ok([...world.mock.objects.keys()].some((p) => p.startsWith("episodes/poc-synthetic-tone/")), "the synthetic audio stays");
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
