"use strict";
function check(topic) {
  return /openai/.test(topic);
}
module.exports = check;
