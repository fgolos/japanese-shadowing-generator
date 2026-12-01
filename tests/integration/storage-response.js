"use strict";

// v1.26.4 may send HTTP 400 with a different statusCode in its JSON
// envelope. Some routes serialize only error/message/statusCode, not code.
function classify(actor, status, body) {
  if (!body || ![400, 401, 403, 404].includes(status) ||
      typeof body !== "object" || Object.keys(body).some(k => !["error", "message", "code", "statusCode"].includes(k))) return "unexpected";
  const inner = Number(body.statusCode);
  if (status !== 400 && status !== inner) return "unexpected";
  if (inner === 404 && [undefined, "NoSuchKey"].includes(body.code) &&
      ["not_found", "NoSuchKey"].includes(body.error) && body.message === "Object not found") return "hidden-object";
  if (inner === 404 && [undefined, "NoSuchBucket"].includes(body.code) &&
      ["Bucket not found", "NoSuchBucket"].includes(body.error) && body.message === "Bucket not found") return "hidden-bucket";
  if (inner === 403 && [undefined, "AccessDenied"].includes(body.code) && ["AccessDenied", "Unauthorized"].includes(body.error)) {
    if (/^(?:Access denied|Unauthorized)$/i.test(body.message)) return "access-denied";
    if (actor === "anon" && ["Invalid Compact JWS", "jwt must be provided"].includes(body.message)) return "missing-authorization";
  }
  if (actor === "anon" && inner === 400 &&
      ["Bad Request", "FastifyError", "Error"].includes(body.error) && [undefined, "InternalError"].includes(body.code) &&
      /^(?:headers(?:\/authorization)? )?must have required property 'authorization'$/.test(body.message)) return "missing-authorization";
  return "unexpected";
}

module.exports = { classify };
