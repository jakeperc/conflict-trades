// What the trader learns from its own closed trades (lib/learning.js). No network, no files.

const test = require("node:test");
const assert = require("node:assert/strict");
const { learnedMultiplier, summarizeLearned } = require("../lib/learning.js");
const { scoreCandidate } = require("../lib/trader.js");

const closed = (ticker, realizedPct, over = {}) => ({ ticker, direction: "LONG", scenario: "iran", sector: "Oil ETF", realizedPct, ...over });
const USO = { ticker: "USO", direction: "LONG" };

test("no closed trades in a name means no opinion", () => {
  assert.equal(learnedMultiplier([], USO).mult, 1);
  assert.equal(learnedMultiplier([closed("BNO", 0.3)], USO).mult, 1);
});

test("one good trade barely moves the score; a long good record moves it more", () => {
  const one = learnedMultiplier([closed("USO", 0.2)], USO).mult;
  const many = learnedMultiplier(Array.from({ length: 24 }, () => closed("USO", 0.2)), USO).mult;
  assert.ok(one > 1 && one < 1.1, `one trade gave ${one}`);
  assert.ok(many > 1.5, `24 trades gave ${many}`);
});

test("losses lower the multiplier and it stays within 0.3-2.5", () => {
  assert.ok(learnedMultiplier([closed("USO", -0.2), closed("USO", -0.1)], USO).mult < 1);
  assert.equal(learnedMultiplier(Array.from({ length: 500 }, () => closed("USO", -0.9)), USO).mult, 0.3);
  assert.equal(learnedMultiplier(Array.from({ length: 500 }, () => closed("USO", 0.9)), USO).mult, 2.5);
});

test("a long record says nothing about shorting the same name", () => {
  const record = Array.from({ length: 10 }, () => closed("TSM", -0.2));
  assert.equal(learnedMultiplier(record, { ticker: "TSM", direction: "SHORT" }).mult, 1);
});

test("the scorer uses real closed trades when given them and ignores the simulated buckets", () => {
  const trade = { ticker: "USO", sector: "Oil ETF", direction: "LONG", scenario: "iran", conviction: 4, heat: 90, upsidePct: 0.2, rewardToRisk: 2, annualizedVol: 0.3 };
  const simulated = { buckets: { "ticker:USO": { n: 179, wins: 156, totalPnlPct: 22 }, "sector:Oil ETF": { n: 179, wins: 156, totalPnlPct: 22 } } };
  assert.ok(scoreCandidate(trade, simulated, { calibration: null }).memoryMult > 1.4);
  assert.equal(scoreCandidate(trade, simulated, { calibration: null, closedTrades: [] }).memoryMult, 1);
});

test("the learned-edges summary lists real trades only, with three or more in a name", () => {
  const s = summarizeLearned([closed("USO", 0.1), closed("USO", 0.2), closed("USO", 0.1), closed("GFS", -0.2), closed("GFS", -0.2), closed("GFS", -0.1), closed("HAL", -0.1)]);
  assert.equal(s.source, "live");
  assert.equal(s.tradesObserved, 7);
  assert.deepEqual(s.top.map((x) => x.key), ["ticker:USO|direction:LONG"]);
  assert.deepEqual(s.bottom.map((x) => x.key), ["ticker:GFS|direction:LONG"]);
});
