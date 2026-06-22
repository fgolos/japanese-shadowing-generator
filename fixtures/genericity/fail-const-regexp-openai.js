"use strict";
const PATTERN = "openai";
function check(topic) {
  return new RegExp(PATTERN).test(topic);
}
module.exports = check;
