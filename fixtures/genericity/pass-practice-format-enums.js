"use strict";

const PRACTICE_FORMATS = [
  "dialogue_practice",
  "transformation_drill"
];

function isPractice(value) {
  return PRACTICE_FORMATS.includes(value);
}

module.exports = isPractice;
