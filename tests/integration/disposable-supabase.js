"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

function fixtureProject(env, platform = process.platform) {
  const local = env.CLOUD_LIBRARY_LOCAL_FIXTURE;
  if (local === undefined && env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted") {
    return "cloud-library-ci";
  }
  assert.ok(local === "isolated-disposable-vm" && platform === "linux" &&
    !env.CI && !env.GITHUB_ACTIONS && !env.RUNNER_ENVIRONMENT,
  "Requires the hosted CI fixture or explicit opt-in on a disposable isolated Linux VM");
  assert.ok(!env.DOCKER_HOST && !env.DOCKER_CONTEXT, "Docker endpoint overrides are not allowed");
  return "cloud-library-local-test";
}

function claimFixture(env = process.env) {
  const project = fixtureProject(env);
  const docker = (args, input) => execFileSync("docker", ["--host=unix:///var/run/docker.sock", ...args],
    { encoding: "utf8", input, timeout: 15000 }).trim();
  if (project !== "cloud-library-ci") {
    const projects = docker(["ps", "-a", "--format", '{{json (.Label "com.supabase.cli.project")}}']).split(/\r?\n/);
    assert.ok(projects.every(label => label === JSON.stringify(project)),
      "Refusing a daemon with containers outside the disposable fixture");
  }
  const bindings = docker(["port", `supabase_kong_${project}`, "8000/tcp"]).split(/\r?\n/);
  if (project === "cloud-library-ci") {
    assert.ok(bindings.some(binding => binding === "127.0.0.1:54321" || binding === "0.0.0.0:54321"), "Hosted gateway must own port 54321");
  } else {
    assert.ok(bindings.includes("127.0.0.1:54321") && bindings.every(binding => ["127.0.0.1:54321", "[::1]:54321"].includes(binding)),
      "Local fixture gateway must be bound exclusively to loopback");
  }
  const sql = input => docker(["exec", "-i", `supabase_db_${project}`, "psql", "-XAtq", "-U", "postgres",
    "-d", "postgres", "-v", "ON_ERROR_STOP=1"], input);
  assert.equal(sql(`select not exists(select from auth.users) and not exists(select from public.app_owner)
    and not exists(select from public.episodes) and not exists(select from public.library_catalog)
    and not exists(select from storage.objects);`), "t", "Fixture must be fresh and empty");
  // Only the claimant may provision the synthetic owner/stranger pair.
  sql("create schema cloud_library_integration_claim;");
  return sql;
}

module.exports = { fixtureProject, claimFixture };
