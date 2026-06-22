"use strict";
function tokenize(input) {
  return /\b\w+\b/.test(input) && /^\s*[\w\-\s.,!?]+\s*$/.test(input);
}
module.exports = tokenize;
