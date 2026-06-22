"use strict";
const SPECIAL = "SNS";
function isSpecial(topic) {
  return topic === SPECIAL;
}
module.exports = isSpecial;
