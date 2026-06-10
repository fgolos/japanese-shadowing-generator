const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { loadEnvironment } = require("../../server/config/environment");
const { createProviderAdapter, getProviderName } = require("../../server/generation/providerAdapter");

test(".env values are loaded and used", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "shadowing-env-"));
  const envPath = path.join(tempDir, ".env");
  fs.writeFileSync(envPath, "GENERATION_MODE=mock\nMODEL_PROVIDER=azure_openai\n", "utf8");

  const prevGenerationMode = process.env.GENERATION_MODE;
  const prevModelProvider = process.env.MODEL_PROVIDER;

  try {
    delete process.env.GENERATION_MODE;
    delete process.env.MODEL_PROVIDER;
    loadEnvironment({ cwd: tempDir });

    const adapter = createProviderAdapter(process.env);
    assert.equal(adapter.mode, "mock");
    assert.equal(getProviderName(process.env), "azure_openai");
  } finally {
    if (typeof prevGenerationMode === "undefined") {
      delete process.env.GENERATION_MODE;
    } else {
      process.env.GENERATION_MODE = prevGenerationMode;
    }

    if (typeof prevModelProvider === "undefined") {
      delete process.env.MODEL_PROVIDER;
    } else {
      process.env.MODEL_PROVIDER = prevModelProvider;
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
