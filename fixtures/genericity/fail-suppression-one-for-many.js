"use strict";
function check(value) {
  // genericity-check: allow -- Only one violation suppression reason
  return value === "travel" || value === "hotel";
}
module.exports = { check };
