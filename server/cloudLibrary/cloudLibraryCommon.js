"use strict";

const crypto = require("node:crypto");

const CODES = Object.freeze({
  CONFIG: "CLOUD_LIBRARY_CONFIG",
  AUTH: "CLOUD_LIBRARY_AUTH",
  NOT_OWNER: "CLOUD_LIBRARY_NOT_OWNER",
  NETWORK: "CLOUD_LIBRARY_NETWORK",
  HTTP: "CLOUD_LIBRARY_HTTP",
  DENIED: "CLOUD_LIBRARY_DENIED",
  PRECONDITION: "CLOUD_LIBRARY_PRECONDITION",
  INCOMPLETE_LISTING: "CLOUD_LIBRARY_INCOMPLETE_LISTING",
  BAD_RESPONSE: "CLOUD_LIBRARY_BAD_RESPONSE",
  TOO_LARGE: "CLOUD_LIBRARY_TOO_LARGE",
  VERIFY_FAILED: "CLOUD_LIBRARY_VERIFY_FAILED",
  BUSY: "CLOUD_LIBRARY_BUSY",
  SESSION: "CLOUD_LIBRARY_SESSION",
  REMOTE_SIGNOUT: "CLOUD_LIBRARY_REMOTE_SIGNOUT",
  LOGOUT_INCOMPLETE: "CLOUD_LIBRARY_LOGOUT_INCOMPLETE",
  LOCKED: "CLOUD_LIBRARY_LOCKED",
  STORAGE: "CLOUD_LIBRARY_STORAGE"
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
