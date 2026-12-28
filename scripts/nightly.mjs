// Nightly price job (run by .github/workflows/nightly.yml): fetch closing prices, value every account each weekday,
// write prices, daily_values and a job_runs row to D1 through Cloudflare's D1 HTTP API.
//   node scripts/nightly.mjs --env preview|production [--from YYYY-MM-DD]
// Needs env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, TIINGO_API_KEY. Sends only ticker symbols / fund ids out.
import { readFileSync } from "node:fs";
import * as P from "../worker/pricing.js";
import { generateEstimates } from "../worker/schedules.js";
import * as F from "../worker/perf.js";
import { computeMix } from "../worker/mix.js";

// Prices are fetched from 10 days before the earliest upload (so the first values have a price), not further back.
const UA = { "user-agent": "Mozilla/5.0 (compatible; family-financial-plan price check)" };

// ---------- D1 ----------
export function d1Http({ token, account, databaseId }) {
  return async (sql, params = []) => {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${databaseId}/query`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ sql, params }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success) throw new Error("D1: " + ((j.errors || []).map(e => e.message).join("; ") || r.status));
    return j.result[0].results || [];
  };
}

export function dbIds() {
  const cfg = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  return { production: cfg.d1_databases[0].database_id, preview: cfg.env.preview.d1_databases[0].database_id };
}

// ---------- sources ----------
export function makeSources({ tiingoKey, fetcher = fetch, log = console.log }) {
  const getText = async (url, headers = {}) => { const r = await fetcher(url, { headers: { ...UA, ...headers } }); if (!r.ok) throw new Error(`${r.status} ${url.replace(/token=[^&]+/, "")}`); return r.text(); };
  let tspCsv = null, nyList = null;
  return {
    async tiingo(ticker, from) {
      if (!tiingoKey) throw new Error("TIINGO_API_KEY not set");
      const t = await getText(`https://api.tiingo.com/tiingo/daily/${encodeURIComponent(ticker)}/prices?startDate=${from}`, { authorization: "Token " + tiingoKey });
      return P.parseTiingo(JSON.parse(t));
    },
    async tsp(symbols, from) {
      tspCsv ??= await getText("https://www.tsp.gov/data/fund-price-history.csv");
      return P.parseTspCsv(tspCsv, symbols, from);
    },
    async nyFunds() {
      if (nyList) return nyList;
      try {
        const j = JSON.parse(await getText("https://api.acs529.com/api/v1/plans/newyork/funds?style=external", { origin: "https://www.nysaves.org" }));
        nyList = (Array.isArray(j) ? j : []).map(x => ({ fundId: x.fundId ?? x.fund?.fundId, fundName: x.fund?.fundName ?? x.fundName })).filter(x => x.fundId && x.fundName);
      } catch (e) { log("NY 529 fund list unavailable: " + e.message); nyList = []; }
      return nyList;
    },
    async ny(fundId) {
      return P.parseNy(JSON.parse(await getText(`https://api.acs529.com/api/v1/plans/newyork/funddetails/${fundId}?style=external`, { origin: "https://www.nysaves.org" })));
    },
    async va(slug) {
      return P.parseVaPage(await getText(`https://www.invest529.com/investment-options/portfolios-performance/${slug}/`));
    },
  };
}

// ---------- the job ----------
export async function run({ q, sources, today, from, log = console.log }) {
  const started = new Date().toISOString();
  await q("INSERT INTO job_runs (kind, started_at, status) VALUES ('prices', ?, 'running')", [started]);
  const runId = (await q("SELECT id FROM job_runs WHERE started_at = ? ORDER BY id DESC LIMIT 1", [started]))[0].id;
  const summary = { symbols: 0, prices: 0, values: 0, problems: [] };
  const problem = msg => { log("! " + msg); summary.problems.push(msg); };
  try {
    // 0. Paydays due since each account's latest upload become estimated contributions.
    summary.estimates = await generateEstimates(q, today);

    // 1. Feeds for securities that have none yet.
    const secs = await q(`SELECT s.id, s.name, s.ticker, s.feed_symbol, s.proxy_ticker,
        (SELECT a.provider FROM holdings h JOIN snapshots sn ON sn.id = h.snapshot_id JOIN accounts a ON a.id = sn.account_id
         WHERE h.security_id = s.id LIMIT 1) AS provider FROM securities s
        WHERE EXISTS (SELECT 1 FROM holdings h WHERE h.security_id = s.id)`);   // replaced entries no longer held are left alone
    const ny = secs.some(s => !s.feed_symbol && /new york|\bny\b|nysaves/i.test(s.provider || "")) ? await sources.nyFunds() : [];
    for (const s of secs) {
      if (!s.feed_symbol) {
        const { feed, note } = P.autoFeed(s, s.provider, ny);
        const proxy = s.proxy_ticker || P.defaultProxy(s.name);
        if (feed || proxy !== s.proxy_ticker) {
          await q("UPDATE securities SET feed_symbol = ?, feed_note = ?, proxy_ticker = ? WHERE id = ?", [feed, note, proxy, s.id]);
          s.feed_symbol = feed; s.proxy_ticker = proxy;
        }
      }
    }

    // 2. Prices: everything needed from `from` (or a week before the last stored price) to today.
    const symbols = [...new Set([...secs.flatMap(s => [s.feed_symbol, s.proxy_ticker]), ...(secs.length ? [F.BENCHMARK.symbol, ...Object.values(F.BLEND)] : [])].filter(Boolean))];
    summary.symbols = symbols.length;
    const last = Object.fromEntries((await q("SELECT symbol, MAX(date) AS d FROM prices GROUP BY symbol")).map(r => [r.symbol, r.d]));
    const firstUpload = (await q("SELECT MIN(as_of) AS d FROM snapshots"))[0].d;
    const historyStart = firstUpload ? P.addDays(firstUpload, -10) : P.addDays(today, -10);
    const startFor = sym => from || (last[sym] ? P.addDays(last[sym], -7) : historyStart);
    const got = [];
    const take = (sym, rows, source) => { for (const r of rows) got.push({ symbol: sym, ...r, source }); if (!rows.length) problem(`${sym}: no prices returned`); };
    const tsp = symbols.filter(s => s.startsWith("TSP:"));
    if (tsp.length) {
      try { const byCol = await sources.tsp(tsp, tsp.map(startFor).sort()[0]); for (const s of tsp) take(s, byCol[s] || [], "tsp"); }
      catch (e) { problem("TSP: " + e.message); }
    }
    for (const sym of symbols.filter(s => !s.startsWith("TSP:"))) {
      try {
        if (sym.startsWith("NY529:")) take(sym, await sources.ny(sym.slice(6)), "ny529");
        else if (sym.startsWith("VA529:")) take(sym, await sources.va(sym.slice(6)), "va529");
        else if (sym === "EXMPL") problem("EXMPL: placeholder ticker in made-up data, left flat");
        else take(sym, await sources.tiingo(sym, startFor(sym)), "tiingo");
      } catch (e) { problem(`${sym}: ${e.message}`); }
    }
    const storedRecent = new Map((await q("SELECT symbol, date, close, adj FROM prices WHERE date >= ?", [got.reduce((m, r) => r.date < m ? r.date : m, today)]))
      .map(r => [r.symbol + "|" + r.date, r]));
    const fresh = got.filter(r => { const o = storedRecent.get(r.symbol + "|" + r.date); return !o || o.close !== r.close || o.adj !== r.adj; });
    summary.pricesFetched = got.length;
    for (let i = 0; i < fresh.length; i += 500) {
      await q(`INSERT INTO prices (symbol, date, close, adj, source)
        SELECT json_extract(j.value,'$.symbol'), json_extract(j.value,'$.date'), json_extract(j.value,'$.close'), json_extract(j.value,'$.adj'), json_extract(j.value,'$.source')
        FROM json_each(?) j WHERE true ON CONFLICT(symbol, date) DO UPDATE SET close = excluded.close, adj = excluded.adj, source = excluded.source
        WHERE prices.close <> excluded.close OR prices.adj <> excluded.adj`,
        [JSON.stringify(fresh.slice(i, i + 500))]);
    }
    summary.prices = fresh.length;

    // 3. Values for every account, every weekday from `from` (or 14 days back) to today.
    const first = (await q("SELECT MIN(as_of) AS d FROM snapshots"))[0].d;
    if (first) {
      // Without --from: the last 14 days, or further back to any upload that has no values yet (new account, backfill, edits).
      const gap = (await q(`SELECT MIN(s.as_of) AS d FROM snapshots s WHERE NOT EXISTS
        (SELECT 1 FROM daily_values dv WHERE dv.account_id = s.account_id AND dv.date >= s.as_of)`))[0].d;
      // ...and from the last value of any account whose values stop early (e.g. cleared after an edited contribution).
      const behind = (await q(`SELECT MIN(mx) AS d FROM (SELECT (SELECT MAX(date) FROM daily_values dv WHERE dv.account_id = s.account_id) AS mx
        FROM snapshots s GROUP BY s.account_id) WHERE mx IS NOT NULL`))[0].d;
      const recent = P.addDays(today, -14);
      const valueFrom = from ? (from > first ? from : first) : [recent, gap, behind].filter(Boolean).sort()[0];
      const series = new Map();
      for (const sym of symbols)
        series.set(sym, await q("SELECT date, close, adj FROM prices WHERE symbol = ? AND date >= ? ORDER BY date", [sym, P.addDays(first, -10)]));
      const lookup = P.makeLookup(series);
      const inUse = new Set(secs.map(s => s.feed_symbol).filter(Boolean));
      for (const [sym, rows] of series) {
        const d = rows.length ? rows[rows.length - 1].date : null;
        if (inUse.has(sym) && d && P.daysBetween(d, today) > 7) problem(`${sym}: no new price since ${d}; holding that price`);
      }
      const holdings = await q(`SELECT sn.account_id, sn.as_of, h.units, h.unit_value, h.market_value_cents, h.vested, h.interest_rate,
          s.feed_symbol, s.proxy_ticker AS proxy
        FROM holdings h JOIN snapshots sn ON sn.id = h.snapshot_id JOIN securities s ON s.id = h.security_id ORDER BY sn.account_id, sn.as_of`);
      const flows = await q("SELECT account_id, date, type, amount_cents FROM cash_flows");   // confirmed and estimated
      const byAcct = new Map();
      for (const h of holdings) {
        if (!byAcct.has(h.account_id)) byAcct.set(h.account_id, new Map());
        const m = byAcct.get(h.account_id);
        if (!m.has(h.as_of)) m.set(h.as_of, { as_of: h.as_of, holdings: [] });
        m.get(h.as_of).holdings.push(h);
      }
      const allDates = P.weekdays(valueFrom, today);
      const rows = [];
      for (const [acct, snapMap] of byAcct) {
        const snaps = [...snapMap.values()].sort((a, b) => a.as_of.localeCompare(b.as_of));
        const dates = [...new Set([...allDates, ...snaps.map(s => s.as_of).filter(d => d >= valueFrom)])].sort();
        for (const v of P.valueAccount(snaps, flows.filter(f => f.account_id === acct), dates, lookup)) rows.push({ account_id: acct, ...v });
      }
      // Write only values that are new or changed; remove only values that should no longer exist.
      const stored = new Map((await q("SELECT account_id, date, value_cents, estimated, snapshot_date FROM daily_values WHERE date >= ?", [valueFrom]))
        .map(r => [r.account_id + "|" + r.date, r]));
      const wanted = new Set(rows.map(r => r.account_id + "|" + r.date));
      const gone = [...stored.values()].filter(r => !wanted.has(r.account_id + "|" + r.date)).map(r => ({ account_id: r.account_id, date: r.date }));
      const changed = rows.filter(r => { const o = stored.get(r.account_id + "|" + r.date);
        return !o || o.value_cents !== r.value_cents || o.estimated !== r.estimated || o.snapshot_date !== r.snapshot_date; });
      summary.valuesComputed = wanted.size;
      if (gone.length) await q(`DELETE FROM daily_values WHERE EXISTS (SELECT 1 FROM json_each(?) j
        WHERE json_extract(j.value,'$.account_id') = daily_values.account_id AND json_extract(j.value,'$.date') = daily_values.date)`, [JSON.stringify(gone)]);
      summary.valuesRemoved = gone.length;
      for (let i = 0; i < changed.length; i += 500) {
        await q(`INSERT INTO daily_values (account_id, date, value_cents, estimated, snapshot_date)
          SELECT json_extract(j.value,'$.account_id'), json_extract(j.value,'$.date'), json_extract(j.value,'$.value_cents'),
                 json_extract(j.value,'$.estimated'), json_extract(j.value,'$.snapshot_date')
          FROM json_each(?) j JOIN accounts a ON a.id = json_extract(j.value,'$.account_id') WHERE true
          ON CONFLICT(account_id, date) DO UPDATE SET value_cents = excluded.value_cents, estimated = excluded.estimated, snapshot_date = excluded.snapshot_date`,
          [JSON.stringify(changed.slice(i, i + 500))]);
      }
      summary.values = changed.length;

      // 4. Performance for the household, each goal and each account, every period; store only what changed.
      const dv = await q("SELECT account_id, date, value_cents, estimated FROM daily_values ORDER BY account_id, date");
      const accts = await q("SELECT id, goal FROM accounts WHERE active = 1");
      const allFlows = await q("SELECT account_id, date, type, amount_cents, status FROM cash_flows");
      const per = new Map(accts.map(a => [a.id, { values: [], flows: [] }]));
      for (const r of dv) per.get(r.account_id)?.values.push(r);
      for (const f of allFlows) per.get(f.account_id)?.flows.push({ date: f.date, cents: F.signed(f), estimated: f.status === "estimated" ? 1 : 0 });
      const bench = d => { const p = lookup(F.BENCHMARK.symbol, d); return p ? p.adj : null; };
      // Each scope's yardstick uses the mix it holds now: latest upload, scaled to today's values.
      const held = await q(`SELECT sn.account_id, a.account_type, h.security_id, h.market_value_cents, s.name, s.ticker, s.price_source, s.employer_stock,
          s.stocks_pct, s.bonds_pct, s.cash_pct, s.region_us, s.region_europe, s.region_dev_apac, s.region_em_asia, s.region_other, s.china_pct, s.profile_source
        FROM accounts a JOIN snapshots sn ON sn.id = (SELECT id FROM snapshots WHERE account_id = a.id ORDER BY as_of DESC LIMIT 1)
        JOIN holdings h ON h.snapshot_id = sn.id AND h.vested = 1 JOIN securities s ON s.id = h.security_id WHERE a.active = 1`);
      const latest = new Map([...per].filter(([, p]) => p.values.length).map(([id, p]) => [id, p.values[p.values.length - 1].value_cents]));
      const adj = (sym, d) => { const p = lookup(sym, d); return p ? p.adj : null; };
      const scopes = [["all", accts.map(a => a.id)], ...[...new Set(accts.map(a => a.goal))].map(g => ["goal:" + g, accts.filter(a => a.goal === g).map(a => a.id)]),
        ...accts.map(a => ["account:" + a.id, [a.id]])];
      const perfRows = [];
      for (const [scope, ids] of scopes) {
        const parts = ids.map(id => per.get(id)).filter(p => p && p.values.length);
        if (!parts.length) continue;
        const series = parts.length === 1 ? parts[0] : F.combine(parts);
        const floor = parts.length === 1 ? null : F.dataStart(parts);
        const weights = F.blendWeights(computeMix(held.filter(h => ids.includes(h.account_id)), latest));
        const blend = weights && { weights, levels: F.blendLevels(weights, series.values.map(v => v.date), adj) };
        for (const period of F.PERIODS) {
          const r = F.computePerf({ values: series.values, flows: series.flows, period, bench, floor, blend });
          if (r) perfRows.push({ scope, period, data: JSON.stringify(r) });
        }
      }
      const storedPerf = new Map((await q("SELECT scope, period, data FROM perf_cache")).map(r => [r.scope + "|" + r.period, r.data]));
      const perfChanged = perfRows.filter(r => storedPerf.get(r.scope + "|" + r.period) !== r.data);
      const perfGone = [...storedPerf.keys()].filter(k => !perfRows.some(r => r.scope + "|" + r.period === k)).map(k => { const [scope, period] = k.split("|"); return { scope, period }; });
      const now = new Date().toISOString();
      for (let i = 0; i < perfChanged.length; i += 100) {
        await q(`INSERT INTO perf_cache (scope, period, data, computed_at)
          SELECT json_extract(j.value,'$.scope'), json_extract(j.value,'$.period'), json_extract(j.value,'$.data'), ? FROM json_each(?) j WHERE true
          ON CONFLICT(scope, period) DO UPDATE SET data = excluded.data, computed_at = excluded.computed_at`, [now, JSON.stringify(perfChanged.slice(i, i + 100))]);
      }
      if (perfGone.length) await q(`DELETE FROM perf_cache WHERE EXISTS (SELECT 1 FROM json_each(?) j
        WHERE json_extract(j.value,'$.scope') = perf_cache.scope AND json_extract(j.value,'$.period') = perf_cache.period)`, [JSON.stringify(perfGone)]);
      summary.perf = perfChanged.length;
    }
    const status = summary.problems.length ? "partial" : "ok";
    await q("UPDATE job_runs SET finished_at = ?, status = ?, summary = ? WHERE id = ?", [new Date().toISOString(), status, JSON.stringify(summary), runId]);
    log(`${status}: ${summary.symbols} symbols; prices fetched ${summary.pricesFetched ?? 0}, written ${summary.prices}; ` +
      `values computed ${summary.valuesComputed ?? 0}, written ${summary.values}, removed ${summary.valuesRemoved ?? 0}; ` +
      `performance rows written ${summary.perf ?? 0}; ${summary.problems.length} problem(s)`);
    return { status, summary };
  } catch (e) {
    summary.problems.push(e.message);
    await q("UPDATE job_runs SET finished_at = ?, status = 'failed', summary = ? WHERE id = ?", [new Date().toISOString(), JSON.stringify(summary), runId]).catch(() => {});
    throw e;
  }
}

// ---------- command line ----------
if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = k => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : null; };
  const env = arg("env"), from = arg("from");
  if (!["preview", "production"].includes(env)) { console.error("usage: --env preview|production [--from YYYY-MM-DD]"); process.exit(2); }
  if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) { console.error("--from must be YYYY-MM-DD"); process.exit(2); }
  const q = d1Http({ token: process.env.CLOUDFLARE_API_TOKEN, account: process.env.CLOUDFLARE_ACCOUNT_ID, databaseId: dbIds()[env] });
  // Value through yesterday (US Eastern): the job runs after midnight, once mutual fund prices are out.
  const today = new Date(Date.now() - 5 * 3600e3 - 86400e3).toISOString().slice(0, 10);
  run({ q, sources: makeSources({ tiingoKey: process.env.TIINGO_API_KEY }), today, from })
    .then(r => process.exit(r.status === "failed" ? 1 : 0))
    .catch(e => { console.error("failed: " + e.message); process.exit(1); });
}
