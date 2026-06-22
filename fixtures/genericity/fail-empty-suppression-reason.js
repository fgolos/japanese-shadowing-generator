"use strict";

function isTravelTopic(topic) {
  return topic === "travel"; // genericity-check: allow --
}

module.exports = {
  isTravelTopic
};
