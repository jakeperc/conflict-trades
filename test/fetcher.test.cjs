// lib/fetcher.js against a throwaway local server.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { fetchText } = require("../lib/fetcher.js");

test("only a 2xx answer is data; a redirect or an error is a failure", async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(Number(req.url.slice(1)), { Location: "/200" });
    res.end("body");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const url = (code) => `http://127.0.0.1:${server.address().port}/${code}`;
  assert.equal(await fetchText(url(200)), "body");
  for (const code of [301, 302, 404, 503]) await assert.rejects(fetchText(url(code)), new RegExp(`Request failed: ${code}`));
});
