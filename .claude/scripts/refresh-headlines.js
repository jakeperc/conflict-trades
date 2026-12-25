#!/usr/bin/env node
/**
 * Refresh headline-derived heatBase for one or all scenarios.
 * Usage: node refresh-headlines.js [scenarioKey]
 * If scenarioKey is omitted, processes all scenarios.
 *
 * Pulls Google News for each scenario's queries, scores keyword hits over the
 * last 14 days, then moves heatBase halfway toward the keyword-hit signal.
 * Updates data/config.json. A scenario with fewer than MIN_HEADLINES headlines
 * keeps its heat, and the script exits non-zero: that is a failed news fetch,
 * not calm.
 */
const path = require("path");
const fs = require("fs");
const { fetchGoogleNews, dedupeHeadlines } = require(path.join(__dirname, "..", "..", "lib", "news"));
const { loadConfig, updateScenarioField } = require(path.join(__dirname, "..", "..", "lib", "config"));
const { headlineText, mentions } = require(path.join(__dirname, "..", "..", "lib", "keywords"));

// These theaters always have dozens of headlines in 14 days. Fewer than this means the feed failed.
const MIN_HEADLINES = 5;

const SCENARIO_KEYWORDS = {
  iran: [
    ["hormuz", 6], ["strait", 3], ["yemen", 4], ["houthi", 4], ["iran", 3],
    ["tanker", 4], ["shipping", 2], ["oil", 2], ["crude", 3], ["missile", 2],
    ["centcom", 4], ["mine", 3], ["blockade", 5], ["seize", 3], ["aramco", 3]
  ],
  taiwan: [
    ["taiwan", 5], ["strait", 3], ["pla", 4], ["adiz", 5], ["semiconductor", 4],
    ["chip", 2], ["tsmc", 4], ["xi", 2], ["blockade", 5], ["drill", 3],
    ["warship", 3], ["incursion", 4], ["beijing", 1], ["pacific", 1]
  ],
  europe: [
    ["nato", 4], ["russia", 3], ["ukraine", 3], ["drone", 3], ["missile", 2],
    ["baltic", 3], ["lng", 4], ["gas", 2], ["sanction", 3], ["air defense", 4],
    ["putin", 2], ["intercept", 3], ["rearmament", 4]
  ],
  korea: [
    ["dprk", 5], ["north korea", 5], ["pyongyang", 5], ["kim jong un", 5],
    ["missile", 4], ["launch", 4], ["icbm", 5], ["yellow sea", 4], ["thaad", 3],
    ["samsung", 2], ["hynix", 3], ["seoul", 2], ["provocation", 3]
  ]
};

function scoreHeadlines(headlines, scenarioKey) {
  const weights = SCENARIO_KEYWORDS[scenarioKey] || [];
  return headlines.reduce((score, item) => {
    const text = headlineText(item);
    return (
      score +
      weights.reduce(
        (sum, [keyword, weight]) => sum + (mentions(text, keyword) ? weight : 0),
        0
      )
    );
  }, 0);
}

// Kinetic-event keywords that mark actual escalation (death, attack,
// breach of sovereign space, alliance-territory hit). Density alone
// can't tell "active diplomatic friction" from "civilians killed by
// drone strike" — these terms fire as a bonus regardless of overall
// density so a low-volume scenario with a real incident still registers.
const SEVERITY_TERMS = [
  // Casualties
  "killed", "kills", "casualties", "wounded", "dead", "deadly", "fatal",
  // Kinetic action
  "strike", "strikes", "struck", "airstrike", "attack", "attacked",
  "fires on", "fired on", "opened fire",
  // Intercept / repel
  "intercepted", "shot down", "downed", "scrambled",
  // Sovereignty / breach
  "breach", "breached", "incursion into", "airspace violation",
  // Civilian impact (signals kinetic hit on non-combatants — major escalation)
  "civilian", "civilians", "apartment", "residential", "homes hit",
  // Naval / vessel kinetic
  "sunk", "sinking", "boarded",
  // Hostage / siege
  "hostage", "siege", "captured",
  // Damage
  "destroyed", "devastated", "demolished"
];

function countSeverityHits(headlines) {
  return headlines.reduce((acc, item) => {
    const text = headlineText(item);
    return (
      acc + SEVERITY_TERMS.reduce((s, term) => s + (mentions(text, term) ? 1 : 0), 0)
    );
  }, 0);
}

function saveHeat(scenarioKey, heatBase, { score, headlines }) {
  updateScenarioField(scenarioKey, "heatBase", heatBase);

  // Cache headlines for downstream commands
  const cacheDir = path.join(__dirname, "..", "..", "data", "cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, `headlines-${scenarioKey}.json`),
    JSON.stringify({ scenarioKey, fetchedAt: new Date().toISOString(), score, headlines }, null, 2)
  );
}

// fetchNews and save are replaceable so a test can never reach the network or data/config.json.
async function refreshOne(scenarioKey, scenarioConfig, { fetchNews = fetchGoogleNews, save = saveHeat } = {}) {
  const queries = [scenarioConfig.query, ...(scenarioConfig.newsFallbackQueries || [])];
  let allHeadlines = [];
  for (const query of queries) {
    if (allHeadlines.length >= 30) break;
    const headlines = await fetchNews(query, 14, 15).catch(() => []);
    allHeadlines = dedupeHeadlines([...allHeadlines, ...headlines]);
  }
  if (allHeadlines.length < MIN_HEADLINES) {
    return {
      scenarioKey,
      heatBase: scenarioConfig.heatBase,
      headlineCount: allHeadlines.length,
      error: `only ${allHeadlines.length} headline(s) found, so heat was left at ${scenarioConfig.heatBase}`
    };
  }

  const oldHeatBase = scenarioConfig.heatBase;
  const score = scoreHeadlines(allHeadlines, scenarioKey);
  const headlineCount = allHeadlines.length;
  const density = headlineCount > 0 ? score / headlineCount : 0;
  const severityHits = countSeverityHits(allHeadlines);

  // Heat from keyword density (avg escalation-keyword weight per headline).
  // Raw totals over a 14d window scale with newsroom volume, not severity;
  // density isolates how loaded the average headline is with escalation terms.
  // Linear so small density differences between scenarios actually register
  // (bands clustered iran/europe/korea/taiwan onto the same heat value).
  // density 0 → 38, 1 → 44, 5 → 68, 7 → 80, 10 → 98; clamped to [35, 95].
  let targetHeatBase = Math.round(38 + density * 6);

  // Volume kicker: scales 0 → +6 between 10 and 50 headlines. Sustained
  // coverage is itself a signal even when avg severity is moderate.
  const volBonus = Math.max(0, Math.min(6, (headlineCount - 10) * 0.15));

  // Severity overlay: kinetic-event bonus, capped at +12. Lets europe
  // (Galați drone strike on civilian housing) outrank korea (routine
  // launches) even when overall keyword density is similar.
  const severityBonus = Math.min(12, severityHits * 1.0);

  targetHeatBase = Math.round(targetHeatBase + volBonus + severityBonus);
  targetHeatBase = Math.max(35, Math.min(95, targetHeatBase));

  // Move halfway toward the target each refresh — smooths single-day noise
  // while still letting a sustained shift fully converge in 3-4 runs.
  const newHeatBase = Math.round(oldHeatBase + (targetHeatBase - oldHeatBase) * 0.5);
  const delta = newHeatBase - oldHeatBase;

  save(scenarioKey, newHeatBase, { score, headlines: allHeadlines });

  return {
    scenarioKey,
    oldHeatBase,
    newHeatBase,
    delta,
    severityHits,
    density: Math.round(density * 100) / 100,
    keywordScore: score,
    headlineCount: allHeadlines.length,
    topHeadlines: allHeadlines.slice(0, 5).map((h) => h.title)
  };
}

async function main() {
  const requestedKey = process.argv[2];
  const { scenarios } = loadConfig();
  const keys = requestedKey ? [requestedKey] : Object.keys(scenarios);
  // Together, so a feed that hangs costs one theater's wait, not four in a row. Each save reads and
  // writes config.json in one synchronous step, so they cannot overwrite each other.
  const results = await Promise.all(
    keys.map(async (key) => {
      if (!scenarios[key]) return { scenarioKey: key, error: "Unknown scenario" };
      try {
        return await refreshOne(key, scenarios[key]);
      } catch (error) {
        return { scenarioKey: key, error: error.message };
      }
    })
  );

  console.log(JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2));
  const failed = results.filter((r) => r.error);
  if (failed.length) {
    console.error(failed.map((r) => `${r.scenarioKey}: ${r.error}`).join("; "));
    process.exitCode = 1;
  }
}

// Run only when invoked as a script, so the scorers can be tested without
// fetching news or writing data/config.json.
if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({ error: error.message, stack: error.stack }, null, 2));
    process.exit(1);
  });
}

module.exports = { MIN_HEADLINES, refreshOne, SCENARIO_KEYWORDS, SEVERITY_TERMS, scoreHeadlines, countSeverityHits };
