// Read-side queries for the Accounts screens. An account's value is its latest daily value (from the nightly price
// job) when that is on or after its latest upload; otherwise the upload itself.
import { LISTS } from "./lists.js";
import { FLOW_SIGN, INTERNAL_FLOWS } from "./lists.js";
import { computeMix, summarize, targetFor } from "./mix.js";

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
  // Funds you hold now whose price feed has stopped (over a week behind the newest price); their last price is held.
  const stale = (await env.DB.prepare(`SELECT name, last_date FROM (SELECT DISTINCT s.id, s.name, (SELECT MAX(date) FROM prices WHERE symbol = s.feed_symbol) AS last_date
      FROM accounts a JOIN snapshots sn ON sn.id = ${LATEST} JOIN holdings h ON h.snapshot_id = sn.id JOIN securities s ON s.id = h.security_id
      WHERE a.active = 1 AND s.feed_symbol IS NOT NULL)
    WHERE last_date IS NOT NULL AND last_date < date((SELECT MAX(date) FROM prices), '-7 days') ORDER BY name`).all()).results;
  return { accounts: results, stale_prices: stale, total_cents: total, pending_contributions: pending, unvested_cents: results.reduce((t, a) => t + a.unvested_cents, 0),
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
  await env.DB.batch(["sync_accounts", "sync_state", "transactions", "budget_rules", "budget_settings", "budget_categories", "scenarios", "plan_settings", "perf_cache", "daily_values", "payday_schedules", "holdings", "snapshots", "cash_flows", "securities", "accounts"].map(t => env.DB.prepare(`DELETE FROM ${t}`)));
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
           s.price_source, s.category, s.stocks_pct, s.bonds_pct, s.cash_pct, s.region_us, s.region_europe, s.region_dev_apac, s.region_em_asia,
           s.region_other, s.china_pct, s.employer_stock, s.profile_source, s.profile_as_of,
           (SELECT h.interest_rate FROM holdings h JOIN snapshots sn ON sn.id = h.snapshot_id WHERE h.security_id = s.id
            ORDER BY sn.as_of DESC LIMIT 1) AS interest_rate
    FROM securities s WHERE EXISTS (SELECT 1 FROM holdings h WHERE h.security_id = s.id)
    ORDER BY s.feed_symbol IS NULL DESC, s.name`).all()).results;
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

// Mix, regions and concentration for 'all' (every goal except Cash reserve) or 'goal:<name>'.
export async function mixView(env, scope) {
  const goal = scope && scope.startsWith("goal:") ? scope.slice(5) : null;
  const { accounts } = await listAccounts(env);
  const inScope = accounts.filter(a => a.as_of && (goal ? a.goal === goal : a.goal !== "Cash reserve"));
  const ids = new Set(inScope.map(a => a.id));
  const holdings = (await env.DB.prepare(`
    SELECT sn.account_id, a.goal, a.account_type, h.security_id, h.market_value_cents, s.name, s.ticker, s.price_source, s.employer_stock,
           s.stocks_pct, s.bonds_pct, s.cash_pct, s.region_us, s.region_europe, s.region_dev_apac, s.region_em_asia, s.region_other,
           s.china_pct, s.profile_source
    FROM accounts a JOIN snapshots sn ON sn.id = (SELECT id FROM snapshots WHERE account_id = a.id ORDER BY as_of DESC LIMIT 1)
    JOIN holdings h ON h.snapshot_id = sn.id AND h.vested = 1 JOIN securities s ON s.id = h.security_id`).all()).results
    .filter(h => ids.has(h.account_id));
  const values = new Map(inScope.map(a => [a.id, a.value_cents]));
  const t = goal ? await env.DB.prepare("SELECT * FROM targets WHERE goal = ?").bind(goal).first() : null;
  const year = new Date().getUTCFullYear();
  return { scope: scope || "all", goal, ...summarize(computeMix(holdings, values), targetFor(t, year)) };
}

const PROFILE_FIELDS = ["stocks_pct", "bonds_pct", "cash_pct", "region_us", "region_europe", "region_dev_apac", "region_em_asia", "region_other", "china_pct"];
export function checkProfile(b) {
  const p = {};
  for (const f of PROFILE_FIELDS) {
    const v = b[f] === "" || b[f] === null || b[f] === undefined ? null : Number(b[f]);
    if (v !== null && !(v >= 0 && v <= 100)) return { error: `${f.replace(/_/g, " ")} must be between 0 and 100.` };
    p[f] = v;
  }
  const mix = (p.stocks_pct || 0) + (p.bonds_pct || 0) + (p.cash_pct || 0);
  if (p.stocks_pct !== null && Math.abs(mix - 100) > 1) return { error: `Stocks + bonds + cash add up to ${mix.toFixed(1)}%, not 100%.` };
  const regs = ["region_us", "region_europe", "region_dev_apac", "region_em_asia", "region_other"];
  if (regs.some(r => p[r] !== null)) {
    const sum = regs.reduce((t, r) => t + (p[r] || 0), 0);
    if (Math.abs(sum - 100) > 1) return { error: `Regions add up to ${sum.toFixed(1)}%, not 100% (of the fund's stocks).` };
    if ((p.china_pct || 0) > (p.region_em_asia || 0) + 0.01) return { error: "China can't be more than emerging Asia." };
  }
  p.employer_stock = b.employer_stock ? 1 : 0;
  const cat = String(b.category ?? "").trim();
  if (cat) {
    const hit = LISTS.category.find(c => c.toLowerCase() === cat.toLowerCase());
    if (!hit) return { error: `Category "${cat}" isn't one of: ${LISTS.category.join(", ")}.` };
    p.category = hit;
  } else p.category = null;
  return { p };
}
// Profiles sheet: match each row to held funds by ticker, else by exact name; check it; save when commit is true.
const keyName = s => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
export async function importProfiles(env, rows, commit, today) {
  const errors = [], matched = [], unmatched = [];
  if (!Array.isArray(rows) || rows.length > 300) return { errors: [{ sheet: "Profiles", msg: "Expected up to 300 profile rows." }], matched, unmatched };
  const held = (await env.DB.prepare(`SELECT id, name, ticker FROM securities s WHERE EXISTS (SELECT 1 FROM holdings h WHERE h.security_id = s.id)`).all()).results;
  const updates = [];
  for (const r of rows) {
    const row = r._row, t = String(r.ticker || "").trim().toUpperCase(), n = keyName(r.name);
    const hits = held.filter(h => (t && String(h.ticker || "").toUpperCase() === t) || (n && keyName(h.name) === n));
    if (!hits.length) { unmatched.push({ sheet: "Profiles", row, msg: `"${r.name || r.ticker}" isn't one of your holdings; skipped.` }); continue; }
    const c = checkProfile({ ...r, employer_stock: /^(y|yes|true|1|x)$/i.test(String(r.employer_stock ?? "").trim()) });
    if (c.error) { errors.push({ sheet: "Profiles", row, msg: c.error }); continue; }
    if (c.p.stocks_pct === null) { errors.push({ sheet: "Profiles", row, msg: "Stocks % is empty." }); continue; }
    const src = String(r.profile_source || "Upload").slice(0, 160);
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(r.profile_as_of || "")) ? r.profile_as_of : today;
    for (const h of hits) updates.push({ id: h.id, p: c.p, src, asOf });
    matched.push({ row, name: r.name || r.ticker, holdings: hits.map(h => h.name) });
  }
  if (commit && !errors.length && updates.length)
    await env.DB.batch(updates.map(u => env.DB.prepare(`UPDATE securities SET ${PROFILE_FIELDS.map(f => f + " = ?").join(", ")}, employer_stock = ?, category = ?,
        profile_source = ?, profile_as_of = ? WHERE id = ?`).bind(...PROFILE_FIELDS.map(f => u.p[f]), u.p.employer_stock, u.p.category, u.src, u.asOf, u.id)));
  return { errors, matched, unmatched, saved: commit && !errors.length ? updates.length : 0 };
}
export async function setProfile(env, id, p) {
  const r = await env.DB.prepare(`UPDATE securities SET ${PROFILE_FIELDS.map(f => f + " = ?").join(", ")}, employer_stock = ?, category = ?,
      profile_source = 'Entered by hand', profile_as_of = ? WHERE id = ?`)
    .bind(...PROFILE_FIELDS.map(f => p[f]), p.employer_stock, p.category, new Date().toISOString().slice(0, 10), id).run();
  return (r.meta && r.meta.changes) || 0;
}
