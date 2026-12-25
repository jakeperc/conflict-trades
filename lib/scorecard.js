// Is the trader any good? Compares the paper book with simply holding the benchmark. Pure functions:
// the caller passes real benchmark closes, and without them nothing is compared or filled in.

// On ten years of replayed holdings with their average edge removed, a false "edge" showed up in 9% of
// 60-holding stretches and 1% of 100-holding ones (one-off check, 2026-12-25).
const MIN_HOLDINGS_FOR_VERDICT = 100;
const RESAMPLES = 2000;
// Up to eight trades are open at once and share the same market days, so they are resampled in runs
// of eight neighbours. Treating them as independent makes the range too narrow.
const BLOCK = 8;
// Longest gap between a date and the last close before it. Older than this is a stale feed.
const MAX_STALE_DAYS = 7;

const round = (v, d = 4) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// The close on a date, or the last one before it (weekends, holidays). null when that is too old.
function closeOn(history, date) {
  let found = null;
  for (const row of history || []) {
    if (row.date > date) break;
    found = row;
  }
  if (!found || Date.parse(date) - Date.parse(found.date) > MAX_STALE_DAYS * 86400000) return null;
  return found.close;
}

function returnBetween(history, from, to) {
  const a = closeOn(history, from);
  const b = closeOn(history, to);
  return a > 0 && b > 0 ? b / a - 1 : null;
}

// Largest fall from an earlier high, as a negative share.
function maxDrawdown(values) {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    peak = Math.max(peak, v);
    worst = Math.min(worst, v / peak - 1);
  }
  return worst;
}

function ranks(xs) {
  const order = xs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j < order.length && order[j][0] === order[i][0]) j++;
    for (let k = i; k < j; k++) out[order[k][1]] = (i + j - 1) / 2;
    i = j;
  }
  return out;
}

function rankCorrelation(xs, ys) {
  if (xs.length < 3) return null;
  const a = ranks(xs);
  const b = ranks(ys);
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : null;
}

// 95% range for the average, by resampling the trades in blocks. Seeded, so the same book gives the
// same range.
function averageRange(xs, { seed = 1, block = BLOCK } = {}) {
  if (xs.length < 2) return null;
  const size = Math.min(block, xs.length);
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const means = [];
  for (let r = 0; r < RESAMPLES; r++) {
    let sum = 0;
    for (let i = 0, at = 0; i < xs.length; i++) {
      if (i % size === 0) at = Math.floor(next() * xs.length);
      sum += xs[(at + (i % size)) % xs.length];
    }
    means.push(sum / xs.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(RESAMPLES * 0.025)], means[Math.ceil(RESAMPLES * 0.975) - 1]];
}

// Edge of one trade: its return beyond the benchmark's move over the same dates. A short is compared
// with being short the benchmark, so a falling market does not pass for stock-picking skill. Uses the
// benchmark prices recorded with the trade; older trades have none and fall back to that day's close.
function tradeEdge(trade, history) {
  const market = trade.benchmarkAtEntry > 0 && trade.benchmarkAtExit > 0
    ? trade.benchmarkAtExit / trade.benchmarkAtEntry - 1
    : returnBetween(history, trade.entryDate, trade.exitDate);
  if (market == null || !Number.isFinite(trade.realizedPct)) return null;
  return trade.realizedPct - (trade.direction === "SHORT" ? -market : market);
}

// A position closed and bought again by the same run is one holding, not two results.
// Counting the legs apart would reach a verdict on the same bet told twice. A holding's edge is the sum
// of its legs' edges.
function holdingEdges(trades, history) {
  const open = new Map();
  const holdings = [];
  for (const t of [...trades].sort((a, b) => (a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0))) {
    const edge = tradeEdge(t, history);
    if (edge == null) continue;
    const key = `${t.ticker}|${t.direction}`;
    const last = open.get(key);
    if (last && t.ticker && last.closedOn === t.entryDate) {
      last.edge += edge;
      last.closedOn = t.closedOn || t.exitDate;
    } else {
      // Trades from before closedOn was recorded have only the date of their fill
      const holding = { edge, closedOn: t.closedOn || t.exitDate };
      holdings.push(holding);
      open.set(key, holding);
    }
  }
  return holdings.map((h) => h.edge);
}

function summarizeTrades(trades, history) {
  const pcts = trades.map((t) => t.realizedPct).filter(Number.isFinite);
  const wins = pcts.filter((p) => p > 0);
  const losses = pcts.filter((p) => p <= 0);
  const edges = trades.map((t) => tradeEdge(t, history)).filter((e) => e != null);
  return {
    n: trades.length,
    winRate: pcts.length ? round(wins.length / pcts.length, 3) : null,
    avgReturn: round(mean(pcts)),
    avgWin: round(mean(wins)),
    avgLoss: round(mean(losses)),
    pnl: round(trades.reduce((s, t) => s + (t.realizedPnlDollar || 0), 0), 2),
    avgEdge: round(mean(edges)),
    edgeTrades: edges.length
  };
}

function verdictFor(range, n, hasBenchmark) {
  if (!hasBenchmark) return "no_benchmark";
  if (!range || n < MIN_HOLDINGS_FOR_VERDICT) return "too_few_trades";
  if (range[0] > 0) return "edge";
  if (range[1] < 0) return "negative_edge";
  return "no_edge_shown";
}

function groupBy(trades, keyOf, history) {
  const groups = {};
  for (const t of trades) (groups[keyOf(t)] ??= []).push(t);
  return Object.entries(groups)
    .map(([key, rows]) => ({ key, ...summarizeTrades(rows, history) }))
    .sort((a, b) => b.pnl - a.pnl);
}

function buildScorecard(state, benchmarkHistory, { benchmark = "SPY" } = {}) {
  const closed = state.closedTrades || [];
  const curve = state.equityCurve || [];
  const history = benchmarkHistory && benchmarkHistory.length ? benchmarkHistory : null;
  const first = curve[0];
  const last = curve[curve.length - 1];
  const bookReturn = last ? last.totalEquity / state.startingCash - 1 : null;
  const start = state.benchmarkStart;
  const lastClose = history && last ? closeOn(history, last.date) : null;
  const marketReturn = !history || !first ? null
    : start?.date === first.date && start.close > 0 && lastClose ? lastClose / start.close - 1
    : returnBetween(history, first.date, last.date);
  const coversBook = Boolean(history && first && history[0].date <= first.date);
  const inWindow = coversBook ? history.filter((r) => r.date >= first.date && r.date <= last.date).map((r) => r.close) : [];

  // The verdict judges the rules in force. Trades opened under earlier rules say nothing about them.
  const rules = state.strategyVersion || 1;
  const edges = history
    ? holdingEdges(closed.filter((t) => (t.strategyVersion || 1) === rules), history)
    : [];
  const range = averageRange(edges);
  const scored = history
    ? closed.map((t) => [t.finalScoreAtEntry, tradeEdge(t, history)]).filter(([s, e]) => Number.isFinite(s) && e != null)
    : [];

  return {
    benchmark,
    benchmarkAvailable: Boolean(history),
    from: first?.date ?? null,
    to: last?.date ?? null,
    bookReturn: round(bookReturn),
    benchmarkReturn: round(marketReturn),
    excessReturn: marketReturn == null || bookReturn == null ? null : round(bookReturn - marketReturn),
    maxDrawdown: round(maxDrawdown(curve.map((p) => p.totalEquity))),
    benchmarkMaxDrawdown: inWindow.length ? round(maxDrawdown(inWindow)) : null,
    trades: summarizeTrades(closed, history),
    rules,
    rulesHoldings: edges.length,
    rulesAvgEdge: round(mean(edges)), // same holdings as edgeRange; trades.avgEdge covers every rule set
    edgeRange: range ? range.map((v) => round(v)) : null,
    verdict: verdictFor(range, edges.length, Boolean(history)),
    holdingsForVerdict: MIN_HOLDINGS_FOR_VERDICT,
    scoreVsEdge: { n: scored.length, rankCorrelation: round(rankCorrelation(scored.map((x) => x[0]), scored.map((x) => x[1])), 3) },
    byTheater: groupBy(closed, (t) => t.scenario, history),
    byRules: groupBy(closed, (t) => `v${t.strategyVersion || 1}`, history)
  };
}

module.exports = { MIN_HOLDINGS_FOR_VERDICT, buildScorecard, holdingEdges, closeOn, maxDrawdown, rankCorrelation, averageRange, tradeEdge, returnBetween };
