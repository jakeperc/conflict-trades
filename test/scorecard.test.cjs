// The trader's own report card (lib/scorecard.js). Made-up prices, no network, no files.

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildScorecard, closeOn, maxDrawdown, tradeEdge, averageRange, holdingEdges, MIN_HOLDINGS_FOR_VERDICT } = require("../lib/scorecard.js");

const MARKET = [
  { date: "2026-06-01", close: 100 },
  { date: "2026-06-02", close: 110 },
  { date: "2026-06-03", close: 99 }
];
const trade = (over = {}) => ({ direction: "LONG", scenario: "iran", entryDate: "2026-06-01", exitDate: "2026-06-02", realizedPct: 0.15, realizedPnlDollar: 150, finalScoreAtEntry: 70, ...over });
const book = (closedTrades = [], equity = [10000, 9000, 9500]) => ({
  startingCash: 10000, closedTrades,
  equityCurve: equity.map((totalEquity, i) => ({ date: MARKET[i].date, totalEquity }))
});

test("drawdown is measured from an earlier high, never from a later one", () => {
  assert.ok(Math.abs(maxDrawdown([100, 120, 90, 130]) - -0.25) < 1e-9);
  assert.equal(maxDrawdown([100, 110, 120]), 0); // the old replay reported -17% for a book that only rose
});

test("a trade's edge is its return beyond the market's over the same dates", () => {
  assert.ok(Math.abs(tradeEdge(trade(), MARKET) - 0.05) < 1e-9);
  // Short, market up 10%: losing 4% is better than being short the market
  assert.ok(Math.abs(tradeEdge(trade({ direction: "SHORT", realizedPct: -0.04 }), MARKET) - 0.06) < 1e-9);
});

test("the book is compared with the benchmark over the same days", () => {
  const s = buildScorecard(book(), MARKET);
  assert.equal(s.bookReturn, -0.05);
  assert.equal(s.benchmarkReturn, -0.01);
  assert.equal(s.excessReturn, -0.04);
  assert.equal(s.maxDrawdown, -0.1);
  assert.equal(s.benchmarkMaxDrawdown, -0.1);
});

test("without benchmark prices nothing is compared and nothing is filled in", () => {
  const s = buildScorecard(book([trade(), trade()]), null);
  assert.equal(s.benchmarkAvailable, false);
  assert.equal(s.verdict, "no_benchmark");
  for (const k of ["benchmarkReturn", "excessReturn", "benchmarkMaxDrawdown", "edgeRange"]) assert.equal(s[k], null, k);
  assert.equal(s.trades.avgEdge, null);
  assert.equal(s.trades.winRate, 1); // still known without a benchmark
});

test("no verdict before there are enough trades", () => {
  assert.equal(buildScorecard(book(Array.from({ length: MIN_HOLDINGS_FOR_VERDICT - 1 }, () => trade())), MARKET).verdict, "too_few_trades");
});

test("with enough trades: an edge only when the whole range is above zero", () => {
  const many = (f) => Array.from({ length: 120 }, (_, i) => trade({ realizedPct: f(i) }));
  assert.equal(buildScorecard(book(many((i) => 0.2 + (i % 5) * 0.01)), MARKET).verdict, "edge");
  assert.equal(buildScorecard(book(many((i) => -0.2 - (i % 5) * 0.01)), MARKET).verdict, "negative_edge");
  assert.equal(buildScorecard(book(many((i) => 0.1 + 0.3 * Math.sin(i * i))), MARKET).verdict, "no_edge_shown");
});

test("the range is the same every time for the same trades", () => {
  assert.deepEqual(averageRange([0.1, -0.2, 0.05, 0.3]), averageRange([0.1, -0.2, 0.05, 0.3]));
});

test("a new book with no history gives an empty card, not an error", () => {
  const s = buildScorecard({ startingCash: 10000, closedTrades: [], equityCurve: [] }, MARKET);
  assert.equal(s.trades.n, 0);
  assert.equal(s.bookReturn, null);
});

test("results are split by the rules that opened the trade", () => {
  const s = buildScorecard(book([trade(), trade({ strategyVersion: 2 })]), MARKET);
  assert.deepEqual(s.byRules.map((x) => x.key).sort(), ["v1", "v2"]);
});

test("a book with no closed trades is too early to judge, not missing its benchmark", () => {
  assert.equal(buildScorecard(book(), MARKET).verdict, "too_few_trades");
});

test("the verdict counts only trades opened under the rules in force", () => {
  const old = Array.from({ length: 40 }, () => trade({ realizedPct: 0.5 }));
  const s = buildScorecard({ ...book([...old, trade({ strategyVersion: 2 })]), strategyVersion: 2 }, MARKET);
  assert.equal(s.rules, 2);
  assert.equal(s.rulesHoldings, 1);
  assert.equal(s.verdict, "too_few_trades");
  assert.equal(s.trades.n, 41); // the whole record is still shown
});

test("a benchmark feed that stopped weeks ago gives no comparison", () => {
  const late = { ...book(), equityCurve: [{ date: "2026-06-01", totalEquity: 10000 }, { date: "2026-07-15", totalEquity: 9000 }] };
  assert.equal(buildScorecard(late, MARKET).benchmarkReturn, null);
});

test("a weekend date uses Friday's close", () => {
  assert.equal(closeOn([{ date: "2026-06-05", close: 7 }], "2026-06-07"), 7);
});

test("benchmark prices recorded with the trade win over that day's close", () => {
  assert.ok(Math.abs(tradeEdge(trade({ benchmarkAtEntry: 100, benchmarkAtExit: 105 }), MARKET) - 0.10) < 1e-9);
});

test("trades that ran at the same time widen the range", () => {
  // Neighbours share their result: 20 losers in a row, then 20 winners
  const xs = Array.from({ length: 40 }, (_, i) => (i < 20 ? -0.1 : 0.1));
  const width = (r) => r[1] - r[0];
  assert.ok(width(averageRange(xs)) > 1.5 * width(averageRange(xs, { block: 1 })));
});

test("the comparison with the benchmark survives a feed that no longer reaches the first day", () => {
  const later = [{ date: "2026-06-02", close: 110 }, { date: "2026-06-03", close: 99 }];
  assert.equal(buildScorecard(book(), later).benchmarkReturn, null);
  const s = buildScorecard({ ...book(), benchmarkStart: { date: "2026-06-01", close: 100 } }, later);
  assert.equal(s.benchmarkReturn, -0.01);
  assert.equal(s.benchmarkMaxDrawdown, null); // the missing days could hold the worst drop
});

test("the average quoted with the range covers the same trades as the range", () => {
  const old = Array.from({ length: 20 }, () => trade({ realizedPct: -0.5 }));
  const now = Array.from({ length: 20 }, (_, i) => trade({ strategyVersion: 2, realizedPct: 0.2 + (i % 5) * 0.01 }));
  const s = buildScorecard({ ...book([...old, ...now]), strategyVersion: 2 }, MARKET);
  assert.ok(s.rulesAvgEdge >= s.edgeRange[0] && s.rulesAvgEdge <= s.edgeRange[1]);
  assert.ok(s.trades.avgEdge < s.edgeRange[0], "the all-time average is a different number");
});

test("a position sold and rebought the same day counts once, with its edges added up", () => {
  const leg = (entryDate, exitDate, realizedPct, over = {}) => trade({ ticker: "USO", entryDate, exitDate, realizedPct, ...over });
  // Market: +10% on 2 June, -10% on 3 June
  const rolled = holdingEdges([leg("2026-06-01", "2026-06-02", 0.15), leg("2026-06-02", "2026-06-03", 0)], MARKET);
  assert.equal(rolled.length, 1);
  assert.ok(Math.abs(rolled[0] - 0.15) < 1e-9); // +5 points, then +10
  const other = leg("2026-06-02", "2026-06-03", 0, { ticker: "BNO" });
  const flipped = leg("2026-06-02", "2026-06-03", 0, { direction: "SHORT" });
  assert.equal(holdingEdges([leg("2026-06-01", "2026-06-02", 0.15), other, flipped], MARKET).length, 3);
  assert.equal(holdingEdges([leg("2026-06-01", "2026-06-01", 0.1), leg("2026-06-02", "2026-06-03", 0)], MARKET).length, 2, "a gap makes it a new holding");
});

test("a same-run rebuy counts once even when the fill came from the previous session's price", () => {
  const leg = (over) => trade({ ticker: "BNO", ...over });
  const legs = [leg({ entryDate: "2026-06-01", exitDate: "2026-06-01", closedOn: "2026-06-02" }), leg({ entryDate: "2026-06-02", exitDate: "2026-06-03" })];
  assert.equal(holdingEdges(legs, MARKET).length, 1);
});
