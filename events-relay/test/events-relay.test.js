const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const bcrypt = require("bcryptjs");

const APP_DIR = path.join(__dirname, "..");
const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;

const BCRYPT_KEY = "bcrypt-secret";
const SHA_KEY = "sha-secret";
const PLAIN_KEY = "plain-secret";

let tmpDir;
let logDir;
let server;
let amplitude;
let amplitudeRequests = [];

function startAmplitude() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const payload = JSON.parse(body);
        amplitudeRequests.push({ headers: req.headers, payload });
        if (payload.api_key === "amplitude-rejects") {
          res.statusCode = 400;
          res.end("rejected by amplitude");
          return;
        }
        res.end("ok");
      });
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

function startRelay(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["index.js"], {
      cwd: APP_DIR,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const onData = (chunk) => {
      output += chunk;
      if (output.includes("Listening on port")) resolve(child);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) =>
      reject(new Error(`relay exited with ${code}:\n${output}`))
    );
  });
}

function stopRelay(child) {
  return new Promise((resolve) => {
    child.removeAllListeners("exit");
    child.on("exit", resolve);
    child.kill("SIGTERM");
  });
}

function event(uri, extra = {}) {
  return {
    event_type: "test",
    user_properties: { webknossos_uri: uri },
    ...extra,
  };
}

function postEvents(
  body,
  headers = { "content-type": "application/json" },
  urlPath = "/events"
) {
  return fetch(`${BASE}${urlPath}`, {
    method: "POST",
    headers,
    body:
      typeof body === "string" || Buffer.isBuffer(body)
        ? body
        : JSON.stringify(body),
  });
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "events-relay-"));
  logDir = path.join(tmpDir, "logs");
  fs.mkdirSync(logDir);
  const sha = crypto.createHash("sha1").update(SHA_KEY).digest("base64");
  fs.writeFileSync(
    path.join(tmpDir, "well-known.htpasswd"),
    [
      "# comment",
      `bcrypt.example.com:${bcrypt.hashSync(BCRYPT_KEY, 4)}`,
      `sha.example.com:{SHA}${sha}`,
      `plain.example.com:${PLAIN_KEY}`,
      "",
    ].join("\n")
  );
  amplitude = await startAmplitude();
  server = await startRelay({
    PORT: String(PORT),
    LOG_DIR: logDir,
    WELL_KNOWN_URIS_FILE: path.join(tmpDir, "well-known.htpasswd"),
    AMPLITUDE_TARGET: `http://127.0.0.1:${amplitude.address().port}/2/httpapi`,
  });
});

after(async () => {
  if (server) await stopRelay(server);
  if (amplitude) amplitude.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("GET /health", async () => {
  const res = await fetch(`${BASE}/health`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "Ok");
});

test("HEAD /health and trailing slashes work like in Express", async () => {
  assert.equal((await fetch(`${BASE}/health`, { method: "HEAD" })).status, 200);
  assert.equal((await fetch(`${BASE}/health/`)).status, 200);
  const res = await postEvents(
    { api_key: "any", events: [event("https://other.example.org")] },
    { "content-type": "application/json" },
    "/events/"
  );
  assert.equal(res.status, 200);
});

test("unknown routes return 404", async () => {
  assert.equal((await fetch(`${BASE}/nope`)).status, 404);
  assert.equal((await fetch(`${BASE}/events`)).status, 404);
});

test("relays events of unknown hosts to amplitude", async () => {
  amplitudeRequests = [];
  const events = [
    event("https://other.example.org"),
    event("https://other.example.org"),
  ];
  const res = await postEvents({ api_key: "any", events });
  assert.equal(res.status, 200);
  assert.equal(amplitudeRequests.length, 1);
  assert.deepEqual(amplitudeRequests[0].payload, { api_key: "any", events });
  assert.equal(
    amplitudeRequests[0].headers["content-type"],
    "application/json"
  );
});

test("accepts camelCase userProperties", async () => {
  const res = await postEvents({
    api_key: "any",
    events: [
      {
        event_type: "test",
        userProperties: { webknossosUri: "https://x.org" },
      },
    ],
  });
  assert.equal(res.status, 200);
});

test("accepts a charset in the content type", async () => {
  const res = await postEvents(
    { api_key: "any", events: [event("https://other.example.org")] },
    { "content-type": "application/json; charset=utf-8" }
  );
  assert.equal(res.status, 200);
});

for (const [host, key] of [
  ["bcrypt.example.com", BCRYPT_KEY],
  ["sha.example.com", SHA_KEY],
  ["plain.example.com", PLAIN_KEY],
]) {
  test(`well-known host ${host} requires its api_key`, async () => {
    amplitudeRequests = [];
    const uri = `https://${host}`;
    assert.equal(
      (await postEvents({ api_key: key, events: [event(uri)] })).status,
      200
    );
    // Hostname matching ignores case, ports, paths and missing schemes.
    assert.equal(
      (
        await postEvents({
          api_key: key,
          events: [event(`https://${host.toUpperCase()}:443/x`)],
        })
      ).status,
      200
    );
    assert.equal(
      (await postEvents({ api_key: key, events: [event(host)] })).status,
      200
    );

    const wrong = await postEvents({ api_key: "wrong", events: [event(uri)] });
    assert.equal(wrong.status, 401);
    // A scheme-less "host:port" must not bypass the check.
    const hostPort = await postEvents({
      api_key: "wrong",
      events: [event(`${host}:443`)],
    });
    assert.equal(hostPort.status, 401);
    const missing = await postEvents({ events: [event(uri)] });
    assert.equal(missing.status, 401);
    assert.equal(amplitudeRequests.length, 3);
  });
}

test("passes amplitude errors through", async () => {
  const res = await postEvents({
    api_key: "amplitude-rejects",
    events: [event("https://other.example.org")],
  });
  assert.equal(res.status, 400);
  assert.equal(await res.text(), "rejected by amplitude");
});

test("rejects invalid payloads with 400", async () => {
  const cases = [
    "{not json",
    "42",
    "null",
    {},
    { events: [] },
    { events: "nope" },
    { events: [{ event_type: "no uri" }] },
    { events: [event("")] },
    { events: [event("https://a.org"), event("https://b.org")] },
  ];
  for (const body of cases) {
    const res = await postEvents(body);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
});

test("ignores bodies that are not JSON", async () => {
  const res = await postEvents(
    JSON.stringify({
      api_key: "any",
      events: [event("https://other.example.org")],
    }),
    { "content-type": "text/plain" }
  );
  assert.equal(res.status, 400);
});

test("rejects bodies over 100 KB with 413", async () => {
  const res = await postEvents({
    events: [
      event("https://other.example.org", { padding: "a".repeat(200 * 1024) }),
    ],
  });
  assert.equal(res.status, 413);
  assert.equal(res.headers.get("connection"), "close");
});

test("rejects compressed bodies with 415", async () => {
  const res = await postEvents(zlib.gzipSync("{}"), {
    "content-type": "application/json",
    "content-encoding": "gzip",
  });
  assert.equal(res.status, 415);
});

test("writes relayed events to the gzipped log on shutdown", async () => {
  const marker = `marker-${Date.now()}`;
  const res = await postEvents({
    api_key: "any",
    events: [event("https://other.example.org", { event_type: marker })],
  });
  assert.equal(res.status, 200);
  await stopRelay(server);
  server = null;

  const files = fs
    .readdirSync(logDir)
    .filter((f) => f.endsWith(".json.log.gz"));
  assert.equal(files.length, 1);
  const lines = zlib
    .gunzipSync(fs.readFileSync(path.join(logDir, files[0])))
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(lines.some((e) => e.event_type === marker));
  // Rejected events are not logged.
  assert.ok(
    lines.every((e) => e.user_properties?.webknossos_uri !== "https://a.org")
  );
});
