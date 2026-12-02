"use strict";

// Deploying the iPhone listener from GitHub Actions: the script that writes listener/config.js from repository
// variables, and static rules for the workflow that deploys it. Nothing here contacts GitHub or Vercel.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");

const lite = require("../../listener/js/supabase-lite.js");
const { buildConfig } = require("../../scripts/write-listener-config");

const ROOT = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "write-listener-config.js");
const URL_OK = "https://abcdefghijklmnopqrst.supabase.co";
const KEY_OK = "sb_publishable_AbCdEf0123456789_xyz-QRSTUV";
const jwtWithRole = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.signature`;

function evaluate(text) {
  const sandbox = { window: {} };
  vm.runInNewContext(text, sandbox);
  return JSON.parse(JSON.stringify(sandbox.window.LISTENER_CONFIG));
}

test("the generated config sets the same global as config.example.js, and the page accepts its values", () => {
  const config = evaluate(buildConfig({ url: ` ${URL_OK}/ `, key: ` ${KEY_OK} ` }));
  assert.deepEqual(config, { supabaseUrl: URL_OK, publishableKey: KEY_OK });
  assert.match(fs.readFileSync(path.join(ROOT, "listener", "config.example.js"), "utf8"), /window\.LISTENER_CONFIG = \{/);
  assert.equal(lite.normalizeProjectUrl(config.supabaseUrl), URL_OK);
  assert.equal(lite.assertPublishableKey(config.publishableKey), KEY_OK);
});

test("mixed listener opt-in is not cutover approval; malformed flags refuse config generation", () => {
  const input = { url: URL_OK, key: KEY_OK };
  const mixed = evaluate(buildConfig({ ...input, cloudLibraryEnabled: "1" }));
  assert.equal(mixed.cloudLibraryEnabled, true);
  assert.equal(mixed.cloudLibraryCutoverApproved, undefined);
  assert.equal(evaluate(buildConfig({ ...input, cutoverApproved: "1" })).cloudLibraryCutoverApproved, true);
  assert.throws(() => buildConfig({ ...input, cutoverApproved: "yes" }), /flags/);
  for (const job of ["preview", "production"]) assert.match(jobBlock(job), /LISTENER_CLOUD_LIBRARY_CUTOVER_APPROVED: \$\{\{ vars\.LISTENER_CLOUD_LIBRARY_CUTOVER_APPROVED \}\}/);
});

test("a secret or service-role key, a missing value, or a URL that is not a Supabase project is refused without echoing the key", () => {
  const bad = [
    { url: URL_OK, key: "sb_secret_AbCdEf0123456789_xyz-QRSTUV" },
    { url: URL_OK, key: jwtWithRole("service_role") },
    { url: URL_OK, key: "" },
    { url: URL_OK, key: undefined },
    { url: "", key: KEY_OK },
    { url: "http://abcdefghijklmnopqrst.supabase.co", key: KEY_OK },
    { url: "https://abcdefghijklmnopqrst.supabase.co.evil.example", key: KEY_OK },
    { url: "https://evil.example/abcdefghijklmnopqrst.supabase.co", key: KEY_OK },
    { url: "https://user:pw@abcdefghijklmnopqrst.supabase.co", key: KEY_OK },
    { url: "https://YOUR-PROJECT-REF.supabase.co", key: KEY_OK }
  ];
  for (const input of bad) {
    assert.throws(() => buildConfig(input), (error) => {
      assert.doesNotMatch(error.message, /sb_secret_|eyJ|AbCdEf0123456789/, "the message never contains the key");
      return true;
    }, JSON.stringify({ url: input.url }));
  }
});

test("the command line writes the file, and writes nothing (exit 1) when a value is wrong", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listener-config-"));
  try {
    const out = path.join(dir, "config.js");
    const ok = spawnSync(process.execPath, [SCRIPT, out], { env: { ...process.env, LISTENER_SUPABASE_URL: URL_OK, LISTENER_SUPABASE_PUBLISHABLE_KEY: KEY_OK }, encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(evaluate(fs.readFileSync(out, "utf8")), { supabaseUrl: URL_OK, publishableKey: KEY_OK });
    assert.doesNotMatch(ok.stdout + ok.stderr, new RegExp(KEY_OK), "the key is not printed");

    const refused = path.join(dir, "refused.js");
    const fail = spawnSync(process.execPath, [SCRIPT, refused], { env: { ...process.env, LISTENER_SUPABASE_URL: URL_OK, LISTENER_SUPABASE_PUBLISHABLE_KEY: "sb_secret_AbCdEf0123456789_xyz-QRSTUV" }, encoding: "utf8" });
    assert.equal(fail.status, 1);
    assert.equal(fs.existsSync(refused), false);
    assert.doesNotMatch(fail.stdout + fail.stderr, /sb_secret_AbCdEf/, "a refused key is not printed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the workflow ------------------------------------------------------------------------------------

const workflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "deploy-listener.yml"), "utf8");
const jobBlock = (name) => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const next = workflow.slice(start + 1).search(/\n  [a-z]+:\n/);
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
};

test("the workflow never runs untrusted pull request code with secrets, and is read-only by default", () => {
  assert.doesNotMatch(workflow, /pull_request_target/);
  assert.match(workflow, /\npermissions:\n  contents: read\n/, "least privilege at the top");
  assert.doesNotMatch(workflow.replace(/\n    permissions:\n      contents: read\n      pull-requests: write\n/, ""), /(contents|pull-requests|id-token|actions|packages|deployments): write/, "the preview job's comment permission is the only write");
  assert.match(jobBlock("preview"), /head\.repo\.full_name == github\.repository/, "no deploy from a fork");
  assert.match(jobBlock("preview"), /&& contains\(github\.event\.pull_request\.body, format\('<!-- listener-preview \{0\} -->', github\.event\.pull_request\.head\.sha\)\) && !contains\(github\.event\.pull_request\.body, '<!-- no-listener-preview -->'\)/, "opt-in belongs to an exact head and opt-out wins");
  assert.match(jobBlock("production"), /github\.ref == 'refs\/heads\/master'/, "production only from master");
  assert.doesNotMatch(jobBlock("preview"), /--prod/, "a pull request never deploys to production");
  assert.match(jobBlock("production"), /needs: test/);
  assert.match(jobBlock("preview"), /needs: test/);
});

test("secrets and variables reach steps only through env, never inside a script, and the token is never printed", () => {
  for (const line of workflow.split("\n").filter((l) => /\$\{\{\s*(secrets|vars)\./.test(l))) {
    assert.match(line, /^\s+[A-Z_]+: \$\{\{ (secrets|vars)\.[A-Z_]+ \}\}$/, `an expression in a script or argument: ${line.trim()}`);
  }
  assert.doesNotMatch(workflow, /echo[^\n]*\$\{?VERCEL_TOKEN|--token|set -x|xtrace/, "the token is not echoed or passed on a command line");
  assert.doesNotMatch(workflow, /secrets\.(?!VERCEL_TOKEN|VERCEL_ORG_ID|VERCEL_PROJECT_ID)\w/, "only the three Vercel secrets are used");
});

test("the Vercel CLI is pinned, the filters name the listener, and the production job checks the live site", () => {
  assert.match(workflow, /VERCEL_CLI: vercel@\d+\.\d+\.\d+\n/, "no floating CLI version");
  for (const filter of ["listener/**", "scripts/write-listener-config.js", ".github/workflows/deploy-listener.yml"]) assert.ok(workflow.includes(`"${filter}"`), filter);
  assert.match(jobBlock("production"), /content-security-policy/);
  assert.match(jobBlock("production"), /sb_secret_/, "the live config is checked for a secret key");
  assert.match(workflow, /listener-deploy\.test\.js/, "this test runs before a deploy");
});
