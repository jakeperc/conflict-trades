// The replay (replayLiveBook) must not see the future, and must use the live rules. Uses the real
// scenario list from data/config.json with made-up prices. No network, nothing written.

const test = require("node:test");
const assert = require("node:assert/strict");
const { replayLiveBook, STRATEGY_VERSION } = require("../lib/trader.js");
const { loadConfig } = require("../lib/config.js");

const tickers = [...new Set(["SPY", ...Object.values(loadConfig().scenarios).flatMap((s) => s.trades.map((t) => t.ticker))])];
function madeUpHistories(days) {
  const t0 = Date.parse("2026-01-01");
  return Object.fromEntries(tickers.map((ticker, k) => {
    let close = 50 + k;
    return [ticker, Array.from({ length: days }, (_, i) => {
      close *= Math.exp(0.025 * Math.sin((i * (k + 3)) / 5) + 0.004 * Math.cos(i / (k + 2)));
      return { date: new Date(t0 + i * 86400000).toISOString().slice(0, 10), close };
    })];
  }));
}
const FULL = madeUpHistories(200);
const CUT = "2026-05-30";
const upTo = (h, date) => Object.fromEntries(Object.entries(h).map(([k, rows]) => [k, rows.filter((r) => r.date <= date)]));
const replay = (histories, over = {}) => replayLiveBook({ startDate: "2026-04-01", endDate: CUT, histories, calibration: null, ...over });

for (const rules of [1, 2]) {
  test(`rules ${rules}: prices after the last replayed day change nothing`, async () => {
    const withFuture = await replay(FULL, { rules });
    const without = await replay(upTo(FULL, CUT), { rules });
    assert.ok(withFuture.closedCount + withFuture.openCount > 0, "the made-up prices should produce trades");
    assert.deepEqual(withFuture.equityCurve, without.equityCurve);
    assert.deepEqual(withFuture.closedTrades, without.closedTrades);
  });
}

test("the replay uses the rules in force unless told otherwise", async () => {
  assert.equal((await replay(FULL)).rules, STRATEGY_VERSION);
});

test("costs only ever lower the result", async () => {
  const free = await replay(FULL, { costPerSide: 0 });
  const costly = await replay(FULL, { costPerSide: 0.01 });
  assert.ok(free.closedCount > 0);
  assert.ok(costly.finalEquity < free.finalEquity);
});
