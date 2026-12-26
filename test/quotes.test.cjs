// Price source order (lib/quotes.js). No network.

const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchQuoteHistory } = require("../lib/quotes.js");

const bars = [{ date: "2026-12-24", close: 1 }];

test("the second address is used only when the first fails", async () => {
  const asked = [];
  const ok = async (t, n, r, host) => (asked.push(host), bars);
  assert.equal(await fetchQuoteHistory("SPY", 80, ok), bars);
  assert.deepEqual(asked, ["query1.finance.yahoo.com"]);
  const firstDown = async (t, n, r, host) => {
    if (host.startsWith("query1")) throw new Error("503");
    return bars;
  };
  assert.equal(await fetchQuoteHistory("SPY", 80, firstDown), bars);
});

test("when both fail, the error names both", async () => {
  await assert.rejects(fetchQuoteHistory("SPY", 80, async () => { throw new Error("503"); }), /query1.*503.*query2.*503/);
});
