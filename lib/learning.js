// What the trader has learned from its own closed trades. Pure functions, no files, no network.
//
// This replaces the nine-bucket memory for live decisions. That memory was seeded with 8,004
// simulated trades from one 54-day window (2026-03 to 2026-05), so 29 real trades could not move
// it, and it did not carry over: ranked against the next 20 sessions it scored +0.56 inside the
// window it was built on and -0.09 afterwards. Here only real closed trades count, and a small
// record is pulled hard toward "no opinion".

// Trades of no opinion added to every record: 8 real trades are needed before the average result
// counts at half strength.
const PRIOR_TRADES = 8;
// A shrunk average return of +10% becomes a 1.4x multiplier.
const RETURN_GAIN = 4;
const MULT_MIN = 0.3;
const MULT_MAX = 2.5;

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const keyOf = (t) => `${t.ticker}|${t.direction}`;

function recordFor(closedTrades, trade) {
  const key = keyOf(trade);
  const rows = (closedTrades || []).filter((t) => keyOf(t) === key && Number.isFinite(t.realizedPct));
  const total = rows.reduce((sum, t) => sum + t.realizedPct, 0);
  return { n: rows.length, wins: rows.filter((t) => t.realizedPct > 0).length, total };
}

// Same shape as memoryMultiplier() in trader.js, so the scorer and the UI read either one.
function learnedMultiplier(closedTrades, trade) {
  const { n, wins, total } = recordFor(closedTrades, trade);
  if (!n) return { mult: 1, adjustments: [], source: "live" };
  const shrunk = total / (n + PRIOR_TRADES);
  const mult = clamp(1 + shrunk * RETURN_GAIN, MULT_MIN, MULT_MAX);
  return {
    mult,
    adjustments: [{ key: `ticker:${trade.ticker}|direction:${trade.direction}`, n, winRate: wins / n, avgPct: total / n, factor: mult }],
    source: "live"
  };
}

// The public "learned edges" list: real closed trades only, best and worst first.
function summarizeLearned(closedTrades, minTrades = 3) {
  const groups = new Map();
  for (const t of closedTrades || []) if (!groups.has(keyOf(t))) groups.set(keyOf(t), t);
  const items = [...groups.values()]
    .map((t) => {
      const r = recordFor(closedTrades, t);
      return {
        key: `ticker:${t.ticker}|direction:${t.direction}`,
        n: r.n,
        winRate: r.n ? Number((r.wins / r.n).toFixed(3)) : 0,
        avgPnlPct: r.n ? Number((r.total / r.n).toFixed(4)) : 0,
        score: Number((learnedMultiplier(closedTrades, t).mult - 1).toFixed(4))
      };
    })
    .filter((x) => x.n >= minTrades)
    .sort((a, b) => b.score - a.score);
  return {
    source: "live",
    bucketCount: items.length,
    tradesObserved: (closedTrades || []).length,
    top: items.filter((x) => x.score > 0).slice(0, 5),
    bottom: items.filter((x) => x.score < 0).slice(-5).reverse()
  };
}

module.exports = { PRIOR_TRADES, learnedMultiplier, summarizeLearned };
