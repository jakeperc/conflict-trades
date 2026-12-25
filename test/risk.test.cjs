// Overlap and sizing rules for new entries (lib/risk.js, planEntries in lib/trader.js).
// Price series here are made up to give an exact correlation; nothing is fetched or written.

const test = require("node:test");
const assert = require("node:assert/strict");
const { RISK, correlation, findOverlap, sizeByRisk } = require("../lib/risk.js");
const { planEntries, loadOverlapHistories, bookEquity, STARTING_CASH } = require("../lib/trader.js");

// Closes from a list of daily returns, one calendar day apart
function series(returns, start = "2026-01-01") {
  let close = 100;
  const t0 = Date.parse(start);
  const rows = [{ date: start, close }];
  returns.forEach((r, i) => {
    close *= Math.exp(r);
    rows.push({ date: new Date(t0 + (i + 1) * 86400000).toISOString().slice(0, 10), close });
  });
  return rows;
}
const wave = (period, n = 70) => Array.from({ length: n }, (_, i) => 0.02 * Math.sin((2 * Math.PI * i) / period));
const OIL = series(wave(7));
const OIL_TWIN = series(wave(7).map((r) => r * 1.1));
const OTHER = series(wave(5));

let n = 0;
function strong(over = {}) {
  n += 1;
  return {
    ticker: `T${n}`, sector: `S${n}`, scenario: `sc${n}`, direction: "LONG", conviction: 5, heat: 95,
    upsidePct: 0.3, downsidePct: 0.1, rewardToRisk: 3, momentum22d: 0.08, pctVsMa22: 0.05, pctVsMa50: 0.05,
    annualizedVol: 0.3, price: 100, catalyst: "Patriot replenishment contract award this quarter; blockade risk", ...over
  };
}
const plan = (args) => planEntries({ openPositions: [], cash: STARTING_CASH, equity: STARTING_CASH, closedTrades: [], calibration: null, histories: {}, maxNew: 5, ...args });
const why = (r, ticker) => r.scoredWatchlist.find((x) => x.ticker === ticker).blockedBy;

test("correlation is 1 for the same moves, near 0 for unrelated ones, null with too little history", () => {
  assert.ok(correlation(OIL, OIL_TWIN) > 0.999);
  assert.ok(Math.abs(correlation(OIL, OTHER)) < 0.2);
  assert.equal(correlation(OIL, OIL_TWIN.slice(-20)), null);
  assert.equal(correlation(OIL, undefined), null);
});

test("returns are matched by date, not by position in the list", () => {
  const gappy = OIL.filter((_, i) => i !== 30);
  assert.ok(correlation(OIL, gappy) > 0.9);
});

test("two oil funds with different sector names are the same bet", () => {
  const uso = strong({ ticker: "USO", sector: "Oil ETF" });
  const bno = strong({ ticker: "BNO", sector: "Brent ETF" });
  const r = plan({ candidates: [uso, bno], histories: { USO: OIL, BNO: OIL_TWIN } });
  assert.deepEqual(r.picks.map((p) => p.ticker), ["USO"]);
  assert.deepEqual(why(r, "BNO"), { code: "overlap", ticker: "USO", correlation: 1 });
});

test("a long and a short in things that move together offset, so they may both be held", () => {
  const long = { ticker: "A", direction: "LONG" };
  const short = { ticker: "B", direction: "SHORT" };
  assert.equal(findOverlap(short, [long], { A: OIL, B: OIL_TWIN }), null);
  assert.equal(findOverlap({ ...short, direction: "LONG" }, [long], { A: OIL, B: OIL_TWIN }).ticker, "A");
});

test("a pair that cannot be judged is refused, not assumed unrelated", () => {
  const r = plan({ candidates: [strong({ ticker: "A" }), strong({ ticker: "B" })], histories: { A: OIL } });
  assert.equal(r.picks.length, 1);
  assert.equal(why(r, "B").code, "overlap_unknown");
});

test("a trade risks 1.25% of equity at its stop, and a wider stop means a smaller position", () => {
  assert.equal(sizeByRisk({ equity: 10000, cash: 10000, downsidePct: 0.1 }), 1250);
  assert.equal(sizeByRisk({ equity: 10000, cash: 10000, downsidePct: 0.2 }), 625);
  assert.equal(sizeByRisk({ equity: 10000, cash: 10000, downsidePct: 0.02 }), 10000 * RISK.maxPositionPct);
});

test("size follows the book down after losses", () => {
  assert.equal(sizeByRisk({ equity: 5000, cash: 5000, downsidePct: 0.1 }), 625);
});

test("the 10% cash reserve holds, and a leftover under 3% of equity is not invested", () => {
  assert.equal(sizeByRisk({ equity: 10000, cash: 1900, downsidePct: 0.1 }), 900);
  assert.equal(sizeByRisk({ equity: 10000, cash: 1200, downsidePct: 0.1 }), 0);
  const r = plan({ candidates: [strong({ ticker: "A" })], cash: 1200, histories: { A: OIL } });
  assert.equal(why(r, "A").code, "no_cash");
});

test("the size uses the stop the position will really have, after its calibrated multiplier", () => {
  const c = strong({ ticker: "A", sector: "Oil ETF", scenario: "iran", downsidePct: 0.1 });
  const calibration = { perBucket: { "scenario:iran|sector:Oil ETF|direction:LONG": { stopMult: 1.6, targetMult: 1 } } };
  const [p] = plan({ candidates: [c], calibration, histories: { A: OIL } }).picks;
  assert.equal(p.exits.stopMult, 1.6);
  assert.equal(p.allocatedCash, 781.25); // 1.25% of 10,000 over a 16% stop
});

test("every candidate that was not bought says why", () => {
  const held = { ticker: "H", sector: "x", scenario: "y", direction: "LONG" };
  const weak = strong({ ticker: "W", conviction: 1, heat: 30, upsidePct: 0.07, rewardToRisk: 0.5, momentum22d: -0.1, pctVsMa22: -0.1, pctVsMa50: -0.1, catalyst: "" });
  const r = plan({
    candidates: [strong({ ticker: "H" }), strong({ ticker: "A" }), strong({ ticker: "B" }), strong({ ticker: "A" }), weak],
    openPositions: [held], maxNew: 1, histories: { H: series(wave(3)), A: OIL, B: OTHER, W: OTHER }
  });
  assert.deepEqual(r.picks.map((p) => p.ticker), ["A"]);
  assert.deepEqual(r.scoredWatchlist.filter((x) => x.blockedBy == null).map((x) => x.ticker), ["A"]);
  assert.equal(why(r, "H").code, "held");
  assert.equal(why(r, "B").code, "book_full");
  assert.equal(why(r, "W").code, "below_floor");
  assert.ok(r.scoredWatchlist.some((x) => x.ticker === "A" && x.blockedBy?.code === "duplicate"));
});

test("a failed history fetch leaves that ticker out instead of failing the cycle", async () => {
  const fetched = await loadOverlapHistories([strong({ ticker: "A" }), strong({ ticker: "BAD" })], [{ ticker: "H" }], [], null, async (t) => {
    if (t === "BAD") throw new Error("down");
    return OIL;
  });
  assert.deepEqual(Object.keys(fetched).sort(), ["A", "H"]);
});

test("book equity marks at live prices and keeps the last mark when a price is missing", () => {
  const p = (ticker, over) => ({ ticker, direction: "LONG", entryPrice: 100, shares: 10, allocatedCash: 1000, ...over });
  assert.equal(bookEquity(500, [p("A"), p("B", { lastKnownPrice: 90 })], { A: 110 }), 500 + 1100 + 900);
});

test("the floor shown to visitors is 55, and a score of exactly 55 is enough", () => {
  const weak = strong({ ticker: "W", conviction: 1, heat: 30, upsidePct: 0.07, rewardToRisk: 0.5, momentum22d: -0.1, pctVsMa22: -0.1, pctVsMa50: -0.1, catalyst: "" });
  assert.equal(why(plan({ candidates: [weak], histories: { W: OIL } }), "W").floor, 55);
  // Put all the weight on one component that scores exactly 55 (heat 60-69)
  const calibration = { globalWeights: { conviction: 0, scenario: 1, riskReward: 0, trend: 0, volRegime: 0, catalyst: 0, memory: 0 } };
  const r = plan({ candidates: [strong({ ticker: "E", heat: 65 })], calibration, histories: { E: OIL } });
  assert.equal(r.scoredWatchlist[0].score.finalScore, 55);
  assert.equal(r.picks.length, 1);
});

test("histories load for a candidate held under the floor only by the diversification penalty", async () => {
  // Alone against an all-long book it loses 4 points; buying a short first would give them back
  const calibration = { globalWeights: { conviction: 0, scenario: 1, riskReward: 0, trend: 0, volRegime: 0, catalyst: 0, memory: 0 } };
  const held = { ticker: "H", sector: "x", scenario: "y", direction: "LONG" };
  const fetched = await loadOverlapHistories([strong({ ticker: "E", heat: 65 })], [held], [], calibration, async () => OIL);
  assert.ok("E" in fetched);
});

test("a fetch that fails once is tried again", async () => {
  let calls = 0;
  const fetched = await loadOverlapHistories([], [{ ticker: "H" }], [], null, async () => {
    calls += 1;
    if (calls === 1) throw new Error("blip");
    return OIL;
  });
  assert.ok("H" in fetched);
});

test("if every slot is full and every stop is hit, the plan loses at most 10% of the book", () => {
  assert.equal(RISK.maxPositions, 8);
  assert.ok(RISK.maxPositions * RISK.riskPerTrade <= 0.1 + 1e-9);
});
