import type { Scorecard as ScorecardData } from "../../types";
import { pct, shortDate, signedMoney, signedPct } from "../../lib/format";
import { Panel } from "../ui/primitives";

// No color for anything that rounds to 0.0%
const tone = (v: number | null | undefined) => (v == null || Math.abs(v) < 0.0005 ? undefined : v > 0 ? "var(--color-long)" : "var(--color-short)");

export function verdictText(s: ScorecardData): { title: string; detail: string } {
  const range = s.edgeRange ? `${signedPct(s.edgeRange[0], 1)} to ${signedPct(s.edgeRange[1], 1)}` : "";
  const avg = signedPct(s.rulesAvgEdge, 1);
  switch (s.verdict) {
    case "too_few_trades":
      return { title: "Too early to tell", detail: `${s.rulesHoldings} of the ${s.holdingsForVerdict} closed holdings a verdict needs, counting only the current entry rules. A position sold and rebought the same day counts once.` };
    case "edge":
      return { title: "Beating the market per trade", detail: `Under the current rules the average edge is ${avg}, and its likely range, ${range}, is all above zero.` };
    case "negative_edge":
      return { title: "Losing to the market per trade", detail: `Under the current rules the average edge is ${avg}, and its likely range, ${range}, is all below zero.` };
    case "no_edge_shown":
      return { title: "No edge shown", detail: `Under the current rules the average edge is ${avg}. Its likely range, ${range}, includes zero, so luck could explain it.` };
    default:
      return { title: "No comparison today", detail: `${s.benchmark} prices could not be loaded in the last cycle.` };
  }
}

/** The trader's own report card. Every figure is computed by the daily cycle (lib/scorecard.js). */
export function Scorecard({ card }: { card: ScorecardData | null | undefined }) {
  if (!card) return null;
  const v = verdictText(card);
  const rows: { label: string; value: string; color?: string; hint: string }[] = [
    { label: "Paper book", value: signedPct(card.bookReturn, 1), color: tone(card.bookReturn), hint: "Return since the first cycle" },
    { label: `Holding ${card.benchmark}`, value: signedPct(card.benchmarkReturn, 1), color: tone(card.benchmarkReturn), hint: "Price change over the same days, without dividends" },
    { label: "Difference", value: signedPct(card.excessReturn, 1), color: tone(card.excessReturn), hint: "Book return minus the benchmark's" },
    { label: "Average edge, all trades", value: signedPct(card.trades.avgEdge, 1), color: tone(card.trades.avgEdge), hint: "Each closed trade's return beyond the market's move over the same dates, under every rule set so far" },
    { label: "Average win / loss", value: `${signedPct(card.trades.avgWin, 1)} / ${signedPct(card.trades.avgLoss, 1)}`, hint: `${pct(card.trades.winRate, 0)} of ${card.trades.n} closed trades won` },
    { label: `Worst drop, book / ${card.benchmark}`, value: `${signedPct(card.maxDrawdown, 1)} / ${signedPct(card.benchmarkMaxDrawdown, 1)}`, hint: "Largest fall from an earlier high" }
  ];
  const corr = card.scoreVsEdge.rankCorrelation;

  return (
    <Panel id="scorecard" label={`Book against ${card.benchmark}`} title="Scorecard" right={<span className="num text-[11.5px] text-muted">{shortDate(card.from)} to {shortDate(card.to)}</span>}>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(220px,1fr)_minmax(0,2.4fr)]">
        <div>
          <div className="display text-[22px] leading-tight">{v.title}</div>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-dim">{v.detail}</p>
          {corr != null && (
            <p className="mt-2 text-[12px] leading-relaxed text-muted">
              Do higher scores do better? Rank correlation {corr.toFixed(2)} over {card.scoreVsEdge.n} trades (1 is perfect, 0 is chance).
            </p>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {rows.map((r) => (
            <div key={r.label} className="rounded-lg border border-line bg-raise px-3 py-2" title={r.hint}>
              <dt className="text-[11px] text-muted">{r.label}</dt>
              <dd className="num mt-1 text-[15px]" style={{ color: r.color }}>
                {r.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {card.byRules.length > 0 && (
        <ul className="num mt-4 flex flex-wrap gap-x-5 gap-y-1.5 border-t border-line pt-3 text-[11.5px] text-muted" aria-label="Closed trades by entry rules">
          {card.byRules.map((t) => (
            <li key={t.key}>
              <span className="text-dim">Rules {t.key}</span> {t.n} {t.n === 1 ? "trade" : "trades"}, average edge <span style={{ color: tone(t.avgEdge) }}>{signedPct(t.avgEdge, 1)}</span>
            </li>
          ))}
        </ul>
      )}
      {card.byTheater.length > 1 && (
        <ul className="num mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-[11.5px] text-muted" aria-label="Closed trades by theater">
          {card.byTheater.map((t) => (
            <li key={t.key}>
              <span className="capitalize text-dim">{t.key}</span> {t.n} {t.n === 1 ? "trade" : "trades"}{" "}
              <span style={{ color: tone(t.pnl) }}>{signedMoney(t.pnl)}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
