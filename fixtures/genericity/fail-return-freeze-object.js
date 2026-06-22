"use strict";
const handler = () => {};
function build() {
  return Object.freeze({ SNS: handler });
}
module.exports = build;
