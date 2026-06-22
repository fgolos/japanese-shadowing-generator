"use strict";
function buildPrompt(topic) {
  return `Example terms may include travel, SNS, and ChatGPT while generating generic guidance for ${topic}.`;
}
module.exports = buildPrompt;
