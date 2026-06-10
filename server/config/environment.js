"use strict";

const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");

function loadEnvironment(options) {
  const cwd = options && options.cwd ? options.cwd : process.cwd();
  const envFilePath = options && options.envFilePath
    ? options.envFilePath
    : path.join(cwd, ".env");

  if (fs.existsSync(envFilePath)) {
    dotenv.config({ path: envFilePath, override: false });
  }

  return process.env;
}

module.exports = {
  loadEnvironment
};
