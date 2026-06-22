"use strict";

const CONTENT_SOURCES = [
  "textbook_screenshot",
  "manual_grammar_point",
  "free_topic"
];

function isSource(value) {
  return CONTENT_SOURCES.includes(value);
}

module.exports = isSource;
