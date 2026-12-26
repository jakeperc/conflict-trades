const { URL } = require("url");
const { fetchJson } = require("./fetcher");

const YAHOO_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];

async function fetchYahooHistory(ticker, barLimit = 80, range = "1y", host = YAHOO_HOSTS[0]) {
  const url = new URL(`https://${host}/v8/finance/chart/${ticker}`);
  url.searchParams.set("range", barLimit > 200 ? "2y" : range);
  url.searchParams.set("interval", "1d");
  url.searchParams.set("includePrePost", "false");
  url.searchParams.set("events", "div,splits");

  const payload = await fetchJson(url.toString());
  const result = payload?.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const closes = result?.indicators?.quote?.[0]?.close || [];

  const rows = timestamps
    .map((timestamp, index) => {
      const close = closes[index];
      if (!Number.isFinite(close)) {
        return null;
      }

      return {
        date: new Date(timestamp * 1000).toISOString().slice(0, 10),
        close
      };
    })
    .filter(Boolean);

  if (!rows.length) {
    throw new Error(`No quote history for ${ticker}`);
  }

  return rows.slice(-barLimit);
}

// Two Yahoo addresses with the same data, so one being down does not stop the trader. Stooq used to be
// tried first; it stopped serving its CSV and answers with a redirect or a web page.
async function fetchQuoteHistory(ticker, barLimit = 80, fetchFrom = fetchYahooHistory) {
  const errors = [];
  for (const host of YAHOO_HOSTS) {
    try {
      return await fetchFrom(ticker, barLimit, "1y", host);
    } catch (error) {
      errors.push(`${host}: ${error.message}`);
    }
  }
  throw new Error(errors.join(" | "));
}

function computeVolatility(rows) {
  const returns = [];
  for (let index = 1; index < rows.length; index += 1) {
    const prior = rows[index - 1].close;
    const current = rows[index].close;
    if (prior > 0 && current > 0) {
      returns.push(Math.log(current / prior));
    }
  }

  if (returns.length < 2) {
    return 0.18;
  }

  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252);
}

function priorChange(rows, lookbackDays) {
  if (!rows || rows.length < 2) return null;
  const latest = rows[rows.length - 1].close;
  const lookback = rows[Math.max(0, rows.length - 1 - lookbackDays)].close;
  if (!Number.isFinite(latest) || !Number.isFinite(lookback) || lookback === 0) return null;
  return (latest - lookback) / lookback;
}

module.exports = {
  fetchYahooHistory,
  fetchQuoteHistory,
  computeVolatility,
  priorChange
};
