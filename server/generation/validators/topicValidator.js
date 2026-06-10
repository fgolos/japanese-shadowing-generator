"use strict";

function validateTopic(inputTopic, lesson) {
  return {
    valid: true,
    errorCodes: [],
    diagnostics: [
      `Topic relevance for requestedTopic is prompt-guided/user-reviewed in Milestone 2: ${String(inputTopic || "").trim()}`
    ],
    signals: Array.isArray(lesson && lesson.topicSignals) ? lesson.topicSignals : [],
    mode: "prompt_guided_user_review"
  };
}

module.exports = {
  validateTopic
};
