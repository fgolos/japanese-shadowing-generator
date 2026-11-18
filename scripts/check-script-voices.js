#!/usr/bin/env node
// Offline check of an exported guided-lesson script.txt: which Japanese voices speak
// in each exercise section, and what each final-quiz reveal says.
// Usage: node scripts/check-script-voices.js <path-to-script.txt>
// Exit code 1 when a section uses more than one Japanese voice, or a quiz reveal is
// missing or too short to be a translation.
"use strict";

const fs = require("node:fs");

const EXERCISE_SECTIONS = [
  "Разогрев",
  "Японский — русский",
  "Русский — японский",
  "Контраст и варианты",
  "Финальная проверка на слух"
];
const QUIZ_SECTION = "Финальная проверка на слух";
const MIN_REVEAL_WORDS = 3;

function stripRuby(text) {
  return text.replace(/<rt>.*?<\/rt>/g, "").replace(/<\/?ruby>/g, "");
}

function analyzeScript(scriptText) {
  const voices = new Map();
  const quizItems = [];
  let section = "";
  let pendingJapanese = null;

  for (const line of scriptText.split(/\r?\n/)) {
    const japanese = line.match(/^\[(ЯП[^\]]*)\]\s*(.*)$/);
    const russian = line.match(/^\[РУ[^\]]*\]\s*(.*)$/);
    const header = line.match(/^\[([^\]]+)\]\s*$/);
    if (japanese) {
      const counts = voices.get(section) || new Map();
      counts.set(japanese[1], (counts.get(japanese[1]) || 0) + 1);
      voices.set(section, counts);
      pendingJapanese = stripRuby(japanese[2]);
    } else if (russian) {
      if (section === QUIZ_SECTION && pendingJapanese !== null) {
        quizItems.push({ japanese: pendingJapanese, reveal: russian[1].trim() });
      }
      pendingJapanese = null;
    } else if (header) {
      section = header[1];
      pendingJapanese = null;
    }
  }
  return { voices, quizItems };
}

function report(scriptText) {
  const { voices, quizItems } = analyzeScript(scriptText);
  const out = [];
  let failed = false;

  out.push("Japanese voices per exercise section (each must use exactly one):");
  for (const name of EXERCISE_SECTIONS) {
    const counts = voices.get(name);
    if (!counts) {
      out.push(`  ${name.padEnd(30)} no Japanese found`);
      continue;
    }
    const ok = counts.size === 1;
    failed = failed || !ok;
    const used = [...counts].map(([label, count]) => `${label} x${count}`).join(", ");
    out.push(`  ${name.padEnd(30)} ${used}  [${ok ? "OK" : "LEAK RISK"}]`);
  }

  out.push("", "Final quiz, Japanese sentence then Russian reveal (a reveal must translate the sentence):");
  if (quizItems.length === 0) {
    failed = true;
    out.push("  no quiz items found");
  }
  for (const item of quizItems) {
    const words = item.reveal.split(/\s+/).filter(Boolean).length;
    const problem = words < MIN_REVEAL_WORDS
      ? "too short to be a translation"
      : /^\p{Ll}/u.test(item.reveal) ? "starts lowercase, looks like a label" : "";
    failed = failed || Boolean(problem);
    out.push(`  ${item.japanese}`, `    -> ${item.reveal}${problem ? `   <-- ${problem}` : ""}`);
  }

  out.push("", failed
    ? "RESULT: problems found"
    : "RESULT: one voice per exercise section, every quiz reveal is a sentence-length meaning");
  return { text: out.join("\n"), failed };
}

module.exports = { analyzeScript, report };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/check-script-voices.js <path-to-script.txt>");
    process.exit(2);
  }
  const { text, failed } = report(fs.readFileSync(file, "utf8"));
  console.log(text);
  process.exit(failed ? 1 : 0);
}
