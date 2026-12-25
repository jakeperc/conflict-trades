// Portfolio risk rules for new entries. Pure functions, no files, no network.
//
// Three rules the sector-name check could not provide:
//   1. Same bet, different label. USO ("Oil ETF") and BNO ("Brent ETF") counted as different
//      sectors, so the book could hold the same oil trade twice. Positions are compared by how
//      their daily returns move together, with a short counted as the opposite of a long.
//   2. Size by what the stop would cost, not a fixed $1,800: a wide-stop position gets fewer dollars.
//   3. Eight smaller positions instead of five: the same total risk, spread wider.

const RISK = Object.freeze({
  correlationBars: 60, // daily returns compared
  minCommonBars: 40, // fewer shared sessions than this: the pair cannot be judged
  maxCorrelation: 0.7, // at or above this, two positions are the same bet
  maxPositions: 8,
  riskPerTrade: 0.0125, // share of equity lost if the stop is hit at its price
  maxPositionPct: 0.24, // of equity
  minPositionPct: 0.03, // smaller than this is not worth a slot
  cashReservePct: 0.1 // of equity
});

// history: [{ date, close }] oldest first -> Map(date -> log return into that date)
function dailyReturns(history, bars = RISK.correlationBars) {
  const out = new Map();
  const rows = (history || []).slice(-(bars + 1));
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1].close;
    const cur = rows[i].close;
    if (prev > 0 && cur > 0) out.set(rows[i].date, Math.log(cur / prev));
  }
  return out;
}

// Correlation of daily returns over shared dates, or null when there are too few to judge.
function correlation(historyA, historyB, { correlationBars, minCommonBars } = RISK) {
  const a = dailyReturns(historyA, correlationBars);
  const b = dailyReturns(historyB, correlationBars);
  const xs = [];
  const ys = [];
  for (const [date, r] of a) {
    if (!b.has(date)) continue;
    xs.push(r);
    ys.push(b.get(date));
  }
  const n = xs.length;
  if (n < minCommonBars) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < n; i++) {
    xy += (xs[i] - mx) * (ys[i] - my);
    xx += (xs[i] - mx) ** 2;
    yy += (ys[i] - my) ** 2;
  }
  return xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : null;
}

const side = (p) => (p.direction === "SHORT" ? -1 : 1);

// The open position this trade would duplicate, if any. A pair that cannot be judged blocks the
// entry too: an unknown overlap is not treated as no overlap.
function findOverlap(trade, openPositions, histories, limits = RISK) {
  for (const p of openPositions || []) {
    const c = correlation(histories[trade.ticker], histories[p.ticker], limits);
    if (c == null) return { ticker: p.ticker, correlation: null };
    const signed = c * side(trade) * side(p);
    if (signed >= limits.maxCorrelation) return { ticker: p.ticker, correlation: Number(signed.toFixed(2)) };
  }
  return null;
}

// Dollars to put into a trade whose stop sits downsidePct away. 0 means do not enter.
function sizeByRisk({ equity, cash, downsidePct }, limits = RISK) {
  if (!(equity > 0) || !(downsidePct > 0)) return 0;
  const wanted = Math.min((equity * limits.riskPerTrade) / downsidePct, equity * limits.maxPositionPct);
  const available = cash - equity * limits.cashReservePct;
  const size = Math.min(wanted, available);
  return size >= equity * limits.minPositionPct ? Number(size.toFixed(2)) : 0;
}

module.exports = { RISK, dailyReturns, correlation, findOverlap, sizeByRisk };
