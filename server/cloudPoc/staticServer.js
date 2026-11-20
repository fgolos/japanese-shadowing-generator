"use strict";

// Serves only the top-level files of cloud-poc/ (never vercel.json, never a sub-path) on loopback,
// with the same security headers the Vercel deployment sends.

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

function createStaticServer(dir) {
  const headers = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, "vercel.json"), "utf8")).headers[0].headers.map((h) => [h.key, h.value]));
  return http.createServer((req, res) => {
    let name;
    try {
      const pathname = req.url.split("?")[0];
      name = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
    } catch {
      name = "";
    }
    const file = path.join(dir, name);
    const servable = name && path.dirname(file) === dir && TYPES[path.extname(file)] && fs.existsSync(file);
    if (req.method !== "GET" || !servable) {
      res.writeHead(404, { "Content-Type": "text/plain", "X-Content-Type-Options": "nosniff" });
      res.end("Not found");
      return;
    }
    res.writeHead(200, { ...headers, "Content-Type": TYPES[path.extname(file)] });
    res.end(fs.readFileSync(file));
  });
}

module.exports = { createStaticServer };
