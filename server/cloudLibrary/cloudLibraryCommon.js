"use strict";

const crypto = require("node:crypto");

const CODES = Object.freeze({
  CONFIG: "PUBLISH_CONFIG",
  AUTH: "PUBLISH_AUTH",
  NOT_OWNER: "PUBLISH_NOT_OWNER",
  NETWORK: "PUBLISH_NETWORK",
  HTTP: "PUBLISH_HTTP",
  DENIED: "PUBLISH_DENIED",
  PRECONDITION: "PUBLISH_PRECONDITION",
  INCOMPLETE_LISTING: "PUBLISH_INCOMPLETE_LISTING",
  BAD_RESPONSE: "PUBLISH_BAD_RESPONSE",
  TOO_LARGE: "PUBLISH_TOO_LARGE",
  VERIFY_FAILED: "PUBLISH_VERIFY_FAILED",
  BUSY: "PUBLISH_BUSY",
  SESSION: "PUBLISH_SESSION",
  REMOTE_SIGNOUT: "PUBLISH_REMOTE_SIGNOUT",
  LOGOUT_INCOMPLETE: "PUBLISH_LOGOUT_INCOMPLETE",
  LOCKED: "PUBLISH_LOCKED",
  STORAGE: "PUBLISH_STORAGE"
});

class CloudLibraryError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "CloudLibraryError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const sha256Hex = (data) => crypto.createHash("sha256").update(data).digest("hex");

module.exports = {
  CODES, CloudLibraryError, sha256Hex
};
