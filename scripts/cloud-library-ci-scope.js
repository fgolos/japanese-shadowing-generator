"use strict";

const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const entries = ["tests/integration/cloud-library-supabase.test.js", "scripts/library-cutover.js"];

// The HTTP fixture reaches server/index via library-desktop-scenario, not just
// the cloudLibrary directory. Walk local CommonJS imports without executing any.
function dependencies() {
  const found = new Set();
  function visit(file) {
    const name = path.relative(root, file).split(path.sep).join("/");
    if (found.has(name)) return;
    found.add(name);
    if (!name.endsWith(".js")) return;
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(/\brequire\s*\(\s*["'](\.[^"']+)["']\s*\)/g)) {
      visit(require.resolve(path.resolve(path.dirname(file), match[1])));
    }
  }
  for (const entry of entries) visit(path.join(root, entry));
  return found;
}

function required(changed) {
  const deps = dependencies();
  return changed.some(name => deps.has(name) ||
    /^(?:supabase\/|server\/(?:cloudLibrary|cloudPublish|generation\/schema|data)\/|tests\/integration\/.*\.(?:js|sql)$|tests\/generation\/(?:cloud-library|library-cutover)|scripts\/(?:library-(?:cutover|backup)|write-listener-config|cloud-library-ci-scope)\.js$|package(?:-lock)?\.json$|\.github\/workflows\/(?:test-cloud-library|deploy-listener)\.yml$)/.test(name) ||
    // Browser entry points are loaded by <script>, not require().
    /^(?:listener\/js\/(?:app|player|supabase-lite|transcript(?:-core)?|sync)|learning-app\/app\/(?:app|cloud-library))\.js$/.test(name));
}
if (require.main === module) {
  const paths = fs.readFileSync(0, "utf8").split("\0").filter(Boolean);
  console.log(`required=${required(paths)}`);
}
module.exports = { required };
