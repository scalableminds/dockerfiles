const http = require("http");
const fs = require("fs/promises");

const PORT = parseInt(process.env.PORT || "3000", 10);
const LINK_FILE = process.env.LINK_FILE || "./links.txt";

const TAG_REGEX = /^\/([0-9]+)\/?$/;

function parseTag(url) {
  const pathname = url.split("?")[0];
  const m = pathname.match(TAG_REGEX);
  if (m != null) {
    return m[1];
  }
  return null;
}

function send(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(body);
}

function redirect(res, statusCode, location) {
  res.statusCode = statusCode;
  res.setHeader("Location", location);
  res.end();
}

async function handle(req, res) {
  if (req.url === "/health") {
    send(res, 200, "OK");
    return;
  }

  const tag = parseTag(req.url);
  if (tag == null) {
    send(res, 400, "Invalid short URL.");
    return;
  }

  const links = (await fs.readFile(LINK_FILE, "utf-8"))
    .split("\n")
    .map((line) => line.trim());
  for (const link of links) {
    if (link.startsWith(`${tag}:`)) {
      const linkUrl = new URL(link.substring(tag.length + 1));
      linkUrl.searchParams.append("utm_source", "wklink");
      redirect(res, 301, linkUrl.toString());
      return;
    }
  }

  send(res, 404, "Not found.");
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    send(res, 500, "Internal Server Error");
  });
});

server.listen(PORT, () => {
  console.log("Listening on port", PORT);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
