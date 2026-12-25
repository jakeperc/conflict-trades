// When and at what price a position is closed (findExit in lib/trader.js). Made-up prices, no network.

const test = require("node:test");
const assert = require("node:assert/strict");
const { findExit, checkExit, settleUnpriced } = require("../lib/trader.js");

const position = (over = {}) => ({ direction: "LONG", entryDate: "2026-06-01", stopPrice: 90, targetPrice: 120, horizonDays: 28, ...over });
const days = (...closes) => closes.map((close, i) => ({ date: `2026-06-0${i + 1}`, close }));

test("a stop crossed by yesterday's close is filled at today's price, not yesterday's", () => {
  const r = findExit(position(), days(100, 88, 85), "2026-06-03T13:46:00Z");
  assert.deepEqual([r.reason, r.exitDate, r.exitPrice], ["stop_hit", "2026-06-03", 85]);
  assert.deepEqual([r.triggerDate, r.triggerPrice], ["2026-06-02", 88]);
});

test("the exit still happens if the price has since recovered, at the recovered price", () => {
  const r = findExit(position(), days(100, 88, 95), "2026-06-03T13:46:00Z");
  assert.deepEqual([r.reason, r.exitPrice], ["stop_hit", 95]);
});

test("after days without a run, the fill is what is available now", () => {
  const r = findExit(position(), days(100, 125, 118, 104), "2026-06-04T13:46:00Z");
  assert.deepEqual([r.reason, r.exitDate, r.exitPrice, r.triggerDate], ["target_hit", "2026-06-04", 104, "2026-06-02"]);
});

test("shorts exit the other way round", () => {
  const short = position({ direction: "SHORT", stopPrice: 110, targetPrice: 80 });
  assert.equal(findExit(short, days(100, 111), "2026-06-02T13:46:00Z").reason, "stop_hit");
  assert.equal(findExit(short, days(100, 79), "2026-06-02T13:46:00Z").reason, "target_hit");
});

test("the time limit closes at the latest price; before it the position stays open", () => {
  const h = days(100, 101, 102);
  assert.equal(findExit(position(), h, "2026-06-28T13:46:00Z").exited, false);
  const r = findExit(position(), h, "2026-06-29T13:46:00Z");
  assert.deepEqual([r.reason, r.exitPrice], ["horizon_exceeded", 102]);
});

test("the entry day's own bar never closes a position", () => {
  assert.deepEqual(findExit(position(), days(85), "2026-06-01T13:46:00Z"), { exited: false, latestPrice: 85, latestDate: "2026-06-01" });
});

test("a price feed stuck on an old bar cannot close a position", async () => {
  const stuck = async () => days(100, 85);
  assert.deepEqual(await checkExit(position(), "2026-06-12T13:46:00Z", stuck), { exited: false, reason: "stale-history" });
  assert.equal((await checkExit(position(), "2026-06-05T13:46:00Z", stuck)).reason, "stop_hit");
});

test("a holding with a dead feed warns every run and is closed on the tenth, so it cannot block buying for good", () => {
  const p = position({ ticker: "UNG", entryPrice: 12, currentPrice: 11, lastKnownPrice: 10.5021973, lastKnownDate: "2026-06-10" });
  const stale = { exited: false, reason: "stale-history" };
  for (let run = 1; run < 10; run++) {
    const r = settleUnpriced(p, stale);
    assert.equal(r.result.exited, false);
    assert.match(r.warning, new RegExp(`UNG: no current price for ${run} run`));
  }
  const last = settleUnpriced(p, { exited: false, reason: "no-history" });
  assert.deepEqual(last.result, { exited: true, reason: "feed_lost", exitDate: "2026-06-10", exitPrice: 10.5 }, "valued and dated at its last real price");
  assert.match(last.warning, /UNG: closed at its last known price/);
});

test("one good price resets the count", () => {
  const p = position({ ticker: "UNG", unpricedRuns: 9 });
  assert.equal(settleUnpriced(p, { exited: false, latestPrice: 10 }).warning, null);
  assert.equal(p.unpricedRuns, 0);
});

test("a position closed for a dead feed is never dated before it was bought", () => {
  const dead = { exited: false, reason: "no-history" };
  const mondayBuy = position({ ticker: "HII", entryDate: "2027-01-11", entryPrice: 300, lastKnownDate: "2027-01-08", unpricedRuns: 9 });
  assert.equal(settleUnpriced(mondayBuy, dead).result.exitDate, "2027-01-11");
  const neverPriced = position({ ticker: "HII", entryDate: "2027-01-11", entryPrice: 300, unpricedRuns: 9 });
  assert.equal(settleUnpriced(neverPriced, dead).result.exitDate, "2027-01-11");
});
