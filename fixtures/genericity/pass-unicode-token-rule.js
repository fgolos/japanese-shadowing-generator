"use strict";

function hasJapaneseToken(input) {
  return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]+/u.test(input);
}

module.exports = {
  hasJapaneseToken
};
