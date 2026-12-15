const http = require("http");
const morgan = require("morgan");
const fs = require("fs");
const { createGzip } = require("zlib");
const path = require("path");
const assert = require("assert");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const PORT = parseInt(process.env.PORT || "3000", 10);

const AMPLITUDE_TARGET =
  process.env.AMPLITUDE_TARGET || "https://api2.amplitude.com/2/httpapi";
const LOG_DIR = process.env.LOG_DIR || "./logs";
const WELL_KNOWN_URIS_FILE = process.env.WELL_KNOWN_URIS_FILE;
const DEFAULT_WELL_KNOWN_URIS_FILE = "./well-known-uris.htpasswd";

assert(
  fs.existsSync(LOG_DIR) && fs.statSync(LOG_DIR).isDirectory(),
  `Log dir ${LOG_DIR} is not a directory.`
);

const BCRYPT_HASH = /^\$2[aby]\$(0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/;
const SHA_HASH = /^\{SHA\}[A-Za-z0-9+/]{27}=$/;
const HOSTNAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

function normalizeHostname(hostname) {
  return hostname.toLowerCase().replace(/\.+$/, "");
}

// htpasswd file with one `<hostname>:<hashed apiKey>` per line.
// The hostname of `webknossos_uri` is used as user name, because
// htpasswd user names must not contain colons.
// Supported hashes: bcrypt ($2a$, $2b$, $2y$), {SHA} and plain text.
function parseHtpasswd(content, file) {
  const entries = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const sep = line.indexOf(":");
    assert(sep > 0, `Invalid line in ${file}: "${line}"`);
    const hostname = normalizeHostname(line.slice(0, sep));
    const hash = line.slice(sep + 1);
    assert(
      HOSTNAME.test(hostname) && !hash.startsWith("//"),
      `Invalid user name in ${file}: "${line.slice(0, sep)}". ` +
        "Use the hostname of the URI, e.g. `webknossos.example.com`."
    );
    assert(hash !== "", `Missing apiKey hash for "${hostname}".`);
    assert(
      BCRYPT_HASH.test(hash) ||
        SHA_HASH.test(hash) ||
        !(hash.startsWith("$") || hash.startsWith("{")),
      `Unsupported or malformed hash for "${hostname}". Use bcrypt (htpasswd -B).`
    );
    assert(!entries.has(hostname), `Duplicate entry for "${hostname}".`);
    entries.set(hostname, hash);
  }
  return entries;
}

function loadWellKnownUris() {
  const file = WELL_KNOWN_URIS_FILE || DEFAULT_WELL_KNOWN_URIS_FILE;
  if (!fs.existsSync(file)) {
    // Only an explicitly configured file is required to exist.
    assert(
      WELL_KNOWN_URIS_FILE == null,
      `Well-known URIs file ${file} does not exist.`
    );
    console.warn(`No well-known URIs file at ${file}.`);
    return new Map();
  }
  return parseHtpasswd(fs.readFileSync(file, "utf8"), file);
}

async function verifyApiKey(apiKey, hash) {
  if (BCRYPT_HASH.test(hash)) {
    // bcrypt only considers the first 72 bytes.
    if (Buffer.byteLength(apiKey) > 72) return false;
    return bcrypt.compare(apiKey, hash);
  }
  if (SHA_HASH.test(hash)) {
    return safeEqual(
      crypto.createHash("sha1").update(apiKey).digest("base64"),
      hash.slice(5)
    );
  }
  return safeEqual(apiKey, hash);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

const wellKnownUris = loadWellKnownUris();
console.log(`Loaded ${wellKnownUris.size} well-known URIs.`);

function wellKnownUriKey(uri) {
  for (const candidate of [uri, `http://${uri}`]) {
    try {
      // "host:443" parses as scheme "host:" with an empty hostname.
      const { hostname } = new URL(candidate);
      if (hostname) return normalizeHostname(hostname);
    } catch {}
  }
  return normalizeHostname(uri);
}

// bcrypt is slow, so cache verification results (bounded, oldest evicted).
const MAX_CACHED_API_KEYS = 10000;
const apiKeyCache = new Map();

async function isApiKeyValid(key, apiKey) {
  if (typeof apiKey !== "string") return false;
  const cacheKey = `${key}\n${apiKey}`;
  if (apiKeyCache.has(cacheKey)) return apiKeyCache.get(cacheKey);
  const valid = await verifyApiKey(apiKey, wellKnownUris.get(key));
  if (apiKeyCache.size >= MAX_CACHED_API_KEYS) {
    apiKeyCache.delete(apiKeyCache.keys().next().value);
  }
  apiKeyCache.set(cacheKey, valid);
  return valid;
}

const logRequest = morgan("combined");
const MAX_BODY_BYTES = 100 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Parses a JSON object body. Like express.json(), other content types
// yield an empty body.
async function readJsonBody(req) {
  const contentType = (req.headers["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    req.resume();
    return {};
  }
  const encoding = (
    req.headers["content-encoding"] || "identity"
  ).toLowerCase();
  if (encoding !== "identity") {
    req.resume();
    throw new HttpError(415, `Unsupported content encoding "${encoding}".`);
  }
  // Keeps draining oversized bodies instead of destroying the socket,
  // so the client still receives the 413.
  const raw = await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      if (size > MAX_BODY_BYTES) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        reject(new HttpError(413, "Request body too large."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
  if (body == null || typeof body !== "object") {
    throw new HttpError(400, "Expected a JSON object.");
  }
  return body;
}

function sendStatus(res, status, message) {
  res.statusCode = status;
  // Answering before the body is read: close the connection rather than
  // keep draining an unread (possibly huge) body to reuse it.
  if (!res.req.complete) res.setHeader("Connection", "close");
  res.end(message);
}

function createLogFileStream() {
  const date = new Date();
  const dateString = [
    String(date.getUTCFullYear()).padStart(2, "0"),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
    String(date.getUTCHours()).padStart(2, "0"),
    String(date.getUTCMinutes()).padStart(2, "0"),
    String(date.getUTCSeconds()).padStart(2, "0"),
  ].join("-");
  const fileStream = fs.createWriteStream(
    path.join(LOG_DIR, `${dateString}.json.log.gz`),
    { flags: "a" }
  );
  const gzipStream = createGzip();
  gzipStream.pipe(fileStream);
  return {
    write(msg) {
      gzipStream.write(msg);
    },
    flush() {
      gzipStream.flush();
    },
    end(callback) {
      if (callback) fileStream.once("close", callback);
      gzipStream.end();
    },
  };
}

let logFileStream = createLogFileStream();

setInterval(() => {
  logFileStream.end();
  logFileStream = createLogFileStream();
}, 1000 * 60 * 60 * 24);

setInterval(function () {
  logFileStream.flush();
}, 1000);

// Finish in-flight requests, then flush the event log.
for (const [signal, number] of [
  ["SIGINT", 2],
  ["SIGTERM", 15],
]) {
  process.on(signal, () => {
    server.close(() => {
      logFileStream.end(() => process.exit(128 + number));
    });
  });
}

function getWebknossosUri(event) {
  if (event == null || typeof event !== "object") return undefined;
  if (event.user_properties != null) {
    return event.user_properties.webknossos_uri;
  }
  if (event.userProperties != null) {
    return event.userProperties.webknossosUri;
  }
  return undefined;
}

async function handleEvents(req, res) {
  try {
    const reqPayload = await readJsonBody(req);
    if (
      reqPayload == null ||
      !Array.isArray(reqPayload.events) ||
      reqPayload.events.length === 0
    ) {
      sendStatus(res, 400, "Expected a non-empty `events` array.");
      return;
    }
    const webknossosUris = reqPayload.events.map(getWebknossosUri);
    const webknossosUri = webknossosUris[0];
    if (typeof webknossosUri !== "string" || webknossosUri === "") {
      sendStatus(res, 400, "All events need a `webknossos_uri` property.");
      return;
    }
    if (webknossosUris.some((uri) => uri !== webknossosUri)) {
      sendStatus(
        res,
        400,
        "All events need to have the same `webknossos_uri` property."
      );
      return;
    }
    const wellKnownKey = wellKnownUriKey(webknossosUri);
    if (
      wellKnownUris.has(wellKnownKey) &&
      !(await isApiKeyValid(wellKnownKey, reqPayload.api_key))
    ) {
      sendStatus(
        res,
        401,
        `Incorrent \`api_key\` for \`webknossos_uri\` = "${webknossosUri}".`
      );
      return;
    }

    for (const event of reqPayload.events) {
      logFileStream.write(JSON.stringify(event) + "\n");
    }
    const relayRes = await fetch(AMPLITUDE_TARGET, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "*/*",
      },
      body: JSON.stringify({
        api_key: reqPayload.api_key,
        events: reqPayload.events,
      }),
    });
    if (!relayRes.ok) {
      sendStatus(res, relayRes.status, await relayRes.text());
      return;
    }
    // Release the connection back to fetch's keep-alive pool.
    await relayRes.body?.cancel();
    res.end();
  } catch (err) {
    if (err instanceof HttpError) {
      sendStatus(res, err.status, err.message);
      return;
    }
    console.error(err);
    sendStatus(res, 500);
  }
}

const server = http.createServer((req, res) => {
  logRequest(req, res, () => {
    // Like Express: optional trailing slash, HEAD answered by GET routes.
    const pathname = req.url.split("?")[0].replace(/(.)\/$/, "$1");
    const method = req.method === "HEAD" ? "GET" : req.method;
    if (method === "GET" && pathname === "/health") {
      res.end("Ok");
    } else if (method === "POST" && pathname === "/events") {
      handleEvents(req, res);
    } else {
      req.resume();
      sendStatus(res, 404, "Not found.");
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Listening on port", PORT);
});
