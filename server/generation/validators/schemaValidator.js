"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Ajv2020 = require("ajv/dist/2020");
const { ERROR_CODES } = require("../constants");

const schemaPath = path.join(__dirname, "..", "schema", "lesson.schema.json");
const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

function validateSchema(lesson) {
  const ok = validate(lesson);
  if (ok) {
    return { valid: true, errorCodes: [], diagnostics: [] };
  }

  return {
    valid: false,
    errorCodes: [ERROR_CODES.SCHEMA_INVALID],
    diagnostics: (validate.errors || []).map((err) => `${err.instancePath || "/"} ${err.message}`)
  };
}

module.exports = {
  validateSchema,
  lessonSchema: schema
};
