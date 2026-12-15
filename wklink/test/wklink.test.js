const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const APP_DIR = path.join(__dirname, "..");
const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;

let tmpDir;
let server;

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["index.js"], {
      cwd: APP_DIR,
      env: { ...process.env, PORT: String(PORT), ...env },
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
      reject(new Error(`server exited with ${code}:\n${output}`)),
    );
  });
}

function get(urlPath) {
  return fetch(`${BASE}${urlPath}`, { redirect: "manual" });
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wklink-"));
  const linkFile = path.join(tmpDir, "links.txt");
  fs.writeFileSync(
    linkFile,
    [
      "1:https://example.com/",
      "  12:https://example.com/twelve?ref=a  ",
      "123:https://example.com/path#frag",
      "",
    ].join("\n"),
  );
  server = await startServer({ LINK_FILE: linkFile });
});

after(() => {
  server?.kill("SIGTERM");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("GET /health", async () => {
  const res = await get("/health");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "OK");
});

test("redirects known tags with utm_source", async () => {
  for (const [tag, location] of [
    ["/1", "https://example.com/?utm_source=wklink"],
    ["/1/", "https://example.com/?utm_source=wklink"],
    ["/1?foo=bar", "https://example.com/?utm_source=wklink"],
    ["/12", "https://example.com/twelve?ref=a&utm_source=wklink"],
    ["/123", "https://example.com/path?utm_source=wklink#frag"],
  ]) {
    const res = await get(tag);
    assert.equal(res.status, 301, tag);
    assert.equal(res.headers.get("location"), location, tag);
  }
});

test("matches whole tags only", async () => {
  // "1" must not match the "12" and "123" entries and vice versa.
  assert.equal((await get("/2")).status, 404);
  assert.equal((await get("/1234")).status, 404);
});

test("rejects malformed short URLs with 400", async () => {
  for (const urlPath of ["/", "/abc", "/1a", "/1/2", "//1"]) {
    assert.equal((await get(urlPath)).status, 400, urlPath);
  }
});

test("reads the link file on every request", async () => {
  fs.appendFileSync(path.join(tmpDir, "links.txt"), "4:https://example.org/\n");
  const res = await get("/4");
  assert.equal(res.status, 301);
  assert.equal(
    res.headers.get("location"),
    "https://example.org/?utm_source=wklink",
  );
});

test("shuts down on SIGTERM", async () => {
  const exited = new Promise((resolve) => {
    server.removeAllListeners("exit");
    server.on("exit", resolve);
  });
  server.kill("SIGTERM");
  assert.equal(await exited, 0);
  server = null;
});

test("the shipped links.txt is valid", () => {
  const lines = fs
    .readFileSync(path.join(APP_DIR, "links.txt"), "utf-8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  assert.ok(lines.length > 0);
  const tags = new Set();
  for (const line of lines) {
    const m = line.match(/^([0-9]+):(.+)$/);
    assert.ok(m, `invalid line: ${line}`);
    assert.ok(!tags.has(m[1]), `duplicate tag: ${m[1]}`);
    tags.add(m[1]);
    new URL(m[2]);
  }
});
