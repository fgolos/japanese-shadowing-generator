"use strict";

const { ERROR_CODES } = require("./constants");

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function synthesizeRequestsWithConcurrency(synthesisRequests, synthesizeOne, options) {
  const requests = Array.isArray(synthesisRequests) ? synthesisRequests : null;
  if (!requests) {
    throw createError(ERROR_CODES.SPEECH_SYNTHESIS_FAILED, "synthesisRequests must be an array.");
  }
  if (typeof synthesizeOne !== "function") {
    throw createError(ERROR_CODES.SPEECH_SYNTHESIS_FAILED, "synthesizeOne must be a function.");
  }

  const concurrency = Number(options && options.concurrency);
  if (!Number.isInteger(concurrency) || concurrency <= 0) {
    throw createError(ERROR_CODES.SPEECH_SYNTHESIS_FAILED, "concurrency must be a positive integer.");
  }

  const results = new Array(requests.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= requests.length) {
        return;
      }
      results[index] = await synthesizeOne(requests[index], index);
    }
  }

  const workerCount = Math.min(concurrency, requests.length || 1);
  const workers = [];
  for (let i = 0; i < workerCount; i += 1) {
    workers.push(worker());
  }

  await Promise.all(workers);
  return results;
}

module.exports = {
  synthesizeRequestsWithConcurrency
};
