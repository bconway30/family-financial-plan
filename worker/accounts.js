// Read-side queries for the Accounts screens. Values are from each account's latest uploaded snapshot
// (daily pricing arrives in Phase 3).
import { FLOW_SIGN, INTERNAL_FLOWS } from "./lists.js";

const LATEST = "(SELECT id FROM snapshots WHERE account_id = a.id ORDER BY as_of DESC LIMIT 1)";

export async function listAccounts(env) {
  const { results } = await env.DB.prepare(`
    SELECT a.id, a.label, a.owner, a.provider, a.account_type, a.tax_treatment, a.goal, a.contributes,
           s.as_of,
           COALESCE((SELECT SUM(market_value_cents) FROM holdings WHERE snapshot_id = s.id AND vested = 1), 0) AS value_cents,
           COALESCE((SELECT SUM(market_value_cents) FROM holdings WHERE snapshot_id = s.id AND vested = 0), 0) AS unvested_cents,
           (SELECT COUNT(*) FROM snapshots WHERE account_id = a.id) AS snapshot_count
    FROM accounts a LEFT JOIN snapshots s ON s.id = ${LATEST}
    WHERE a.active = 1 ORDER BY a.goal, a.label`).all();
  const total = results.reduce((t, a) => t + a.value_cents, 0);
  const dates = results.map(a => a.as_of).filter(Boolean).sort();
  return { accounts: results, total_cents: total, unvested_cents: results.reduce((t, a) => t + a.unvested_cents, 0),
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
  const flows = (await env.DB.prepare(
    "SELECT id, date, type, amount_cents, status, notes FROM cash_flows WHERE account_id = ? ORDER BY date DESC, id DESC").bind(id).all()).results;
  let net = 0, external = 0;
  for (const f of flows) {
    const signed = (FLOW_SIGN[f.type] || 0) * f.amount_cents;
    net += signed;
    if (!INTERNAL_FLOWS.includes(f.type)) external += signed;
  }
  return { account: a, history, holdings, flows: flows.slice(0, 100), flow_count: flows.length,
    net_contributions_cents: net, external_contributions_cents: external };
}

export async function deleteSnapshot(env, id) {
  const r = await env.DB.batch([
    env.DB.prepare("DELETE FROM holdings WHERE snapshot_id = ?").bind(id),
    env.DB.prepare("DELETE FROM snapshots WHERE id = ?").bind(id),
  ]);
  return (r[1].meta && r[1].meta.changes) || 0;
}

export async function wipeData(env) {
  await env.DB.batch(["holdings", "snapshots", "cash_flows", "securities", "accounts"].map(t => env.DB.prepare(`DELETE FROM ${t}`)));
}
