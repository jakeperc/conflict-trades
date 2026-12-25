# Conflict Trades

**Live: [conflict-trades.jakepercy.com](https://conflict-trades.jakepercy.com)**: rebuilt and redeployed every day.

Geopolitical scenario desk and paper AI trader for:

- Iran / Strait of Hormuz / Yemen chokepoints
- China / Taiwan escalation
- Russia / NATO / Western Europe conflict stress
- Korea / DPRK / Yellow Sea provocations

## Run

From this folder:

```powershell
$env:PORT=8899
node server.js
```

Then open:

```text
http://localhost:8899
```

Or double-click `run-dashboard.bat`. The slash commands below will restart the server in the background after each autonomous update.

The server uses the same layout as the published site: the v2 UI at `/`, the legacy UI at `/classic/`.

### Local config

Machine-specific settings live in a gitignored `.env.local` at the repo root (never commit it):

```text
WW3_DASH_DIR=<path to the WW3-Dash-v2 data folder>
```

That folder feeds the Conflict Monitor heat tilt (`lib/ww3.js`). If it can't be found, every tilt is 0, a warning is printed, and `ww3Status` in `api/refresh.json` reads `available: false`.

## Hosting

GitHub Pages serves `dist/` at conflict-trades.jakepercy.com. The daily `/ai-trader` run commits a rebuilt `dist/` and pushes `master`; the push triggers `.github/workflows/pages.yml`, which redeploys the site. `.github/workflows/freshness.yml` fails (and GitHub emails the owner) if the trader hasn't published for 3 days.

The daily run refuses to start on a branch other than `master` or with uncommitted work outside `data/` and `dist/`, so work in progress is never published. It also refuses to trade when more than 10% of quotes aren't live.

## UI v2 (web/ → ui-dist/)

The v2 UI is React 19 + Vite + react-three-fiber, in `web/`. It is built **once per UI change** into `ui-dist/`, which is committed. `node build.js` only copies `ui-dist/` and freezes the API JSON, so the daily automation never needs `node_modules`.

```powershell
npm ci                 # once, or after package.json changes
npm run dev            # Vite on :5173, proxies /api to server.js on :8899
npm run build:ui       # web/ -> ui-dist/, then checks bundle budgets (initial <=160 KB, globe <=250 KB gzip)
npm test               # vitest: baseline roll, derived metrics, drawer lookup, API contract
node build.js          # dist/: v2 at /, legacy at /classic/, /next/ redirect, frozen api/*.json
```

- **Data paths are relative.** The UI always fetches `api/<name>.json`. `server.js` answers those live (and tags them `X-CT-Source: live`, which turns the status pill to LIVE). On the static host they are the frozen snapshots (pill reads DAILY).
- **Globe.** It shows on desktop only: fine pointer, motion allowed, WebGL2 and at least 4 GB of memory. Everyone else gets the flat SVG map. `?gl=1` / `?gl=0` or the 2D/3D button overrides this, and the choice is stored as `ct-gl`. Land dots are baked by `npm run bake:land` into `web/public/land.bin`.
- **Theater geo.** Each scenario has a `geo` block in `data/config.json` and its template: `pos` [lng, lat], `label`, and `lanes[]` with `from`/`to`/`sectors`/`subScore`. A scenario without `geo` is listed as Unmapped and never placed on the map.
- **Build safety.** `build.js` builds into `dist.tmp/`, contract-checks the payloads (`lib/contract.js`), and only then swaps the result into `dist/`, so a failed build never replaces a good site.

## What it does

- Pulls live headlines from Google News RSS for each scenario
- Pulls quote history from Yahoo Finance for all scenario tickers, with a second Yahoo address as backup
- Recalculates scenario heat plus upside/downside risk bands on refresh
- Shows 10+ stock trade expressions per scenario tab
- Updates itself autonomously via slash commands (see below)

## Architecture

```
data/config.json           Single source of truth for scenarios + fallbackQuotes.
                           All slash commands write here, never to server.js.
data/snapshots/            Dated payload snapshots for future P&L work.
data/flows/                Per-command intel reports (Hormuz traffic, OPEC, etc).
data/cache/                Raw API responses (gitignored).
lib/                       Shared modules: fetcher, news, quotes, scenarios, intel, config.
server.js                  Thin HTTP wrapper over lib/scenarios.js#buildPayload.
public/                    Legacy frontend (static HTML/CSS/JS), still the site root until cutover.
web/                       v2 frontend source (React + Vite + R3F).
ui-dist/                   v2 frontend build (committed; build.js copies it to dist/next/).
.claude/commands/          Slash command definitions (one .md per command).
.claude/scripts/           Node.js scripts invoked by commands.
.claude/templates/         Scenario + intel-topic + commodity-track configs.
```

## How the AI trader decides

The paper book holds at most eight positions (five under rule set 1). Every position records the rule set that opened it (`strategyVersion`), so results can be split by rules.

Each market day the trader checks its open positions for a stop, target or time limit. Any price after the entry day, including the one at run time, can trigger an exit, and the exit fills at the latest price, never at an earlier close the trader could no longer get. A holding without a price from the last four days is not sold; if ten runs in a row find no current price, it is closed at its last known one and labelled "feed lost". It then scores every candidate from 0 to 100, and fills free slots from the top. Under rule set 2, a candidate is bought only if:

1. **It scores 55 or more,** after losing up to 18 points for sharing a theater, sector or direction with open positions. The memory part of the score uses the trader's own closed trades in that ticker and direction, pulled toward "no opinion" until there are enough of them (`lib/learning.js`).
2. **It is not a bet the book already holds.** Daily returns over the last 60 sessions are compared with every open position. A correlation of 0.7 or more blocks the trade, and a short counts as the opposite of a long. If there is too little history to compare, the trade is refused (`lib/risk.js`).
3. **There is cash for it.** Size is set so that a close at the stop price loses at most 1.25% of the book, up to 24% of the book per position, always leaving 10% in cash. A close beyond the stop loses more.

The watchlist shows the top 12 candidates and why each was not bought.

**Why the rules changed.** Rule set 1 learned from 8,004 simulated trades covering 54 trading days, which outweighed every real trade. It also compared sector names, so USO ("Oil ETF") and BNO ("Brent ETF") counted as different bets.

Averages over 25 start dates, from `data/trader/rules-replay.json` (built 2026-12-25):

| | Since launch (18 May to 24 Dec 2026): return / worst drop | Before launch (May 2025 to Feb 2026): return / worst drop |
|---|---|---|
| Holding SPY (return only) | -0.7% | +15.5% |
| Rule set 1 | -4.9% / -21.8% | +33.9% / -11.8% |
| Rule set 1 without the simulated trades | +1.7% / -10.7% | +21.8% / -8.4% |
| Rule set 2 | +0.1% / -7.5% | +28.1% / -5.5% |

- Since launch, most of the smaller drop comes from no longer using the simulated trades. Sizing by risk and holding eight smaller positions add the rest.
- The new rules have not been shown to raise returns. The tickers were chosen in May 2026, so the earlier period is not a fair test of returns, and the 25 runs overlap heavily.

One-off checks on longer price histories, 2026-12-25 (their scripts are not in this repo):

- **It trails the market.** Replayed year by year from 2001 to 2026, the trader returned less than SPY in 17 of 25 years.
- **Eight positions.** Chosen on 2017-2026 prices, then checked once on 2001-2017 prices that had played no part: the worst drop was smaller than with five in 11 of 16 years.
- **The overlap rule** did not reduce the worst drop. It stays because holding one bet twice defeats the point of spreading out.
- **Learning from its own trades** is not proven to help. It raised returns in 10 of 14 overlapping three-year windows, one short of the mark set beforehand.

**Scorecard.** Each cycle compares the book with holding SPY over the same days, and each closed trade with the market's move over its own dates (`lib/scorecard.js`). The verdict counts only holdings opened under the current rules, and a position sold and rebought on the same day counts once. It needs 100 of them, and claims an edge only when the whole 95% range is above zero. In a one-off check on ten years of replayed trades with their edge removed, that rule still reported one about 1% of the time. Trades that were open together are resampled together, because they share the same market days. Trades fill at about 09:46 New York time. Those opened under rule set 2 record SPY's price at that moment, while older ones are compared with that day's close, which can shift their average edge by about half a point.

**Comparing rule sets.** `node .claude/scripts/replay-rules.js` replays both rule sets on real closes from 25 start dates and writes `data/trader/rules-replay.json`. The replay uses the live scoring, sizing and risk-band code. It assumes 0.05% cost per side; the paper book itself charges none.

## Slash commands

Every command auto-edits `data/config.json`, `git commit`s with a descriptive message, and restarts the server in place. Safety net is git history — `git log` shows every autonomous change; `git revert <sha>` undoes one cleanly.

### Tier 1 — Data freshness

| Command | Effect |
|---|---|
| `/refresh-quotes` | Pulls Yahoo for every ticker. Updates `fallbackQuotes`. |
| `/refresh-headlines [scenario]` | Pulls Google News, scores keyword hits, moves `heatBase` halfway toward the result. Fewer than 5 headlines leaves it unchanged. |
| `/refresh-summary <scenario>` | Re-writes the scenario's `summary` + `secondOrderEffects` prose from recent headlines. |
| `/refresh-all` | Quotes + headlines for all scenarios. |
| `/snapshot` | Saves full payload to `data/snapshots/` for P&L. |

### Tier 2 — Universe expansion

| Command | Effect |
|---|---|
| `/add-scenario korea` | Adds the Korea/DPRK/Yellow Sea scenario from `.claude/templates/scenarios/korea.json`. |
| `/add-commodity-track` | Appends ETF expressions (USO/UCO/BNO/UNG/URA/GLD/DBA/COPX/REMX) to all scenarios per `.claude/templates/commodity-tracks.json`. |

### Tier 3 — Chokepoint & commodity flow

Each command pulls scenario-specific news, scores it against curated keyword weights, writes a flow report to `data/flows/<topic>-<date>.json`, and adjusts the relevant scenario's `heatBase` (clamped ±4-7 per topic).

| Command | Scenario | Watches |
|---|---|---|
| `/hormuz-status` | iran | UKMTO/CENTCOM/tanker seizures/sea mines (±6) |
| `/bab-el-mandeb-status` | iran | Houthi attacks, Red Sea war-risk (±5) |
| `/taiwan-strait-status` | taiwan | PLA ADIZ incursions, median-line, blockade rehearsals (±6) |
| `/korea-launches` | korea | DPRK ICBM/SLBM/hypersonic launches, JCS bulletins (±7) |
| `/black-sea-status` | europe | Odessa port attacks, grain corridor, Bosphorus transit (±5) |
| `/baltic-status` | europe | Drone intercepts, undersea cables, shadow fleet (±5) |
| `/lng-flow` | europe | Cheniere cargoes, TTF/JKM spreads, Russian LNG ban (±4) |
| `/oil-curve` | (read-only) | Brent/WTI/HH spot + 7d/22d momentum + Brent-WTI spread |
| `/freight-rates` | (read-only) | FRO/TNK/DHT/INSW/EURN/STNG/BDRY/ZIM/FDX momentum |

### Tier 4 — Policy signal

| Command | Scenario | Watches |
|---|---|---|
| `/contract-awards` | europe | DoD daily contract awards for LMT/RTX/NOC/GD/HII (±4) |
| `/dsca-fms` | europe | Foreign Military Sales notifications (Israel/KSA/Taiwan/Poland/Ukraine/Korea) (±4) |
| `/sanctions-update` | iran | OFAC SDN designations, shadow-fleet tankers, Iran/Russia/DPRK entities (±4) |
| `/centcom-feed` | iran | CENTCOM operations/strikes/intercepts (±4) |
| `/opec-watch` | iran | OPEC+ meeting outcomes, production decisions (±3) |

## Adding a new chokepoint or policy command

1. Create `.claude/templates/intel/<topic>.json` with `topic`, `scenarioKey`, `queries[]`, `weights[[keyword,weight]]`, `bands{high,mid,low,baseline}`, optional `maxHeatDelta`.
2. Create `.claude/commands/<topic>.md` invoking `node .claude/scripts/intel.js <topic>`.
3. Done. No code changes needed.

## Adding a new scenario

1. Create `.claude/templates/scenarios/<key>.json` matching the shape of `korea.json` (key, title, subtitle, color, geo, query, newsFallbackQueries, heatBase, summary, secondOrderEffects, indicatorBlueprints, trades[]). Use real coordinates for `geo`, or leave it out and the theater is listed as Unmapped.
2. Optionally extend `computeSubScores()` in `lib/scenarios.js` with a scenario-specific sub-score map.
3. Run `/add-scenario <key>`. The frontend tab strip auto-renders.

## Tests

```bash
npm run test:lib    # trader decision logic, position sizing, headline keyword scoring (node --test, no network)
npm test            # UI unit tests (vitest)
npm run typecheck
```

`.github/workflows/ci.yml` runs all of them, plus the UI build and its size budget, on every pull request. It is read-only and does not gate the daily trader push.

Five things the tests pin down on purpose:
- **Overlap and sizing (rule set 2).** `planEntries` refuses correlated positions, sizes by the loss at the stop, and gives a reason for every candidate it passes on.
- **Position sizing (rule set 1, kept for the replay).** `pickNewPositions` buys at most the free slots, never a ticker already held, nothing under a 55 score, $1,800 per pick ($2,400 with a 72+ score and a 1.15+ memory edge), always leaving $1,000 (10%) in cash. A boosted pick that would breach the reserve is bought at $1,800 rather than skipped.
- **Headline keywords match words, never letters in a URL.** `lib/keywords.js` matches title and description only, at a word start, with plural, tense and demonym endings (`russia` matches "Russian"; `nato` no longer matches "senator", nor `xi` letters inside a Google News article token). Both `lib/scenarios.js` and `.claude/scripts/refresh-headlines.js` use it.
- **The holiday calendar is typed by hand** (`US_MARKET_HOLIDAYS` in `lib/trader.js`). A tripwire test fails from 1 October of the last listed year, so the next NYSE schedule gets added before it is needed.
- **`scoreRiskReward` has no lower bound.** It relies on `lib/scenarios.js` clamping `upsidePct` to 7–40% (or null). A caller passing a negative upside would get a component far below 0; the tests stay inside the scenario domain.

## Notes

- This is a research dashboard, not personalized investment advice.
- The risk model uses a simple scenario framework based on conviction, live headline heat, and trailing realized volatility.
- If a quote feed is temporarily unavailable, the app shows the trade thesis with `N/A` values for missing quote fields.
- Most commands take 10-30 seconds (RSS + quote fetches). The dashboard reloads in the browser as soon as the server restarts.
