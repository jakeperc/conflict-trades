#!/usr/bin/env node
/**
 * Replays the old entry rules (1) and the current ones (2) over the same real closes, next to the
 * benchmark. Writes data/trader/rules-replay.json. Never touches the book, memory or calibration.
 *
 * Usage: node replay-rules.js [--starts N] [--histories file.json]
 *
 * One replay is mostly luck: moving the first day by two sessions can move the result by 20 points.
 * So every rule set is run from N start dates, two sessions apart, and reported as a spread.
 *
 * What it can and cannot show:
 *  - "since launch" is the fair test: the tickers and directions were chosen before it began.
 *  - "before launch" is not: the same list was picked in May 2026, after those prices were known.
 *    It is there to see how the rules behave in a different market, not as a track record.
 *  - Heat is the value published on that day, or the one in data/config.json at the time for days
 *    before the first published payload. Dates before the repo existed use today's.
 *  - Runs from nearby start dates overlap heavily. They show sensitivity, not independent proof.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.join(__dirname, "..", "..");
const trader = require(path.join(REPO, "lib", "trader"));
const { fetchQuoteHistory } = require(path.join(REPO, "lib", "quotes"));
const { loadConfig } = require(path.join(REPO, "lib", "config"));

const OUT = path.join(REPO, "data", "trader", "rules-replay.json");
// The bucket memory the live book started with (8,004 simulated trades), as committed on 2026-05-18.
const SEED_MEMORY_COMMIT = "445c236";
const LAUNCH = "2026-05-18";

const git = (...args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 28 });
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const r4 = (v) => Number(v.toFixed(4));

// date -> { scenario: heat }, from every published payload
function publishedHeat() {
  const byDate = {};
  for (const sha of git("log", "--format=%H", "--", "dist/api/refresh.json").trim().split("\n")) {
    try {
      const p = JSON.parse(git("show", `${sha}:dist/api/refresh.json`));
      byDate[p.generatedAt.slice(0, 10)] ??= Object.fromEntries(Object.entries(p.scenarios).map(([k, s]) => [k, s.heat]));
    } catch {
      // a commit without a readable payload adds no heat
    }
  }
  // Oldest first, so the last commit of a day wins; published heat is never overwritten.
  const early = {};
  for (const line of git("log", "--reverse", "--format=%H %as", "--", "data/config.json").trim().split("\n")) {
    const [sha, date] = line.split(" ");
    try {
      const c = JSON.parse(git("show", `${sha}:data/config.json`));
      early[date] = Object.fromEntries(Object.entries(c.scenarios).map(([k, s]) => [k, s.heatBase]));
    } catch {
      // as above
    }
  }
  const firstPublished = Object.keys(byDate).sort()[0];
  for (const [date, heat] of Object.entries(early)) if (date < firstPublished) byDate[date] = heat;
  const days = Object.keys(byDate).sort();
  return (date, key) => {
    let found = null;
    for (const d of days) {
      if (d > date) break;
      found = byDate[d][key] ?? found;
    }
    return found;
  };
}

async function loadHistories() {
  const file = arg("--histories", null);
  if (file) return JSON.parse(fs.readFileSync(file, "utf8"));
  const tickers = new Set(["SPY"]);
  for (const s of Object.values(loadConfig().scenarios)) for (const t of s.trades) tickers.add(t.ticker);
  const out = {};
  for (const t of tickers) out[t] = await fetchQuoteHistory(t, 500);
  return out;
}

function spread(runs) {
  const rets = runs.map((r) => r.pctReturn);
  return {
    avgReturn: r4(mean(rets)),
    minReturn: Math.min(...rets),
    maxReturn: Math.max(...rets),
    avgMaxDrawdown: r4(mean(runs.map((r) => r.maxDrawdown))),
    worstMaxDrawdown: Math.min(...runs.map((r) => r.maxDrawdown)),
    avgExposure: r4(mean(runs.map((r) => r.avgExposure))),
    avgClosed: Math.round(mean(runs.map((r) => r.closedCount)))
  };
}

async function main() {
  const starts = Number(arg("--starts", 25));
  const histories = await loadHistories();
  const dates = histories.SPY.map((r) => r.date);
  const heatFor = publishedHeat();
  const seedMemory = JSON.parse(git("show", `${SEED_MEMORY_COMMIT}:data/trader/memory.json`));
  const last = dates[dates.length - 1];
  const windows = [
    { key: "sinceLaunch", label: "Since launch", start: LAUNCH, end: last },
    { key: "beforeLaunch", label: "Before launch (list chosen later)", start: "2025-05-01", end: "2026-02-27" }
  ];

  const report = { runAt: new Date().toISOString(), pricesTo: last, starts, sessionsBetweenStarts: 2, windows: {} };
  for (const w of windows) {
    const first = dates.findIndex((d) => d >= w.start);
    const startDates = Array.from({ length: starts }, (_, i) => dates[first + i * 2]);
    const runs = { 1: [], 2: [], oldNoSeed: [] };
    for (const startDate of startDates) {
      const common = { startDate, endDate: w.end, histories, heatFor };
      runs[1].push(await trader.replayLiveBook({ ...common, rules: 1, seedMemory }));
      runs.oldNoSeed.push(await trader.replayLiveBook({ ...common, rules: 1 }));
      runs[2].push(await trader.replayLiveBook({ ...common, rules: 2 }));
    }
    report.costPerSide = runs[1][0].costPerSide;
    report.windows[w.key] = {
      label: w.label,
      from: w.start,
      to: w.end,
      // Over the same start dates as the rows below it, or the comparison would not be like for like
      benchmarkReturn: r4(mean(runs[1].map((r) => r.benchmarkReturn))),
      oldRules: spread(runs[1]),
      // The old rules without the 8,004 simulated trades: how much of the change is just that
      oldRulesWithoutSimulatedMemory: spread(runs.oldNoSeed),
      newRules: spread(runs[2]),
      startsWithSmallerDrawdown: runs[2].filter((r, i) => r.maxDrawdown > runs[1][i].maxDrawdown).length,
      startsWithHigherReturn: runs[2].filter((r, i) => r.pctReturn > runs[1][i].pctReturn).length
    };
  }
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
