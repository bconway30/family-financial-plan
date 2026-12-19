// Read-side queries for the Accounts screens. An account's value is its latest daily value (from the nightly price
// job) when that is on or after its latest upload; otherwise the upload itself.
import { FLOW_SIGN, INTERNAL_FLOWS } from "./lists.js";

const LATEST = "(SELECT id FROM snapshots WHERE account_id = a.id ORDER BY as_of DESC LIMIT 1)";

export async function listAccounts(env) {
  const { results } = await env.DB.prepare(`
    SELECT a.id, a.label, a.owner, a.provider, a.account_type, a.tax_treatment, a.goal, a.contributes,
           s.as_of AS upload_date,
           COALESCE((SELECT SUM(market_value_cents) FROM holdings WHERE snapshot_id = s.id AND vested = 1), 0) AS upload_cents,
           (SELECT date FROM daily_values WHERE account_id = a.id ORDER BY date DESC LIMIT 1) AS dv_date,
           (SELECT value_cents FROM daily_values WHERE account_id = a.id ORDER BY date DESC LIMIT 1) AS dv_cents,
           (SELECT estimated FROM daily_values WHERE account_id = a.id ORDER BY date DESC LIMIT 1) AS dv_est,
           COALESCE((SELECT SUM(market_value_cents) FROM holdings WHERE snapshot_id = s.id AND vested = 0), 0) AS unvested_cents,
           (SELECT COUNT(*) FROM snapshots WHERE account_id = a.id) AS snapshot_count
    FROM accounts a LEFT JOIN snapshots s ON s.id = ${LATEST}
    WHERE a.active = 1 ORDER BY a.goal, a.label`).all();
  for (const a of results) {
    const useDaily = a.dv_date && a.upload_date && a.dv_date >= a.upload_date;
    a.as_of = useDaily ? a.dv_date : a.upload_date;
    a.value_cents = useDaily ? a.dv_cents : a.upload_cents;
    a.estimated = useDaily ? !!a.dv_est : false;
    delete a.dv_date; delete a.dv_cents; delete a.dv_est;
  }
  const total = results.reduce((t, a) => t + a.value_cents, 0);
  const dates = results.map(a => a.as_of).filter(Boolean).sort();
  const pending = (await env.DB.prepare("SELECT COUNT(*) AS n FROM cash_flows WHERE status = 'estimated'").first()).n;
  return { accounts: results, total_cents: total, pending_contributions: pending, unvested_cents: results.reduce((t, a) => t + a.unvested_cents, 0),
    as_of: dates.length ? { oldest: dates[0], newest: dates[dates.length - 1] } : null };
}

export async function accountDetail(env, id) {
  const a = await env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(id).first();
  if (!a) return null;
  const history = (await env.DB.prepare(`
    SELECT s.id, s.as_of, s.source,
           COALESCE((SELECT SUM(market_value_cents) FROM holdings WHERE snapshot_id = s.id AND vested = 1), 0) AS value_cents,
           (SELECT COUNT(*) FROM holdings WHERE snapshot_id = s.id) AS rows
    FROM snapshots s WHERE s.account_id = ? ORDER BY s.as_of`).bind(id).all()).results;
  const latest = history[history.length - 1];
  const holdings = latest ? (await env.DB.prepare(`
    SELECT sec.name, sec.ticker, sec.price_source, h.units, h.unit_value, h.market_value_cents, h.cost_basis_cents,
           h.vested, h.interest_rate, h.maturity, h.notes
    FROM holdings h JOIN securities sec ON sec.id = h.security_id
    WHERE h.snapshot_id = ? ORDER BY h.vested DESC, h.market_value_cents DESC`).bind(latest.id).all()).results : [];
  const daily = (await env.DB.prepare(
    "SELECT date, value_cents, estimated FROM daily_values WHERE account_id = ? ORDER BY date").bind(id).all()).results;
  const flows = (await env.DB.prepare(
    "SELECT id, date, type, amount_cents, status, notes FROM cash_flows WHERE account_id = ? ORDER BY date DESC, id DESC").bind(id).all()).results;
  let net = 0, external = 0;
  for (const f of flows.filter(f => f.status === "confirmed")) {
    const signed = (FLOW_SIGN[f.type] || 0) * f.amount_cents;
    net += signed;
    if (!INTERNAL_FLOWS.includes(f.type)) external += signed;
  }
  return { account: a, history, daily, holdings, flows: flows.slice(0, 100), flow_count: flows.length,
    net_contributions_cents: net, external_contributions_cents: external };
}

export async function deleteSnapshot(env, id) {
  const r = await env.DB.batch([
    env.DB.prepare(`DELETE FROM daily_values WHERE EXISTS (SELECT 1 FROM snapshots s WHERE s.id = ?
      AND s.account_id = daily_values.account_id AND daily_values.date >= s.as_of)`).bind(id),
    env.DB.prepare("DELETE FROM holdings WHERE snapshot_id = ?").bind(id),
    env.DB.prepare("DELETE FROM snapshots WHERE id = ?").bind(id),
  ]);
  return (r[2].meta && r[2].meta.changes) || 0;
}

export async function wipeData(env) {
  await env.DB.batch(["perf_cache", "daily_values", "payday_schedules", "holdings", "snapshots", "cash_flows", "securities", "accounts"].map(t => env.DB.prepare(`DELETE FROM ${t}`)));
}

// Prices panel: recent job runs and where each security's price comes from.
export async function pricing(env) {
  const runs = (await env.DB.prepare("SELECT id, started_at, finished_at, status, summary FROM job_runs ORDER BY id DESC LIMIT 8").all()).results
    .map(r => ({ ...r, summary: (() => { try { return JSON.parse(r.summary); } catch { return {}; } })() }));
  const securities = (await env.DB.prepare(`
    SELECT s.id, s.name, s.ticker, s.feed_symbol, s.feed_note, s.proxy_ticker,
           (SELECT MAX(date) FROM prices p WHERE p.symbol = s.feed_symbol) AS last_date,
           (SELECT close FROM prices p WHERE p.symbol = s.feed_symbol ORDER BY date DESC LIMIT 1) AS last_price,
           (SELECT COUNT(*) FROM holdings h WHERE h.security_id = s.id) AS rows,
           s.price_source,
           (SELECT h.interest_rate FROM holdings h JOIN snapshots sn ON sn.id = h.snapshot_id WHERE h.security_id = s.id
            ORDER BY sn.as_of DESC LIMIT 1) AS interest_rate
    FROM securities s ORDER BY s.feed_symbol IS NULL DESC, s.name`).all()).results;
  return { runs, securities };
}

export async function setFeed(env, id, feed, proxy) {
  const r = await env.DB.prepare("UPDATE securities SET feed_symbol = ?, proxy_ticker = ?, feed_note = 'Set by hand' WHERE id = ?")
    .bind(feed || null, proxy || null, id).run();
  if (r.meta && r.meta.changes)
    await env.DB.prepare(`DELETE FROM daily_values WHERE account_id IN (SELECT sn.account_id FROM holdings h JOIN snapshots sn ON sn.id = h.snapshot_id
      WHERE h.security_id = ?)`).bind(id).run();      // recomputed by the next price run
  return (r.meta && r.meta.changes) || 0;
}

// Performance figures stored by the nightly job. One scope with its chart, or a period's summary table.
const PERIOD_OK = ["1M", "3M", "YTD", "1Y", "ALL"];
export async function performance(env, period, scope) {
  if (!PERIOD_OK.includes(period)) period = "YTD";
  const parse = r => r && { ...JSON.parse(r.data), computed_at: r.computed_at };
  if (scope) {
    const r = await env.DB.prepare("SELECT data, computed_at FROM perf_cache WHERE scope = ? AND period = ?").bind(scope, period).first();
    return { period, scope, perf: parse(r) };
  }
  const rows = (await env.DB.prepare("SELECT scope, data, computed_at FROM perf_cache WHERE period = ? AND (scope = 'all' OR scope LIKE 'goal:%')")
    .bind(period).all()).results;
  const all = rows.find(r => r.scope === "all");
  return { period, all: parse(all), goals: rows.filter(r => r.scope.startsWith("goal:")).map(r => {
    const p = parse(r); delete p.series; return { goal: r.scope.slice(5), ...p }; }) };
}
