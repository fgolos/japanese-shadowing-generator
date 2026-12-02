"use strict";

// Owner-run, manual cloud publisher (issue #45). It sends the owner's APPROVED, exported episodes to
// the private Supabase catalog and bucket. It is a command you run by hand on the Windows PC; there
// is no background sync and no scheduler. By default it only PLANS: a plan reads the cloud and
// changes nothing, and apply is the one command that can change it, and only for a plan you reviewed.
//
//   npm run cloud-publish -- --package <folder> [--out <plan.json>]        plan (the default)
//   npm run cloud-publish -- plan --package <folder>
//   npm run cloud-publish -- apply --plan <plan.json> --package <folder>   apply a reviewed sync plan
//   npm run cloud-publish -- verify --package <folder>                     read back and hash what is published
//   npm run cloud-publish -- unpublish --id <episode-id> [--id ...]        plan removing exact episodes
//   npm run cloud-publish -- gc [--older-than-days 7]                      plan removing superseded objects
//   npm run cloud-publish -- apply --plan <plan.json>                      apply an unpublish or gc plan
//
// Needs: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, CLOUD_PUBLISH_EMAIL (the owner's e-mail). The password
// is typed at a hidden prompt every time; it is never read from the environment or a file. No secret or
// service-role key is accepted. See supabase/README.md for the full reviewed workflow.

const path = require("node:path");
const readline = require("node:readline");

const { createLibraryStore } = require("../server/generation/libraryStore");
const { requestsCanonicalRuntime } = require("../server/config/canonicalRuntime");
const { createApprovalStore, resolvePublicationRoot } = require("../server/publication/approvalStore");
const { createRemote } = require("../server/cloudPublish/remote");
const { CODES, PublishError, makeScrubber } = require("../server/cloudPublish/common");
const { planOperation, applyPlanFile, verifyRemote } = require("../server/cloudPublish/publisher");

const USAGE = [
  "Usage:",
  "  npm run cloud-publish -- --package <folder>                plan (read-only, the default)",
  "  npm run cloud-publish -- apply --plan <plan.json> --package <folder>",
  "  npm run cloud-publish -- verify --package <folder>",
  "  npm run cloud-publish -- unpublish --id <episode-id> [--id <episode-id>] [--allow-empty-catalog]",
  "  npm run cloud-publish -- gc [--older-than-days 7]",
  "  npm run cloud-publish -- apply --plan <plan.json>          (for an unpublish or gc plan)",
  "Environment: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, CLOUD_PUBLISH_EMAIL. The password is asked for, hidden.",
  "Nothing changes in the cloud except through apply, with a plan you reviewed and typed back."
];

const VALUE_FLAGS = new Set(["package", "out", "plan", "id", "older-than-days"]);
const BOOL_FLAGS = new Set(["allow-empty-catalog"]);

function parseArgs(argv) {
  const positional = [];
  const flags = { id: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (BOOL_FLAGS.has(name)) {
        flags[name] = true;
      } else if (VALUE_FLAGS.has(name)) {
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("--")) return { error: `--${name} needs a value.` };
        if (name === "id") flags.id.push(value);
        else flags[name] = value;
        i += 1;
      } else {
        return { error: `Unknown option ${arg}.` };
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

// A hidden prompt: raw keyboard input, nothing echoed. Refuses a non-interactive terminal so a password
// can never be piped in from a file or a script by accident.
function promptHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || typeof input.setRawMode !== "function") {
      reject(new PublishError(CODES.AUTH, "A hidden password prompt needs an interactive terminal. Run this command in a normal PowerShell window."));
      return;
    }
    output.write(question);
    let value = "";
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    const finish = (error) => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(null);
        if (ch === "\u0003") return finish(new PublishError(CODES.AUTH, "Cancelled."));
        if (ch === "\b" || ch === "\u007f") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
      return undefined;
    };
    input.on("data", onData);
  });
}

function promptLine(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output });
    rl.question(question, (answer) => { rl.close(); resolve(answer); });
  });
}

async function main(argv, io = {}) {
  const parsed = parseArgs(argv);
  const secrets = [];
  const scrub = (text) => makeScrubber(secrets)(text);
  const rawLog = io.log || console.log;
  const log = (line) => rawLog(scrub(line));
  if (parsed.error) { log(parsed.error); USAGE.forEach((l) => log(l)); return 2; }

  let positional = parsed.positional;
  const flags = parsed.flags;
  const known = ["plan", "apply", "verify", "unpublish", "gc"];
  // plan is the default: a bare "--package <folder>" plans.
  if (positional.length === 0) positional = ["plan"];
  const [command] = positional;
  if (!known.includes(command) || positional.length > 1) { USAGE.forEach((l) => log(l)); return 2; }

  const env = io.env || process.env;
  if (requestsCanonicalRuntime(env)) { log("Manual publication is disabled for a canonical runtime."); return 2; }
  const repoRoot = path.resolve(__dirname, "..");
  const libraryStore = io.libraryStore || createLibraryStore({ env, repoRoot });
  const approvalStore = io.approvalStore || createApprovalStore({ filePath: undefined, env, libraryRoot: libraryStore.libraryRoot });
  const planDir = path.join(resolvePublicationRoot({ env, libraryRoot: libraryStore.libraryRoot }), "plans");

  try {
    for (const name of ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "CLOUD_PUBLISH_EMAIL"]) {
      if (!env[name] || !String(env[name]).trim()) throw new PublishError(CODES.CONFIG, `Set ${name} in this PowerShell window first (see supabase/README.md).`);
    }
    secrets.push(String(env.SUPABASE_PUBLISHABLE_KEY).trim());
    const remote = createRemote({ url: env.SUPABASE_URL.trim(), publishableKey: env.SUPABASE_PUBLISHABLE_KEY.trim(), fetchImpl: io.fetchImpl, scrub });
    const email = String(env.CLOUD_PUBLISH_EMAIL).trim();
    const promptPassword = async () => {
      const password = io.promptPassword ? await io.promptPassword() : await promptHidden(`Password for ${email} (hidden): `);
      secrets.push(password);
      return password;
    };
    const now = io.now;
    const common = { remote, email, promptPassword, libraryStore, approvalStore, now };

    if (command === "plan" || command === "unpublish" || command === "gc") {
      if (command === "plan" && !flags.package) { USAGE.forEach((l) => log(l)); return 2; }
      const kind = command === "plan" ? "sync" : command;
      const result = await planOperation({
        ...common, kind, planDir, outPath: flags.out, packageDir: flags.package,
        ids: flags.id, allowEmptyCatalog: flags["allow-empty-catalog"] === true,
        olderThanDays: flags["older-than-days"] === undefined ? undefined : Number(flags["older-than-days"])
      });
      result.lines.forEach((l) => log(l));
      log("");
      log(`Plan saved to ${result.file}`);
      if (result.plan.blockers.length > 0) {
        log("The plan is BLOCKED and cannot be applied until the problem above is fixed.");
        return 1;
      }
      log("Nothing was changed in the cloud. Review the plan, then apply it:");
      log(`  npm run cloud-publish -- apply --plan "${result.file}"${kind === "sync" ? ` --package "${flags.package}"` : ""}`);
      return 0;
    }

    if (command === "apply") {
      if (!flags.plan) { USAGE.forEach((l) => log(l)); return 2; }
      const confirm = io.confirm || (async (planId, lines) => {
        lines.forEach((l) => log(l));
        log("");
        return promptLine(`Type the plan id (${planId}) to apply this plan, or anything else to stop: `);
      });
      const result = await applyPlanFile({ ...common, planFile: flags.plan, packageDir: flags.package, confirm, log });
      if (!result.applied) { log(result.message); return 0; }
      const r = result.result;
      if (result.plan.operation === "sync") log(`Done: ${r.uploaded.length} uploaded, ${r.alreadyThere.length} already present, ${r.inserted.length} added, ${r.switched.length} switched, ${r.detailsUpdated.length} details updated, ${r.textPublished.length + r.textUpdated.length} text(s) published. Old revisions were kept (${r.retainedOldObjects.length}); clean them up later with gc.`);
      else log(`Done: ${r.objectsRemoved.length} object(s) removed${r.rowsRemoved ? `, ${r.rowsRemoved.length} catalog row(s) removed` : ""}${r.textsRemoved && r.textsRemoved.length ? `, ${r.textsRemoved.length} text(s) removed explicitly` : ""}.`);
      log("Run verify to read the published audio and text back and check them.");
      return 0;
    }

    // verify
    if (!flags.package) { USAGE.forEach((l) => log(l)); return 2; }
    const audit = await verifyRemote({ ...common, packageDir: flags.package });
    audit.checked.forEach((id) => log(`OK  ${id}`));
    audit.problems.forEach((p) => log(`PROBLEM  ${p}`));
    log(audit.problems.length === 0 ? `All ${audit.checked.length} published episode(s) match the approved recordings and texts.` : `${audit.problems.length} problem(s).`);
    return audit.problems.length === 0 ? 0 : 1;
  } catch (error) {
    if (error instanceof PublishError) log(`Stopped: ${error.message}`);
    else log(`Stopped unexpectedly (${(error && (error.code || error.name)) || "error"}). Nothing further was changed; run plan again.`);
    return error && error.code === CODES.USAGE ? 2 : 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main, parseArgs, promptHidden };
