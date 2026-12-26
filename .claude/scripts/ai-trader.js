#!/usr/bin/env node
/**
 * AI Trader CLI.
 * Usage: node ai-trader.js [run|status|reset]
 * - run: evaluate exits, open new positions to fill slots, update the scorecard.
 * - status: print current state, learned edges and scorecard without changing anything.
 * - reset: wipe state + memory and start over.
 */
const path = require("path");
const { execSync } = require("child_process");
const REPO = path.join(__dirname, "..", "..");

// Loaded after preflight, so a run that fast-forwards master trades with the code it just pulled.
let trader;
// Notes from preflight (offline, fast-forwarded), reported with the run's warnings.
let preflightNotes = [];

// The bot commits and pushes master, and every push redeploys the public site. Refuse to run on
// another branch or with uncommitted work outside data/ and dist/ (which the bot itself rewrites),
// so work-in-progress UI or code can never be built and published by the daily run.
//
// Then catch up with GitHub before committing anything. A pull request merged on github.com moves
// origin/master ahead of this checkout; if the checkout does not follow, every later push is
// rejected as non-fast-forward, and the site stays frozen while each run still appears to work
// (2026-11-28 to 2026-12-10). Behind only: fast-forward. Diverged: stop and change nothing, because
// that needs a person. Offline: carry on locally, since the commits go out with the next push.
function preflight() {
  const git = (args, opts = {}) =>
    execSync(`git ${args}`, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
  const branch = git("rev-parse --abbrev-ref HEAD");
  if (branch !== "master") {
    throw new Error(`Preflight: on branch "${branch}", not master. Switch to master before the trader runs.`);
  }
  const dirty = git(`status --porcelain -- . ":(exclude)data" ":(exclude)dist"`);
  if (dirty) {
    throw new Error(`Preflight: uncommitted changes outside data/ and dist/. Commit or stash them first:\n${dirty}`);
  }

  const notes = [];
  try {
    git("fetch --quiet origin master", { timeout: 60_000 });
  } catch (e) {
    const detail = (e.stderr?.toString().trim() || e.message).split("\n").slice(-1)[0];
    notes.push(`Preflight: could not reach GitHub (${detail}). Ran on the local copy; today's commits go out with the next successful push.`);
    return notes;
  }
  const [ahead, behind] = git("rev-list --left-right --count master...origin/master").split(/\s+/).map(Number);
  if (behind > 0 && ahead > 0) {
    throw new Error(
      `Preflight: master has diverged from GitHub (${ahead} local commit(s) not on GitHub, ${behind} on GitHub not here). ` +
        `Nothing was changed. A person must rebase master onto origin/master and push before the trader can run.`
    );
  }
  if (behind > 0) {
    try {
      git("merge --ff-only --quiet origin/master");
    } catch (e) {
      const detail = (e.stderr?.toString().trim() || e.message).split("\n").slice(-1)[0];
      throw new Error(`Preflight: master is ${behind} commit(s) behind GitHub and could not fast-forward (${detail}). Nothing was changed.`);
    }
    notes.push(`Preflight: fast-forwarded master by ${behind} commit(s) from GitHub before trading.`);
  }
  return notes;
}

async function main() {
  const cmd = (process.argv[2] || "run").toLowerCase();
  if (cmd === "run" || cmd === "daily") {
    preflightNotes = preflight();
    for (const note of preflightNotes) console.error(note);
  }
  trader = require(path.join(REPO, "lib", "trader"));

  if (cmd === "reset") {
    console.log(JSON.stringify(trader.resetAll(), null, 2));
    return;
  }

  if (cmd === "status") {
    const state = trader.loadState();
    const last = state.equityCurve[state.equityCurve.length - 1];
    console.log(
      JSON.stringify(
        {
          cycle: state.cycles,
          createdAt: state.createdAt,
          lastRunAt: state.lastRunAt,
          cash: Number(state.cash.toFixed(2)),
          totalEquity: last?.totalEquity ?? state.cash,
          pctVsStart: last?.pctVsStart ?? 0,
          openCount: state.openPositions.length,
          closedCount: state.closedTrades.length,
          strategyVersion: state.strategyVersion ?? 1,
          learned: trader.summarizeLearned(state.closedTrades),
          scorecard: state.scorecard ?? null
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "run") {
    // The scheduled job calls `run`, so it refreshes the inputs `daily` refreshes: fallback quotes
    // and the headline-derived heatBase in data/config.json. Both are non-fatal here. Trading is
    // already guarded by runCycle's market-day check, the quote-health gate and the live-quote-only
    // rule, and an unrefreshed heatBase is reported in `warnings` rather than passed off as current.
    // Refreshes are skipped when runCycle would skip anyway, so a weekend run changes only lastCheckedAt.
    const warnings = [...preflightNotes];
    const todayET = trader.newYorkDate();
    const holidayWarning = trader.holidayTableWarning(todayET);
    if (holidayWarning) warnings.push(holidayWarning);
    const state = trader.loadState();
    const willTrade = trader.isUsMarketDay(todayET) && !(state.lastRunAt && trader.newYorkDate(new Date(state.lastRunAt)) === todayET);
    if (willTrade) {
      for (const script of ["refresh-quotes.js", "refresh-headlines.js"]) {
        try {
          execSync(`node "${path.join(REPO, ".claude", "scripts", script)}"`, { cwd: REPO, stdio: "pipe" });
        } catch (e) {
          const detail = (e.stderr?.toString().trim() || e.message).split("\n").slice(-1)[0];
          warnings.push(`${script} failed: ${detail}`);
        }
      }
    }
    const result = await trader.runCycle({ note: process.argv[3] || null });
    warnings.push(...(result.warnings || []));
    console.log(JSON.stringify(warnings.length ? { ...result, warnings } : result, null, 2));
    return;
  }

  if (cmd === "backfill") {
    const result = await trader.backfillMemory();
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (cmd === "simulate") {
    const args = process.argv.slice(3);
    const opts = {};
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--since" && args[i + 1]) { opts.startDate = args[++i]; }
      else if (args[i] === "--max-trades" && args[i + 1]) { opts.maxTrades = Number(args[++i]); }
    }
    const result = await trader.runDeepSimulation(opts);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (cmd === "tune") {
    const fs = require("fs");
    const path = require("path");
    const ROOT = path.join(__dirname, "..", "..");

    const args = process.argv.slice(3);
    let candidateCount = 50;
    let seed = 42;
    let dryRun = false;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--candidates" && args[i + 1]) { candidateCount = Number(args[++i]); }
      else if (args[i] === "--seed" && args[i + 1]) { seed = Number(args[++i]); }
      else if (args[i] === "--dry-run") { dryRun = true; }
    }

    console.error(`[tune] running tournament with ${candidateCount} candidates...`);
    const tournament = await trader.runTournament({ candidateCount, seed, log: true });
    const gate = trader.applyTournamentGate(tournament);

    const summary = {
      runAt: new Date().toISOString(),
      candidateCount: tournament.candidateCount,
      windows: tournament.windows,
      baselineAvgReturn: gate.baseline?.avgReturn,
      baselineWindows: gate.baseline?.windows.map((w) => ({ window: w.window, pctReturn: w.pctReturn })),
      gateAccepted: gate.accepted,
      gateReason: gate.reason || null,
      improvement: gate.improvement || null,
      winner: gate.accepted ? {
        avgReturn: gate.winner.avgReturn,
        minReturn: gate.winner.minReturn,
        maxReturn: gate.winner.maxReturn,
        weights: gate.winner.weights,
        windows: gate.winner.windows
      } : null,
      top5: tournament.results.slice(0, 5).map((r) => ({
        label: r.label,
        avgReturn: r.avgReturn,
        minReturn: r.minReturn,
        maxReturn: r.maxReturn,
        weights: r.weights
      }))
    };

    fs.writeFileSync(path.join(ROOT, "data", "trader", "tournament.json"), JSON.stringify({ ...summary, allResults: tournament.results }, null, 2));

    if (gate.accepted && !dryRun) {
      const existing = trader.loadCalibration() || {};
      const newCal = {
        ...existing,
        generatedAt: new Date().toISOString(),
        globalWeights: gate.winner.weights,
        tournamentMeta: {
          ranAt: new Date().toISOString(),
          baselineAvgReturn: gate.baseline.avgReturn,
          winnerAvgReturn: gate.winner.avgReturn,
          improvement: gate.improvement,
          winnerWindows: gate.winner.windows,
          candidateCount: tournament.candidateCount
        },
        // Per-bucket weights are kept but NOT applied by default after path 3.
        applyBucketWeights: false
      };
      const path2 = path.join(ROOT, "data", "trader", "calibration.json");
      fs.writeFileSync(path2, JSON.stringify(newCal, null, 2));
      console.error(`[tune] gate ACCEPTED → calibration.json updated with new globalWeights`);
    } else if (!gate.accepted) {
      console.error(`[tune] gate REJECTED: ${gate.reason}`);
    } else {
      console.error(`[tune] dry-run: would have updated calibration.json`);
    }

    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (cmd === "daily") {
    const fs = require("fs");
    const ROOT = REPO;
    const todayET = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

    // Market-day check
    if (!trader.isUsMarketDay(todayET)) {
      console.log(JSON.stringify({ skipped: true, reason: "not-a-market-day", date: todayET }, null, 2));
      return;
    }

    // Already-ran check (belt-and-suspenders — runCycle also checks)
    const state = trader.loadState();
    if (state.lastRunAt && trader.newYorkDate(new Date(state.lastRunAt)) === todayET) {
      console.log(JSON.stringify({ skipped: true, reason: "already-ran-today", date: todayET }, null, 2));
      return;
    }

    const warnings = [...preflightNotes];
    const holidayWarning = trader.holidayTableWarning(todayET);
    if (holidayWarning) warnings.push(holidayWarning);

    // refresh-quotes
    try {
      execSync(`node "${path.join(ROOT, ".claude", "scripts", "refresh-quotes.js")}"`, { cwd: ROOT, stdio: "pipe" });
    } catch (e) {
      const detail = e.stderr?.toString().trim() || e.message;
      console.error(JSON.stringify({ error: "refresh-quotes failed", detail }));
      process.exit(1);
    }

    // refresh-headlines (non-fatal — heat can stay at last known value)
    try {
      execSync(`node "${path.join(ROOT, ".claude", "scripts", "refresh-headlines.js")}"`, { cwd: ROOT, stdio: "pipe" });
    } catch (e) {
      warnings.push("refresh-headlines failed: " + (e.stderr?.toString().trim() || e.message));
    }

    // Quote freshness check
    try {
      const { loadConfig } = require(path.join(ROOT, "lib", "config"));
      const cfg = loadConfig();
      if (cfg.lastRefreshAt) {
        const ageMs = Date.now() - Date.parse(cfg.lastRefreshAt);
        if (ageMs > 4 * 60 * 60 * 1000) warnings.push("quotes may be stale — lastRefreshAt >4h ago");
      }
    } catch (e) {
      warnings.push("could not check quote freshness: " + e.message);
    }

    // Run trader cycle
    const result = await trader.runCycle({ note: "daily-routine" });
    warnings.push(...(result.warnings || []));
    if (result.skipped) {
      console.log(JSON.stringify({ ...result, warnings }, null, 2));
      return;
    }

    // Rebuild dist/ to update static site
    try {
      const { build } = require(path.join(ROOT, "build.js"));
      await build();
    } catch (e) {
      warnings.push("build failed: " + e.message);
    }

    // Write per-day run log
    const runsDir = path.join(ROOT, "data", "trader", "runs");
    fs.mkdirSync(runsDir, { recursive: true });
    const runLog = { date: todayET, ranAt: new Date().toISOString(), ...result, warnings };
    fs.writeFileSync(path.join(runsDir, `${todayET}.json`), JSON.stringify(runLog, null, 2));

    const entries = (result.eventsThisCycle || []).filter((e) => e.type === "entry").length;
    const exits   = (result.eventsThisCycle || []).filter((e) => e.type === "exit").length;
    console.log(JSON.stringify({
      date: todayET,
      cycle: result.cycle,
      totalEquity: result.totalEquity,
      pctVsStart: result.pctVsStart,
      openCount: result.openCount,
      entries,
      exits,
      warnings
    }, null, 2));
    return;
  }

  console.error(`Unknown subcommand: ${cmd}. Use run|status|reset|backfill|simulate|tune|daily.`);
  process.exit(1);
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.message, stack: error.stack }, null, 2));
  process.exit(1);
});
