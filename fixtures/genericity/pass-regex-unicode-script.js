"use strict";
function hasJa(input) {
  return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]+/u.test(input);
}
module.exports = hasJa;
