"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { createCloudLibraryService } = require("../../server/cloudLibrary/cloudLibraryService");
const { CONSENT_CATEGORIES } = require("../../server/cloudLibrary/cloudLibraryStore");
const { syntheticOwner } = require("./helpers/cloudLibraryOwner");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "library-protection-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  return { env: { CLOUD_LIBRARY_ENABLED: "1" }, libraryStore: {}, remote: syntheticOwner(),
    spoolRoot: path.join(root, "spool"), cacheRoot: path.join(root, "cache"), consentPath: path.join(root, "grant.json") };
}

test("private roots cannot be inside the checkout, its ancestors, or a link into it", async t => {
  const config = await fixture(t);
  const checkout = path.resolve(__dirname, "../..");
  for (const root of [path.join(checkout, "unrelated-private-folder"), checkout, path.dirname(checkout)]) {
    for (const name of ["cacheRoot", "consentPath", "spoolRoot"]) {
      assert.throws(() => createCloudLibraryService({ ...config, [name]: root }), /protected root/);
    }
  }
  const alias = path.join(path.dirname(config.cacheRoot), "repo-link");
  await fs.symlink(checkout, alias, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => createCloudLibraryService({ ...config, spoolRoot: path.join(alias, "other") }), /linked|protected/);
  assert.throws(() => createCloudLibraryService({ ...config, libraryStore: { libraryRoot: alias } }), /linked|protected/);
});

test("restart exposes corruption count only to the matching owner and preserves bytes", async t => {
  const config = await fixture(t);
  await createCloudLibraryService(config).acceptConsent(CONSENT_CATEGORIES);
  const id = randomUUID();
  const dir = path.join(config.spoolRoot, "operations", id);
  await fs.mkdir(dir, { recursive: true });
  const damaged = '{"private-source":"synthetic sentinel"';
  await fs.writeFile(path.join(dir, "operation.json"), damaged);
  const restarted = createCloudLibraryService(config);
  await restarted.runWorkerOnce();
  const status = await restarted.status();
  assert.equal(status.corruptQueueCount, 1);
  assert.deepEqual(status.pendingOperations, []);
  assert.ok(!JSON.stringify(status).includes(id) && !JSON.stringify(status).includes("synthetic sentinel"));
  assert.equal(await fs.readFile(path.join(dir, "operation.json"), "utf8"), damaged);
  const owner = await config.remote.getCloudLibraryIdentity();
  config.remote.getCloudLibraryIdentity = async () => ({ ...owner, ownerId: randomUUID() });
  assert.equal((await restarted.status()).corruptQueueCount, 0);
});

test("offline grant can be stopped; a superseding remote acceptance is never revoked", async t => {
  const config = await fixture(t);
  const service = createCloudLibraryService(config);
  await service.acceptConsent(CONSENT_CATEGORIES);
  const current = await config.remote.readCloudLibraryConsent();
  config.remote.readCloudLibraryConsent = async () => { throw new Error("offline"); };
  assert.equal((await service.status()).localGrantActive, true);
  config.remote.revokeCloudLibraryConsent = async () => { throw Object.assign(new Error("superseded"), { code: "LIBRARY_CONSENT_CHANGED" }); };
  await assert.rejects(service.revokeConsent(), /offline/);
  assert.equal((await service.status()).pendingRevoke, true);
  config.remote.readCloudLibraryConsent = async () => ({ ...current, accepted_at: new Date(Date.parse(current.accepted_at) + 60000).toISOString() });
  await service.runWorkerOnce();
  assert.equal((await service.status()).pendingRevoke, false);
  assert.equal((await service.status()).localGrantActive, false);
});
